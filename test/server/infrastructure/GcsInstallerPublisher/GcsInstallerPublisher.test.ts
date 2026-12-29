import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CoreInstallerService } from '../../../../server/infrastructure/CoreInstallerService.ts';
import { GcsInstallerPublisher } from '../../../../server/infrastructure/GcsInstallerPublisher.ts';

function makeRsaServiceAccount(projectId?: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    type: 'service_account',
    client_email: 'sa@project.iam.gserviceaccount.com',
    private_key: privateKey,
    ...(projectId ? { project_id: projectId } : {}),
  };
}

describe('server/infrastructure/GcsInstallerPublisher', () => {
  const temps: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of temps) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    temps.length = 0;
  });

  function mkTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-gcspub-'));
    temps.push(dir);
    return dir;
  }

  it('rejects when workspace or service account is missing and handles empty prefix', async () => {
    const dir = mkTempDir();
    const pub = new GcsInstallerPublisher({
      bucket: 'gs://my-bucket/',
      prefix: '',
      workspaceRoot: path.join(dir, 'nope'),
    });
    expect(pub.getPublicBaseUrl()).toBe('https://storage.googleapis.com/my-bucket');
    expect(pub.hasServiceAccount()).toBe(false);

    const installer = new CoreInstallerService(dir);
    await expect(pub.publishAll(installer)).rejects.toThrow('No GCP service account');

    const defaultPub = new GcsInstallerPublisher();
    expect(defaultPub.getPublicBaseUrl()).toContain('ruangkit-public-installers/ruangkit-core');
  });

  it('covers bucket checks, creation errors, OAuth fallbacks, null asset guards, and full publishAll', async () => {
    const dir = mkTempDir();
    const saPath = path.join(dir, 'zzz-gcp-sa.json');
    fs.writeFileSync(path.join(dir, 'README.txt'), 'not-json');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{bad');
    fs.writeFileSync(path.join(dir, 'skip.json'), '{"type":"other"}');
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    fs.mkdirSync(path.join(dir, 'dir.json'));
    fs.writeFileSync(saPath, JSON.stringify(makeRsaServiceAccount()));

    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'installer'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'ruangkit-core', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'ruangkit-core', 'Cargo.toml'),
      '[package]\nname = "ruangkit-core"\nversion = "1.3.0"\n'
    );
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'src', 'main.rs'), 'fn main() {}\n');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'installer', 'install.sh'), 'sh');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'installer', 'install.ps1'), 'ps1');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'dist', 'ruangkit-core-linux-amd64'), 'ELF');
    fs.writeFileSync(path.join(dir, 'ruangkit-core', 'dist', 'ruangkit-core-darwin-arm64'), 'MACHO');

    const installer = new CoreInstallerService(dir);
    const pub = new GcsInstallerPublisher({ bucket: 'test-bucket', prefix: 'rk', workspaceRoot: dir, serviceAccountPath: saPath });
    expect(pub.getPublicBaseUrl()).toBe('https://storage.googleapis.com/test-bucket/rk');
    expect(pub.hasServiceAccount()).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    );
    await expect(pub.publishAll(installer)).rejects.toThrow('GCS OAuth token error');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error_description: 'denied' }), { status: 403 })
    );
    await expect(pub.publishAll(installer)).rejects.toThrow('denied');

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    await expect(pub.publishAll(installer)).rejects.toThrow('unknown');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
    );
    fetchSpy.mockResolvedValueOnce(new Response('err', { status: 500 }));
    await expect(pub.publishAll(installer)).rejects.toThrow('Unable to inspect bucket');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
    );
    fetchSpy.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    await expect(pub.publishAll(installer)).rejects.toThrow('service account has no project_id');

    fs.writeFileSync(saPath, JSON.stringify(makeRsaServiceAccount('proj-1')));
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
    );
    fetchSpy.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    fetchSpy.mockResolvedValueOnce(new Response('quota', { status: 403 }));
    await expect(pub.publishAll(installer)).rejects.toThrow('Failed to create bucket');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
    );
    fetchSpy.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    fetchSpy.mockResolvedValueOnce(new Response('denied', { status: 403 }));
    await expect(pub.publishAll(installer)).rejects.toThrow('Failed to upload');

    // Mock full success including empty-prefix upload & null binary/package race guard
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    const pubNoPrefix = new GcsInstallerPublisher({
      bucket: 'test-bucket',
      prefix: '',
      workspaceRoot: dir,
      serviceAccountPath: saPath,
    });
    const res1 = await pubNoPrefix.publishAll(installer);
    expect(res1.prebuiltCount).toBe(2);
    expect(res1.uploadedObjects[0]).toContain('https://storage.googleapis.com/test-bucket/');

    // Race condition guard: manifest reports assets available, then resolveBinaryAsset/buildClickablePackage return null during upload loop
    const manifestSnapshot = installer.getManifest(
      'https://cloud.example.com',
      'mqtts://broker.example.com',
      pub.getPublicBaseUrl()
    );
    vi.spyOn(installer, 'getManifest').mockReturnValueOnce(manifestSnapshot);
    vi.spyOn(installer, 'resolveBinaryAsset').mockImplementation(() => null);
    vi.spyOn(installer, 'buildClickablePackage').mockImplementation(() => null);
    const res2 = await pub.publishAll(installer, {
      cloudUrl: 'https://cloud.example.com',
      cloudMqttUrl: 'mqtts://broker.example.com',
    });
    // Only bundle zip, tar.gz, ps1, sh, manifest uploaded
    expect(res2.uploadedObjects).toHaveLength(5);
  }, 20000);
});
