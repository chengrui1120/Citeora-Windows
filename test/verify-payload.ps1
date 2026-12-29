param([string]$Unpacked='release/win-unpacked',[string]$SetupPath='')
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$version=(Get-Content package.json -Raw | ConvertFrom-Json).version
if(!$SetupPath){$SetupPath="release/Citeora-Setup-$version-x64.exe"}
$setup=Get-Item -LiteralPath $SetupPath
$zip=Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache\7zip@1.0.0" -Recurse -Filter 7za.exe | Select-Object -First 1 -ExpandProperty FullName
if(!$zip){throw 'Build the installer first so electron-builder can cache its 7-Zip tool.'}
$null=New-Item -ItemType Directory -Path '.scratch' -Force
$work=New-Item -ItemType Directory -Path ('.scratch/payload-'+[guid]::NewGuid().ToString('N'))
# Extract the embedded 7z payload without running the installer or creating shortcuts.
$header=& $zip l $setup.FullName
$offset=[int64](($header | Select-String '^Offset = (\d+)$').Matches[0].Groups[1].Value)
$size=[int64](($header | Select-String '^Physical Size = (\d+)$').Matches[0].Groups[1].Value)
if(!$size -or !$offset -or $size+$offset -gt $setup.Length){throw 'Invalid payload size'}
$archivePath=Join-Path $work.FullName 'app.7z'
$stream=$setup.OpenRead()
$out=[IO.File]::Create($archivePath)
try{
  $stream.Position=$offset
  $bytes=[byte[]]::new(1048576)
  while($size -gt 0){
    $count=$stream.Read($bytes,0,[Math]::Min([long]$bytes.Length,$size))
    if(!$count){throw 'Truncated installer'}
    $out.Write($bytes,0,$count)
    $size-=$count
  }
}finally{$stream.Dispose();$out.Dispose()}
& $zip x $archivePath ('-o'+$work.FullName) -y | Select-Object -Last 7
if($LASTEXITCODE){throw '7z verification failed'}
$sourceFolder=(Resolve-Path -LiteralPath $Unpacked).Path
$files=Get-ChildItem -File -Recurse -LiteralPath $sourceFolder
foreach($file in $files){
  $relative=[IO.Path]::GetRelativePath($sourceFolder,$file.FullName)
  $expected=(Get-FileHash -LiteralPath $file.FullName).Hash
  $actual=(Get-FileHash -LiteralPath (Join-Path $work.FullName $relative)).Hash
  if($actual -ne $expected){throw "Installer mismatch: $relative"}
}
Write-Output "Matched all $($files.Count) application files."
# Verify source parity as well as the compressed payload.
node test/verify-source.cjs (Join-Path $work.FullName 'resources/app.asar')
if($LASTEXITCODE){throw 'Packaged source differs from this checkout'}
$program=Join-Path $work.FullName 'Citeora.exe'
node test/smoke.cjs $program
if($LASTEXITCODE){throw 'Library smoke test failed'}
node test/feed-alerts-smoke.cjs $program
if($LASTEXITCODE){throw 'Feed notification smoke test failed'}
node test/web-links-smoke.cjs $program
if($LASTEXITCODE){throw 'Web links smoke test failed'}
node test/webview2-smoke.cjs $program
if($LASTEXITCODE){throw 'WebView2 smoke test failed'}
node test/layout-smoke.cjs $program
if($LASTEXITCODE){throw 'Sidebar and feed controls failed'}
node test/tray-smoke.cjs $program
if($LASTEXITCODE){throw 'Tray lifecycle test failed'}
node test/updates-smoke.cjs $program
if($LASTEXITCODE){throw 'Software update test failed'}
node test/services-smoke.cjs $program
if($LASTEXITCODE){throw 'Services smoke test failed'}
node test/huawei-smoke.cjs $program
if($LASTEXITCODE){throw 'Huawei login mock smoke test failed'}
node test/reader-smoke.cjs $program
if($LASTEXITCODE){throw 'Reader sync failed'}
node test/selection-smoke.cjs $program
if($LASTEXITCODE){throw 'PDF selection and annotation test failed'}
node test/translation-ui-smoke.cjs $program
if($LASTEXITCODE){throw 'Translation and math preview failed'}
node test/dav-ui-smoke.cjs $program
if($LASTEXITCODE){throw 'HarmonyOS WebDAV sync failed'}
node test/copy-smoke.cjs $program
if($LASTEXITCODE){throw 'UI copy review failed'}
$hash=(Get-FileHash -LiteralPath $setup.FullName).Hash
"$hash  $($setup.Name)" | Set-Content -LiteralPath "$($setup.FullName).sha256" -Encoding ascii
Write-Output "PASS $hash  $($setup.Name)  $($setup.Length) bytes"
Write-Output $program
