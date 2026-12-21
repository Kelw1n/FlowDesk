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
node scripts/brand.cjs (Join-Path $dest 'FlowDesk.exe')
if ($LASTEXITCODE) {throw 'Failed to set Windows application icon'}
Get-ChildItem (Join-Path $dest 'locales') -Filter '*.pak' | Where-Object { $_.Name -notin @('en-US.pak','ru.pak') } | Remove-Item
New-Item -ItemType Directory -Path (Join-Path $client 'assets') -Force | Out-Null
Copy-Item 'assets/flowdesk.png' (Join-Path $client 'assets')
Copy-Item -Path '*.cjs','app.js','quality.js','transfer.js','style.css','index.html','package.json','package-lock.json','test' -Destination $client -Recurse
New-Item -ItemType Directory -Path (Join-Path $client 'server') | Out-Null
Copy-Item -Path 'server/*.cjs' -Destination (Join-Path $client 'server')
Push-Location $client
try {
    npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {throw 'npm ci failed'}
    npm.cmd test
    if ($LASTEXITCODE -ne 0) {throw 'Tests failed'}
} finally { Pop-Location }
$asar = Join-Path $dest 'resources\app.asar'
node scripts/pack.cjs $client $asar
if ($LASTEXITCODE) {throw 'App archive failed'}
Remove-Item -LiteralPath $client -Force -Recurse
$output = Join-Path $PSScriptRoot 'dist\FlowDesk.exe'
if (Test-Path -LiteralPath $output) {throw 'Move the previous dist/FlowDesk.exe before building again'}
& .\node_modules\.bin\electron-builder.cmd --config portable.json --prepackaged $dest --win portable --x64 --publish never
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $output)) {throw 'Portable build failed'}
Write-Output $output
