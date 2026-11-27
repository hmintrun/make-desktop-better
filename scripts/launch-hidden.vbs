Option Explicit

Dim fso, shell, scriptDir, rootDir, startScript, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
startScript = fso.BuildPath(scriptDir, "start-studio.ps1")

shell.CurrentDirectory = rootDir
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & startScript & """ -Background"
shell.Run cmd, 0, False
