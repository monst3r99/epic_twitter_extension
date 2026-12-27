# Feed Firewall: Local Subscription-Auth Bridge (Windows PowerShell 5.1+, zero dependencies)
#
# Routes batched feed-judging calls through your existing consumer subscriptions via official local CLIs:
#   - Claude Pro / Max     (`claude -p --no-session-persistence --tools "" --model haiku`)
#   - ChatGPT Plus / Pro   (`codex exec --ephemeral --skip-git-repo-check --sandbox read-only`)
#   - Google AI Pro/Ultra  (`gemini -p ... --model flash`)
#
# Session & Context Guarantee:
#   Every batch runs STATELESSLY in an empty scratch folder with session persistence disabled
#   (`--no-session-persistence` / `--ephemeral`) and paid API key env vars scrubbed from child processes.
#   Context NEVER accumulates across scrolls (stays ~1.5k-3.5k tokens per batch, never grows toward 1M)
#   and leaves ZERO temporary chat files in your Claude/Codex history.

param(
  [int]$Port = 4310,
  [switch]$Fake,
  # Stop on its own after this many minutes without any request (0 = keep running). The extension
  # passes this when it starts the bridge for you, so a browser that is closed doesn't leave it running.
  [int]$IdleExitMinutes = 0,
  # Who started this bridge: manual (start-bridge.cmd), login (Windows startup) or extension (auto-start).
  [string]$LaunchedBy = 'manual',
  # Let the extension auto-start the bridge: register the native messaging host for any extension that talks to us.
  [switch]$NoAutoRegister,
  # Name of the native messaging host (tests use a different one).
  [string]$NativeHostName = 'com.feedfirewall.bridge'
)

$ErrorActionPreference = 'Stop'
$BridgeVersion = '0.10.0'

# Empty working directory so CLIs never scan workspace files, git repos, CLAUDE.md, or AGENTS.md.
$ScratchDir = Join-Path ([System.IO.Path]::GetTempPath()) 'feed-firewall-empty-cwd'
if (-not (Test-Path -LiteralPath $ScratchDir)) {
  [void](New-Item -ItemType Directory -Path $ScratchDir -Force)
}

# Shared thread-safe state across RunspacePool workers.
$Shared = [hashtable]::Synchronized(@{
  Port            = $Port
  Fake            = [bool]$Fake
  Version         = $BridgeVersion
  ScratchDir      = $ScratchDir
  AppRoot         = (Split-Path -Parent $PSScriptRoot)
  SetupScript     = (Join-Path $PSScriptRoot 'native-host-setup.ps1')
  NativeHostName  = $NativeHostName
  AutoRegister    = -not $NoAutoRegister
  RegisteredIds   = @{}
  LaunchedBy      = $LaunchedBy
  IdleExitMinutes = [math]::Max(0, $IdleExitMinutes)
  StartedAt       = [datetime]::UtcNow
  LastActivity    = [datetime]::UtcNow
  StatusCache     = $null
  StatusAt        = [datetime]::MinValue
  Batches         = 0
  Posts           = 0
  Errors          = 0
  LastModel       = $null
  LastMs          = 0
  RecentBatches   = New-Object System.Collections.ArrayList
  Limited         = [hashtable]::Synchronized(@{})  # provider -> @{ since; until (unix ms); msg }
  StopRequested   = $false
  ClaudePlain     = $false  # this Claude Code doesn't know the options that make it start faster
})

# Worker logic injected into each runspace.
$WorkerScript = {
  param($ctx, $Shared)

  $utf8 = New-Object System.Text.UTF8Encoding($false)

  function Test-AllowedOrigin([string]$origin) {
    if ([string]::IsNullOrEmpty($origin)) { return $true }
    return $origin -match '^(chrome-extension://|moz-extension://|http://localhost(:\d+)?$|http://127\.0\.0\.1(:\d+)?$)'
  }

  function Send-Response($ctx, [int]$status, [string]$type, [byte[]]$bytes, [string]$origin) {
    $res = $ctx.Response
    $res.StatusCode = $status
    $res.ContentType = $type
    $res.Headers['Cache-Control'] = 'no-store'
    if (-not [string]::IsNullOrEmpty($origin) -and (Test-AllowedOrigin $origin)) {
      $res.Headers['Access-Control-Allow-Origin'] = $origin
      $res.Headers['Vary'] = 'Origin'
    } else {
      $res.Headers['Access-Control-Allow-Origin'] = 'http://127.0.0.1'
    }
    $res.Headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    $res.Headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization'
    $res.Headers['Access-Control-Allow-Private-Network'] = 'true'
    $res.ContentLength64 = $bytes.Length
    if ($bytes.Length -gt 0) {
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    $res.OutputStream.Close()
  }

  function Send-Json($ctx, [int]$status, $obj, [string]$origin) {
    $json = if ($obj -is [string]) { $obj } else { $obj | ConvertTo-Json -Depth 12 -Compress }
    Send-Response $ctx $status 'application/json; charset=utf-8' ($utf8.GetBytes($json)) $origin
  }

  function Find-Cli([string]$name) {
    if ($Shared.Fake) { return "fake://$name" }
    $candidates = New-Object System.Collections.Generic.List[string]
    try {
      $cmds = @(Get-Command $name -All -ErrorAction SilentlyContinue)
      foreach ($c in $cmds) {
        if ($c.Source -and $c.Source -notmatch '\.ps1$') { [void]$candidates.Add($c.Source) }
      }
      foreach ($c in $cmds) {
        if ($c.Source) { [void]$candidates.Add($c.Source) }
      }
    } catch {}

    $dirs = @(
      (Join-Path $env:LOCALAPPDATA 'agy\bin'),
      (Join-Path $env:USERPROFILE '.local\bin'),
      (Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin'),
      (Join-Path $env:APPDATA 'npm'),
      (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'),
      (Join-Path $env:LOCALAPPDATA 'Programs\claude-code'),
      (Join-Path $env:LOCALAPPDATA 'AnthropicClaude'),
      (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\bin'),
      (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity'),
      (Join-Path $env:USERPROFILE 'scoop\shims'),
      (Join-Path $env:USERPROFILE '.bun\bin'),
      'C:\Program Files\nodejs',
      (Join-Path $env:LOCALAPPDATA 'Programs\nodejs')
    )
    foreach ($d in $dirs) {
      if (-not $d) { continue }
      foreach ($ext in @('.exe', '.cmd', '.bat')) {
        $p = Join-Path $d ($name + $ext)
        [void]$candidates.Add($p)
      }
    }
    foreach ($p in $candidates) {
      try {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p }
      } catch {}
    }
    return $null
  }

  function Invoke-CliProcess {
    param(
      [string]$ExePath,
      [string[]]$ArgList,
      [string]$StdinText = $null,
      [int]$TimeoutMs = 35000,
      [switch]$ScrubApiKeys,
      [string]$DoneWhen = ''   # stop reading at the first output line that matches: the answer is in, no need to wait for the program to close
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.WorkingDirectory = $Shared.ScratchDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = ($null -ne $StdinText)
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8

    # Ensure common user CLI folders are on child PATH.
    $extraPaths = @(
      (Join-Path $env:LOCALAPPDATA 'agy\bin'),
      (Join-Path $env:USERPROFILE '.local\bin'),
      (Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin'),
      (Join-Path $env:APPDATA 'npm'),
      (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'),
      'C:\Program Files\nodejs'
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
    if ($extraPaths.Count) {
      $psi.EnvironmentVariables['PATH'] = (($extraPaths -join ';') + ';' + $env:PATH)
    }

    if ($ScrubApiKeys) {
      foreach ($k in @('ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY')) {
        if ($psi.EnvironmentVariables.ContainsKey($k)) { [void]$psi.EnvironmentVariables.Remove($k) }
      }
    }
    $psi.EnvironmentVariables['NO_COLOR'] = '1'
    $psi.EnvironmentVariables['CI'] = '1'

    $quotedArgs = ($ArgList | ForEach-Object {
      $a = [string]$_
      if ($a -eq '') { '""' }
      elseif ($a -match '[\s"]') { '"' + ($a -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' }
      else { $a }
    }) -join ' '

    $ext = [System.IO.Path]::GetExtension($ExePath).ToLowerInvariant()
    if ($ext -eq '.cmd' -or $ext -eq '.bat') {
      $psi.FileName = $env:ComSpec
      $psi.Arguments = "/d /s /c `"`"$ExePath`" $quotedArgs`""
    } elseif ($ext -eq '.ps1') {
      $psi.FileName = 'powershell.exe'
      $psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$ExePath`" $quotedArgs"
    } else {
      $psi.FileName = $ExePath
      $psi.Arguments = $quotedArgs
    }

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()

    if ($null -ne $StdinText) {
      $writer = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, $utf8)
      $writer.Write($StdinText)
      $writer.Flush()
      $writer.Close()
    }

    $errTask = $proc.StandardError.ReadToEndAsync()
    $lines = New-Object System.Text.StringBuilder
    if ($DoneWhen) {
      $clock = [System.Diagnostics.Stopwatch]::StartNew()
      while ($true) {
        $lineTask = $proc.StandardOutput.ReadLineAsync()
        $left = $TimeoutMs - [int]$clock.ElapsedMilliseconds
        if ($left -le 0 -or -not $lineTask.Wait($left)) {
          try { $proc.Kill() } catch {}
          throw "CLI timed out after $([math]::Round($TimeoutMs / 1000, 1))s"
        }
        $line = $lineTask.Result
        if ($null -eq $line) { break } # it closed without a match: go on as usual, so its error is reported
        [void]$lines.AppendLine($line)
        if ($line -match $DoneWhen) { return @{ ExitCode = 0; Stdout = $lines.ToString(); Stderr = '' } } # (it closes by itself within a second)
      }
    }
    $outTask = $proc.StandardOutput.ReadToEndAsync()

    if (-not $proc.WaitForExit($TimeoutMs)) {
      try { $proc.Kill() } catch {}
      throw "CLI timed out after $([math]::Round($TimeoutMs / 1000, 1))s"
    }
    $proc.WaitForExit()
    return @{
      ExitCode = $proc.ExitCode
      Stdout   = $lines.ToString() + [string]$outTask.GetAwaiter().GetResult()
      Stderr   = [string]$errTask.GetAwaiter().GetResult()
    }
  }

  # Reasoning-effort levels Claude Code accepts for `--effort` (unknown values are ignored by the CLI).
  $ClaudeEfforts = @('low', 'medium', 'high', 'xhigh', 'max')

  # Top-level keys of ~/.codex/config.toml (model, effort, speed tier) so the UI can show the account default.
  function Get-CodexDefaults {
    $out = [ordered]@{ model = $null; effort = $null; tier = $null }
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $cfg = Join-Path $codexHome 'config.toml'
    if (-not (Test-Path -LiteralPath $cfg)) { return $out }
    try {
      foreach ($line in [System.IO.File]::ReadAllLines($cfg, $utf8)) {
        if ($line -match '^\s*\[') { break }
        if ($line -match '^\s*model\s*=\s*"([^"]+)"') { $out.model = $Matches[1] }
        elseif ($line -match '^\s*model_reasoning_effort\s*=\s*"([^"]+)"') { $out.effort = $Matches[1] }
        elseif ($line -match '^\s*service_tier\s*=\s*"([^"]+)"') { $out.tier = $Matches[1] }
      }
    } catch {}
    return $out
  }

  # Models Codex has cached for this account, with the effort levels and speed tiers each one supports.
  function Get-CodexModelInfo {
    $list = New-Object System.Collections.ArrayList
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $cacheFile = Join-Path $codexHome 'models_cache.json'
    if (-not (Test-Path -LiteralPath $cacheFile)) { return @() }
    try {
      $mc = [System.IO.File]::ReadAllText($cacheFile, $utf8) | ConvertFrom-Json
      $arr = if ($mc.models) { $mc.models } elseif ($mc -is [System.Array]) { $mc } else { @() }
      foreach ($item in $arr) {
        $slug = if ($item -is [string]) { $item } elseif ($item.slug) { [string]$item.slug } elseif ($item.id) { [string]$item.id } else { $null }
        if (-not $slug) { continue }
        $efforts = @()
        foreach ($lvl in @($item.supported_reasoning_levels)) {
          if ($null -eq $lvl) { continue }
          if ($lvl -is [string]) { $efforts += [ordered]@{ id = $lvl; description = '' } }
          elseif ($lvl.effort) { $efforts += [ordered]@{ id = [string]$lvl.effort; description = [string]$lvl.description } }
        }
        $fast = $null
        foreach ($t in @($item.service_tiers)) {
          if ($t -and ($t.name -match 'fast' -or $t.id -eq 'priority')) { $fast = [string]$t.description; break }
        }
        if (-not $fast -and (@($item.additional_speed_tiers) -contains 'fast')) { $fast = 'faster responses' }
        [void]$list.Add([ordered]@{
          id            = $slug
          label         = if ($item.display_name) { [string]$item.display_name } else { $slug }
          description   = [string]$item.description
          hidden        = ([string]$item.visibility -eq 'hide')
          defaultEffort = [string]$item.default_reasoning_level
          efforts       = @($efforts)
          fast          = $fast
        })
      }
    } catch {}
    return @($list.ToArray())
  }

  # Is the browser allowed to start this bridge on its own (native messaging host registered)?
  function Get-AutostartState {
    $state = [ordered]@{ available = $false; registered = $false; hostName = $Shared.NativeHostName; manifestPath = $null; ownCopy = $false; allowedIds = @(); browsers = @(); error = $null }
    if (-not (Test-Path -LiteralPath $Shared.SetupScript)) { $state.error = 'bridge\native-host-setup.ps1 is missing'; return $state }
    try {
      . $Shared.SetupScript -HostName $Shared.NativeHostName -AppRoot $Shared.AppRoot
      $st = Get-NativeHostState
      foreach ($k in @($st.Keys)) { $state[$k] = $st[$k] }
      $state.available = $true
    } catch {
      $state.error = $_.Exception.Message
    }
    return $state
  }

  # Allow an extension (by id) to start this bridge. Returns the new state.
  function Register-Autostart([string[]]$Ids) {
    . $Shared.SetupScript -HostName $Shared.NativeHostName -AppRoot $Shared.AppRoot
    $r = Install-NativeHost -ExtensionIds $Ids -SkipDiscovery
    foreach ($i in @($r.allowedIds)) { $Shared.RegisteredIds[[string]$i] = $true }
    return $r
  }

  function Get-OriginExtensionId([string]$origin) {
    if ($origin -match '^chrome-extension://([a-p]{32})/?$') { return $Matches[1] }
    return $null
  }

  function Get-BridgeStatus([bool]$ForceRefresh = $false, [int]$MaxAgeSec = 15) {
    $now = [datetime]::UtcNow
    if (-not $ForceRefresh -and $Shared.StatusCache -and (($now - $Shared.StatusAt).TotalSeconds -lt $MaxAgeSec)) {
      $cached = $Shared.StatusCache
    } else {
      if ($Shared.Fake) {
        $fakeCodexInfo = @(
          [ordered]@{ id = 'gpt-6-luna'; label = 'GPT-6-Luna'; description = 'Fast and affordable (fake)'; hidden = $false; defaultEffort = 'medium'; fast = '1.5x speed'; efforts = @([ordered]@{ id = 'low'; description = 'Fast responses' }, [ordered]@{ id = 'medium'; description = 'Balanced' }, [ordered]@{ id = 'high'; description = 'Deeper' }, [ordered]@{ id = 'xhigh'; description = 'Extra high' }, [ordered]@{ id = 'max'; description = 'Maximum' }) },
          [ordered]@{ id = 'gpt-6.2-sol'; label = 'GPT-6.2-Sol'; description = 'Workhorse (fake)'; hidden = $false; defaultEffort = 'low'; fast = $null; efforts = @([ordered]@{ id = 'low'; description = 'Fast responses' }, [ordered]@{ id = 'medium'; description = 'Balanced' }, [ordered]@{ id = 'high'; description = 'Deeper' }) }
        )
        $providers = [ordered]@{
          claude = [ordered]@{ installed = $true; path = 'fake://claude'; loggedIn = $true; authMethod = 'claude.ai'; detail = 'Subscription (claude.ai - fake)'; models = @(); efforts = $ClaudeEfforts }
          codex  = [ordered]@{ installed = $true; path = 'fake://codex';  loggedIn = $true; authMethod = 'chatgpt';   detail = 'Signed in with ChatGPT (fake)'; models = @('gpt-6-luna', 'gpt-6.2-sol'); modelInfo = $fakeCodexInfo; defaults = [ordered]@{ model = 'gpt-6.2-sol'; effort = 'xhigh'; tier = 'default' } }
          gemini = [ordered]@{ installed = $true; path = 'fake://gemini'; loggedIn = $true; authMethod = 'google';    detail = 'Google OAuth (fake)'; models = @(); efforts = @() }
          agy    = [ordered]@{ installed = $true; path = 'fake://agy';    loggedIn = $true; authMethod = 'google';    detail = 'Google Antigravity (fake)'; models = @('gemini-helium-low', 'gemini-4-neon-low'); efforts = @() }
        }
      } else {
        # 1. Claude
        $claudePath = Find-Cli 'claude'
        $claudeInfo = [ordered]@{ installed = [bool]$claudePath; path = $claudePath; loggedIn = $false; authMethod = 'none'; detail = 'Not installed'; efforts = $ClaudeEfforts; defaultEffort = $null }
        try {
          $cs = Join-Path $env:USERPROFILE '.claude\settings.json'
          if (Test-Path -LiteralPath $cs) {
            $cj = [System.IO.File]::ReadAllText($cs, $utf8) | ConvertFrom-Json
            if ($cj.effortLevel) { $claudeInfo.defaultEffort = [string]$cj.effortLevel }
          }
        } catch {}
        if ($claudePath) {
          try {
            $r = Invoke-CliProcess -ExePath $claudePath -ArgList @('auth', 'status') -TimeoutMs 6000 -ScrubApiKeys
            $txt = ($r.Stdout + "`n" + $r.Stderr).Trim()
            $j = $null
            try { $j = $r.Stdout | ConvertFrom-Json } catch {}
            if ($j -and $null -ne $j.loggedIn) {
              $claudeInfo.loggedIn = [bool]$j.loggedIn
              $claudeInfo.authMethod = [string]($j.authMethod)
              $claudeInfo.detail = if ($j.loggedIn) { "Logged in ($($j.authMethod))" } else { 'Not logged in — click Log in' }
            } elseif ($r.ExitCode -eq 0 -and $txt -notmatch 'not logged in|none') {
              $claudeInfo.loggedIn = $true
              $claudeInfo.authMethod = 'claude.ai'
              $claudeInfo.detail = ($txt -split '\r?\n')[0]
            } else {
              $claudeInfo.detail = 'Not logged in — click Log in'
            }
          } catch {
            $claudeInfo.detail = "Status check error: $($_.Exception.Message)"
          }
        }

        # 2. Codex (ChatGPT) + discover models cached by Codex CLI (with their effort levels and speed tiers)
        $codexPath = Find-Cli 'codex'
        $codexModelInfo = @(Get-CodexModelInfo)
        $codexModels = @($codexModelInfo | ForEach-Object { $_.id })
        $codexInfo = [ordered]@{ installed = [bool]$codexPath; path = $codexPath; loggedIn = $false; authMethod = 'none'; detail = 'Not installed'; models = $codexModels; modelInfo = $codexModelInfo; defaults = (Get-CodexDefaults) }
        if ($codexPath) {
          try {
            $r = Invoke-CliProcess -ExePath $codexPath -ArgList @('login', 'status') -TimeoutMs 6000 -ScrubApiKeys
            $txt = ($r.Stdout + "`n" + $r.Stderr).Trim()
            if ($txt -match 'Signed in|Logged in|ChatGPT' -and $txt -notmatch 'Not logged in|logged out') {
              $codexInfo.loggedIn = $true
              $codexInfo.authMethod = 'chatgpt'
              $codexInfo.detail = ($txt -split '\r?\n')[0]
            } else {
              $codexInfo.detail = if ($txt) { ($txt -split '\r?\n')[0] } else { 'Not logged in — click Log in' }
            }
          } catch {
            $codexInfo.detail = "Status check error: $($_.Exception.Message)"
          }
        }

        # 3. Gemini CLI
        $geminiPath = Find-Cli 'gemini'
        $geminiInfo = [ordered]@{ installed = [bool]$geminiPath; path = $geminiPath; loggedIn = $false; authMethod = 'none'; detail = 'CLI not installed (browser Gemini app has no local CLI) — click Install & log in'; models = @(); efforts = @() }
        if ($geminiPath) {
          $oauthFile = Join-Path $env:USERPROFILE '.gemini\oauth_creds.json'
          $acctFile  = Join-Path $env:USERPROFILE '.gemini\google_accounts.json'
          if ((Test-Path -LiteralPath $oauthFile) -or (Test-Path -LiteralPath $acctFile)) {
            $geminiInfo.loggedIn = $true
            $geminiInfo.authMethod = 'google_oauth'
            $geminiInfo.detail = 'Logged in with Google (~/.gemini)'
          } else {
            $geminiInfo.detail = 'Not logged in — click Log in'
          }
        }

        # 4. Google Antigravity CLI (`agy`)
        $agyPath = Find-Cli 'agy'
        $agyModels = @()
        $agyAppInstalled = Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe')
        $agyMissingMsg = if ($agyAppInstalled) {
          'Desktop app found, standalone agy CLI not installed yet — click Install & log in (no Node needed)'
        } else {
          'CLI not installed — click Install & log in (no Node needed)'
        }
        $agyInfo = [ordered]@{ installed = [bool]$agyPath; path = $agyPath; loggedIn = $false; authMethod = 'none'; detail = $agyMissingMsg; models = @(); efforts = @() }
        if ($agyPath) {
          $agyDir1 = Join-Path $env:USERPROFILE '.gemini\antigravity-cli'
          $agyDir2 = Join-Path $env:USERPROFILE '.gemini\antigravity'
          if ((Test-Path -LiteralPath $agyDir1) -or (Test-Path -LiteralPath $agyDir2)) {
            $agyInfo.loggedIn = $true
            $agyInfo.authMethod = 'antigravity'
            $agyInfo.detail = 'Logged into Google Antigravity'
          } else {
            $agyInfo.detail = 'Click Log in to authenticate agy'
          }
          try {
            $rm = Invoke-CliProcess -ExePath $agyPath -ArgList @('models') -TimeoutMs 5000 -ScrubApiKeys
            if ($rm.ExitCode -eq 0 -and $rm.Stdout) {
              foreach ($line in ($rm.Stdout -split '\r?\n')) {
                if ($line -match '^\s*([a-z0-9][a-z0-9._-]{3,50})\b') {
                  $mid = $Matches[1]
                  if ($mid -notin @('model', 'models', 'name', 'available', 'default') -and $agyModels -notcontains $mid) {
                    $agyModels += $mid
                  }
                }
              }
            }
          } catch {}
          $agyInfo.models = $agyModels
        }

        $providers = [ordered]@{
          claude = $claudeInfo
          codex  = $codexInfo
          gemini = $geminiInfo
          agy    = $agyInfo
        }
      }
      $cached = $providers
      $Shared.StatusCache = $cached
      $Shared.StatusAt = $now
    }

    return [ordered]@{
      ok            = $true
      version       = $Shared.Version
      port          = $Shared.Port
      pid           = $PID
      fake          = $Shared.Fake
      launchedBy    = $Shared.LaunchedBy
      startedAt     = $Shared.StartedAt.ToString('o')
      idleExitMinutes = $Shared.IdleExitMinutes
      appRoot       = $Shared.AppRoot
      autostart     = (Get-AutostartState)
      sessionMode   = 'ephemeral-stateless (no session files saved, ~1.5k-3.5k tokens per batch, context never accumulates)'
      providers     = $cached
      recentBatches = @($Shared.RecentBatches.ToArray())
      stats         = [ordered]@{
        batches   = $Shared.Batches
        posts     = $Shared.Posts
        errors    = $Shared.Errors
        lastModel = $Shared.LastModel
        lastMs    = $Shared.LastMs
      }
    }
  }

  function Build-BatchPrompt($filters, $posts, $examples, $tempHint) {
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine("You are the judge for one person's personal social media feed filter.")
    [void]$sb.AppendLine("Below are yes/no filter questions and a batch of posts. For EVERY post and EVERY question, estimate the probability from 0.0 to 1.0 that the honest answer is YES.")
    [void]$sb.AppendLine("Judge only what each post and its author context show. Stay near 0.05 when clearly no, near 0.95 when clearly yes, and near 0.5 when unsure.")
    if ($null -ne $tempHint) {
      [void]$sb.AppendLine("Scoring strictness/temperature preference: $tempHint (0.0 = strict/conservative probabilities, 1.0 = broader/exploratory).")
    }
    [void]$sb.AppendLine("Do NOT use any tools. Reply with raw JSON ONLY (no markdown fences, no commentary) in this exact shape:")
    [void]$sb.AppendLine('{"scores":{"<post_id>":{"<question_id>":0.12}}}')
    [void]$sb.AppendLine("")
    [void]$sb.AppendLine("Questions:")
    foreach ($f in $filters) {
      [void]$sb.AppendLine("[$($f.id)] $($f.question)")
    }
    $exList = @($examples)
    if ($exList.Count -gt 0) {
      [void]$sb.AppendLine("")
      [void]$sb.AppendLine("Reader's own labelled examples (calibrate to these preferences):")
      foreach ($ex in $exList) {
        $tag = if ($ex.slop) { 'SLOP (filter)' } else { 'NOT SLOP (keep)' }
        $who = if ($ex.handle) { "@$($ex.handle): " } else { '' }
        [void]$sb.AppendLine("- ${tag}: ${who}`"$($ex.text)`"")
      }
    }
    [void]$sb.AppendLine("")
    [void]$sb.AppendLine("Posts to score:")
    foreach ($p in $posts) {
      [void]$sb.AppendLine("=== POST $($p.id) ===")
      [void]$sb.AppendLine([string]$p.text)
      [void]$sb.AppendLine("")
    }
    return $sb.ToString()
  }

  function Parse-LooseJson([string]$raw) {
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    $t = $raw.Trim()
    # Strip markdown code fences if present
    if ($t -match '```(?:json)?\s*([\s\S]*?)```') {
      $inner = $Matches[1].Trim()
      try { return ($inner | ConvertFrom-Json) } catch {}
    }
    try { return ($t | ConvertFrom-Json) } catch {}
    $first = $t.IndexOf('{')
    $last  = $t.LastIndexOf('}')
    if ($first -ge 0 -and $last -gt $first) {
      $sub = $t.Substring($first, $last - $first + 1)
      try { return ($sub | ConvertFrom-Json) } catch {}
    }
    return $null
  }

  function Clamp-Prob($v) {
    if ($v -is [bool]) { return $(if ($v) { 1.0 } else { 0.0 }) }
    $d = 0.0
    if (-not [double]::TryParse([string]$v, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$d)) {
      return $null
    }
    if ($d -gt 1.0 -and $d -le 100.0) { $d = $d / 100.0 }
    if ($d -lt 0.0) { $d = 0.0 }
    if ($d -gt 1.0) { $d = 1.0 }
    return [math]::Round($d, 4)
  }

  # Claude Code `--effort` level from the request, or $null for "use the CLI's own default".
  function Get-ClaudeEffort($Body) {
    $e = ([string]$Body.claudeEffort).Trim().ToLowerInvariant()
    if ($ClaudeEfforts -contains $e) { return $e }
    return $null
  }

  # Codex `model_reasoning_effort` from the request (default low: feed filtering needs speed, not depth).
  function Get-CodexEffort($Body) {
    $e = ([string]$Body.codexEffort).Trim().ToLowerInvariant()
    if ($e -match '^[a-z]{2,16}$') { return $e }
    return 'low'
  }

  # "You've hit your usage limit", "rate limit", 429, quota ... (not ordinary failures like bad JSON).
  function Test-LimitError([string]$msg) {
    return [regex]::IsMatch([string]$msg, 'usage limit|rate.?limit|limit (reached|hit|exceeded)|hit your .*limit|quota|too many requests|\b429\b|out of (credits|usage)|credit balance|resets? (at |in )?\d|try again (in|at|later)|exhausted', 'IgnoreCase')
  }

  # When the limit lifts, if the message says ("resets 7pm", "resets at 19:30", "try again in 2h 5m"); else in 15 minutes.
  function Get-LimitUntil([string]$msg) {
    $now = Get-Date
    $m = [regex]::Match($msg, 'in\s+(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?', 'IgnoreCase')
    if ($m.Success -and ($m.Groups[1].Value -or $m.Groups[2].Value)) {
      $t = $now.AddHours([int]('0' + $m.Groups[1].Value)).AddMinutes([int]('0' + $m.Groups[2].Value))
      return [long]([DateTimeOffset]$t).ToUnixTimeMilliseconds()
    }
    $m = [regex]::Match($msg, 'resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?', 'IgnoreCase')
    if ($m.Success) {
      $h = [int]$m.Groups[1].Value
      $mi = if ($m.Groups[2].Value) { [int]$m.Groups[2].Value } else { 0 }
      $ap = $m.Groups[3].Value.ToLowerInvariant()
      if ($ap -eq 'pm' -and $h -lt 12) { $h += 12 }
      if ($ap -eq 'am' -and $h -eq 12) { $h = 0 }
      if ($h -le 23 -and $mi -le 59) {
        $t = $now.Date.AddHours($h).AddMinutes($mi)
        if ($t -le $now) { $t = $t.AddDays(1) }
        return [long]([DateTimeOffset]$t).ToUnixTimeMilliseconds()
      }
    }
    return [long]([DateTimeOffset]$now.AddMinutes(15)).ToUnixTimeMilliseconds()
  }

  # The quickest, lightest settings for a subscription used as the backup (Claude's limit hit, say).
  function Get-FastBody($Body, [string]$Provider, $ProviderStatus) {
    $fb = $Body.PSObject.Copy()
    if ($Provider -eq 'codex') {
      $pick = [string]$Body.fastCodexModel
      $info = @($ProviderStatus.modelInfo | Where-Object { $_ -and -not $_.hidden })
      if (-not $pick) {
        $m = $info | Where-Object { [string]$_.description -match 'affordable|easier|simple|lightweight|\bmini\b|\bnano\b' } | Select-Object -First 1
        if (-not $m) { $m = $info | Where-Object { [string]$_.id -match 'mini|nano|luna|lite|flash' } | Select-Object -First 1 }
        if ($m) { $pick = [string]$m.id }
      }
      $low = 'low'
      $mi = $info | Where-Object { $_.id -eq $pick } | Select-Object -First 1
      if ($mi -and @($mi.efforts).Count) {
        $ids = @($mi.efforts | ForEach-Object { [string]$_.id })
        if ($ids -notcontains 'low') { $low = $ids[0] }
      }
      $fb | Add-Member -NotePropertyName codexModel -NotePropertyValue $pick -Force
      $fb | Add-Member -NotePropertyName codexEffort -NotePropertyValue $low -Force
      $fb | Add-Member -NotePropertyName codexFast -NotePropertyValue $false -Force
    } elseif ($Provider -eq 'claude') {
      $fb | Add-Member -NotePropertyName claudeModel -NotePropertyValue 'haiku' -Force
      $fb | Add-Member -NotePropertyName claudeEffort -NotePropertyValue 'low' -Force
    } elseif ($Provider -eq 'gemini') {
      $fb | Add-Member -NotePropertyName geminiModel -NotePropertyValue 'flash' -Force
    }
    return $fb
  }

  function Invoke-ProviderBatch {
    param(
      [string]$Provider,
      [hashtable]$ProviderStatus,
      [string]$Prompt,
      $Body,
      $Filters,
      $Posts
    )
    if ($Shared.Fake) {
      if ($Provider -eq 'claude' -and (@($Posts | Where-Object { [string]$_.text -match 'LIMITCLAUDE' }).Count)) { throw "You've hit your usage limit. Resets 7pm (fake)" }
      $outScores = [ordered]@{}
      foreach ($p in $Posts) {
        $txt = [string]$p.text
        if ($txt -match 'SLOWJUDGE') { Start-Sleep -Milliseconds 1500 }
        $isSlop = [regex]::IsMatch($txt, 'viral|SLOP|freakout|#fyp|\uD83D\uDE2D', 'IgnoreCase')
        $ps = [ordered]@{}
        foreach ($f in $Filters) { $ps[[string]$f.id] = $(if ($isSlop) { 0.92 } else { 0.05 }) }
        $outScores[[string]$p.id] = $ps
      }
      $fakeCe = Get-ClaudeEffort $Body
      $fakeXe = Get-CodexEffort $Body
      $mName = switch ($Provider) {
        'claude' { "claude:$(if ($Body.claudeModel) { $Body.claudeModel } else { 'haiku' })$(if ($fakeCe) { "/$fakeCe" })" }
        'codex'  { "codex:$(if ($Body.codexModel) { $Body.codexModel } else { 'chatgpt-fast' })/$fakeXe$(if ($Body.codexFast -eq $true) { '+fast' })" }
        'gemini' { "gemini:$(if ($Body.geminiModel) { $Body.geminiModel } else { 'flash' })" }
        'agy'    { "agy:$(if ($Body.agyModel) { $Body.agyModel } else { 'gemini-helium-low' })" }
        default  { "fake:$Provider" }
      }
      return @{ ScoresByPost = $outScores; Model = $mName; Raw = '{"fake":true}' }
    }

    $exe = $ProviderStatus.path
    if (-not $exe) { throw "$Provider CLI is not installed." }
    $timeoutMs = if ($Body.timeoutMs -and [int]$Body.timeoutMs -ge 3000) { [int]$Body.timeoutMs } elseif ($Provider -eq 'claude') { 45000 } else { 60000 }

    $rawOut = ''
    $modelTag = $Provider
    $realUsage = $null
    $codexImgFiles = @()
    # Judges that can't take pictures are told so instead of seeing references to missing ones.
    if ($Provider -ne 'claude' -and $Provider -ne 'codex') {
      $Prompt = [regex]::Replace($Prompt, '(?m)^Pictures attached: .*$', 'Pictures attached: (not available to you; judge from the text)')
    }

    if ($Provider -eq 'claude') {
      $m = if ([string]::IsNullOrWhiteSpace($Body.claudeModel)) { 'haiku' } else { ([string]$Body.claudeModel).Trim() }
      $ce = Get-ClaudeEffort $Body
      $modelTag = if ($ce) { "claude:$m/$ce" } else { "claude:$m" }
      # One message in, one result out (stream-json both ways): it can carry pictures, and the result
      # says which model really answered and how many tokens it used. Still a fresh, unsaved session.
      $content = New-Object System.Collections.Generic.List[object]
      [void]$content.Add([ordered]@{ type = 'text'; text = $Prompt })
      foreach ($im in @($Body.images)) {
        if (-not $im -or [string]::IsNullOrWhiteSpace([string]$im.data)) { continue }
        [void]$content.Add([ordered]@{ type = 'text'; text = "[$([string]$im.key)] ($([string]$im.kind)) belongs to POST $([string]$im.post):" })
        $mt = if ([string]$im.mime -match '^image/(jpeg|png|webp|gif)$') { [string]$im.mime } else { 'image/jpeg' }
        [void]$content.Add([ordered]@{ type = 'image'; source = [ordered]@{ type = 'base64'; media_type = $mt; data = [string]$im.data } })
      }
      $msgLine = ([ordered]@{ type = 'user'; message = [ordered]@{ role = 'user'; content = $content } } | ConvertTo-Json -Depth 8 -Compress) + "`n"
      $cliArgs = @('-p', '--no-session-persistence', '--tools', '', '--model', $m, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose')
      if ($ce) { $cliArgs += @('--effort', $ce) }
      # Just the judging: a one-line instruction instead of Claude Code's long one (about 2,900 tokens less per call), and
      # none of your settings, hooks or tool servers, which would only make it start slower.
      $lean = @('--system-prompt', "You judge social media posts for one person's feed filter. You answer only with the JSON the message asks for.", '--setting-sources', '', '--strict-mcp-config')
      $run = { param($extra) Invoke-CliProcess -ExePath $exe -ArgList ($cliArgs + $extra) -StdinText $msgLine -TimeoutMs $timeoutMs -ScrubApiKeys -DoneWhen '"type":"result"' }
      if ($Shared.ClaudePlain) { $res = & $run @() }
      else {
        $res = & $run $lean
        if ($res.ExitCode -ne 0 -and [string]$res.Stderr -match 'unknown option') { # an older Claude Code
          $Shared.ClaudePlain = $true
          $res = & $run @()
        }
      }
      $resultObj = $null
      foreach ($ln in ([string]$res.Stdout -split "`r?`n")) {
        # The result line's "type" isn't necessarily its first key.
        if ($ln -match '"type":"result"') {
          try { $o = $ln | ConvertFrom-Json; if ($o.type -eq 'result') { $resultObj = $o } } catch {}
        }
      }
      if (-not $resultObj) {
        throw "claude exited $($res.ExitCode): $(([string]$res.Stderr + ' ' + [string]$res.Stdout).Trim().Substring(0, [math]::Min(300, ([string]$res.Stderr + ' ' + [string]$res.Stdout).Trim().Length)))"
      }
      if ($resultObj.is_error) { throw "claude: $([string]$resultObj.result)" }
      $rawOut = [string]$resultObj.result
      $u = $resultObj.usage
      if ($u) {
        $realUsage = @{
          input  = [int]$u.input_tokens + [int]$u.cache_creation_input_tokens + [int]$u.cache_read_input_tokens
          output = [int]$u.output_tokens
        }
      }
      $real = @($resultObj.modelUsage.PSObject.Properties | ForEach-Object { $_.Name }) | Select-Object -First 1
      if ($real) {
        $modelTag = "claude:$real$(if ($ce) { "/$ce" })"
        if ($real -notmatch [regex]::Escape(($m -replace '^claude-', '').Split('-')[0])) { $modelTag += " (asked for $m)" }
      }
    } elseif ($Provider -eq 'codex') {
      $m = if ([string]::IsNullOrWhiteSpace($Body.codexModel)) { '' } else { ([string]$Body.codexModel).Trim() }
      $eff = Get-CodexEffort $Body
      $fast = ($Body.codexFast -eq $true)
      $modelTag = $(if ($m) { "codex:$m/$eff" } else { "codex:default/$eff" }) + $(if ($fast) { '+fast' } else { '' })
      $tmpOut = Join-Path $Shared.ScratchDir ("codex-out-" + [guid]::NewGuid().ToString('N') + ".txt")
      try {
        # Pictures go in as files (-i), listed before the other flags so the list ends cleanly.
        $imgArgs = @()
        $imgMap = @()
        $n = 0
        foreach ($im in @($Body.images)) {
          if (-not $im -or [string]::IsNullOrWhiteSpace([string]$im.data)) { continue }
          $n++
          $ext = switch -regex ([string]$im.mime) { 'webp' { '.webp' } 'png' { '.png' } 'gif' { '.gif' } default { '.jpg' } }
          $f = Join-Path $Shared.ScratchDir ("img-" + [guid]::NewGuid().ToString('N') + $ext)
          [System.IO.File]::WriteAllBytes($f, [Convert]::FromBase64String([string]$im.data))
          $codexImgFiles += @($f)
          $imgArgs += @('-i', $f)
          $imgMap += "picture $n = [$([string]$im.key)] ($([string]$im.kind)) of POST $([string]$im.post)"
        }
        $codexPrompt = if ($imgMap.Count) { "Pictures are attached to this message in this order: " + ($imgMap -join '; ') + ".`n`n" + $Prompt } else { $Prompt }
        $args = @('exec') + $imgArgs + @('--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '-c', "model_reasoning_effort=`"$eff`"", '-o', $tmpOut)
        if ($fast) { $args += @('-c', 'service_tier="fast"') }
        if ($m) { $args += @('--model', $m) }
        $args += '-'
        $res = Invoke-CliProcess -ExePath $exe -ArgList $args -StdinText $codexPrompt -TimeoutMs $timeoutMs -ScrubApiKeys
        if (Test-Path -LiteralPath $tmpOut) {
          $rawOut = [System.IO.File]::ReadAllText($tmpOut, $utf8)
        } else {
          $rawOut = $res.Stdout
        }
        if ($res.ExitCode -ne 0 -and [string]::IsNullOrWhiteSpace($rawOut)) {
          throw "codex exited $($res.ExitCode): $($res.Stderr.Trim())"
        }
      } finally {
        if (Test-Path -LiteralPath $tmpOut) { Remove-Item -LiteralPath $tmpOut -Force -ErrorAction SilentlyContinue }
        foreach ($f in $codexImgFiles) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
      }
    } elseif ($Provider -eq 'gemini') {
      $m = if ([string]::IsNullOrWhiteSpace($Body.geminiModel)) { 'flash' } else { ([string]$Body.geminiModel).Trim() }
      $modelTag = "gemini:$m"
      $args = @('-p', 'Score every post from stdin and output ONLY the requested JSON object.', '--model', $m, '--output-format', 'text')
      $res = Invoke-CliProcess -ExePath $exe -ArgList $args -StdinText $Prompt -TimeoutMs $timeoutMs -ScrubApiKeys
      if ($res.ExitCode -ne 0 -and [string]::IsNullOrWhiteSpace($res.Stdout)) {
        throw "gemini exited $($res.ExitCode): $($res.Stderr.Trim())"
      }
      $rawOut = $res.Stdout
    } elseif ($Provider -eq 'agy') {
      $m = if ([string]::IsNullOrWhiteSpace($Body.agyModel)) { 'gemini-helium-low' } else { ([string]$Body.agyModel).Trim() }
      $modelTag = "agy:$m"
      # The batch goes in on stdin, without -p: with -p agy never reads it. Plan mode + sandbox: it can't change anything here.
      $args = @('--model', $m, '--mode', 'plan', '--sandbox', '--disable-slash-commands', '--output-format', 'json')
      $res = Invoke-CliProcess -ExePath $exe -ArgList $args -StdinText $Prompt -TimeoutMs $timeoutMs -ScrubApiKeys
      $reply = $null
      foreach ($ln in ([string]$res.Stdout -split "`r?`n")) {
        if ($ln -match '"conversation_id"') { try { $reply = $ln | ConvertFrom-Json } catch {} }
      }
      if (-not $reply) { $reply = Parse-LooseJson ([string]$res.Stdout) }
      # agy keeps every run as a saved conversation (about 0.6 MB) and can't be told not to: remove this one, and only this one.
      $convId = [string]$reply.conversation_id
      if ($convId -match '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') {
        try { [void](Start-Process -FilePath $exe -ArgumentList @('conversations', 'clean', '--yes', $convId) -WindowStyle Hidden) } catch {}
      }
      $rawOut = [string]$reply.response
      if ([string]::IsNullOrWhiteSpace($rawOut)) {
        $why = (@([string]$reply.error, [string]$res.Stderr) | Where-Object { $_ }) -join ' '
        throw "agy gave no answer (exit $($res.ExitCode)$(if ($reply.status) { ", $($reply.status)" })): $($why.Trim().Substring(0, [math]::Min(300, $why.Trim().Length)))"
      }
      if ($reply.usage) { $realUsage = @{ input = [int]$reply.usage.input_tokens; output = [int]$reply.usage.output_tokens } }
    } else {
      throw "Unknown provider: $Provider"
    }

    $parsed = Parse-LooseJson $rawOut
    # Handle CLI wrapper JSON such as {"result":"{...}"} if returned
    if ($parsed -and $parsed.result -is [string]) {
      $inner = Parse-LooseJson $parsed.result
      if ($inner) { $parsed = $inner }
    }
    if (-not $parsed) {
      throw "$modelTag did not return valid JSON: $([string]$rawOut.Substring(0, [math]::Min(220, $rawOut.Length)))"
    }

    $root = if ($parsed.scores) { $parsed.scores } elseif ($parsed.posts) { $parsed.posts } else { $parsed }
    $scoresByPost = [ordered]@{}

    # Single-post fallback if model returned {"f_slop": 0.8} directly when Posts.Count == 1
    if ($Posts.Count -eq 1) {
      $onlyId = [string]$Posts[0].id
      $direct = [ordered]@{}
      foreach ($f in $Filters) {
        $fid = [string]$f.id
        $prop = $root.PSObject.Properties[$fid]
        if ($prop) {
          $cv = Clamp-Prob $prop.Value
          if ($null -ne $cv) { $direct[$fid] = $cv }
        }
      }
      if ($direct.Count -gt 0) {
        $scoresByPost[$onlyId] = $direct
      }
    }

    if ($scoresByPost.Count -eq 0) {
      foreach ($p in $Posts) {
        $pidStr = [string]$p.id
        $pProp = $root.PSObject.Properties[$pidStr]
        if (-not $pProp) { continue }
        $entry = $pProp.Value
        if ($entry -and $entry.scores) { $entry = $entry.scores }
        if (-not $entry) { continue }
        $ps = [ordered]@{}
        foreach ($f in $Filters) {
          $fid = [string]$f.id
          $fProp = $entry.PSObject.Properties[$fid]
          if ($fProp) {
            $cv = Clamp-Prob $fProp.Value
            if ($null -ne $cv) { $ps[$fid] = $cv }
          }
        }
        if ($ps.Count -gt 0) { $scoresByPost[$pidStr] = $ps }
      }
    }

    if ($scoresByPost.Count -eq 0) {
      throw "$modelTag returned JSON with no matching post scores"
    }

    return @{
      ScoresByPost = $scoresByPost
      Model        = $modelTag
      Raw          = $rawOut
      Usage        = $realUsage
    }
  }

  $req = $ctx.Request
  $origin = [string]$req.Headers['Origin']
  $method = $req.HttpMethod
  $path = $req.Url.AbsolutePath

  try {
    if (-not (Test-AllowedOrigin $origin)) {
      Send-Json $ctx 403 @{ error = 'Origin not allowed' } ''
      return
    }
    if ($method -eq 'OPTIONS') {
      Send-Response $ctx 204 'text/plain' ([byte[]]@()) $origin
      return
    }

    $bodyText = ''
    if ($req.HasEntityBody) {
      $reader = New-Object System.IO.StreamReader($req.InputStream, $utf8)
      $bodyText = $reader.ReadToEnd()
      $reader.Close()
    }

    $Shared.LastActivity = [datetime]::UtcNow

    # Cheap liveness check (no CLI calls): used by the extension and the native host before/after auto-start.
    if ($path -eq '/ping' -and $method -eq 'GET') {
      Send-Json $ctx 200 ([ordered]@{ ok = $true; version = $Shared.Version; pid = $PID; port = $Shared.Port; launchedBy = $Shared.LaunchedBy; idleExitMinutes = $Shared.IdleExitMinutes; fake = $Shared.Fake }) $origin
      return
    }

    # The first time an extension talks to us, let it start the bridge by itself from then on.
    $extId = Get-OriginExtensionId $origin
    if ($extId -and $Shared.AutoRegister -and -not $Shared.Fake -and -not $Shared.RegisteredIds.ContainsKey($extId)) {
      $Shared.RegisteredIds[$extId] = $true
      try {
        $cur = Get-AutostartState
        if (-not ($cur.registered -and (@($cur.allowedIds) -contains $extId))) {
          [void](Register-Autostart @($extId))
          [Console]::WriteLine(("[{0}] Auto-start enabled for extension {1}: the browser can now start this bridge by itself." -f (Get-Date).ToString('HH:mm:ss'), $extId))
        }
      } catch {
        [Console]::WriteLine("Could not register browser auto-start: $($_.Exception.Message)")
      }
    }

    if ($path -eq '/status' -and $method -eq 'GET') {
      $force = $req.Url.Query -match 'refresh=1'
      $stOut = Get-BridgeStatus $force
      $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $lims = [ordered]@{}
      foreach ($k in @($Shared.Limited.Keys)) {
        $v = $Shared.Limited[$k]
        if ($v -and [long]$v.until -gt $nowMs) { $lims[$k] = [ordered]@{ since = $v.since; until = $v.until; msg = $v.msg } }
      }
      $copy = [ordered]@{}
      foreach ($k in @($stOut.Keys)) { $copy[$k] = $stOut[$k] }
      $copy['limits'] = $lims
      $stOut = $copy
      Send-Json $ctx 200 $stOut $origin
      return
    }

    if ($path -eq '/autostart/install' -and $method -eq 'POST') {
      $ids = New-Object System.Collections.Generic.List[string]
      if ($extId) { [void]$ids.Add($extId) }
      if ($bodyText) {
        try { foreach ($i in @(($bodyText | ConvertFrom-Json).ids)) { if ([string]$i -match '^[a-p]{32}$') { [void]$ids.Add([string]$i) } } } catch {}
      }
      if (-not $ids.Count) {
        Send-Json $ctx 400 @{ ok = $false; error = 'No extension id: call this from the extension, or pass {"ids":["<32-letter id>"]}.' } $origin
        return
      }
      if ($Shared.Fake) {
        Send-Json $ctx 200 @{ ok = $true; fake = $true; registered = $true; allowedIds = @($ids) } $origin
        return
      }
      try {
        $r = Register-Autostart $ids.ToArray()
        Send-Json $ctx 200 ([ordered]@{ ok = $true; registered = $r.registered; allowedIds = @($r.allowedIds); manifestPath = $r.manifestPath; browsers = @($r.browsers) }) $origin
      } catch {
        Send-Json $ctx 500 @{ ok = $false; error = "Could not register auto-start: $($_.Exception.Message)" } $origin
      }
      return
    }

    if ($path -eq '/autostart/uninstall' -and $method -eq 'POST') {
      if ($Shared.Fake) { Send-Json $ctx 200 @{ ok = $true; fake = $true; registered = $false } $origin; return }
      try {
        . $Shared.SetupScript -HostName $Shared.NativeHostName -AppRoot $Shared.AppRoot
        $r = Uninstall-NativeHost
        $Shared.RegisteredIds.Clear()
        # Don't silently re-register on the next request: the user asked for it to be off.
        $Shared.AutoRegister = $false
        Send-Json $ctx 200 ([ordered]@{ ok = $true; registered = $false; removed = @($r.removed) }) $origin
      } catch {
        Send-Json $ctx 500 @{ ok = $false; error = "Could not remove auto-start: $($_.Exception.Message)" } $origin
      }
      return
    }

    if ($path -eq '/shutdown' -and $method -eq 'POST') {
      $Shared.StopRequested = $true
      Send-Json $ctx 200 @{ ok = $true; message = 'Bridge shutting down' } $origin
      return
    }

    if ($path -eq '/login' -and $method -eq 'POST') {
      $b = $bodyText | ConvertFrom-Json
      $prov = ([string]$b.provider).ToLowerInvariant()
      if ($prov -notin @('claude', 'codex', 'gemini', 'agy')) {
        Send-Json $ctx 400 @{ ok = $false; error = "Unknown provider '$prov'" } $origin
        return
      }
      if ($Shared.Fake) {
        $Shared.StatusCache = $null
        Send-Json $ctx 200 @{ ok = $true; launched = $true; message = "Fake login succeeded for $prov" } $origin
        return
      }
      $exe = Find-Cli $prov
      $loginPs1 = Join-Path $Shared.ScratchDir ("setup-$prov.ps1")
      if (-not $exe) {
        $psLines = switch ($prov) {
          'agy' {
            @(
              '$Host.UI.RawUI.WindowTitle = "Feed Firewall - Install & Login Google Antigravity CLI (agy)"',
              'Write-Host "Installing Google Antigravity standalone CLI (agy)..." -ForegroundColor Cyan',
              'irm https://antigravity.google/cli/install.ps1 | iex',
              '$agyBin = Join-Path $env:LOCALAPPDATA "agy\bin"',
              'if (Test-Path $agyBin) { $env:PATH = "$agyBin;$env:PATH" }',
              '$agyExe = Join-Path $agyBin "agy.exe"',
              'if (-not (Test-Path $agyExe)) { $c = Get-Command agy -ErrorAction SilentlyContinue; if ($c) { $agyExe = $c.Source } }',
              'if ($agyExe -and (Test-Path $agyExe)) {',
              '  Write-Host "`nLaunching agy — choose Continue with Google, sign in, then type /quit." -ForegroundColor Green',
              '  & $agyExe',
              '} else {',
              '  Write-Host "`nInstalled, or check https://antigravity.google/docs/cli/reference for Windows setup." -ForegroundColor Yellow',
              '}',
              'Write-Host "`nDone! Return to Feed Firewall settings and click Refresh status." -ForegroundColor Cyan',
              'Read-Host "Press Enter to close"'
            )
          }
          'claude' {
            @(
              '$Host.UI.RawUI.WindowTitle = "Feed Firewall - Install & Login Claude Code CLI"',
              'Write-Host "Installing Claude Code CLI..." -ForegroundColor Cyan',
              'irm https://claude.ai/install.ps1 | iex',
              '$env:PATH = "$(Join-Path $env:USERPROFILE ''.local\bin'');$env:PATH"',
              'Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue',
              '& claude auth login',
              'Write-Host "`nDone! Return to Feed Firewall settings and click Refresh status." -ForegroundColor Cyan',
              'Read-Host "Press Enter to close"'
            )
          }
          'gemini' {
            @(
              '$Host.UI.RawUI.WindowTitle = "Feed Firewall - Install & Login Gemini CLI"',
              '$env:PATH = "C:\Program Files\nodejs;$(Join-Path $env:APPDATA ''npm'');$env:PATH"',
              'if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {',
              '  Write-Host "Node.js/npm is needed for @google/gemini-cli. Installing Node.js LTS via winget..." -ForegroundColor Yellow',
              '  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements',
              '  $env:PATH = "C:\Program Files\nodejs;$(Join-Path $env:APPDATA ''npm'');$env:PATH"',
              '}',
              'if (Get-Command npm -ErrorAction SilentlyContinue) {',
              '  Write-Host "Installing @google/gemini-cli..." -ForegroundColor Cyan',
              '  npm install -g @google/gemini-cli',
              '  Remove-Item Env:GEMINI_API_KEY -ErrorAction SilentlyContinue',
              '  Write-Host "`nLaunching Gemini CLI — pick Login with Google, finish sign-in, then type /quit." -ForegroundColor Green',
              '  & gemini',
              '} else {',
              '  Write-Host "npm still not on PATH yet — close this window, reopen it, and click Install & log in again." -ForegroundColor Yellow',
              '  Write-Host "Tip: Google Antigravity CLI (agy) gives you Gemini 4 Hydrogen/Neon/Carbon with NO Node.js required!" -ForegroundColor Cyan',
              '}',
              'Write-Host "`nDone! Return to Feed Firewall settings and click Refresh status." -ForegroundColor Cyan',
              'Read-Host "Press Enter to close"'
            )
          }
          'codex' {
            @(
              '$Host.UI.RawUI.WindowTitle = "Feed Firewall - Install & Login OpenAI Codex CLI"',
              '$env:PATH = "C:\Program Files\nodejs;$(Join-Path $env:APPDATA ''npm'');$env:PATH"',
              'if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {',
              '  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements',
              '  $env:PATH = "C:\Program Files\nodejs;$(Join-Path $env:APPDATA ''npm'');$env:PATH"',
              '}',
              'npm install -g @openai/codex',
              'Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue',
              '& codex login',
              'Write-Host "`nDone! Return to Feed Firewall settings and click Refresh status." -ForegroundColor Cyan',
              'Read-Host "Press Enter to close"'
            )
          }
        }
        [System.IO.File]::WriteAllLines($loginPs1, $psLines, $utf8)
        [void](Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$loginPs1`"")
        $Shared.StatusCache = $null
        Send-Json $ctx 200 @{ ok = $true; launched = $true; installing = $true; message = "Opened installer & login window for $prov. Finish setup there, then click Refresh status." } $origin
        return
      }
      $loginBat = Join-Path $Shared.ScratchDir ("login-$prov.cmd")
      $batLines = switch ($prov) {
        'claude' {
          @(
            '@echo off',
            'title Feed Firewall - Claude Subscription Login',
            'echo Signing into Claude subscription (ANTHROPIC_API_KEY ignored)...',
            'set ANTHROPIC_API_KEY=',
            "call `"$exe`" auth login",
            'echo.',
            'echo Done! Return to Feed Firewall settings and click Refresh status.',
            'pause'
          )
        }
        'codex' {
          @(
            '@echo off',
            'title Feed Firewall - ChatGPT Subscription Login',
            'echo Signing into ChatGPT subscription (OPENAI_API_KEY ignored)...',
            'set OPENAI_API_KEY=',
            "call `"$exe`" login",
            'echo.',
            'echo Done! Return to Feed Firewall settings and click Refresh status.',
            'pause'
          )
        }
        'gemini' {
          @(
            '@echo off',
            'title Feed Firewall - Gemini Google Login',
            'echo In Gemini CLI, choose "Login with Google", finish browser sign-in, then type /quit',
            'set GEMINI_API_KEY=',
            "call `"$exe`"",
            'pause'
          )
        }
        'agy' {
          @(
            '@echo off',
            'title Feed Firewall - Google Antigravity CLI Login',
            'echo In Antigravity CLI, choose "Continue with Google", finish sign-in, then type /quit',
            "call `"$exe`"",
            'pause'
          )
        }
      }
      [System.IO.File]::WriteAllLines($loginBat, $batLines, $utf8)
      [void](Start-Process -FilePath $env:ComSpec -ArgumentList "/c `"`"$loginBat`"`"")
      $Shared.StatusCache = $null
      Send-Json $ctx 200 @{ ok = $true; launched = $true; message = "Opened $prov login window. Complete browser sign-in there, then click Refresh status." } $origin
      return
    }

    if ($path -eq '/v1/judge-batch' -and $method -eq 'POST') {
      $b = $bodyText | ConvertFrom-Json
      $filters = @($b.filters)
      $posts   = @($b.posts)
      if (-not $filters.Count -or -not $posts.Count) {
        Send-Json $ctx 400 @{ error = 'filters and posts arrays are required' } $origin
        return
      }

      $requested = if ([string]::IsNullOrWhiteSpace($b.provider)) { 'auto' } else { ([string]$b.provider).ToLowerInvariant() }
      if ($b.failover -eq $false -and $requested -in @('claude', 'codex', 'gemini', 'agy')) {
        # One subscription, no switching: just run it. Asking every program for its login first took about 4 s per batch.
        $known = if ($Shared.StatusCache) { [string]$Shared.StatusCache[$requested].path } else { '' }
        $exePath = if ($known) { $known } else { [string](Find-Cli $requested) }
        $provs = @{ $requested = @{ installed = [bool]$exePath; loggedIn = $true; path = $exePath } }
      } else {
        $provs = (Get-BridgeStatus $false 600).providers
      }

      $candidates = New-Object System.Collections.Generic.List[string]
      if ($requested -eq 'auto') {
        foreach ($pName in @('claude', 'codex', 'agy', 'gemini')) {
          if ($provs[$pName].installed -and $provs[$pName].loggedIn) { [void]$candidates.Add($pName) }
        }
        if (-not $candidates.Count) {
          foreach ($pName in @('claude', 'codex', 'agy', 'gemini')) {
            if ($provs[$pName].installed) { [void]$candidates.Add($pName) }
          }
        }
        # Switching off: Auto just means "the first logged-in one", with no backup.
        if ($b.failover -eq $false -and $candidates.Count -gt 1) { $candidates.RemoveRange(1, $candidates.Count - 1) }
      } else {
        if (-not $provs.Contains($requested)) {
          Send-Json $ctx 400 @{ error = "Unknown provider '$requested'" } $origin
          return
        }
        [void]$candidates.Add($requested)
        if ($b.failover -ne $false) {
          foreach ($pName in @('claude', 'codex', 'agy', 'gemini')) {
            if ($pName -ne $requested -and $provs[$pName].installed -and $provs[$pName].loggedIn) {
              [void]$candidates.Add($pName)
            }
          }
        }
      }

      # Subscriptions you set to "Never use" (a provider you picked yourself is still used).
      $never = @(@($b.exclude) | Where-Object { $_ } | ForEach-Object { ([string]$_).ToLowerInvariant() })
      if ($never.Count) {
        $keep = @($candidates | Where-Object { ($never -notcontains $_) -or ($_ -eq $requested) })
        $candidates.Clear()
        foreach ($k in $keep) { [void]$candidates.Add($k) }
        if (-not $candidates.Count) {
          Send-Json $ctx 401 @{ error = 'Every logged-in subscription is set to "Never use". Open Feed Firewall -> Judge tab.' } $origin
          return
        }
      }

      if (-not $candidates.Count) {
        Send-Json $ctx 401 @{ error = 'No subscription CLI (claude, codex, or gemini) is installed and logged in. Open Feed Firewall -> Judge tab to log in.' } $origin
        return
      }

      $tempHint = if ($null -ne $b.temperature) { [string]$b.temperature } else { $null }
      $prompt = Build-BatchPrompt $filters $posts $b.examples $tempHint
      $t0 = [System.Diagnostics.Stopwatch]::StartNew()
      $lastErr = $null
      $win = $null
      $usedProv = $null

      # A subscription that hit its limit is skipped until it resets (unless nothing else is left).
      $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $first = $candidates[0]
      $skipped = @()
      $usable = @($candidates | Where-Object { -not ($Shared.Limited.ContainsKey($_) -and [long]$Shared.Limited[$_].until -gt $nowMs) })
      if ($usable.Count) { $skipped = @($candidates | Where-Object { $usable -notcontains $_ }) } else { $usable = @($candidates) }
      $limitHit = $null
      # 'ask' (you choose in the notice on X) and 'off' (pause): never switch because of a limit.
      $lm = [string]$b.limitMode
      $holdOnLimit = ($lm -eq 'ask' -or $lm -eq 'off')
      if ($holdOnLimit -and $Shared.Limited.ContainsKey($first) -and [long]$Shared.Limited[$first].until -gt $nowMs) {
        $lf = $Shared.Limited[$first]
        Send-Json $ctx 429 ([ordered]@{ error = "$first hit its usage limit: $($lf.msg)"; ask = ($lm -eq 'ask'); limited = [ordered]@{ provider = $first; until = $lf.until; msg = $lf.msg } }) $origin
        return
      }
      if ($holdOnLimit) { $usable = @($usable | Where-Object { $_ -eq $first }) + @($usable | Where-Object { $_ -ne $first }) }
      foreach ($cand in $usable) {
        $useBody = $b
        if ($cand -ne $first -and [string]$b.failoverStyle -ne 'mine') { $useBody = Get-FastBody $b $cand $provs[$cand] }
        try {
          $win = Invoke-ProviderBatch -Provider $cand -ProviderStatus $provs[$cand] -Prompt $Prompt -Body $useBody -Filters $filters -Posts $posts
          $usedProv = $cand
          if ($Shared.Limited.ContainsKey($cand)) { $Shared.Limited.Remove($cand) }
          break
        } catch {
          $lastErr = $_.Exception.Message
          if (Test-LimitError $lastErr) {
            $until = Get-LimitUntil $lastErr
            $Shared.Limited[$cand] = @{ since = $nowMs; until = $until; msg = ([string]$lastErr).Substring(0, [math]::Min(200, ([string]$lastErr).Length)) }
            if (-not $limitHit) { $limitHit = @{ provider = $cand; until = $until; msg = $Shared.Limited[$cand].msg } }
            if ($holdOnLimit -and $cand -eq $first) { break }
            [Console]::WriteLine(("[{0}] {1} hit its limit until {2}: {3}" -f (Get-Date).ToString('HH:mm:ss'), $cand, ([DateTimeOffset]::FromUnixTimeMilliseconds($until).LocalDateTime.ToString('HH:mm')), $Shared.Limited[$cand].msg))
          }
        }
      }
      $t0.Stop()
      $limitsOut = [ordered]@{}
      foreach ($k in @($Shared.Limited.Keys)) {
        $v = $Shared.Limited[$k]
        if ($v -and [long]$v.until -gt $nowMs) { $limitsOut[$k] = [ordered]@{ since = $v.since; until = $v.until; msg = $v.msg } }
      }

      if (-not $win) {
        $Shared.Errors = [int]$Shared.Errors + 1
        try {
          $rec = [ordered]@{ at = (Get-Date).ToString('HH:mm:ss'); model = $requested; posts = $posts.Count; slop = 0; ms = [int]$t0.ElapsedMilliseconds; ok = $false; error = [string]$lastErr }
          [void]$Shared.RecentBatches.Add($rec)
          while ($Shared.RecentBatches.Count -gt 30) { $Shared.RecentBatches.RemoveAt(0) }
          [Console]::WriteLine(("[{0}] ERROR judging {1} posts: {2}" -f $rec.at, $posts.Count, $lastErr))
        } catch {}
        if ($limitHit -or ($skipped.Count -and -not $usable.Count)) {
          $lh = if ($limitHit) { $limitHit } else { $limitsOut[$first] }
          Send-Json $ctx 429 ([ordered]@{ error = "$($lh.provider) hit its usage limit: $lastErr"; ask = ([string]$b.limitMode -eq 'ask'); limited = $lh; limits = $limitsOut }) $origin
          return
        }
        # Logged out: say so (the extension then asks for a login instead of trying again).
        $code = if ([string]$lastErr -match 'not logged in|not signed in|please (run|log ?in|sign ?in)|run /login|login required|unauthenticated|CLI is not installed') { 401 } else { 502 }
        Send-Json $ctx $code @{ error = "Subscription bridge failed: $lastErr" } $origin
        return
      }
      # Answered by a backup: say why, so the extension can show it.
      $fellBack = $null
      if ($usedProv -ne $first) {
        $why = if ($limitsOut.Contains($first)) { $limitsOut[$first] } else { $null }
        $fellBack = [ordered]@{ from = $first; to = $usedProv; limited = [bool]$why; until = $(if ($why) { $why.until } else { $null }); reason = $(if ($why) { $why.msg } else { ([string]$lastErr).Substring(0, [math]::Min(200, ([string]$lastErr).Length)) }) }
      }

      $ms = [int]$t0.ElapsedMilliseconds
      $inTok  = [int][math]::Ceiling($prompt.Length / 4.0)
      $outTok = [int][math]::Ceiling(([string]$win.Raw).Length / 4.0)

      $Shared.Batches   = [int]$Shared.Batches + 1
      $Shared.Posts     = [int]$Shared.Posts + $posts.Count
      $Shared.LastModel = $win.Model
      $Shared.LastMs    = $ms

      # Record in ring buffer (shown in Settings -> Overview) and print one line in the bridge window.
      try {
        $likely = 0
        foreach ($pp in $win.ScoresByPost.Values) {
          $mx = 0.0
          foreach ($v in $pp.Values) { if ([double]$v -gt $mx) { $mx = [double]$v } }
          if ($mx -ge 0.6) { $likely++ }
        }
        $ts = (Get-Date).ToString('HH:mm:ss')
        [void]$Shared.RecentBatches.Add([ordered]@{ at = $ts; model = $win.Model; posts = $posts.Count; slop = $likely; ms = $ms; ok = $true; batch = $Shared.Batches })
        while ($Shared.RecentBatches.Count -gt 30) { $Shared.RecentBatches.RemoveAt(0) }
        [Console]::WriteLine(("[{0}] {1} judged {2} posts in {3} ms - {4} look like slop (batch #{5})" -f $ts, $win.Model, $posts.Count, $ms, $likely, $Shared.Batches))
      } catch {}

      Send-Json $ctx 200 ([ordered]@{
        scoresByPost = $win.ScoresByPost
        provider     = $usedProv
        model        = $win.Model
        usage        = $(if ($win.Usage) { @{ input = $win.Usage.input; output = $win.Usage.output; real = $true } } else { @{ input = $inTok; output = $outTok } })
        ms           = $ms
        fellBack     = $fellBack
        limits       = $limitsOut
      }) $origin
      return
    }

    Send-Json $ctx 404 @{ error = "Not found: $method $path" } $origin
  } catch {
    $Shared.Errors = [int]$Shared.Errors + 1
    try { Send-Json $ctx 500 @{ error = $_.Exception.Message } $origin } catch {}
  }
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try {
  $listener.Prefixes.Add("http://127.0.0.1:$Port/")
  $listener.Start()
} catch {
  # Non-admin Windows Http.sys always allows http://localhost:<port>/ even when 127.0.0.1 lacks a URLACL.
  try { $listener.Close() } catch {}
  $listener = New-Object System.Net.HttpListener
  $listener.Prefixes.Add("http://localhost:$Port/")
  try {
    $listener.Start()
  } catch {
    # Most likely a bridge is already running (started by the extension, at login, or by hand): nothing to do.
    $already = $false
    try {
      $r = Invoke-RestMethod -Uri "http://localhost:$Port/ping" -TimeoutSec 3
      $already = [bool]$r.ok
    } catch {
      # An older bridge has no /ping but still answers HTTP.
      if ($_.Exception.Response) { $already = $true }
    }
    if ($already) {
      Write-Host "A Feed Firewall bridge is already running on port $Port. Nothing to do." -ForegroundColor Yellow
      exit 0
    }
    Write-Host "Could not listen on port ${Port}: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  }
}

$pool = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspacePool(1, 10)
$pool.Open()
$active = New-Object System.Collections.ArrayList

Write-Host "================================================================" -ForegroundColor Cyan
Write-Host " Feed Firewall - Subscription-Auth Bridge v$BridgeVersion running on port $Port" -ForegroundColor Cyan
Write-Host " URL:  http://127.0.0.1:$Port/status" -ForegroundColor Green
Write-Host " Mode: Ephemeral stateless batches (0 session clutter, 0 context growth)" -ForegroundColor Gray
if ($Fake) { Write-Host " [FAKE TEST MODE ENABLED]" -ForegroundColor Yellow }
if ($IdleExitMinutes -gt 0) { Write-Host " Stops by itself after $IdleExitMinutes min without requests (started by: $LaunchedBy)." -ForegroundColor Gray }
if (-not $NoAutoRegister -and -not $Fake) { Write-Host " Auto-start: the extension will be allowed to start this bridge by itself once it connects." -ForegroundColor Gray }
Write-Host " Keep this window open while browsing X. Press Ctrl+C to stop." -ForegroundColor Gray
Write-Host "================================================================" -ForegroundColor Cyan

function Test-IdleExit {
  if ($Shared.IdleExitMinutes -le 0) { return $false }
  if ($active.Count -gt 0) {
    foreach ($j in $active) { if (-not $j.Handle.IsCompleted) { return $false } }
  }
  return (([datetime]::UtcNow - $Shared.LastActivity).TotalMinutes -ge $Shared.IdleExitMinutes)
}

try {
  while ($listener.IsListening -and -not $Shared.StopRequested) {
    $async = $listener.BeginGetContext($null, $null)
    while (-not $async.AsyncWaitHandle.WaitOne(250)) {
      if ($Shared.StopRequested) { break }
      if (Test-IdleExit) {
        Write-Host "No requests for $($Shared.IdleExitMinutes) min: stopping (the extension starts the bridge again when it needs it)." -ForegroundColor Gray
        $Shared.StopRequested = $true
        break
      }
    }
    if ($Shared.StopRequested) { break }
    $ctx = $listener.EndGetContext($async)
    # Reap completed runspaces
    for ($i = $active.Count - 1; $i -ge 0; $i--) {
      $job = $active[$i]
      if ($job.Handle.IsCompleted) {
        try { [void]$job.PS.EndInvoke($job.Handle) } catch {}
        $job.PS.Dispose()
        $active.RemoveAt($i)
      }
    }
    $ps = [System.Management.Automation.PowerShell]::Create()
    $ps.RunspacePool = $pool
    [void]$ps.AddScript($WorkerScript).AddArgument($ctx).AddArgument($Shared)
    $handle = $ps.BeginInvoke()
    [void]$active.Add(@{ PS = $ps; Handle = $handle })
  }
} finally {
  $listener.Stop()
  $pool.Close()
  $pool.Dispose()
}
