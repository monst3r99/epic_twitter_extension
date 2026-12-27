@echo off
title Feed Firewall - One-time setup
cd /d "%~dp0"
echo ============================================================
echo  Feed Firewall - One-time setup
echo ============================================================
echo.
echo  Lets the Feed Firewall extension start its Subscription Bridge by itself
echo  (only while the extension is enabled and filtering is on), then starts it now.
echo  No admin rights needed: it registers a small helper for Chrome, Brave and
echo  Edge under your user account. To undo: disable-autostart.cmd
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "bridge\native-host-setup.ps1" -Install -StartBridge %*
if errorlevel 1 (
  echo.
  echo  Something went wrong: see the messages above.
  pause
  exit /b 1
)
echo.
echo  All set. Go back to Feed Firewall: it carries on by itself.
echo  This window closes in 10 seconds.
timeout /t 10 >nul
