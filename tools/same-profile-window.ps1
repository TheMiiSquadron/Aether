param([ValidateSet('close','probe')][string]$Action)
$ErrorActionPreference = 'Stop'
$exe = $env:AETHER_UPDATE_EXE
if ($Action -eq 'close') {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $matches = @(Get-CimInstance Win32_Process -Filter "Name = 'Aether.exe'" | Where-Object ExecutablePath -eq $exe)
    $main = @($matches | Where-Object { $_.CommandLine -notmatch '(?:^|\s)--type=' })
    if ($main.Count -gt 1 -or ($matches.Count -gt 0 -and $main.Count -ne 1)) { throw 'Ambiguous Home process set' }
    foreach ($item in $main) {
        if ((Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -ne $sid) { throw 'Home owner mismatch' }
        $process = [Diagnostics.Process]::GetProcessById($item.ProcessId)
        if ($process.Path -ne $exe -or [Math]::Abs(($process.StartTime.ToUniversalTime()-$item.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 10) { throw 'Home identity changed' }
        if (-not $process.CloseMainWindow() -or -not $process.WaitForExit(8000)) { throw 'Close the verified Home window normally before continuing' }
    }
    $until = [DateTime]::UtcNow.AddSeconds(2)
    do {
        $remaining = @(Get-Process -Name Aether -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)
        if ($remaining.Count -eq 0) { 'CLOSED'; exit 0 }
        Start-Sleep -Milliseconds 50
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Home children still running'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$clock = [Diagnostics.Stopwatch]::StartNew()
do {
    $process = Get-Process -Id ([int]$env:AETHER_UPDATE_PID)
    if ($process.Path -ne $exe) { throw 'Unexpected Home image' }
    $handle = $process.MainWindowHandle
    if ($handle -ne [IntPtr]::Zero) {
        $element = [Windows.Automation.AutomationElement]::FromHandle($handle)
        foreach($title in @('A place for our conversations.',('What'+[char]0x2019+'s on your mind?'))) {
            $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,$title)
            $heading = $element.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
            if ($heading -and -not $heading.Current.IsOffscreen) { 'VISIBLE'; exit 0 }
        }
    }
    Start-Sleep -Milliseconds 50
} while ($clock.ElapsedMilliseconds -lt 5000)
throw 'Home heading not observed'
