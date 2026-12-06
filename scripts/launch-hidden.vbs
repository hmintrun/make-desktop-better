Option Explicit

Dim fso, shell, scriptDir, rootDir, startScript, extraArgs, i, arg, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
startScript = fso.BuildPath(scriptDir, "start-studio.ps1")

extraArgs = ""
If WScript.Arguments.Count > 0 Then
    For i = 0 To WScript.Arguments.Count - 1
        arg = Replace(WScript.Arguments(i), """", """""")
        If InStr(arg, " ") > 0 Then
            extraArgs = extraArgs & " """ & arg & """"
        Else
            extraArgs = extraArgs & " " & arg
        End If
    Next
Else
    extraArgs = " -Background"
End If

shell.CurrentDirectory = rootDir
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & startScript & """" & extraArgs
shell.Run cmd, 0, False
