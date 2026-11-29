$ErrorActionPreference = 'Stop'
# Nonprivileged, resource-targeted observation only. Never call RmShutdown,
# RmRestart, change permissions, or enumerate unrelated process details.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Q007Resources {
  [StructLayout(LayoutKind.Sequential)] public struct Unique { public int pid; public System.Runtime.InteropServices.ComTypes.FILETIME started; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct Info {
    public Unique process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string app;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
    public uint type, status, session;
    [MarshalAs(UnmanagedType.Bool)] public bool restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint count, string[] files, uint apps, IntPtr processes, uint services, IntPtr names);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In,Out] Info[] info, ref uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  public static object Inspect(string[] files) {
    uint session; int start=RmStartSession(out session,0,new StringBuilder(33));
    if(start!=0) return new { start=start };
    try {
      int register=RmRegisterResources(session,(uint)files.Length,files,0,IntPtr.Zero,0,IntPtr.Zero);
      if(register!=0) return new { register=register };
      uint needed,count=0,reasons=0;
      int first=RmGetList(session,out needed,ref count,null,ref reasons);
      if(first==0) return new { code=0, pids=new int[0] };
      if(first!=234 || needed>64) return new { code=first, needed=needed };
      var info=new Info[needed];count=needed;
      int code=RmGetList(session,out needed,ref count,info,ref reasons);
      var pids=new int[code==0?count:0];
      for(int i=0;i<pids.Length;i++) pids[i]=info[i].process.pid;
      return new { code=code, pids=pids };
    } finally { RmEndSession(session); }
  }
}
'@
$held = $null
try {
  @{ready=$true;pid=$PID} | ConvertTo-Json -Compress
  while ($null -ne ($line = [Console]::ReadLine())) {
    try {
      $command = $line | ConvertFrom-Json
      if ($command.action -eq 'exit') { break }
      if ($command.action -eq 'release') { if ($held) { $held.Dispose(); $held=$null }; @{closed=$true} | ConvertTo-Json -Compress; continue }
      $target = [IO.Path]::GetFullPath($command.path)
      $allowed = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../.fixtures')) + [IO.Path]::DirectorySeparatorChar
      if (-not $target.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)) { throw 'Outside synthetic scope' }
      if ($command.action -eq 'hold') {
        if ($held) { throw 'Already holding' }
        $share = [IO.FileShare]::ReadWrite
        if ($command.deleteSharing) { $share = $share -bor [IO.FileShare]::Delete }
        $held = [IO.File]::Open($target,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share)
        @{held=$true;pid=$PID;deleteSharing=[bool]$command.deleteSharing} | ConvertTo-Json -Compress
      } elseif ($command.action -eq 'inspect') {
        $files = @((Get-ChildItem -LiteralPath $target -File -Recurse).FullName)
        $result = [Q007Resources]::Inspect([string[]]$files)
        @{at=[DateTime]::UtcNow.ToString('o');resources=$files.Count;result=$result} | ConvertTo-Json -Compress -Depth 6
      } else { throw 'Unknown action' }
    } catch { @{failed=$true;type=$_.Exception.GetType().Name} | ConvertTo-Json -Compress }
  }
} finally { if ($held) { $held.Dispose() } }
