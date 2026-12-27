# Feed Firewall: lets the browser extension start the local bridge by itself ("auto-start").
#
# Chrome, Brave, Edge and other Chromium browsers can launch a small local program on an extension's
# behalf when it is registered as a "native messaging host" (a JSON manifest plus one registry value under
# HKEY_CURRENT_USER, no admin rights needed). Feed Firewall's host (bridge\native-host.cmd) does one thing:
# start the bridge silently when the extension asks and it isn't already running.
#
# Usage (or just double-click enable-autostart.cmd / disable-autostart.cmd in the main folder):
#   powershell -NoProfile -ExecutionPolicy Bypass -File bridge\native-host-setup.ps1 -Install
#   powershell -NoProfile -ExecutionPolicy Bypass -File bridge\native-host-setup.ps1 -Install -ExtensionId abcdefghijklmnopabcdefghijklmnop
#   powershell -NoProfile -ExecutionPolicy Bypass -File bridge\native-host-setup.ps1 -Uninstall
#   powershell -NoProfile -ExecutionPolicy Bypass -File bridge\native-host-setup.ps1 -Status
#
# The bridge also dot-sources this file to report and register auto-start from the settings page.

param(
  [switch]$Install,
  [switch]$Uninstall,
  [switch]$Status,
  [string[]]$ExtensionId = @(),
  [string]$HostName = 'com.feedfirewall.bridge',
  [string]$AppRoot = '',
  [switch]$StartBridge,
  [int]$Port = 4310
)

if (-not $AppRoot) { $AppRoot = Split-Path -Parent $PSScriptRoot }

$script:NHHostName = $HostName
$script:NHAppRoot = $AppRoot
$script:NHUtf8 = New-Object System.Text.UTF8Encoding($false)

# Where each Chromium browser looks for native messaging hosts (per user). Brave and Vivaldi also read Chrome's key.
$script:NHRegRoots = @(
  [ordered]@{ name = 'Chrome';   key = 'Software\Google\Chrome\NativeMessagingHosts' },
  [ordered]@{ name = 'Brave';    key = 'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts' },
  [ordered]@{ name = 'Edge';     key = 'Software\Microsoft\Edge\NativeMessagingHosts' },
  [ordered]@{ name = 'Chromium'; key = 'Software\Chromium\NativeMessagingHosts' },
  [ordered]@{ name = 'Vivaldi';  key = 'Software\Vivaldi\NativeMessagingHosts' }
)

function Get-NHPaths {
  $bridgeDir = Join-Path $script:NHAppRoot 'bridge'
  return [ordered]@{
    bridgeDir = $bridgeDir
    manifest  = Join-Path $bridgeDir 'native-host.json'
    hostCmd   = Join-Path $bridgeDir 'native-host.cmd'
    extension = Join-Path $script:NHAppRoot 'extension'
  }
}

# An unpacked extension's id is derived from its folder path: SHA-256 of the UTF-16 path (drive letter
# upper-cased), first 16 bytes, hex digits 0-f mapped to the letters a-p.
function Get-UnpackedExtensionId([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
  $p = $Path.TrimEnd('\')
  if ($p.Length -ge 2 -and $p[1] -eq ':') { $p = $p.Substring(0, 1).ToUpperInvariant() + $p.Substring(1) }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $h = $sha.ComputeHash([System.Text.Encoding]::Unicode.GetBytes($p)) } finally { $sha.Dispose() }
  $sb = New-Object System.Text.StringBuilder
  for ($i = 0; $i -lt 16; $i++) {
    [void]$sb.Append([char](97 + ($h[$i] -shr 4)))
    [void]$sb.Append([char](97 + ($h[$i] -band 15)))
  }
  return $sb.ToString()
}

function Test-FeedFirewallFolder([string]$Path) {
  try {
    $mf = Join-Path $Path 'manifest.json'
    if (-not (Test-Path -LiteralPath $mf -PathType Leaf)) { return $false }
    $j = [System.IO.File]::ReadAllText($mf, $script:NHUtf8) | ConvertFrom-Json
    return ([string]$j.name -eq 'Feed Firewall')
  } catch { return $false }
}

# Ids of every Feed Firewall in Chrome, Brave or Edge (loaded unpacked or from a store), plus this folder's own id.
function Find-FeedFirewallExtensionIds {
  $found = New-Object System.Collections.Generic.List[object]
  $paths = Get-NHPaths
  if (Test-Path -LiteralPath $paths.extension) {
    $id = Get-UnpackedExtensionId $paths.extension
    if ($id) { [void]$found.Add([ordered]@{ id = $id; source = 'this folder'; path = $paths.extension }) }
  }
  $profileRoots = @(
    @{ name = 'Brave';  dir = (Join-Path $env:LOCALAPPDATA 'BraveSoftware\Brave-Browser\User Data') },
    @{ name = 'Chrome'; dir = (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data') },
    @{ name = 'Edge';   dir = (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data') },
    @{ name = 'Chromium'; dir = (Join-Path $env:LOCALAPPDATA 'Chromium\User Data') },
    @{ name = 'Vivaldi'; dir = (Join-Path $env:LOCALAPPDATA 'Vivaldi\User Data') }
  )
  foreach ($root in $profileRoots) {
    if (-not (Test-Path -LiteralPath $root.dir)) { continue }
    foreach ($prof in @(Get-ChildItem -LiteralPath $root.dir -Directory -ErrorAction SilentlyContinue)) {
      foreach ($fn in @('Secure Preferences', 'Preferences')) {
        $pf = Join-Path $prof.FullName $fn
        if (-not (Test-Path -LiteralPath $pf -PathType Leaf)) { continue }
        try {
          $txt = [System.IO.File]::ReadAllText($pf, $script:NHUtf8)
          if ($txt.IndexOf('"path"') -lt 0) { continue }
          $j = $txt | ConvertFrom-Json
          $set = $j.extensions.settings
          if (-not $set) { continue }
          foreach ($prop in $set.PSObject.Properties) {
            $p = [string]$prop.Value.path
            if (-not $p -or $prop.Name -notmatch '^[a-p]{32}$') { continue }
            # Unpacked extensions store an absolute path; ones from a store a path inside the profile ("<id>\1.22.1_0")
            if ($p -notmatch '^[A-Za-z]:\\') { $p = Join-Path $prof.FullName (Join-Path 'Extensions' $p) }
            if (-not (Test-FeedFirewallFolder $p)) { continue }
            [void]$found.Add([ordered]@{ id = $prop.Name; source = "$($root.name) ($($prof.Name))"; path = $p })
          }
        } catch {}
      }
    }
  }
  return @($found.ToArray())
}

function Get-NativeHostState {
  $paths = Get-NHPaths
  $state = [ordered]@{
    registered   = $false
    hostName     = $script:NHHostName
    manifestPath = $null
    hostPath     = $null
    ownCopy      = $false
    allowedIds   = @()
    browsers     = @()
    thisFolder   = $script:NHAppRoot
  }
  $browsers = New-Object System.Collections.Generic.List[string]
  foreach ($r in $script:NHRegRoots) {
    $k = $null
    try {
      $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("$($r.key)\$($script:NHHostName)")
      if (-not $k) { continue }
      $v = [string]$k.GetValue('')
      if (-not $v) { continue }
      [void]$browsers.Add($r.name)
      if (-not $state.manifestPath) { $state.manifestPath = $v }
    } catch {} finally { if ($k) { $k.Close() } }
  }
  $state.browsers = @($browsers.ToArray())
  if ($state.manifestPath -and (Test-Path -LiteralPath $state.manifestPath -PathType Leaf)) {
    try {
      $m = [System.IO.File]::ReadAllText($state.manifestPath, $script:NHUtf8) | ConvertFrom-Json
      $state.hostPath = [string]$m.path
      $ids = @()
      foreach ($o in @($m.allowed_origins)) { if ([string]$o -match '^chrome-extension://([a-p]{32})/?$') { $ids += $Matches[1] } }
      $state.allowedIds = $ids
      $state.registered = [bool]($state.hostPath -and (Test-Path -LiteralPath $state.hostPath -PathType Leaf))
    } catch {}
  }
  $state.ownCopy = [bool]($state.manifestPath -and ([System.IO.Path]::GetFullPath($state.manifestPath) -ieq [System.IO.Path]::GetFullPath($paths.manifest)))
  return $state
}

function Install-NativeHost {
  param([string[]]$ExtensionIds = @(), [switch]$SkipDiscovery)
  $paths = Get-NHPaths
  if (-not (Test-Path -LiteralPath $paths.hostCmd -PathType Leaf)) { throw "Missing $($paths.hostCmd)" }

  $ids = New-Object System.Collections.Generic.List[string]
  $add = { param($i) $i = ([string]$i).Trim().ToLowerInvariant(); if ($i -match '^[a-p]{32}$' -and -not $ids.Contains($i)) { [void]$ids.Add($i) } }
  foreach ($i in $ExtensionIds) { & $add $i }
  # Keep ids that were already allowed by our own manifest.
  if (Test-Path -LiteralPath $paths.manifest -PathType Leaf) {
    try {
      $old = [System.IO.File]::ReadAllText($paths.manifest, $script:NHUtf8) | ConvertFrom-Json
      foreach ($o in @($old.allowed_origins)) { if ([string]$o -match '^chrome-extension://([a-p]{32})/?$') { & $add $Matches[1] } }
    } catch {}
  }
  # And any already allowed by another copy's manifest the browsers currently use (so they keep working).
  $cur = Get-NativeHostState
  foreach ($i in @($cur.allowedIds)) { & $add $i }
  if (-not $SkipDiscovery) {
    foreach ($f in @(Find-FeedFirewallExtensionIds)) { & $add $f.id }
  }
  if (-not $ids.Count) { throw 'No extension id to allow. Load the extension in your browser first, or pass -ExtensionId.' }

  $manifest = [ordered]@{
    name            = $script:NHHostName
    description     = 'Feed Firewall: starts the local Subscription Bridge when the extension needs it'
    path            = $paths.hostCmd
    type            = 'stdio'
    allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
  }
  [System.IO.File]::WriteAllText($paths.manifest, ($manifest | ConvertTo-Json -Depth 4), $script:NHUtf8)

  foreach ($r in $script:NHRegRoots) {
    $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("$($r.key)\$($script:NHHostName)")
    try { $k.SetValue('', $paths.manifest) } finally { $k.Close() }
  }
  return (Get-NativeHostState)
}

function Uninstall-NativeHost {
  $removed = New-Object System.Collections.Generic.List[string]
  foreach ($r in $script:NHRegRoots) {
    try {
      $parent = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($r.key, $true)
      if ($parent) {
        try {
          if ($parent.OpenSubKey($script:NHHostName)) {
            $parent.DeleteSubKeyTree($script:NHHostName, $false)
            [void]$removed.Add($r.name)
          }
        } finally { $parent.Close() }
      }
    } catch {}
  }
  $paths = Get-NHPaths
  if (Test-Path -LiteralPath $paths.manifest) { Remove-Item -LiteralPath $paths.manifest -Force -ErrorAction SilentlyContinue }
  return [ordered]@{ removed = @($removed.ToArray()) }
}

# ---------------------------------------------------------------- run directly
# Is a bridge answering on this port? (any HTTP answer counts: older bridges have no /ping)
function Test-BridgeUp([int]$Port, [int]$TimeoutMs = 2500) {
  try {
    $req = [System.Net.WebRequest]::Create("http://localhost:$Port/ping")
    $req.Timeout = $TimeoutMs
    $resp = $req.GetResponse(); $resp.Close(); return $true
  } catch [System.Net.WebException] {
    return [bool]($_.Exception.Response)
  } catch { return $false }
}

# Start the bridge silently right now (used by enable-autostart.cmd so one double-click finishes everything).
function Start-BridgeForSetup([int]$Port = 4310) {
  if (Test-BridgeUp $Port) { return 'running' }
  $vbs = Join-Path $script:NHAppRoot 'start-bridge-silent.vbs'
  if (-not (Test-Path -LiteralPath $vbs)) { return 'failed' }
  Write-Host 'Starting the bridge in the background...' -ForegroundColor Cyan
  Start-Process -FilePath 'wscript.exe' -ArgumentList @('//B', '//Nologo', "`"$vbs`"", '-Port', "$Port", '-LaunchedBy', 'setup') -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 700
    if (Test-BridgeUp $Port 1500) { return 'started' }
  }
  return 'failed'
}

if ($MyInvocation.InvocationName -ne '.') {
  $ErrorActionPreference = 'Stop'
  if ($Uninstall) {
    $r = Uninstall-NativeHost
    if ($r.removed.Count) { Write-Host "Auto-start removed from: $($r.removed -join ', ')." -ForegroundColor Green }
    else { Write-Host 'Auto-start was not set up.' -ForegroundColor Yellow }
    Write-Host 'The extension can no longer start the bridge by itself. Use start-bridge.cmd (or enable-autostart.cmd to turn it back on).'
    exit 0
  }
  if ($Install) {
    Write-Host 'Looking for Feed Firewall in Brave, Chrome and Edge...' -ForegroundColor Cyan
    $found = @(Find-FeedFirewallExtensionIds)
    foreach ($f in $found) { Write-Host ("  {0}  {1}  ({2})" -f $f.id, $f.source, $f.path) }
    $st = Install-NativeHost -ExtensionIds $ExtensionId
    Write-Host ''
    Write-Host 'Auto-start is on.' -ForegroundColor Green
    Write-Host "  Allowed extension ids: $($st.allowedIds -join ', ')"
    Write-Host "  Registered for: $($st.browsers -join ', ')"
    Write-Host "  Host: $($st.hostPath)"
    Write-Host ''
    Write-Host 'Feed Firewall now starts the bridge silently whenever it needs it. No browser restart or extension reload needed.'
    Write-Host 'If you load the extension from a different folder later, run this again (or start the bridge once by hand).'
    if ($StartBridge) {
      Write-Host ''
      $r = Start-BridgeForSetup -Port $Port
      if ($r -eq 'running') { Write-Host "The bridge is already running on port $Port." -ForegroundColor Green }
      elseif ($r -eq 'started') { Write-Host "Started the bridge in the background on port $Port. Your Feed Firewall settings page picks it up by itself." -ForegroundColor Green }
      else {
        Write-Host "Auto-start is set up, but the bridge didn't answer on port $Port yet. Run start-bridge.cmd to see why." -ForegroundColor Yellow
        exit 2
      }
    }
    exit 0
  }
  $st = Get-NativeHostState
  $st | ConvertTo-Json -Depth 4
}
