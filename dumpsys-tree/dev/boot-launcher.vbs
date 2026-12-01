' dumpsys-tree 静默启动器：wscript 跑，不出黑框
' 用法：wscript boot-launcher.vbs [参数...]  参数原样转给 boot-launcher.js
Option Explicit
Dim fso, sh, here, node, cmd, i, a
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)

node = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node"

cmd = """" & node & """ """ & here & "\boot-launcher.js"""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  cmd = cmd & " """ & a & """"
Next

Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(here)
sh.Run cmd, 0, False
