import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import type { SqliteDatabase } from './database.js';

export class SecretStore {
  constructor(private readonly db: SqliteDatabase, private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('AES-256-GCM master key must be exactly 32 bytes');
  }
  put(value: string): string {
    const id = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const payload = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO secrets VALUES (?, ?, ?, ?)').run(id, payload, now, now);
    return id;
  }
  get(id: string): string | null {
    const row = this.db.prepare('SELECT ciphertext FROM secrets WHERE id = ?').get(id) as { ciphertext: Buffer } | undefined;
    if (!row) return null;
    const iv = row.ciphertext.subarray(0, 12), tag = row.ciphertext.subarray(12, 28), data = row.ciphertext.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }
  delete(id: string): void { this.db.prepare('DELETE FROM secrets WHERE id = ?').run(id); }
}
