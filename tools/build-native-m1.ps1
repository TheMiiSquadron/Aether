$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$toolset = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207'
$sdk = 'C:\Program Files (x86)\Windows Kits\10'
$version = '10.0.26100.0'
$out = Join-Path $root '.tools\aether-native'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$env:INCLUDE = "$toolset\include;$sdk\Include\$version\ucrt;$sdk\Include\$version\shared;$sdk\Include\$version\um"
$env:LIB = "$toolset\lib\x64;$sdk\Lib\$version\ucrt\x64;$sdk\Lib\$version\um\x64"
$env:TEMP = Join-Path $root '.cache\m1\tmp'
$env:TMP = $env:TEMP
$args = @('/nologo','/std:c++20','/W4','/WX','/EHsc','/MT','/O2','/guard:cf','/DUNICODE','/D_UNICODE',"/Fo$out\aether-local.obj","/Fe$out\aether-local.exe",(Join-Path $root 'native\windows\aether-local.cpp'),'/link','/DYNAMICBASE','/NXCOMPAT','/HIGHENTROPYVA','/CETCOMPAT','/guard:cf')
$compiler = Join-Path $toolset 'bin\Hostx64\x64\cl.exe'
$started = [DateTime]::UtcNow.ToString('o')
$output = & $compiler @args 2>&1 | Out-String
$code = $LASTEXITCODE
@{started=$started;compiler=$compiler;args=$args;exitCode=$code;output=$output} | ConvertTo-Json -Depth 4 | Add-Content -LiteralPath (Join-Path $root '.evidence\m1-b-preparation\native-build.jsonl')
Write-Output $output
if ($code -ne 0) { throw "Native build failed: $code" }
