# pii-proxy installer for Windows (x64): downloads, verifies and installs the binary,
# then runs `pii-proxy setup --no-service` (no service manager integration on Windows yet).
#   irm https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.ps1 | iex
$ErrorActionPreference = "Stop"
$Repo = if ($env:PII_PROXY_REPO) { $env:PII_PROXY_REPO } else { "crazyads69/pii-proxy" }
$Api = if ($env:PII_PROXY_RELEASES_API) { $env:PII_PROXY_RELEASES_API } else { "https://api.github.com/repos/$Repo" }
$Version = if ($env:PII_PROXY_VERSION) { $env:PII_PROXY_VERSION } else { "latest" }
$BinDir = if ($env:PII_PROXY_BIN_DIR) { $env:PII_PROXY_BIN_DIR } else { Join-Path $env:LOCALAPPDATA "pii-proxy\bin" }
$Asset = "pii-proxy-windows-x64.exe"

$Url = if ($Version -eq "latest") { "$Api/releases/latest" } else { "$Api/releases/tags/v$($Version.TrimStart('v'))" }
$Headers = @{ "User-Agent" = "pii-proxy-installer" }
if ($env:GITHUB_TOKEN) { $Headers["Authorization"] = "Bearer $env:GITHUB_TOKEN" }
$Release = Invoke-RestMethod -Uri $Url -Headers $Headers
$BinUrl = ($Release.assets | Where-Object name -eq $Asset).browser_download_url
$SumsUrl = ($Release.assets | Where-Object name -eq "SHA256SUMS").browser_download_url
if (-not $BinUrl -or -not $SumsUrl) { throw "release $($Release.tag_name) has no $Asset or SHA256SUMS" }

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("pii-proxy-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $Tmp | Out-Null
try {
  Write-Host "> downloading pii-proxy $($Release.tag_name)"
  Invoke-WebRequest -Uri $BinUrl -OutFile (Join-Path $Tmp $Asset) -Headers $Headers
  Invoke-WebRequest -Uri $SumsUrl -OutFile (Join-Path $Tmp "SHA256SUMS") -Headers $Headers
  $Want = (Get-Content (Join-Path $Tmp "SHA256SUMS") | Where-Object { $_ -match "\s\*?$([regex]::Escape($Asset))$" } | Select-Object -First 1).Split(" ")[0]
  $Got = (Get-FileHash (Join-Path $Tmp $Asset) -Algorithm SHA256).Hash.ToLower()
  if ($Want -ne $Got) { throw "checksum mismatch for $Asset (expected $Want, got $Got)" }
  Write-Host "> sha256 ok"
  if (Get-Command gh -ErrorAction SilentlyContinue) {
    gh attestation verify (Join-Path $Tmp $Asset) -R $Repo 2>$null | Out-Null
    if ($LASTEXITCODE -eq 4) { Write-Host "> attestation not checked: gh is not logged in (sha256 verified)" }
    elseif ($LASTEXITCODE -ne 0) { throw "gh attestation verify failed" }
    else { Write-Host "> build provenance attestation verified (gh)" }
  }
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  Move-Item -Force (Join-Path $Tmp $Asset) (Join-Path $BinDir "pii-proxy.exe")
} finally {
  Remove-Item -Recurse -Force $Tmp
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath -split ";" | Where-Object { $_ -eq $BinDir })) {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$BinDir", "User")
  $env:Path += ";$BinDir"
  Write-Host "> added $BinDir to your user PATH (open a new terminal)"
}
& (Join-Path $BinDir "pii-proxy.exe") setup --no-service @args
