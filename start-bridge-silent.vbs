' Launches Feed Firewall Subscription Bridge completely silently (zero console window on taskbar).
' Extra arguments are passed to bridge\server.ps1, e.g.  -Port 4310 -IdleExitMinutes 30 -LaunchedBy extension
Dim fso, dir, ps1, sh, extra, i, a, re
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = dir & "\bridge\server.ps1"
Set re = New RegExp
re.Pattern = "^[-A-Za-z0-9]+$"
extra = ""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If re.Test(a) Then extra = extra & " " & a
Next
If InStr(1, extra, "-LaunchedBy", vbTextCompare) = 0 Then extra = extra & " -LaunchedBy login"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = dir
sh.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & ps1 & """" & extra, 0, False
