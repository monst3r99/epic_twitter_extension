@echo off
title Feed Firewall - Subscription Bridge
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "bridge\server.ps1" %*
pause
