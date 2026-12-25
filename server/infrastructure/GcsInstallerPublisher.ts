import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CoreInstallerService } from './CoreInstallerService.ts';
import { GoogleAuth } from 'google-auth-library';
import { fetchServiceAccountAccessToken, getGoogleAccessToken, readServiceAccount, type ServiceAccountKey } from './GcsServiceAccountAuth.ts';

export interface GcsPublishResult {
  publicBaseUrl: string;
  uploadedObjects: string[];
  prebuiltCount: number;
}

const DEFAULT_BUCKET = 'ruangkit-public-installers';
const DEFAULT_PREFIX = 'ruangkit-core';

export class GcsInstallerPublisher {
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly serviceAccountPath: string;

  constructor(options: { bucket?: string; prefix?: string; workspaceRoot?: string; serviceAccountPath?: string } = {}) {
    this.bucket = (options.bucket || process.env.GCS_INSTALLER_BUCKET || DEFAULT_BUCKET).trim().replace(/^gs:\/\//i, '').replace(/\/+$/, '');
    this.prefix = (options.prefix ?? DEFAULT_PREFIX).trim().replace(/^\/+|\/+$/g, '');
    this.serviceAccountPath = options.serviceAccountPath || process.env.GOOGLE_APPLICATION_CREDENTIALS || '';
  }

  getPublicBaseUrl(): string {
    return this.prefix
      ? `https://storage.googleapis.com/${this.bucket}/${this.prefix}`
      : `https://storage.googleapis.com/${this.bucket}`;
  }

  private findServiceAccount(): ServiceAccountKey | null {
    return readServiceAccount(this.serviceAccountPath);
  }

  hasServiceAccount(): boolean {
    return this.findServiceAccount() !== null || this.isAdcEnabled();
  }

  private isAdcEnabled(): boolean { return process.env.NODE_ENV === 'production' && process.env.GCS_USE_ADC !== 'false'; }

  private loadServiceAccount(): ServiceAccountKey | undefined {
    const sa = this.findServiceAccount();
    if (!sa && !this.isAdcEnabled()) {
      throw new Error('No GCP service account JSON file found in workspace root.');
    }
    return sa || undefined;
  }

  private async fetchAccessToken(sa?: ServiceAccountKey): Promise<string> {
    if (!sa) {
      return getGoogleAccessToken();
    }
    return (await fetchServiceAccountAccessToken(sa)).token;
  }

  private async ensureBucket(token: string, projectId?: string): Promise<void> {
    const check = await fetch(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (check.ok) return;
    if (check.status !== 404) {
      throw new Error(`Unable to inspect bucket ${this.bucket} (HTTP ${check.status}).`);
    }
    if (!projectId) {
      throw new Error(`Bucket ${this.bucket} not found and service account has no project_id.`);
    }
    const create = await fetch(
      `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(projectId)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: this.bucket,
          location: 'ASIA-SOUTHEAST2',
          cors: [
            {
              origin: ['*'],
              method: ['GET', 'HEAD', 'OPTIONS'],
              responseHeader: ['Content-Type', 'ETag'],
              maxAgeSeconds: 3600,
            },
          ],
        }),
      }
    );
    if (!create.ok) {
      throw new Error(`Failed to create bucket ${this.bucket} (HTTP ${create.status}): ${await create.text()}`);
    }
  }

  private objectName(rel: string): string {
    const clean = rel.replace(/^\/+/, '');
    return this.prefix ? `${this.prefix}/${clean}` : clean;
  }

  private async uploadPublicObject(
    token: string,
    relName: string,
    body: Buffer | string,
    contentType: string,
    cacheControl = 'no-cache, max-age=0'
  ): Promise<string> {
    const fullName = this.objectName(relName);
    const url =
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o` +
      `?uploadType=multipart&predefinedAcl=publicRead`;

    const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    const boundary = `rk_gcs_${crypto.randomBytes(12).toString('hex')}`;
    const metadataPart = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify({ name: fullName, contentType, cacheControl })}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
      'utf8'
    );
    const endPart = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const multipartBody = Buffer.concat([metadataPart, bytes, endPart]);

    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(multipartBody.length),
      },
      body: new Uint8Array(multipartBody),
    });

    if (!resp.ok) {
      throw new Error(`Failed to upload ${fullName} (HTTP ${resp.status}): ${await resp.text()}`);
    }
    return `https://storage.googleapis.com/${this.bucket}/${fullName}`;
  }

  async publishAll(
    installer: CoreInstallerService,
    options: { cloudUrl?: string; cloudMqttUrl?: string } = {}
  ): Promise<GcsPublishResult> {
    const sa = this.loadServiceAccount();
    const token = await this.fetchAccessToken(sa);
    const projectId = sa ? sa.project_id : await new GoogleAuth().getProjectId();
    await this.ensureBucket(token, projectId);

    const publicBaseUrl = this.getPublicBaseUrl();
    const cloudUrl = (options.cloudUrl || '').trim();
    const cloudMqttUrl = (options.cloudMqttUrl || '').trim();
    const manifest = installer.getManifest(cloudUrl, cloudMqttUrl, publicBaseUrl);

    const uploadedObjects: string[] = [];

    const zipBundle = installer.buildCoreBundle('zip');
    uploadedObjects.push(
      await this.uploadPublicObject(token, zipBundle.filename, zipBundle.buffer, zipBundle.contentType, 'no-cache, max-age=0')
    );

    const tgzBundle = installer.buildCoreBundle('tar.gz');
    uploadedObjects.push(
      await this.uploadPublicObject(token, tgzBundle.filename, tgzBundle.buffer, tgzBundle.contentType, 'no-cache, max-age=0')
    );

    const ps1 = installer.renderInstallScript('ps1', cloudUrl, cloudMqttUrl, publicBaseUrl);
    uploadedObjects.push(
      await this.uploadPublicObject(token, 'install.ps1', ps1, 'text/plain; charset=utf-8', 'no-cache, max-age=0')
    );

    const sh = installer.renderInstallScript('sh', cloudUrl, cloudMqttUrl, publicBaseUrl);
    uploadedObjects.push(
      await this.uploadPublicObject(token, 'install.sh', sh, 'text/x-shellscript; charset=utf-8', 'no-cache, max-age=0')
    );

    for (const bin of manifest.binaries) {
      if (!bin.available) continue;
      const resolved = installer.resolveBinaryAsset(bin.filename);
      if (!resolved) continue;
      uploadedObjects.push(
        await this.uploadPublicObject(
          token,
          `binaries/${bin.filename}`,
          fs.readFileSync(resolved),
          'application/octet-stream',
          'no-cache, max-age=0'
        )
      );
    }

    for (const pkg of manifest.packages) {
      if (!pkg.available) continue;
      const built = installer.buildClickablePackage(pkg.id, cloudUrl || publicBaseUrl, cloudMqttUrl);
      if (!built) continue;
      const payload = built.kind === 'file' ? fs.readFileSync(built.filePath) : built.buffer;
      uploadedObjects.push(
        await this.uploadPublicObject(
          token,
          `packages/${built.filename}`,
          payload,
          built.contentType,
          'no-cache, max-age=0'
        )
      );
    }

    uploadedObjects.push(
      await this.uploadPublicObject(
        token,
        'manifest.json',
        JSON.stringify(manifest, null, 2),
        'application/json; charset=utf-8',
        'no-cache, max-age=0'
      )
    );

    return {
      publicBaseUrl,
      uploadedObjects,
      prebuiltCount: manifest.prebuiltAvailableCount,
    };
  }
}
