import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildMacAppLauncher,
  createTarGz,
  createTarGzAsync,
  createZip,
  createZipAsync,
  isPathWithin,
  type ArchiveEntry,
} from './coreInstaller/archive.ts';
import {
  BINARY_TARGETS,
  PACKAGE_DEFS,
  type ClickablePackageResult,
  type CoreBinaryTarget,
  type CoreInstallerManifest,
  type CoreInstallerPackage,
  type PackageDef,
} from './coreInstaller/packages.ts';
import {
  EXCLUDED_DIR_NAMES,
  SAFE_BINARY_NAME_RE,
  SAFE_DEB_NAME_RE,
  isAllowedCoreBundleFile,
  normalizeAssetBaseUrl,
  parseCargoPackageVersion,
  sanitizeOrigin,
  sanitizePublicMqttUrl,
} from './coreInstaller/validation.ts';

export {
  parseCargoPackageVersion,
  sanitizeOrigin,
  sanitizePublicMqttUrl,
} from './coreInstaller/validation.ts';
export type {
  CoreBinaryTarget,
  CoreInstallerManifest,
  CoreInstallerPackage,
} from './coreInstaller/packages.ts';

export class CoreInstallerService {
  private readonly workspaceRoot: string;
  private readonly coreDir: string;
  private readonly distDir: string;
  private readonly installerDir: string;
  private readonly releasedAt: string;
  private readonly publicAssetBaseUrl: string;
  private readonly explicitReleaseTag: string;
  private readonly hashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  private readonly bundleCache = new Map<string, { signature: string; result: { filename: string; contentType: string; buffer: Buffer } }>();
  private readonly packageCache = new Map<string, { signature: string; result: ClickablePackageResult }>();
  private readonly bundleBuilds = new Map<string, Promise<{ filename: string; contentType: string; buffer: Buffer }>>();
  private readonly packageBuilds = new Map<string, Promise<ClickablePackageResult | null>>();

  constructor(workspaceRoot: string, options: { publicAssetBaseUrl?: string; releaseTag?: string } = {}) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.coreDir = path.resolve(this.workspaceRoot, 'ruangkit-core');
    this.distDir = path.resolve(this.coreDir, 'dist');
    this.installerDir = path.resolve(this.coreDir, 'installer');
    this.releasedAt = new Date().toISOString();
    this.publicAssetBaseUrl = normalizeAssetBaseUrl(options.publicAssetBaseUrl || '');
    this.explicitReleaseTag = (options.releaseTag || process.env.CORE_INSTALLER_RELEASE_TAG || '').trim();
  }

  getPublicAssetBaseUrl(): string {
    return this.publicAssetBaseUrl;
  }

  getCoreVersion(): string {
    try {
      const cargoPath = path.resolve(this.coreDir, 'Cargo.toml');
      const cargoText = fs.readFileSync(cargoPath, 'utf8');
      const version = parseCargoPackageVersion(cargoText);
      if (version) return version;
    } catch {
      // fall back to the last verified package version when Cargo.toml is absent
    }
    return '1.3.0';
  }

  getReleaseTag(): string {
    const SAFE_TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
    if (SAFE_TAG_RE.test(this.explicitReleaseTag)) {
      return this.explicitReleaseTag;
    }
    if (fs.existsSync(path.join(this.workspaceRoot, '.git'))) {
      try {
        const tag = execFileSync('git', ['-C', this.workspaceRoot, 'describe', '--tags', '--abbrev=0'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (SAFE_TAG_RE.test(tag)) return tag;
      } catch {
        // No matching git tag; fall back to Cargo.toml version
      }
    }
    return `v${this.getCoreVersion()}`;
  }

  private getFileMeta(filePath: string): { sizeBytes: number; sha256: string } {
    const stat = fs.statSync(filePath);
    const cached = this.hashCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { sizeBytes: cached.size, sha256: cached.sha256 };
    }
    const bytes = fs.readFileSync(filePath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    this.hashCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256 });
    return { sizeBytes: stat.size, sha256 };
  }

  resolveBinaryAsset(filename: string): string | null {
    const clean = filename.trim();
    if (!SAFE_BINARY_NAME_RE.test(clean)) {
      return null;
    }
    const candidate = path.resolve(this.distDir, clean);
    if (!candidate.startsWith(this.distDir + path.sep)) {
      return null;
    }
    try {
      const realDistDir = fs.realpathSync(this.distDir);
      const realCandidate = fs.realpathSync(candidate);
      if (!isPathWithin(realDistDir, realCandidate)) return null;
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  private resolveDebAsset(version: string, arch: 'amd64' | 'arm64'): string | null {
    const clean = `ruangkit-core_${version}_${arch}.deb`;
    if (!SAFE_DEB_NAME_RE.test(clean)) return null;
    const candidate = path.resolve(this.distDir, clean);
    if (!candidate.startsWith(this.distDir + path.sep)) return null;
    try {
      const realDistDir = fs.realpathSync(this.distDir);
      const realCandidate = fs.realpathSync(candidate);
      if (!isPathWithin(realDistDir, realCandidate)) return null;
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  private packageFilename(def: PackageDef, version: string): string {
    switch (def.format) {
      case 'exe':
        return `RuangKitCore-Setup-windows-${def.arch}.exe`;
      case 'app':
        return `RuangKitCore-Installer-macOS-${def.arch}.zip`;
      case 'deb':
        return `ruangkit-core_${version}_${def.arch}.deb`;
      case 'setup':
        return `RuangKitCore-Setup-linux-${def.arch}`;
    }
  }

  buildClickablePackage(
    packageId: string,
    origin: string,
    cloudMqttBrokerUrl?: string
  ): ClickablePackageResult | null {
    const def = PACKAGE_DEFS.find((p) => p.id === packageId.trim());
    if (!def) return null;
    const version = this.getCoreVersion();
    const filename = this.packageFilename(def, version);

    if (def.format === 'deb' && def.debArch) {
      const debPath = this.resolveDebAsset(version, def.debArch);
      if (!debPath) return null;
      return {
        kind: 'file',
        filePath: debPath,
        filename,
        contentType: 'application/vnd.debian.binary-package',
      };
    }

    const binPath = this.resolveBinaryAsset(def.sourceBinary);
    if (!binPath) return null;

    if (def.format === 'exe') {
      return {
        kind: 'file',
        filePath: binPath,
        filename,
        contentType: 'application/vnd.microsoft.portable-executable',
      };
    }

    if (def.format === 'setup') {
      return {
        kind: 'file',
        filePath: binPath,
        filename,
        contentType: 'application/octet-stream',
      };
    }

    // macOS clickable .app bundle inside .zip (contains real Mach-O binary + seeded installer-config.json)
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const binStat = fs.statSync(binPath);
    const packageKey = `${packageId}|${cleanOrigin}|${cleanMqtt}`;
    const packageSignature = `${binStat.size}:${binStat.mtimeMs}:${version}`;
    const cachedPackage = this.packageCache.get(packageKey);
    if (cachedPackage?.signature === packageSignature) return cachedPackage.result;
    const binBytes = fs.readFileSync(binPath);
    const nowSec = Math.floor(Date.now() / 1000);

    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Install RuangKitCore</string>
  <key>CFBundleDisplayName</key><string>Install RuangKitCore</string>
  <key>CFBundleIdentifier</key><string>io.ruangkit.core.installer</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>InstallRuangKitCore</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict>
</plist>
`;

    const launcher = buildMacAppLauncher();

    const seedJson = JSON.stringify(
      {
        cloudBaseUrl: cleanOrigin,
        cloudMqttUrl: cleanMqtt,
      },
      null,
      2
    );

    const zipBuf = createZip([
      {
        relPath: 'Install RuangKitCore.app/Contents/Info.plist',
        content: Buffer.from(plist, 'utf8'),
        mode: 0o644,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore',
        content: Buffer.from(launcher, 'utf8'),
        mode: 0o755,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/Resources/installer-config.json',
        content: Buffer.from(seedJson, 'utf8'),
        mode: 0o644,
        mtimeSec: nowSec,
      },
      {
        relPath: 'Install RuangKitCore.app/Contents/Resources/ruangkit-core',
        content: binBytes,
        mode: 0o755,
        mtimeSec: nowSec,
      },
    ]);

    const result: ClickablePackageResult = {
      kind: 'buffer',
      buffer: zipBuf,
      filename,
      contentType: 'application/zip',
    };
    this.packageCache.set(packageKey, { signature: packageSignature, result });
    return result;
  }

  async buildClickablePackageAsync(
    packageId: string,
    origin: string,
    cloudMqttBrokerUrl?: string
  ): Promise<ClickablePackageResult | null> {
    const def = PACKAGE_DEFS.find((candidate) => candidate.id === packageId.trim());
    if (!def || def.format !== 'app') return this.buildClickablePackage(packageId, origin, cloudMqttBrokerUrl);
    const version = this.getCoreVersion();
    const filename = this.packageFilename(def, version);
    const binPath = this.resolveBinaryAsset(def.sourceBinary);
    if (!binPath) return null;
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const stat = await fs.promises.stat(binPath);
    const key = `${packageId}|${cleanOrigin}|${cleanMqtt}`;
    const signature = `${stat.size}:${stat.mtimeMs}:${version}`;
    const cached = this.packageCache.get(key);
    if (cached?.signature === signature) return cached.result;
    const buildKey = `${key}|${signature}`;
    const existingBuild = this.packageBuilds.get(buildKey);
    if (existingBuild) return existingBuild;
    const build = (async (): Promise<ClickablePackageResult> => {
      const binBytes = await fs.promises.readFile(binPath);
      const nowSec = Math.floor(Date.now() / 1000);
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>Install RuangKitCore</string><key>CFBundleDisplayName</key><string>Install RuangKitCore</string><key>CFBundleIdentifier</key><string>io.ruangkit.core.installer</string><key>CFBundleVersion</key><string>${version}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>InstallRuangKitCore</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`;
      const launcher = buildMacAppLauncher();
      const config = Buffer.from(JSON.stringify({ cloudBaseUrl: cleanOrigin, cloudMqttUrl: cleanMqtt }, null, 2));
      const buffer = await createZipAsync([
        { relPath: 'Install RuangKitCore.app/Contents/Info.plist', content: Buffer.from(plist), mode: 0o644, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore', content: Buffer.from(launcher), mode: 0o755, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/Resources/installer-config.json', content: config, mode: 0o644, mtimeSec: nowSec },
        { relPath: 'Install RuangKitCore.app/Contents/Resources/ruangkit-core', content: binBytes, mode: 0o755, mtimeSec: nowSec },
      ]);
      const result: ClickablePackageResult = { kind: 'buffer', buffer, filename, contentType: 'application/zip' };
      this.packageCache.set(key, { signature, result });
      return result;
    })();
    this.packageBuilds.set(buildKey, build);
    try {
      return await build;
    } finally {
      if (this.packageBuilds.get(buildKey) === build) this.packageBuilds.delete(buildKey);
    }
  }

  getManifest(origin: string, cloudMqttBrokerUrl?: string, assetBaseUrlOverride?: string): CoreInstallerManifest {
    const base = origin.replace(/\/+$/, '');
    const safeMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const version = this.getCoreVersion();
    const assetBase = normalizeAssetBaseUrl(assetBaseUrlOverride ?? this.publicAssetBaseUrl);

    const binaries: CoreBinaryTarget[] = BINARY_TARGETS.map((target) => {
      const resolved = this.resolveBinaryAsset(target.filename);
      const url = assetBase
        ? `${assetBase}/binaries/${target.filename}`
        : `/api/installer/core/binary/${target.filename}`;
      if (!resolved) {
        return {
          os: target.os,
          arch: target.arch,
          filename: target.filename,
          available: false,
          url,
        };
      }
      const meta = this.getFileMeta(resolved);
      return {
        os: target.os,
        arch: target.arch,
        filename: target.filename,
        available: true,
        url,
        sizeBytes: meta.sizeBytes,
        sha256: meta.sha256,
      };
    });

    const packages: CoreInstallerPackage[] = PACKAGE_DEFS.map((def) => {
      const filename = this.packageFilename(def, version);
      const url = assetBase
        ? `${assetBase}/packages/${filename}`
        : `/api/installer/core/package/${def.id}`;
      let resolved: string | null = null;
      if (def.format === 'deb' && def.debArch) {
        resolved = this.resolveDebAsset(version, def.debArch);
      } else {
        resolved = this.resolveBinaryAsset(def.sourceBinary);
      }
      if (!resolved) {
        return {
          id: def.id,
          os: def.os,
          arch: def.arch,
          label: def.label,
          format: def.format,
          filename,
          available: false,
          primary: def.primary,
          url,
        };
      }
      const stat = fs.statSync(resolved);
      const estSize = def.format === 'app' ? Math.round(stat.size * 0.42) : stat.size;
      return {
        id: def.id,
        os: def.os,
        arch: def.arch,
        label: def.label,
        format: def.format,
        filename,
        available: true,
        primary: def.primary,
        url,
        sizeBytes: estSize,
      };
    });

    const prebuiltAvailableCount = binaries.filter((b) => b.available).length;
    const releaseTag = this.getReleaseTag();
    const manifestVersion = releaseTag.replace(/^v/, '');
    const unixScriptUrl = assetBase ? `${assetBase}/install.sh` : `${base}/api/installer/core/install.sh`;
    const windowsScriptUrl = assetBase ? `${assetBase}/install.ps1` : `${base}/api/installer/core/install.ps1`;

    return {
      version: manifestVersion,
      releasedAt: this.releasedAt,
      cloudBaseUrl: base,
      cloudMqttUrl: safeMqtt,
      ...(assetBase ? { assetBaseUrl: assetBase } : {}),
      prebuiltAvailableCount,
      scripts: {
        unix: assetBase ? unixScriptUrl : '/api/installer/core/install.sh',
        windows: assetBase ? windowsScriptUrl : '/api/installer/core/install.ps1',
      },
      commands: {
        unix: `curl -fsSL ${unixScriptUrl} | sh -s -- --version ${releaseTag}`,
        windows: `& ([scriptblock]::Create((irm ${windowsScriptUrl}))) -Version ${releaseTag}`,
      },
      bundleTarGzUrl: assetBase
        ? `${assetBase}/ruangkit-core-${releaseTag}.tar.gz`
        : '/api/installer/core/bundle?format=tar.gz',
      bundleZipUrl: assetBase
        ? `${assetBase}/ruangkit-core-${releaseTag}.zip`
        : '/api/installer/core/bundle?format=zip',
      packages,
      binaries,
    };
  }

  renderInstallScript(
    target: 'sh' | 'ps1',
    origin: string,
    cloudMqttBrokerUrl?: string,
    assetBaseUrlOverride?: string
  ): string {
    const file = target === 'sh' ? 'install.sh' : 'install.ps1';
    const scriptPath = path.resolve(this.installerDir, file);
    if (!scriptPath.startsWith(this.installerDir + path.sep)) {
      throw new Error('Invalid installer script path.');
    }
    const raw = fs.readFileSync(scriptPath, 'utf8');
    const cleanOrigin = origin.replace(/\/+$/, '');
    const cleanMqtt = sanitizePublicMqttUrl(cloudMqttBrokerUrl);
    const cleanAssetBase = normalizeAssetBaseUrl(assetBaseUrlOverride ?? this.publicAssetBaseUrl);
    return raw
      .replaceAll('__RUANGKIT_CLOUD_URL__', cleanOrigin)
      .replaceAll('__RUANGKIT_CLOUD_MQTT_URL__', cleanMqtt)
      .replaceAll('__RUANGKIT_ASSET_BASE_URL__', cleanAssetBase);
  }

  private collectCoreFiles(): ArchiveEntry[] {
    const entries: ArchiveEntry[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = fs.realpathSync(this.coreDir);
    } catch {
      return entries;
    }
    const walk = (dir: string) => {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const abs = path.resolve(dir, item.name);
        if (!abs.startsWith(this.coreDir + path.sep)) continue;
        if (item.isDirectory()) {
          if (EXCLUDED_DIR_NAMES.has(item.name)) continue;
          walk(abs);
          continue;
        }
        if (!item.isFile()) continue;
        if (!isAllowedCoreBundleFile(item.name)) continue;
        let realFile: string;
        try {
          realFile = fs.realpathSync(abs);
        } catch {
          continue;
        }
        if (!isPathWithin(realCoreDir, realFile)) continue;
        const rel = path.relative(realCoreDir, realFile).replace(/\\/g, '/');
        const stat = fs.statSync(realFile);
        if (!stat.isFile()) continue;
        const content = fs.readFileSync(realFile);
        const mode = rel.endsWith('.sh') ? 0o755 : 0o644;
        entries.push({
          relPath: `ruangkit-core/${rel}`,
          content,
          mode,
          mtimeSec: Math.floor(stat.mtimeMs / 1000),
        });
      }
    };
    walk(this.coreDir);
    return entries;
  }

  private async collectCoreFilesAsync(): Promise<ArchiveEntry[]> {
    const entries: ArchiveEntry[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = await fs.promises.realpath(this.coreDir);
    } catch {
      return entries;
    }
    const walk = async (dir: string): Promise<void> => {
      const items = await fs.promises.readdir(dir, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const abs = path.resolve(dir, item.name);
        if (!abs.startsWith(this.coreDir + path.sep)) continue;
        if (item.isDirectory()) {
          if (!EXCLUDED_DIR_NAMES.has(item.name)) await walk(abs);
          continue;
        }
        if (!item.isFile() || !isAllowedCoreBundleFile(item.name)) continue;
        let realFile: string;
        try {
          realFile = await fs.promises.realpath(abs);
        } catch {
          continue;
        }
        if (!isPathWithin(realCoreDir, realFile)) continue;
        const rel = path.relative(realCoreDir, realFile).replace(/\\/g, '/');
        const stat = await fs.promises.stat(realFile);
        if (!stat.isFile()) continue;
        entries.push({
          relPath: `ruangkit-core/${rel}`,
          content: await fs.promises.readFile(realFile),
          mode: rel.endsWith('.sh') ? 0o755 : 0o644,
          mtimeSec: Math.floor(stat.mtimeMs / 1000),
        });
      }
    };
    await walk(this.coreDir);
    return entries;
  }

  buildCoreBundle(format: 'tar.gz' | 'zip'): { filename: string; contentType: string; buffer: Buffer } {
    const signature = this.getCoreFilesSignature();
    const cached = this.bundleCache.get(format);
    if (cached?.signature === signature) return cached.result;
    const version = this.getCoreVersion();
    const entries = this.collectCoreFiles();
    const result = format === 'zip'
      ? { filename: `ruangkit-core-v${version}.zip`, contentType: 'application/zip', buffer: createZip(entries) }
      : { filename: `ruangkit-core-v${version}.tar.gz`, contentType: 'application/gzip', buffer: createTarGz(entries) };
    this.bundleCache.set(format, { signature, result });
    return result;
  }

  async buildCoreBundleAsync(format: 'tar.gz' | 'zip'): Promise<{ filename: string; contentType: string; buffer: Buffer }> {
    const signature = await this.getCoreFilesSignatureAsync();
    const cached = this.bundleCache.get(format);
    if (cached?.signature === signature) return cached.result;
    const buildKey = `${format}|${signature}`;
    const existingBuild = this.bundleBuilds.get(buildKey);
    if (existingBuild) return existingBuild;
    const build = (async () => {
      const version = this.getCoreVersion();
      const entries = await this.collectCoreFilesAsync();
      const result = format === 'zip'
        ? { filename: `ruangkit-core-v${version}.zip`, contentType: 'application/zip', buffer: await createZipAsync(entries) }
        : { filename: `ruangkit-core-v${version}.tar.gz`, contentType: 'application/gzip', buffer: await createTarGzAsync(entries) };
      this.bundleCache.set(format, { signature, result });
      return result;
    })();
    this.bundleBuilds.set(buildKey, build);
    try {
      return await build;
    } finally {
      if (this.bundleBuilds.get(buildKey) === build) this.bundleBuilds.delete(buildKey);
    }
  }

  private getCoreFilesSignature(): string {
    const rows: string[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = fs.realpathSync(this.coreDir);
    } catch {
      return '';
    }
    const walk = (dir: string) => {
      let files: fs.Dirent[];
      try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      files.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of files) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        try {
          if (entry.isDirectory()) {
            if (!EXCLUDED_DIR_NAMES.has(entry.name)) walk(full);
            continue;
          }
          if (!entry.isFile() || !isAllowedCoreBundleFile(entry.name)) continue;
          const realFile = fs.realpathSync(full);
          if (!isPathWithin(realCoreDir, realFile)) continue;
          const stat = fs.statSync(realFile);
          if (stat.isFile()) rows.push(`${path.relative(realCoreDir, realFile)}:${stat.size}:${stat.mtimeMs}`);
        } catch { /* file was removed during scan */ }
      }
    };
    walk(this.coreDir);
    return rows.join('|');
  }

  private async getCoreFilesSignatureAsync(): Promise<string> {
    const rows: string[] = [];
    let realCoreDir: string;
    try {
      realCoreDir = await fs.promises.realpath(this.coreDir);
    } catch {
      return '';
    }
    const walk = async (dir: string): Promise<void> => {
      let items: fs.Dirent[];
      try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        const full = path.join(dir, item.name);
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          if (!EXCLUDED_DIR_NAMES.has(item.name)) await walk(full);
        } else if (item.isFile() && isAllowedCoreBundleFile(item.name)) {
          try {
            const realFile = await fs.promises.realpath(full);
            if (!isPathWithin(realCoreDir, realFile)) continue;
            const stat = await fs.promises.stat(realFile);
            if (stat.isFile()) rows.push(`${path.relative(realCoreDir, realFile)}:${stat.size}:${stat.mtimeMs}`);
          } catch {
            // The file may have been removed or replaced during the scan.
          }
        }
      }
    };
    await walk(this.coreDir);
    return rows.join('|');
  }
}
