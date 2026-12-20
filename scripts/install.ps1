$ErrorActionPreference = 'Stop'
$architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($architecture -ne 'AMD64') { throw 'This installer supports Windows x64 only.' }
$asset = 'vataha-windows-x64.exe'
$base = 'https://github.com/oleksiijko/vataha/releases/latest/download'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Vataha\bin'
$work = Join-Path ([IO.Path]::GetTempPath()) ('vataha-install-' + [Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Force -Path $folder | Out-Null
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $download = Join-Path $work $asset
    $checksum = Join-Path $work "$asset.sha256"
    Write-Output "Downloading $asset from the latest published release."
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$asset" -OutFile $download
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$asset.sha256" -OutFile $checksum
    $line = (Get-Content -Raw $checksum).Trim()
    if ($line -notmatch '^([0-9a-fA-F]{64})  vataha-windows-x64\.exe$') { throw 'Malformed checksum; nothing installed.' }
    $expected = $Matches[1]
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $download).Hash
    if ($actual -ne $expected) { throw 'Checksum mismatch; nothing installed.' }
    Write-Output "Verified SHA-256 for $asset."
    $destination = Join-Path $folder 'vataha.exe'
    Move-Item -Force -LiteralPath $download -Destination $destination
    Write-Output "Installed $destination."
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $folder) {
        $nextPath = if ([string]::IsNullOrWhiteSpace($userPath)) { $folder } else { "$($userPath.TrimEnd(';'));$folder" }
        [Environment]::SetEnvironmentVariable('Path', $nextPath, 'User')
        Write-Output "Added $folder to the per-user PATH."
    } else { Write-Output 'The install folder is already on the per-user PATH.' }
    if (($env:Path -split ';') -notcontains $folder) { $env:Path = "$folder;$env:Path" }
    Write-Output 'Run vataha to start. New terminals will use the updated PATH. Start at login was not changed.'
} finally {
    Remove-Item -Recurse -Force -LiteralPath $work
    Write-Output "Removed temporary downloads from $work."
}
