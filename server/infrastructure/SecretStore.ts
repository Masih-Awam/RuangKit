import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const PREFIX = 'rksec:v1:';
const ephemeralTestKey = crypto.randomBytes(32);

export class SecretStore {
  private readonly key: Buffer;

  constructor(rawKey = process.env.RUANGKIT_SECRET_KEY || '') {
    if (!rawKey && process.env.NODE_ENV === 'production') {
      throw new Error('RUANGKIT_SECRET_KEY must be configured in production.');
    }
    const key = rawKey ? Buffer.from(rawKey, 'base64') : ephemeralTestKey;
    if (key.length !== 32) throw new Error('RUANGKIT_SECRET_KEY must be base64 encoded 32 bytes.');
    this.key = key;
  }

  encrypt(value: string): string {
    if (!value || value.startsWith(PREFIX)) return value;
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, nonce);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${PREFIX}${nonce.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${encrypted.toString('base64url')}`;
  }

  decrypt(value: string): string {
    if (!value || !value.startsWith(PREFIX)) return value;
    const [nonceText, tagText, bodyText] = value.slice(PREFIX.length).split(':');
    if (!nonceText || !tagText || !bodyText) throw new Error('Encrypted secret has an invalid format.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(nonceText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(bodyText, 'base64url')), decipher.final()]).toString('utf8');
  }

  migrateColumn(db: DatabaseSync, table: 'core_nodes' | 'cloud_mqtt_config' | 'jwks_keys', column: string): void {
    if (!['token', 'username', 'password', 'private_jwk_json'].includes(column)) throw new Error('Invalid secret column.');
    const rows = db.prepare(`SELECT rowid AS row_id, ${column} AS secret FROM ${table} WHERE ${column} != ''`).all() as Array<{ row_id: number; secret: string }>;
    const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    for (const row of rows) {
      if (row.secret.startsWith(PREFIX)) continue;
      update.run(this.encrypt(row.secret), row.row_id);
    }
  }
}
