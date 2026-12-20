$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ($env:OS -ne 'Windows_NT' -or (node -p "process.arch") -ne 'x64') { throw 'Windows x64 and Node.js x64 required' }
$version = '45.8.2'
$expected = '995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3'
$base = Join-Path $PSScriptRoot ('dist\' + [guid]::NewGuid().ToString('N'))
$dest = Join-Path $base 'FlowDesk'
$client = Join-Path $dest 'resources\app'
New-Item -ItemType Directory -Path $base -Force | Out-Null
$zip = Join-Path $base 'electron.zip'
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/electron/electron/releases/download/v$version/electron-v$version-win32-x64.zip" -OutFile $zip
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {throw 'Unexpected Electron archive checksum'}
Expand-Archive -LiteralPath $zip -DestinationPath $dest
Remove-Item -LiteralPath (Join-Path $dest 'resources\default_app.asar')
Rename-Item -LiteralPath (Join-Path $dest 'electron.exe') -NewName 'FlowDesk.exe'
New-Item -ItemType Directory -Path $client | Out-Null
Copy-Item -Path '*.cjs','app.js','quality.js','style.css','index.html','package.json','package-lock.json','server','test' -Destination $client -Recurse
Copy-Item -Path 'README.md','docs' -Destination $dest -Recurse
Push-Location $client
try {
    npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {throw 'npm ci failed'}
    npm.cmd test
    if ($LASTEXITCODE -ne 0) {throw 'Tests failed'}
} finally { Pop-Location }
$output = Join-Path $PSScriptRoot 'dist\FlowDesk-Win64.zip'
if (Test-Path -LiteralPath $output) {throw 'Move the previous dist/FlowDesk-Win64.zip before building again'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($dest, $output, [IO.Compression.CompressionLevel]::Optimal, $true)
Write-Output $output
