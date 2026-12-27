@echo off
title Feed Firewall - Stop Bridge
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Uri 'http://localhost:4310/shutdown' -Method Post -TimeoutSec 3 | Out-Null; Write-Host 'Stopped Feed Firewall Bridge cleanly.' -ForegroundColor Green } catch { Write-Host 'Bridge was not running on port 4310.' -ForegroundColor Yellow }"
pause
