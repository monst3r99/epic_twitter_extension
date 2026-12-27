# Feed Firewall native messaging host. The browser runs this (through native-host.cmd) when the extension
# asks for it; it speaks Chrome's native messaging protocol on stdin/stdout (4-byte little-endian length,
# then UTF-8 JSON) and answers one message:
#   {"cmd":"ping"}                                  -> is the bridge up?
#   {"cmd":"start","port":4310,"idleMinutes":0}      -> start the bridge silently if it isn't running
#   {"cmd":"stop","port":4310}                       -> ask the bridge to shut down
# Nothing else. It never runs anything but this folder's own bridge.
#
# IMPORTANT: stdout is the protocol channel. Nothing may be written to it except framed messages.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$HostVersion = '0.6.0'
$AppRoot = Split-Path -Parent $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding($false)
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
$logFile = Join-Path ([System.IO.Path]::GetTempPath()) 'feed-firewall-native-host.log'

function Write-Log([string]$msg) {
  try {
    $line = '{0} {1}{2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg, [Environment]::NewLine
    [System.IO.File]::AppendAllText($logFile, $line, $utf8)
  } catch {}
}

function Read-Exact([int]$count) {
  $buf = New-Object byte[] $count
  $off = 0
  while ($off -lt $count) {
    $n = $stdin.Read($buf, $off, $count - $off)
    if ($n -le 0) { return $null }
    $off += $n
  }
  return ,$buf
}

function Read-Message {
  $lenBytes = Read-Exact 4
  if ($null -eq $lenBytes) { return $null }
  $len = [BitConverter]::ToInt32($lenBytes, 0)
  if ($len -le 0 -or $len -gt 1048576) { return $null }
  $body = Read-Exact $len
  if ($null -eq $body) { return $null }
  return ($utf8.GetString($body) | ConvertFrom-Json)
}

function Write-Message($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  $bytes = $utf8.GetBytes($json)
  $stdout.Write([BitConverter]::GetBytes([int]$bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Get-BridgePing([int]$port, [int]$timeoutMs = 1500) {
  try {
    $req = [System.Net.WebRequest]::Create("http://localhost:$port/ping")
    $req.Timeout = $timeoutMs
    $req.ReadWriteTimeout = $timeoutMs
    $req.Proxy = $null
    $res = $req.GetResponse()
    try {
      $sr = New-Object System.IO.StreamReader($res.GetResponseStream(), $utf8)
      $txt = $sr.ReadToEnd()
      $sr.Close()
    } finally { $res.Close() }
    try { return ($txt | ConvertFrom-Json) } catch { return [pscustomobject]@{ ok = $true } }
  } catch [System.Net.WebException] {
    # Any HTTP answer (an older bridge has no /ping) still means something is listening there.
    if ($_.Exception.Response) { return [pscustomobject]@{ ok = $true; legacy = $true } }
    return $null
  } catch {
    return $null
  }
}

# Start the bridge outside the browser's process tree (through WMI) so closing the browser's pipe to this
# host doesn't take the bridge down with it. Falls back to a plain detached start.
function Start-BridgeDetached([int]$port, [int]$idleMinutes) {
  $vbs = Join-Path $AppRoot 'start-bridge-silent.vbs'
  if (-not (Test-Path -LiteralPath $vbs -PathType Leaf)) { throw "Missing $vbs" }
  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $cmdLine = '"{0}" //B //Nologo "{1}" -Port {2} -IdleExitMinutes {3} -LaunchedBy extension' -f $wscript, $vbs, $port, $idleMinutes
  try {
    $r = ([wmiclass]'root\cimv2:Win32_Process').Create($cmdLine, $AppRoot, $null)
    if ($r.ReturnValue -eq 0) { return "wmi:$($r.ProcessId)" }
    Write-Log "WMI Create returned $($r.ReturnValue); falling back to Start-Process"
  } catch {
    Write-Log "WMI start failed: $($_.Exception.Message); falling back to Start-Process"
  }
  $p = Start-Process -FilePath $wscript -ArgumentList @('//B', '//Nologo', "`"$vbs`"", '-Port', "$port", '-IdleExitMinutes', "$idleMinutes", '-LaunchedBy', 'extension') -WorkingDirectory $AppRoot -WindowStyle Hidden -PassThru
  return "process:$($p.Id)"
}

$reply = $null
try {
  $msg = Read-Message
  if ($null -eq $msg) {
    $reply = [ordered]@{ ok = $false; error = 'No message received' }
  } else {
    $cmd = ([string]$msg.cmd).ToLowerInvariant()
    $port = 4310
    if ($msg.port -and [int]$msg.port -ge 1 -and [int]$msg.port -le 65535) { $port = [int]$msg.port }
    $idle = 0
    if ($msg.idleMinutes -and [int]$msg.idleMinutes -gt 0) { $idle = [math]::Min(1440, [int]$msg.idleMinutes) }

    switch ($cmd) {
      'ping' {
        $p = Get-BridgePing $port
        $reply = [ordered]@{ ok = $true; host = $HostVersion; appRoot = $AppRoot; running = [bool]$p; bridge = $p }
      }
      'start' {
        $p = Get-BridgePing $port
        if ($p) {
          $reply = [ordered]@{ ok = $true; host = $HostVersion; running = $true; started = $false; bridge = $p }
        } else {
          $how = Start-BridgeDetached $port $idle
          Write-Log "start requested by $($args -join ' '): launched ($how) on port $port, idle $idle min"
          $deadline = (Get-Date).AddSeconds(12)
          do {
            Start-Sleep -Milliseconds 400
            $p = Get-BridgePing $port 800
          } while (-not $p -and (Get-Date) -lt $deadline)
          $reply = [ordered]@{ ok = [bool]$p; host = $HostVersion; running = [bool]$p; started = $true; how = $how; bridge = $p }
          if (-not $p) { $reply.error = 'The bridge was launched but did not answer within 12 s. Run start-bridge.cmd once to see why.' }
        }
      }
      'stop' {
        try {
          $req = [System.Net.WebRequest]::Create("http://localhost:$port/shutdown")
          $req.Method = 'POST'
          $req.ContentLength = 0
          $req.Timeout = 3000
          $req.Proxy = $null
          $req.GetResponse().Close()
          $reply = [ordered]@{ ok = $true; stopped = $true }
        } catch {
          $reply = [ordered]@{ ok = $true; stopped = $false; note = 'Bridge was not running' }
        }
      }
      default {
        $reply = [ordered]@{ ok = $false; error = "Unknown command '$cmd'" }
      }
    }
  }
} catch {
  Write-Log "error: $($_.Exception.Message)"
  $reply = [ordered]@{ ok = $false; error = $_.Exception.Message }
}

try { Write-Message $reply } catch { Write-Log "could not reply: $($_.Exception.Message)" }
