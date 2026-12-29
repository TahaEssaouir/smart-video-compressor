param([switch]$NoBrowser)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $root

function Fail([string]$message) {
  Write-Host ""
  Write-Host $message -ForegroundColor Red
  exit 1
}

function Test-Docker {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & docker info --format "{{.ServerVersion}}" *> $null
  $ok = ($LASTEXITCODE -eq 0)
  $ErrorActionPreference = $previous
  return $ok
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Fail "Docker Desktop n'est pas installe. Telechargez-le sur https://www.docker.com/products/docker-desktop/ puis relancez."
}

if (-not (Test-Docker)) {
  $desktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
  if (Test-Path $desktop) {
    Write-Host "Demarrage de Docker Desktop..."
    Start-Process $desktop
  } else {
    Write-Host "En attente de Docker..."
  }
  $deadline = (Get-Date).AddMinutes(3)
  while (-not (Test-Docker)) {
    if ((Get-Date) -gt $deadline) { Fail "Docker ne repond pas. Ouvrez Docker Desktop, attendez qu'il soit pret, puis relancez." }
    Start-Sleep -Seconds 3
  }
}

$envFile = Join-Path $root ".env"
if (-not (Test-Path $envFile)) {
  # Outside OneDrive so that large temporary videos are never synchronised.
  $storage = (Join-Path $env:LOCALAPPDATA "SmartVideoCompressor\storage") -replace "\\", "/"
  $lines = Get-Content (Join-Path $root ".env.example") -Encoding UTF8 | ForEach-Object {
    if ($_ -like "SVC_HOST_STORAGE=*") { "SVC_HOST_STORAGE=$storage" } else { $_ }
  }
  [System.IO.File]::WriteAllLines($envFile, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
}

$settings = @{}
foreach ($line in Get-Content $envFile -Encoding UTF8) {
  if ($line -match "^\s*([A-Z_]+)\s*=\s*(.*?)\s*$") { $settings[$Matches[1]] = $Matches[2].Trim('"') }
}
$webPort = if ($settings["SVC_WEB_PORT"]) { $settings["SVC_WEB_PORT"] } else { "3000" }
$storageDir = if ($settings["SVC_HOST_STORAGE"]) { $settings["SVC_HOST_STORAGE"] } else { "./docker-data" }
New-Item -ItemType Directory -Force -Path $storageDir | Out-Null

# Antivirus or corporate proxies re-sign HTTPS with a root that only Windows trusts.
function Add-TrustedRoots {
  $added = $false
  foreach ($hostName in @("github.com", "pypi.org", "registry.npmjs.org")) {
    try {
      $tcp = New-Object System.Net.Sockets.TcpClient($hostName, 443)
      $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false)
      $ssl.AuthenticateAsClient($hostName)
      $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
      $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
      if ($chain.Build($cert)) {
        $rootCert = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
        $target = Join-Path $PSScriptRoot "certs\$($rootCert.Thumbprint).crt"
        if (-not (Test-Path $target)) {
          $b64 = [Convert]::ToBase64String($rootCert.RawData, [Base64FormattingOptions]::InsertLineBreaks)
          $pem = "-----BEGIN CERTIFICATE-----`n$b64`n-----END CERTIFICATE-----`n" -replace "`r", ""
          [System.IO.File]::WriteAllText($target, $pem)
          $added = $true
        }
      }
      $ssl.Dispose(); $tcp.Dispose()
    } catch { }
  }
  return $added
}

Write-Host "Preparation de Smart Video Compressor. Le premier lancement prend plusieurs minutes."
$ErrorActionPreference = "Continue"
$log = Join-Path $env:TEMP "smart-video-compressor-build.log"
& docker compose build --progress plain 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $log | Out-Host
if ($LASTEXITCODE -ne 0 -and (Select-String -Path $log -Pattern "certificate|CERT_|self.signed|exit code: 60" -Quiet)) {
  if (Add-TrustedRoots) {
    Write-Host "Un antivirus ou un proxy intercepte le HTTPS. Nouvel essai avec le certificat approuve par Windows."
    & docker compose build
  }
}
if ($LASTEXITCODE -eq 0) {
  & docker compose up -d --wait --wait-timeout 180
}
if ($LASTEXITCODE -ne 0) {
  Fail "Le lancement a echoue. Si un port est deja utilise, modifiez SVC_WEB_PORT ou SVC_API_PORT dans le fichier .env. Journaux : docker compose logs"
}

$url = "http://localhost:$webPort"
Write-Host ""
Write-Host "Smart Video Compressor est pret : $url" -ForegroundColor Green
Write-Host "Fichiers temporaires : $storageDir"
Write-Host "Pour arreter : stop-docker.bat"
if (-not $NoBrowser) { Start-Process $url }
