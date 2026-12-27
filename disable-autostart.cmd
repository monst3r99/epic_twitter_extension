@echo off
title Feed Firewall - Stop the extension from starting the bridge
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "bridge\native-host-setup.ps1" -Uninstall
pause
