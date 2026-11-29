# Fixed trusted migration boundary. Never trust discovery-file PIDs or caller-supplied commands.
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($env:AETHER_ENROLLMENT_ROOT)
$core=[IO.Path]::GetFullPath($env:AETHER_ENROLLMENT_CORE)
$node=Join-Path $core 'node.exe'
$expected='"'+$node+'" "'+(Join-Path $core 'core.cjs')+'" "'+$root+'"'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$matches=@(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.ExecutablePath -eq $node -and $_.CommandLine -ceq $expected })
if($matches.Count -gt 1){throw 'DUPLICATE_CORE_REQUIRES_REVIEW'}
foreach($item in $matches){
 if((Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -ne $sid){throw 'CORE_OWNER_MISMATCH'}
 $process=[Diagnostics.Process]::GetProcessById($item.ProcessId)
 if([Math]::Abs(($process.StartTime.ToUniversalTime()-$item.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 10){throw 'CORE_IDENTITY_CHANGED'}
 $null=$process.Handle
 $current=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$item.ProcessId)
 if($current.CommandLine -cne $expected -or $current.CreationDate -ne $item.CreationDate){throw 'CORE_IDENTITY_CHANGED'}
 $process.Kill()
 if(-not $process.WaitForExit(5000)){throw 'CORE_TERMINATION_UNCONFIRMED'}
}
Write-Output 'CONFIRMED'
