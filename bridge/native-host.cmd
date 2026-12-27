@echo off
rem Feed Firewall native messaging host: the browser runs this when the extension wants the bridge started.
rem Registered by enable-autostart.cmd (or automatically by the bridge). Do not print anything here: stdout is the message channel.
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0native-host.ps1" %*
