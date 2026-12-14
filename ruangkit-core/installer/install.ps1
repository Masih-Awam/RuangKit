# RuangKitCore Native Windows Installer (PowerShell 5.1+ / 7+, Zero Docker)
# Installs `ruangkit-core.exe` into %LOCALAPPDATA%\RuangKitCore\bin,
# initializes native config & .env, and launches `ruangkit-core tui`.

param(
    [string]$CloudUrl = "",
    [string]$CloudMqttUrl = "",
    [switch]$NoTui,
    [switch]$WithService,
    [switch]$WithMosquitto,
    [switch]$WithZ2M
)

$ErrorActionPreference = "Stop"

$DefaultCloudUrl = "__RUANGKIT_CLOUD_URL__"
$DefaultCloudMqttUrl = "__RUANGKIT_CLOUD_MQTT_URL__"

if ([string]::IsNullOrWhiteSpace($CloudUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:RUANGKIT_CLOUD_URL)) {
        $CloudUrl = $env:RUANGKIT_CLOUD_URL
    } elseif ($DefaultCloudUrl -ne "__RUANGKIT_CLOUD_URL__") {
        $CloudUrl = $DefaultCloudUrl
    }
}
if ([string]::IsNullOrWhiteSpace($CloudMqttUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($env:RUANGKIT_CLOUD_MQTT_URL)) {
        $CloudMqttUrl = $env:RUANGKIT_CLOUD_MQTT_URL
    } elseif ($DefaultCloudMqttUrl -ne "__RUANGKIT_CLOUD_MQTT_URL__") {
        $CloudMqttUrl = $DefaultCloudMqttUrl
    }
}

if ([string]::IsNullOrWhiteSpace($CloudUrl)) {
    throw "CloudUrl is required. Pass -CloudUrl https://your-ruangkit-cloud"
}
$CloudUrl = $CloudUrl.TrimEnd('/')

$Arch = "amd64"
if ($env:PROCESSOR_ARCHITECTURE -match "ARM64") {
    $Arch = "arm64"
}
$AssetName = "ruangkit-core-windows-$Arch.exe"

Write-Host "[RuangKitCore] Installing native Windows binary (windows/$Arch, zero Docker) from $CloudUrl" -ForegroundColor Cyan

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ruangkit-core-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $StagedBin = Join-Path $TempDir "ruangkit-core.exe"
    $Manifest = $null
    try {
        $Manifest = Invoke-RestMethod -Uri "$CloudUrl/api/installer/core/manifest" -Method Get -TimeoutSec 20
    } catch {
        Write-Host "[WARN] Could not read manifest, continuing with fallback..." -ForegroundColor Yellow
    }

    $BinaryReady = $false
    if ($null -ne $Manifest -and $null -ne $Manifest.binaries) {
        $Match = $Manifest.binaries | Where-Object { $_.os -eq "windows" -and $_.arch -eq $Arch -and $_.available -eq $true } | Select-Object -First 1
        if ($null -ne $Match -and -not [string]::IsNullOrWhiteSpace($Match.url)) {
            $DownloadUrl = if ($Match.url -match "^https?://") { $Match.url } else { "$CloudUrl$($Match.url)" }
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
        Write-Host "[WARN] Prebuilt Windows binary not hosted yet — downloading source bundle and compiling locally..." -ForegroundColor Yellow
        $GoCmd = Get-Command go -ErrorAction SilentlyContinue
        if ($null -eq $GoCmd) {
            throw "Go 1.22+ is required when no prebuilt binary is hosted. Run 'winget install GoLang.Go' then re-run this installer."
        }
        $ZipPath = Join-Path $TempDir "ruangkit-core.zip"
        $SrcDir = Join-Path $TempDir "src"
        Invoke-WebRequest -Uri "$CloudUrl/api/installer/core/bundle?format=zip" -OutFile $ZipPath -UseBasicParsing
        Expand-Archive -Path $ZipPath -DestinationPath $SrcDir -Force
        $BuildDir = $SrcDir
        if (Test-Path (Join-Path $SrcDir "ruangkit-core\go.mod")) {
            $BuildDir = Join-Path $SrcDir "ruangkit-core"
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
    Write-Host "[OK] Installed to $TargetBin" -ForegroundColor Green

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ([string]::IsNullOrWhiteSpace($UserPath) -or ($UserPath -split ";" | Where-Object { $_ -eq $BinDir }).Count -eq 0) {
        $NewPath = if ([string]::IsNullOrWhiteSpace($UserPath)) { $BinDir } else { "$UserPath;$BinDir" }
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        $env:Path = "$BinDir;$env:Path"
        Write-Host "[OK] Added $BinDir to User PATH." -ForegroundColor Green
    }

    $SetupArgs = @("setup", "--cloud-url", $CloudUrl)
    if (-not [string]::IsNullOrWhiteSpace($CloudMqttUrl)) {
        $SetupArgs += @("--cloud-mqtt", $CloudMqttUrl)
    }
    if ($WithService)   { $SetupArgs += "--service" }
    if ($WithMosquitto) { $SetupArgs += "--mosquitto" }
    if ($WithZ2M)       { $SetupArgs += "--zigbee2mqtt" }

    & $TargetBin @SetupArgs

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
