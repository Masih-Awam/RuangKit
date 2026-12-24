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
} from '../../../../server/infrastructure/CoreInstallerService.ts';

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
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'internal', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'sub.dir'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'ruangkit-core', 'internal', 'domain', 'models.go'),
      'package domain\nconst CoreVersion = "2.1.0"\n'
    );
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

  it('sanitizes origins and public MQTT URLs safely', () => {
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

  it('reads the package version only inside the Cargo package table', () => {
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
    expect(emptySvc.getCoreVersion()).toBe('1.3.0');
    expect(emptySvc.getPublicAssetBaseUrl()).toBe('');
    expect(emptySvc.resolveBinaryAsset('../escape')).toBeNull();
    expect(emptySvc.buildClickablePackage('unknown-pkg', 'https://a.test')).toBeNull();
    expect(emptySvc.buildClickablePackage('windows-amd64-exe', 'https://a.test')).toBeNull();
    expect(emptySvc.buildClickablePackage('linux-amd64-deb', 'https://a.test')).toBeNull();
    const mEmpty = emptySvc.getManifest('https://a.test/', 'mqtt://u:p@b.test');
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

    // resolveDebAsset invalid version & path escape
    fs.writeFileSync(
      path.join(ws, 'ruangkit-core', 'internal', 'domain', 'models.go'),
      'package domain\nconst CoreVersion = "bad ver"\n'
    );
    expect(svc.buildClickablePackage('linux-amd64-deb', 'https://cloud.example.com')).toBeNull();
    fs.writeFileSync(
      path.join(ws, 'ruangkit-core', 'internal', 'domain', 'models.go'),
      'package domain\nconst CoreVersion = "2.1.0"\n'
    );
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
});
