# RuangKitCore Native Windows Installer (PowerShell 5.1+ / 7+, Zero Docker)
# Installs `ruangkit-core.exe` into %LOCALAPPDATA%\RuangKitCore\bin,
# initializes native config & .env, and launches `ruangkit-core tui`.

param(
    [string]$CloudUrl = "",
    [string]$CloudMqttUrl = "",
    [string]$AssetBaseUrl = "",
    [string]$Version = "",
    [switch]$NoTui,
    [switch]$WithService,
    [switch]$WithMosquitto,
    [switch]$WithZ2M,
    [switch]$BuildFromSource
)

$ErrorActionPreference = "Stop"
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$DefaultCloudUrl = "__RUANGKIT_CLOUD_URL__"
$DefaultCloudMqttUrl = "__RUANGKIT_CLOUD_MQTT_URL__"
# This raw 32-byte Ed25519 public key is pinned by a trusted source change.
# It is intentionally never fetched from the release being verified.
$CoreSigningPublicKeyB64 = "PJ1EilHdo7NQsCjAYbk72h/JhonKLWDEY6GJAD8z/i0="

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
$CloudUrl = $CloudUrl.TrimEnd('/')

foreach ($ConfiguredUrl in @($CloudUrl, $AssetBaseUrl)) {
    if (-not [string]::IsNullOrWhiteSpace($ConfiguredUrl) -and $ConfiguredUrl -notmatch '^https://') {
        throw "Remote installer URLs must use HTTPS."
    }
}

$LocalSourceDir = $null
if ($BuildFromSource) {
    $CandidateDirs = @()
    if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
        $CandidateDirs += (Join-Path $PSScriptRoot "..")
    }
    $CandidateDirs += (Get-Location).Path
    $CandidateDirs += (Join-Path (Get-Location).Path "ruangkit-core")
    foreach ($Candidate in $CandidateDirs) {
        if (Test-Path (Join-Path $Candidate "Cargo.toml")) {
            $LocalSourceDir = (Resolve-Path $Candidate).Path
            break
        }
    }
    if ([string]::IsNullOrWhiteSpace($LocalSourceDir)) {
        throw "-BuildFromSource requires a local ruangkit-core/Cargo.toml."
    }
}

if (-not [string]::IsNullOrWhiteSpace($AssetBaseUrl)) {
    throw "Custom asset URLs are no longer supported; releases use versioned GitHub Releases assets."
}
if ([string]::IsNullOrWhiteSpace($Version)) { $Version = $env:RUANGKIT_CORE_VERSION }

$Arch = "amd64"
if ($env:PROCESSOR_ARCHITECTURE -match "ARM64") {
    $Arch = "arm64"
}
$AssetName = "ruangkit-core-windows-$Arch.exe"

$SourceLabel = if ($BuildFromSource) { $LocalSourceDir } else { "versioned GitHub Releases assets" }
Write-Host "[RuangKitCore] Installing native Windows binary (windows/$Arch, zero Docker) from $SourceLabel" -ForegroundColor Cyan

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ruangkit-core-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $StagedBin = Join-Path $TempDir "ruangkit-core.exe"
    $BinaryReady = $false
    if ($BuildFromSource) {
        $CargoCmd = Get-Command cargo -ErrorAction SilentlyContinue
        if ($null -eq $CargoCmd) { throw "Cargo is required for -BuildFromSource." }
        Write-Host "[RuangKitCore] Building explicit local developer source: $LocalSourceDir" -ForegroundColor Cyan
        Push-Location $LocalSourceDir
        try {
            & cargo build --locked --release --bin ruangkit-core
            if ($LASTEXITCODE -ne 0) { throw "cargo build failed with exit code $LASTEXITCODE" }
            Copy-Item -LiteralPath (Join-Path $LocalSourceDir "target\release\ruangkit-core.exe") -Destination $StagedBin -Force
        } finally {
            Pop-Location
        }
        $BinaryReady = $true
    } else {
        if ([string]::IsNullOrWhiteSpace($CoreSigningPublicKeyB64) -or $CoreSigningPublicKeyB64 -like "__RUANGKIT_*") {
            throw "Installer signing key is not configured. Maintainers must pin CORE_SIGNING_PUBLIC_KEY_B64 in this script."
        }
        $OpenSsl = Get-Command openssl -ErrorAction SilentlyContinue
        if ($null -eq $OpenSsl) { throw "OpenSSL 3 or newer is required to verify signed release checksums." }
        $OpenSslVersion = (& $OpenSsl.Source version 2>$null | Out-String).Trim()
        if ($OpenSslVersion -notmatch '^OpenSSL ([3-9]|[1-9][0-9]+)\.') { throw "OpenSSL 3 or newer is required to verify signed release checksums." }

        $AssetName = "ruangkit-core-windows-$Arch.exe"
        if ([string]::IsNullOrWhiteSpace($Version)) {
            try {
                $LatestRelease = Invoke-RestMethod -Uri "https://api.github.com/repos/Masih-Awam/RuangKit/releases/latest" -Headers @{ Accept = "application/vnd.github+json"; "X-GitHub-Api-Version" = "2022-11-28" } -TimeoutSec 30 -MaximumRedirection 0
                $Version = [string]$LatestRelease.tag_name
            } catch {
                throw "Could not resolve the latest GitHub Release over HTTPS. Set RUANGKIT_CORE_VERSION to a v-prefixed release tag."
            }
        }
        if ($Version -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$') {
            throw "Release version must be a v-prefixed SemVer tag (vX.Y.Z)."
        }
        $ReleaseBase = "https://github.com/Masih-Awam/RuangKit/releases/download/$Version"
        $SumsUrl = "$ReleaseBase/SHA256SUMS"
        $SignatureUrl = "$ReleaseBase/SHA256SUMS.sig"
        $BinaryUrl = "$ReleaseBase/$AssetName"

        function Download-HttpsFile {
            param(
                [Parameter(Mandatory = $true)][string]$Url,
                [Parameter(Mandatory = $true)][string]$Destination,
                [long]$MaxBytes = 268435456
            )
            Add-Type -AssemblyName System.Net.Http
            $Handler = [System.Net.Http.HttpClientHandler]::new()
            $Handler.AllowAutoRedirect = $false
            $Client = [System.Net.Http.HttpClient]::new($Handler)
            $Client.Timeout = [TimeSpan]::FromSeconds(60)
            $CurrentUri = [Uri]$Url
            $AllowedHosts = @("github.com", "api.github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com")
            try {
                for ($RedirectCount = 0; $RedirectCount -le 5; $RedirectCount++) {
                    if ($CurrentUri.Scheme -ne 'https') { throw "Refusing non-HTTPS download or redirect URL." }
                    if ($AllowedHosts -cnotcontains $CurrentUri.DnsSafeHost.ToLowerInvariant()) {
                        throw "Refusing release download from untrusted HTTPS host: $($CurrentUri.DnsSafeHost)"
                    }
                    $Response = $Client.GetAsync($CurrentUri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                    if ([int]$Response.StatusCode -ge 300 -and [int]$Response.StatusCode -lt 400) {
                        if ($RedirectCount -ge 5 -or $null -eq $Response.Headers.Location) {
                            $Response.Dispose()
                            throw "Release download exceeded the HTTPS redirect limit."
                        }
                        $CurrentUri = [Uri]::new($CurrentUri, $Response.Headers.Location)
                        $Response.Dispose()
                        continue
                    }
                    if (-not $Response.IsSuccessStatusCode) {
                        $Status = [int]$Response.StatusCode
                        $Response.Dispose()
                        throw "Release download failed with HTTP $Status."
                    }
                    if ($null -ne $Response.Content.Headers.ContentLength -and $Response.Content.Headers.ContentLength -gt $MaxBytes) {
                        $Response.Dispose()
                        throw "Release download exceeds the configured size limit."
                    }
                    $InputStream = $Response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                    $OutputStream = [System.IO.FileStream]::new($Destination, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
                    try {
                        $Buffer = [byte[]]::new(65536)
                        [long]$Total = 0
                        while (($Read = $InputStream.Read($Buffer, 0, $Buffer.Length)) -gt 0) {
                            $Total += $Read
                            if ($Total -gt $MaxBytes) { throw "Release download exceeds the configured size limit." }
                            $OutputStream.Write($Buffer, 0, $Read)
                        }
                    } finally {
                        $OutputStream.Dispose()
                        $InputStream.Dispose()
                        $Response.Dispose()
                    }
                    return
                }
                throw "Release download exceeded the HTTPS redirect limit."
            } finally {
                $Client.Dispose()
                $Handler.Dispose()
            }
        }

        $SumsPath = Join-Path $TempDir "SHA256SUMS"
        $SignaturePath = Join-Path $TempDir "SHA256SUMS.sig"
        $PublicDerPath = Join-Path $TempDir "signing-public.der"
        $PublicPemPath = Join-Path $TempDir "signing-public.pem"
        $SignatureRawPath = Join-Path $TempDir "SHA256SUMS.sig.raw"

        Write-Host "[RuangKitCore] Downloading signed release checksums for $AssetName..." -ForegroundColor Cyan
        Download-HttpsFile $SumsUrl $SumsPath 1048576
        Download-HttpsFile $SignatureUrl $SignaturePath 4096

        try {
            $PublicRaw = [Convert]::FromBase64String($CoreSigningPublicKeyB64)
            $SignatureRaw = [Convert]::FromBase64String(([System.IO.File]::ReadAllText($SignaturePath)).Trim())
        } catch {
            throw "Invalid base64 Ed25519 public key or release signature."
        }
        if ($PublicRaw.Length -ne 32) { throw "Pinned Ed25519 public key must be exactly 32 bytes." }
        if ($SignatureRaw.Length -ne 64) { throw "SHA256SUMS signature must be exactly 64 bytes." }
        [System.IO.File]::WriteAllBytes($PublicDerPath, [byte[]](@(0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00) + $PublicRaw))
        [System.IO.File]::WriteAllBytes($SignatureRawPath, $SignatureRaw)
        & $OpenSsl.Source pkey -pubin -inform DER -in $PublicDerPath -out $PublicPemPath | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Pinned Ed25519 public key is not valid." }
        & $OpenSsl.Source pkeyutl -verify -pubin -inkey $PublicPemPath -rawin -sigfile $SignatureRawPath -in $SumsPath | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Release SHA256SUMS Ed25519 signature is invalid." }

        $SumMatches = @()
        foreach ($Line in Get-Content -LiteralPath $SumsPath) {
            if ($Line -match '^([a-fA-F0-9]{64})[ \t]+\*?([^ \t]+)$' -and $Matches[2] -ceq $AssetName) {
                $SumMatches += $Matches[1].ToLowerInvariant()
            }
        }
        if ($SumMatches.Count -ne 1) { throw "Signed SHA256SUMS must contain exactly one valid entry for $AssetName." }

        Write-Host "[RuangKitCore] Downloading verified release binary $AssetName..." -ForegroundColor Cyan
        Download-HttpsFile $BinaryUrl $StagedBin 268435456
        $GotHash = (Get-FileHash -LiteralPath $StagedBin -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($GotHash -ne $SumMatches[0]) { throw "SHA-256 checksum mismatch for $AssetName." }
        Write-Host "[OK] Verified Ed25519 signature and SHA-256 checksum." -ForegroundColor Green
        $BinaryReady = $true
    }

    if (-not $BinaryReady) { throw "No verified RuangKitCore binary is available." }

    $BaseDir = Join-Path $env:LOCALAPPDATA "RuangKitCore"
    $BinDir = Join-Path $BaseDir "bin"
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

    $TargetBin = Join-Path $BinDir "ruangkit-core.exe"
    $WasRunning = $false
    if (Test-Path $TargetBin) {
        $SvcOut = & $TargetBin service status 2>$null | Out-String
        $StatusExitCode = $LASTEXITCODE
        if ($StatusExitCode -eq 0 -and $SvcOut -match '(?im)^\s*STATE\s*:\s*\d+\s+RUNNING\s*$') {
            $WasRunning = $true
            Write-Host "[RuangKitCore] Pausing active service before update (preserving existing SQLite & .env)..." -ForegroundColor Cyan
            & $TargetBin service stop 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not stop the existing RuangKit Core service (exit code $LASTEXITCODE)." }
        }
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

    $DataDir = Join-Path $env:LOCALAPPDATA "RuangKitCore"
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    $EnvPath = Join-Path $DataDir ".env"
    $SetupArgs = @("setup", "--env", $EnvPath)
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
    if ($LASTEXITCODE -ne 0) { throw "RuangKit Core setup failed with exit code $LASTEXITCODE." }
    if ($WasRunning -and -not $WithService) {
        & $TargetBin service start --env $EnvPath 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not restart the existing RuangKit Core service (exit code $LASTEXITCODE)." }
        Write-Host "[OK] Restarted existing RuangKitCore background service." -ForegroundColor Green
    }
    Write-Host "[OK] Random CORE_AUTH_TOKEN auto-generated. View anytime via: ruangkit-core env get --reveal CORE_AUTH_TOKEN" -ForegroundColor Green

    if ($NoTui -or $env:RUANGKIT_NO_TUI -eq "1") {
        Write-Host "[OK] Setup complete. Run 'ruangkit-core tui' anytime." -ForegroundColor Green
        return
    }

    Write-Host "[RuangKitCore] Launching interactive TUI (Tab [6] installs Mosquitto, Zigbee2MQTT, service & updates)..." -ForegroundColor Cyan
    & $TargetBin tui
    if ($LASTEXITCODE -ne 0) { throw "RuangKit Core TUI exited with code $LASTEXITCODE." }
} finally {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
