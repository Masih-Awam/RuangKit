import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  CoreInstallerService,
  sanitizeOrigin,
  sanitizePublicMqttUrl,
  parseCargoPackageVersion,
} from '../../../src/features/installer/CoreInstallerService.ts';

describe('server/infrastructure/CoreInstallerService', () => {
  const temps: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const dir of temps) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    temps.length = 0;
  });

  function makeTempWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-inst-'));
    temps.push(dir);
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'installer'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'sub.dir'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'ruangkit-core', 'Cargo.toml'),
      '[package]\nname = "ruangkit-core"\nversion = "2.1.0"\n'
    );
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'src', 'main.rs'), 'fn main() {}\n');
    fs.writeFileSync(
      path.join(dir, 'ruangkit-core', 'installer', 'install.sh'),
      'echo __RUANGKIT_CLOUD_URL__ __RUANGKIT_CLOUD_MQTT_URL__ __RUANGKIT_ASSET_BASE_URL__'
    );
    fs.writeFileSync(
      path.join(dir, 'ruangkit-core', 'installer', 'install.ps1'),
      'Write-Host __RUANGKIT_CLOUD_URL__ __RUANGKIT_CLOUD_MQTT_URL__ __RUANGKIT_ASSET_BASE_URL__'
    );
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'run.sh'), '#!/bin/sh\necho ok\n');
    const deepDir = path.join(
      dir,
      'ruangkit-core',
      'very_long_directory_name_segment_one',
      'very_long_directory_name_segment_two',
      'very_long_directory_name_segment_three'
    );
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, 'long_file_name_inside_deep_folder.txt'), 'hello world');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', '.env.local'), 'SECRET=2');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', '.env.example'), 'EXAMPLE=1');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'debug.log'), 'log');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'app.db'), 'db');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'node_modules', 'skip.js'), 'skip');
    try {
      fs.symlinkSync(
        path.join(dir, 'ruangkit-core', 'run.sh'),
        path.join(dir, 'ruangkit-core', 'symlink.sh')
      );
    } catch {
      // ignore if symlinks unsupported
    }
    return dir;
  }

  function extractZipEntry(archive: Buffer, expectedName: string): Buffer | undefined {
    let offset = 0;
    while (offset + 30 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
      const method = archive.readUInt16LE(offset + 8);
      const compressedSize = archive.readUInt32LE(offset + 18);
      const nameLength = archive.readUInt16LE(offset + 26);
      const extraLength = archive.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const dataStart = nameStart + nameLength + extraLength;
      const name = archive.subarray(nameStart, nameStart + nameLength).toString('utf8');
      const compressed = archive.subarray(dataStart, dataStart + compressedSize);
      if (name === expectedName) {
        if (method === 0) return Buffer.from(compressed);
        if (method === 8) return zlib.inflateRawSync(compressed);
        throw new Error(`Unexpected ZIP compression method ${method}`);
      }
      offset = dataStart + compressedSize;
    }
    return undefined;
  }

  function zipEntryNames(archive: Buffer): string[] {
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
      const compressedSize = archive.readUInt32LE(offset + 18);
      const nameLength = archive.readUInt16LE(offset + 26);
      const extraLength = archive.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const dataStart = nameStart + nameLength + extraLength;
      names.push(archive.subarray(nameStart, nameStart + nameLength).toString('utf8'));
      offset = dataStart + compressedSize;
    }
    return names;
  }

  it('sanitizes origins and public MQTT URLs safely', async () => {
    expect(
      sanitizeOrigin({
        forwardedProto: ['https, http'],
        forwardedHost: 'cloud.example.com:8443',
      })
    ).toBe('https://cloud.example.com:8443');
    expect(
      sanitizeOrigin({
        protocol: 'http',
        host: '../bad..host',
        fallbackPort: 4000,
      })
    ).toBe('http://127.0.0.1:4000');
    expect(sanitizeOrigin({ forwardedHost: 'evil.com;rm -rf /', fallbackPort: 3000 })).toBe(
      'http://127.0.0.1:3000'
    );
    expect(sanitizeOrigin({})).toBe('http://127.0.0.1:3000');

    expect(sanitizePublicMqttUrl()).toBe('');
    expect(sanitizePublicMqttUrl('relative/path')).toBe('');
    expect(sanitizePublicMqttUrl('https://bad.url')).toBe('');
    expect(sanitizePublicMqttUrl('mqtts://user:pass@broker.test:8883')).toBe('');
    expect(sanitizePublicMqttUrl('mqtts://broker.test:8883')).toBe('mqtts://broker.test:8883');
    expect(sanitizePublicMqttUrl('not valid spaces')).toBe('');

    const RealUrl = globalThis.URL;
    vi.stubGlobal(
      'URL',
      class FakeCredUrl {
        protocol = 'mqtts:';
        username = 'user';
        password = '';
        constructor(_raw: string) {}
      } as unknown as typeof URL
    );
    expect(sanitizePublicMqttUrl('mqtts://broker.test:8883')).toBe('');
    vi.stubGlobal('URL', RealUrl);
  });

  it('reads the package version only inside the Cargo package table', async () => {
    expect(
      parseCargoPackageVersion(
        '[package]\nname="ruangkit-core"\nversion = "2.4.1"\n\n[dependencies]\nversion = "99.0.0"\n'
      )
    ).toBe('2.4.1');
    expect(parseCargoPackageVersion('[dependencies]\nversion = "99.0.0"')).toBeNull();
  });

  it('generates manifest, hashes, install scripts, packages, tar.gz/zip bundles, and blocks traversal', async () => {
    const emptyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-empty-'));
    temps.push(emptyWs);
    const emptySvc = new CoreInstallerService(emptyWs);
    expect(emptySvc.getCoreVersion()).toBe('1.3.0-rc.2');
    expect(emptySvc.getPublicAssetBaseUrl()).toBe('');
    expect(emptySvc.resolveBinaryAsset('../escape')).toBeNull();
    expect(emptySvc.buildClickablePackage('unknown-pkg', 'https://a.test')).toBeNull();
    expect(emptySvc.buildClickablePackage('windows-amd64-exe', 'https://a.test')).toBeNull();
    expect(emptySvc.buildClickablePackage('linux-amd64-deb', 'https://a.test')).toBeNull();
    const mEmpty = emptySvc.getManifest('https://a.test/', 'mqtt://u:p@b.test');
    expect(mEmpty.version).toBe('1.3.0-rc.2');
    expect(mEmpty.commands.unix).toContain('--version v1.3.0-rc.2');
    expect(mEmpty.commands.windows).toContain('-Version v1.3.0-rc.2');
    expect(mEmpty.packages.some((p) => p.filename === 'ruangkit-core_1.3.0-rc.2_amd64.deb')).toBe(true);
    expect(mEmpty.prebuiltAvailableCount).toBe(0);
    expect(mEmpty.cloudMqttUrl).toBe('');

    const ws = makeTempWorkspace();
    fs.writeFileSync(path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core-linux-amd64'), 'ELF-bin');
    fs.writeFileSync(
      path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core-darwin-arm64'),
      'MACH-O-bin'
    );
    fs.writeFileSync(
      path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core-windows-amd64.exe'),
      'PE-bin'
    );
    fs.writeFileSync(
      path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core_2.1.0_amd64.deb'),
      'DEB-bin'
    );
    fs.mkdirSync(path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core-linux-arm64'));
    fs.mkdirSync(path.join(ws, 'ruangkit-core', 'dist', 'ruangkit-core_2.1.0_arm64.deb'));
    fs.mkdirSync(path.join(ws, 'ruangkit-core', 'target', 'debug'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'ruangkit-core', 'target', 'debug', 'do-not-ship.bin'), 'BUILD_ARTIFACT');

    const svc = new CoreInstallerService(ws, {
      publicAssetBaseUrl: 'https://storage.googleapis.com/b/p/',
      releaseTag: 'v2.1.0',
    });
    expect(svc.getPublicAssetBaseUrl()).toBe('https://storage.googleapis.com/b/p');
    expect(svc.resolveBinaryAsset('ruangkit-core-linux-arm64')).toBeNull();

    const m1 = svc.getManifest('https://cloud.example.com/', 'mqtts://broker.test:8883');
    const m2 = svc.getManifest('https://cloud.example.com/', 'mqtts://broker.test:8883');
    expect(m1.version).toBe('2.1.0');
    expect(m1.prebuiltAvailableCount).toBe(3);
    expect(m2.binaries.find((b) => b.filename === 'ruangkit-core-linux-amd64')?.sha256).toBeTruthy();

    expect(
      svc.buildClickablePackage('windows-amd64-exe', 'https://cloud.example.com')?.kind
    ).toBe('file');
    expect(
      svc.buildClickablePackage('linux-amd64-setup', 'https://cloud.example.com')?.kind
    ).toBe('file');
    expect(svc.buildClickablePackage('linux-amd64-deb', 'https://cloud.example.com')?.kind).toBe(
      'file'
    );
    expect(svc.buildClickablePackage('linux-arm64-deb', 'https://cloud.example.com')).toBeNull();

    const macApp = svc.buildClickablePackage(
      'macos-arm64-app',
      'https://cloud.example.com',
      'mqtts://b.test'
    );
    expect(macApp?.kind).toBe('buffer');
    const deflateStreamSpy = vi.spyOn(zlib, 'createDeflateRaw');
    const oneShotDeflateSpy = vi.spyOn(zlib, 'deflateRaw');
    const concurrentRead = vi.spyOn(fs.promises, 'readFile');
    const [parallelPackageA, parallelPackageB] = await Promise.all([
      svc.buildClickablePackageAsync('macos-arm64-app', 'https://parallel-cloud.example.com', 'mqtts://b.test'),
      svc.buildClickablePackageAsync('macos-arm64-app', 'https://parallel-cloud.example.com', 'mqtts://b.test'),
    ]);
    expect(parallelPackageA).toBe(parallelPackageB);
    expect(concurrentRead).toHaveBeenCalledTimes(1);
    expect(deflateStreamSpy).toHaveBeenCalled();
    expect(oneShotDeflateSpy).not.toHaveBeenCalled();
    concurrentRead.mockRestore();
    const asyncMacApp = await svc.buildClickablePackageAsync('macos-arm64-app', 'https://cloud.example.com', 'mqtts://b.test');
    expect((await svc.buildClickablePackageAsync('macos-arm64-app', 'https://cloud.example.com', 'mqtts://b.test'))).toBe(asyncMacApp);
    expect(asyncMacApp?.kind).toBe('buffer');
    expect(svc.buildClickablePackage('macos-arm64-app', 'https://cloud.example.com', 'mqtts://b.test')).toBe(macApp);
    if (macApp?.kind === 'buffer') {
      expect(macApp.buffer[0]).toBe(0x50);
      expect(macApp.buffer[1]).toBe(0x4b);
      expect(
        macApp.buffer.toString('latin1').includes('Install RuangKitCore.app/Contents/Info.plist')
      ).toBe(true);
      const launcher = extractZipEntry(
        macApp.buffer,
        'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore'
      )?.toString('utf8');
      expect(launcher).toContain('on run argv');
      expect(launcher).toContain('quoted form of binPath');
      expect(launcher).toContain('quoted form of configPath');
      expect(launcher).toContain('"$BIN" "$CFG"');
      expect(launcher).not.toContain('CMD=');
      expect(launcher).not.toContain('osascript -e "tell application');
    }

    const sh = svc.renderInstallScript('sh', 'https://cloud.example.com/', 'mqtts://b.test');
    const ps1 = svc.renderInstallScript('ps1', 'https://cloud.example.com/', 'mqtts://b.test', '');
    expect(sh).toContain(
      'https://cloud.example.com mqtts://b.test https://storage.googleapis.com/b/p'
    );
    expect(ps1).toContain('https://cloud.example.com mqtts://b.test');

    const zipBundle = svc.buildCoreBundle('zip');
    expect(svc.buildCoreBundle('zip').buffer).toBe(zipBundle.buffer);
    const parallelBundleSvc = new CoreInstallerService(ws);
    const [parallelBundleA, parallelBundleB] = await Promise.all([
      parallelBundleSvc.buildCoreBundleAsync('zip'),
      parallelBundleSvc.buildCoreBundleAsync('zip'),
    ]);
    expect(parallelBundleA).toBe(parallelBundleB);
    const asyncZip = await svc.buildCoreBundleAsync('zip');
    expect((await svc.buildCoreBundleAsync('zip')).buffer).toBe(asyncZip.buffer);
    const gzipStreamSpy = vi.spyOn(zlib, 'createGzip');
    const oneShotGzipSpy = vi.spyOn(zlib, 'gzip');
    let timerRan = false;
    setImmediate(() => { timerRan = true; });
    const asyncTarGz = await svc.buildCoreBundleAsync('tar.gz');
    expect(timerRan).toBe(true);
    expect(gzipStreamSpy).toHaveBeenCalledTimes(1);
    expect(oneShotGzipSpy).not.toHaveBeenCalled();
    const tgzBundle = svc.buildCoreBundle('tar.gz');
    expect(zipBundle.filename).toBe('ruangkit-core-v2.1.0.zip');
    expect(tgzBundle.filename).toBe('ruangkit-core-v2.1.0.tar.gz');
    const tarRaw = zlib.gunzipSync(tgzBundle.buffer).toString('utf8');
    expect(tarRaw).toContain('ruangkit-core/run.sh');
    expect(tarRaw).not.toContain('ruangkit-core/target/');
    expect(tarRaw).not.toContain('ruangkit-core/.env\0');
    expect(zlib.gunzipSync(asyncTarGz.buffer).toString('utf8')).toContain('ruangkit-core/run.sh');

    // Guard path-resolution escape branches
    const realResolve = path.resolve;
    const resolveSpy = vi.spyOn(path, 'resolve').mockReturnValueOnce('/outside/dist-escape');
    expect(svc.resolveBinaryAsset('ruangkit-core-linux-amd64')).toBeNull();
    resolveSpy.mockRestore();

    const resolveSpy2 = vi.spyOn(path, 'resolve').mockReturnValueOnce('/outside/script-escape');
    expect(() => svc.renderInstallScript('sh', 'https://cloud.example.com')).toThrow(
      'Invalid installer script path.'
    );
    resolveSpy2.mockRestore();

    // resolveDebAsset falls back to default release tag when explicit releaseTag is invalid (no 2.1.0 deb match)
    const badTagSvc = new CoreInstallerService(ws, { releaseTag: 'bad ver' });
    expect(badTagSvc.getReleaseTag()).toBe('v1.3.0-rc.2');
    expect(badTagSvc.buildClickablePackage('linux-amd64-deb', 'https://cloud.example.com')).toBeNull();
    const longSubDir = path.join(ws, 'ruangkit-core', 'd1234567890', 'd1234567890', 'd1234567890', 'd1234567890', 'd1234567890');
    fs.mkdirSync(longSubDir, { recursive: true });
    fs.writeFileSync(path.join(longSubDir, 'ustar-prefix-test-file-name-over-100-bytes-total-length.txt'), 'ustar');
    const tooDeepDir = path.join(ws, 'ruangkit-core', 'p'.repeat(80), 'q'.repeat(80));
    fs.mkdirSync(tooDeepDir, { recursive: true });
    fs.writeFileSync(path.join(tooDeepDir, 'too-long-prefix.txt'), 'a'.repeat(512));

    expect(svc.buildCoreBundle('tar.gz').buffer.length).toBeGreaterThan(0);

    const debEscapeSpy = vi.spyOn(path, 'resolve').mockImplementation((...args) => {
      if (args[args.length - 1] === 'ruangkit-core_2.1.0_amd64.deb') return '/outside/deb-escape';
      return realResolve(...args);
    });
    expect(svc.buildClickablePackage('linux-amd64-deb', 'https://cloud.example.com')).toBeNull();
    debEscapeSpy.mockRestore();

    // collectCoreFiles skips non-file dirents & outside paths
    const origReaddirSync = fs.readdirSync;
    const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementationOnce((() => [
      {
        name: 'escaped.txt',
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
      },
      {
        name: 'fifo-sock',
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => false,
      },
    ]) as unknown as typeof fs.readdirSync);
    const resolveWalkSpy = vi.spyOn(path, 'resolve').mockImplementation((...args) => {
      if (args[args.length - 1] === 'escaped.txt') return '/outside/walk-escape';
      return realResolve(...args);
    });
    expect(svc.buildCoreBundle('zip').buffer.length).toBeGreaterThan(0);
    readdirSpy.mockRestore();
    resolveWalkSpy.mockRestore();
    expect(fs.readdirSync).toBe(origReaddirSync);

    expect(path.resolve).toBe(realResolve);
  });

  it('rejects unsafe asset base URLs before manifest or script substitution', async () => {
    const ws = makeTempWorkspace();
    const svc = new CoreInstallerService(ws);
    for (const unsafe of [
      'javascript:alert(1)',
      'https://user@assets.example.test',
      'https://assets.example.test/path?download=1',
      'https://assets.example.test/$(touch-pwned)',
      'https://assets.example.test/$(touch%20pwned)',
      'http://assets.example.test',
    ]) {
      expect(() => svc.getManifest('https://cloud.example.test', undefined, unsafe)).toThrow(
        'Invalid asset base URL'
      );
      expect(() => svc.renderInstallScript('sh', 'https://cloud.example.test', undefined, unsafe)).toThrow(
        'Invalid asset base URL'
      );
    }
    expect(() => new CoreInstallerService(ws, { publicAssetBaseUrl: 'https://assets.example.test/$(touch)' })).toThrow(
      'Invalid asset base URL'
    );
  });

  it('keeps macOS launcher paths out of AppleScript source when workspace paths contain shell metacharacters', async () => {
    const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-inst-special-'));
    temps.push(tempParent);
    const workspace = path.join(tempParent, 'root " $(touch pwned) `');
    const dist = path.join(workspace, 'ruangkit-core', 'dist');
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, 'ruangkit-core-darwin-arm64'), 'MACH-O-bin');

    const svc = new CoreInstallerService(workspace);
    const result = svc.buildClickablePackage('macos-arm64-app', 'https://cloud.example.test');
    expect(result?.kind).toBe('buffer');
    if (result?.kind !== 'buffer') return;
    const launcher = extractZipEntry(
      result.buffer,
      'Install RuangKitCore.app/Contents/MacOS/InstallRuangKitCore'
    )?.toString('utf8');
    expect(launcher).toContain('on run argv');
    expect(launcher).toContain('quoted form of binPath');
    expect(launcher).toContain('quoted form of configPath');
    expect(launcher).toContain('"$BIN" "$CFG"');
    expect(launcher).not.toContain('pwned');
  });

  it('includes only source allowlist files and excludes keys, certificates, backups, and credentials', () => {
    const ws = makeTempWorkspace();
    const coreDir = path.join(ws, 'ruangkit-core');
    const secretFiles = [
      'private.pem',
      'private.key',
      'identity.p12',
      'identity.pfx',
      'trust.jks',
      'database.bak',
      'service-account.json',
      'credentials.toml',
      'private-config.conf',
      'private-config.yml',
      'runtime.json',
      'tokens.txt',
    ];
    for (const filename of secretFiles) {
      fs.writeFileSync(path.join(coreDir, filename), 'secret-content');
    }
    fs.mkdirSync(path.join(coreDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(coreDir, 'src', 'safe.rs'), 'fn safe() {}');
    fs.writeFileSync(path.join(coreDir, 'src', 'secret_store.rs'), 'fn store() {}');
    const outsideSource = path.join(ws, 'outside-source.rs');
    fs.writeFileSync(outsideSource, 'OUTSIDE_SECRET_SOURCE');
    try {
      fs.symlinkSync(outsideSource, path.join(coreDir, 'outside-source.rs'));
    } catch {
      // Some Windows CI hosts do not grant unprivileged symlink creation.
    }

    const svc = new CoreInstallerService(ws);
    const names = zipEntryNames(svc.buildCoreBundle('zip').buffer);
    expect(names).toContain('ruangkit-core/src/safe.rs');
    expect(names).toContain('ruangkit-core/src/secret_store.rs');
    expect(names).toContain('ruangkit-core/.env.example');
    expect(names).not.toContain('ruangkit-core/outside-source.rs');
    for (const filename of secretFiles) {
      expect(names).not.toContain(`ruangkit-core/${filename}`);
    }
  });

  it('rejects binary and DEB symlinks that resolve outside dist', async () => {
    const ws = makeTempWorkspace();
    const dist = path.join(ws, 'ruangkit-core', 'dist');
    const outsideBinary = path.join(ws, 'outside-binary');
    const outsideDeb = path.join(ws, 'outside-deb');
    fs.writeFileSync(outsideBinary, 'secret binary');
    fs.writeFileSync(outsideDeb, 'secret deb');
    try {
      fs.symlinkSync(outsideBinary, path.join(dist, 'ruangkit-core-linux-amd64'));
      fs.symlinkSync(outsideDeb, path.join(dist, 'ruangkit-core_2.1.0_amd64.deb'));
    } catch {
      return;
    }
    const svc = new CoreInstallerService(ws);
    expect(svc.resolveBinaryAsset('ruangkit-core-linux-amd64')).toBeNull();
    expect(svc.buildClickablePackage('linux-amd64-deb', 'https://cloud.example.test')).toBeNull();
  });
});
