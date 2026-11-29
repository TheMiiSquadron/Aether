$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class Q007Holder {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 public static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
}
'@
$held=$null
try {
 @{ready=$true;pid=$PID}|ConvertTo-Json -Compress
 while($null -ne ($line=[Console]::ReadLine())) {
  try {
   $c=$line|ConvertFrom-Json
   if($c.action -eq 'exit'){break}
   if($c.action -eq 'release'){if($held){$held.Dispose();$held=$null};@{released=$true}|ConvertTo-Json -Compress;continue}
   $path=[IO.Path]::GetFullPath($c.path);$allowed=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../.fixtures'))+[IO.Path]::DirectorySeparatorChar
   if(-not $path.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase) -or $held){throw 'Invalid synthetic target'}
   if($c.action -eq 'hold-directory'){$held=[Q007Holder]::CreateFile($path,1,3,[IntPtr]::Zero,3,0x02000000,[IntPtr]::Zero);if($held.IsInvalid){throw 'Directory open failed'}}
   elseif($c.action -eq 'hold-file'){$held=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)}
   else{throw 'Invalid command'}
   @{held=$true;pid=$PID}|ConvertTo-Json -Compress
  }catch{@{failed=$true;type=$_.Exception.GetType().Name}|ConvertTo-Json -Compress}
 }
}finally{if($held){$held.Dispose()}}
