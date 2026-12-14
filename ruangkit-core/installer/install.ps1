# RuangKitCore Native Windows Installer (PowerShell 5.1+ / 7+, Zero Docker)
# Installs `ruangkit-core.exe` into %LOCALAPPDATA%\RuangKitCore\bin,
# initializes native config & .env, and launches `ruangkit-core tui`.

param(
    [string]$CloudUrl = "",
    [string]$CloudMqttUrl = "",
    [string]$AssetBaseUrl = "",
    [switch]$NoTui,
    [switch]$WithService,
    [switch]$WithMosquitto,
    [switch]$WithZ2M
)

$ErrorActionPreference = "Stop"
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$DefaultCloudUrl = "__RUANGKIT_CLOUD_URL__"
$DefaultCloudMqttUrl = "__RUANGKIT_CLOUD_MQTT_URL__"
$DefaultAssetBaseUrl = "__RUANGKIT_ASSET_BASE_URL__"

if ([string]::IsNullOrWhiteSpace($CloudUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:RUANGKIT_CLOUD_URL)) {
        $CloudUrl = $env:RUANGKIT_CLOUD_URL
    } elseif ($DefaultCloudUrl -notmatch "^__RUANGKIT_") {
        $CloudUrl = $DefaultCloudUrl
    }
}
if ([string]::IsNullOrWhiteSpace($CloudMqttUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:RUANGKIT_CLOUD_MQTT_URL)) {
        $CloudMqttUrl = $env:RUANGKIT_CLOUD_MQTT_URL
    } elseif ($DefaultCloudMqttUrl -notmatch "^__RUANGKIT_") {
        $CloudMqttUrl = $DefaultCloudMqttUrl
    }
}
if ([string]::IsNullOrWhiteSpace($AssetBaseUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:RUANGKIT_ASSET_BASE_URL)) {
        $AssetBaseUrl = $env:RUANGKIT_ASSET_BASE_URL
    } elseif ($DefaultAssetBaseUrl -notmatch "^__RUANGKIT_") {
        $AssetBaseUrl = $DefaultAssetBaseUrl
    }
}

$CloudUrl = $CloudUrl.TrimEnd('/')
$AssetBaseUrl = $AssetBaseUrl.TrimEnd('/')

$LocalSourceDir = $null
$CandidateDirs = @()
if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
    $CandidateDirs += (Join-Path $PSScriptRoot "..")
}
$CandidateDirs += (Get-Location).Path
$CandidateDirs += (Join-Path (Get-Location).Path "ruangkit-core")
foreach ($Candidate in $CandidateDirs) {
    if (Test-Path (Join-Path $Candidate "go.mod")) {
        $LocalSourceDir = (Resolve-Path $Candidate).Path
        break
    }
}

if ([string]::IsNullOrWhiteSpace($AssetBaseUrl) -and [string]::IsNullOrWhiteSpace($CloudUrl) -and $null -eq $LocalSourceDir) {
    throw "AssetBaseUrl or CloudUrl is required when installing remotely."
}

$Arch = "amd64"
if ($env:PROCESSOR_ARCHITECTURE -match "ARM64") {
    $Arch = "arm64"
}
$AssetName = "ruangkit-core-windows-$Arch.exe"

$SourceLabel = if (-not [string]::IsNullOrWhiteSpace($AssetBaseUrl)) { $AssetBaseUrl } elseif (-not [string]::IsNullOrWhiteSpace($CloudUrl)) { $CloudUrl } else { $LocalSourceDir }
Write-Host "[RuangKitCore] Installing native Windows binary (windows/$Arch, zero Docker) from $SourceLabel" -ForegroundColor Cyan

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ruangkit-core-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $StagedBin = Join-Path $TempDir "ruangkit-core.exe"
    $Manifest = $null
    $ManifestUrl = if (-not [string]::IsNullOrWhiteSpace($AssetBaseUrl)) { "$AssetBaseUrl/manifest.json" } elseif (-not [string]::IsNullOrWhiteSpace($CloudUrl)) { "$CloudUrl/api/installer/core/manifest" } else { "" }
    if (-not [string]::IsNullOrWhiteSpace($ManifestUrl)) {
        try {
            $Manifest = Invoke-RestMethod -Uri $ManifestUrl -Method Get -TimeoutSec 20
        } catch {
            Write-Host "[WARN] Could not read manifest, continuing with fallback..." -ForegroundColor Yellow
        }
    }

    $BinaryReady = $false
    if ($null -ne $Manifest -and $null -ne $Manifest.binaries) {
        $Match = $Manifest.binaries | Where-Object { $_.os -eq "windows" -and $_.arch -eq $Arch -and $_.available -eq $true } | Select-Object -First 1
        if ($null -ne $Match -and -not [string]::IsNullOrWhiteSpace($Match.url)) {
            $BaseForRel = if (-not [string]::IsNullOrWhiteSpace($AssetBaseUrl)) { $AssetBaseUrl } else { $CloudUrl }
            $DownloadUrl = if ($Match.url -match "^https?://") { $Match.url } else { "$BaseForRel$($Match.url)" }
            Write-Host "[RuangKitCore] Downloading prebuilt $AssetName..." -ForegroundColor Cyan
            Invoke-WebRequest -Uri $DownloadUrl -OutFile $StagedBin -UseBasicParsing
            if (-not [string]::IsNullOrWhiteSpace($Match.sha256)) {
                $GotHash = (Get-FileHash -Path $StagedBin -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($GotHash -ne $Match.sha256.ToLowerInvariant()) {
                    throw "SHA-256 checksum mismatch for $AssetName (got $GotHash, want $($Match.sha256))"
                }
                Write-Host "[OK] Verified SHA-256 checksum." -ForegroundColor Green
            }
            $BinaryReady = $true
        }
    }

    if (-not $BinaryReady) {
        $GoCmd = Get-Command go -ErrorAction SilentlyContinue
        if ($null -eq $GoCmd) {
            throw "Go 1.22+ is required when no prebuilt binary is hosted. Run 'winget install GoLang.Go' then re-run this installer."
        }

        if ($null -ne $LocalSourceDir) {
            Write-Host "[RuangKitCore] Building from local source directory: $LocalSourceDir" -ForegroundColor Cyan
            $BuildDir = $LocalSourceDir
        } else {
            Write-Host "[WARN] Prebuilt Windows binary not hosted yet — downloading source bundle and compiling locally..." -ForegroundColor Yellow
            $ZipPath = Join-Path $TempDir "ruangkit-core.zip"
            $SrcDir = Join-Path $TempDir "src"
            $BundleUrl = ""
            if ($null -ne $Manifest -and -not [string]::IsNullOrWhiteSpace($Manifest.bundleZipUrl)) {
                if ($Manifest.bundleZipUrl -match "^https?://") {
                    $BundleUrl = $Manifest.bundleZipUrl
                } elseif (-not [string]::IsNullOrWhiteSpace($CloudUrl)) {
                    $BundleUrl = "$CloudUrl$($Manifest.bundleZipUrl)"
                }
            }
            if ([string]::IsNullOrWhiteSpace($BundleUrl)) {
                if (-not [string]::IsNullOrWhiteSpace($AssetBaseUrl)) {
                    $Ver = if ($null -ne $Manifest -and -not [string]::IsNullOrWhiteSpace($Manifest.version)) { $Manifest.version } else { "1.3.0" }
                    $BundleUrl = "$AssetBaseUrl/ruangkit-core-v$Ver.zip"
                } else {
                    $BundleUrl = "$CloudUrl/api/installer/core/bundle?format=zip"
                }
            }
            Invoke-WebRequest -Uri $BundleUrl -OutFile $ZipPath -UseBasicParsing
            $HeaderBytes = [System.IO.File]::ReadAllBytes($ZipPath) | Select-Object -First 2
            if ($HeaderBytes.Count -lt 2 -or $HeaderBytes[0] -ne 0x50 -or $HeaderBytes[1] -ne 0x4B) {
                throw "Download from $BundleUrl did not return a valid ZIP bundle."
            }
            Expand-Archive -Path $ZipPath -DestinationPath $SrcDir -Force
            $BuildDir = $SrcDir
            if (Test-Path (Join-Path $SrcDir "ruangkit-core\go.mod")) {
                $BuildDir = Join-Path $SrcDir "ruangkit-core"
            }
        }

        Write-Host "[RuangKitCore] Compiling native Windows binary (CGO_ENABLED=0)..." -ForegroundColor Cyan
        Push-Location $BuildDir
        try {
            $env:CGO_ENABLED = "0"
            & go build -trimpath "-ldflags=-s -w" -o $StagedBin ./cmd/ruangkit-core
            if ($LASTEXITCODE -ne 0) {
                throw "go build failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }
        Write-Host "[OK] Compiled ruangkit-core.exe successfully." -ForegroundColor Green
    }

    $BaseDir = Join-Path $env:LOCALAPPDATA "RuangKitCore"
    $BinDir = Join-Path $BaseDir "bin"
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

    $TargetBin = Join-Path $BinDir "ruangkit-core.exe"
    $WasRunning = $false
    if (Test-Path $TargetBin) {
        try {
            $SvcOut = & $TargetBin service status 2>$null | Out-String
            if ($SvcOut -match "Running:\s*true") {
                $WasRunning = $true
                Write-Host "[RuangKitCore] Pausing active service before update (preserving existing SQLite & .env)..." -ForegroundColor Cyan
                & $TargetBin service stop 2>$null | Out-Null
            }
        } catch {}
    }

    $BackupBin = "$TargetBin.old"
    if (Test-Path $BackupBin) {
        Remove-Item -Path $BackupBin -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $TargetBin) {
        Move-Item -Path $TargetBin -Destination $BackupBin -Force
    }
    Move-Item -Path $StagedBin -Destination $TargetBin -Force
    if (Test-Path $BackupBin) {
        Remove-Item -Path $BackupBin -Force -ErrorAction SilentlyContinue
    }
    Write-Host "[OK] Installed to $TargetBin (existing DataDir/SQLite & .env preserved)" -ForegroundColor Green

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ([string]::IsNullOrWhiteSpace($UserPath) -or ($UserPath -split ";" | Where-Object { $_ -eq $BinDir }).Count -eq 0) {
        $NewPath = if ([string]::IsNullOrWhiteSpace($UserPath)) { $BinDir } else { "$UserPath;$BinDir" }
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        $env:Path = "$BinDir;$env:Path"
        Write-Host "[OK] Added $BinDir to User PATH." -ForegroundColor Green
    }

    $SetupArgs = @("setup")
    if (-not [string]::IsNullOrWhiteSpace($CloudUrl)) {
        $SetupArgs += @("--cloud-url", $CloudUrl)
    }
    if (-not [string]::IsNullOrWhiteSpace($CloudMqttUrl)) {
        $SetupArgs += @("--cloud-mqtt", $CloudMqttUrl)
    }
    if ($WithService)   { $SetupArgs += "--service" }
    if ($WithMosquitto) { $SetupArgs += "--mosquitto" }
    if ($WithZ2M)       { $SetupArgs += "--zigbee2mqtt" }

    & $TargetBin @SetupArgs
    if ($WasRunning -and -not $WithService) {
        try {
            & $TargetBin service start 2>$null | Out-Null
            Write-Host "[OK] Restarted existing RuangKitCore background service." -ForegroundColor Green
        } catch {}
    }
    Write-Host "[OK] Random CORE_AUTH_TOKEN auto-generated. View anytime via: ruangkit-core env get --reveal CORE_AUTH_TOKEN" -ForegroundColor Green

    if ($NoTui -or $env:RUANGKIT_NO_TUI -eq "1") {
        Write-Host "[OK] Setup complete. Run 'ruangkit-core tui' anytime." -ForegroundColor Green
        return
    }

    Write-Host "[RuangKitCore] Launching interactive TUI (Tab [6] installs Mosquitto, Zigbee2MQTT, service & updates)..." -ForegroundColor Cyan
    & $TargetBin tui
} finally {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
