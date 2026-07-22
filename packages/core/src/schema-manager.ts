import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { schemaFieldSchema, type SchemaField } from '@activesource/shared';
import type { SqliteDatabase } from './database.js';
import { CoreError } from './errors.js';

export function validateSchema(fields: SchemaField[]): SchemaField[] {
  const parsed = z.array(schemaFieldSchema).min(1).parse(fields);
  const keys = new Set<string>();
  for (const field of parsed) {
    if (keys.has(field.key)) throw new CoreError('VALIDATION_ERROR', `Duplicate field key: ${field.key}`);
    keys.add(field.key);
  }
  return parsed;
}

export function validateInstance(fields: SchemaField[], data: Record<string, unknown>): void {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of fields) {
    let value: z.ZodTypeAny = f.type === 'string' ? z.string() : f.type === 'number' ? z.number() : z.boolean();
    if (!f.required) value = value.optional();
    shape[f.key] = value;
  }
  z.object(shape).strict().parse(data);
}

export class SchemaManager {
  constructor(private readonly db: SqliteDatabase) {}
  evolve(datasourceId: string, nextFields: SchemaField[], confirmFieldDeletion = false): void {
    const row = this.db.prepare('SELECT builtin, schema_version, schema_json FROM datasources WHERE id = ?').get(datasourceId) as { builtin: number; schema_version: number; schema_json: string } | undefined;
    if (!row) throw new CoreError('NOT_FOUND', 'Datasource not found');
    if (row.builtin) throw new CoreError('BUILTIN_PROTECTED', 'Builtin datasource schema is immutable');
    const next = validateSchema(nextFields), previous = JSON.parse(row.schema_json) as SchemaField[];
    const oldByKey = new Map(previous.map((f) => [f.key, f]));
    const nextByKey = new Map(next.map((f) => [f.key, f]));
    for (const old of previous) {
      const current = nextByKey.get(old.key);
      if (!current) continue;
      if (current.type !== old.type || current.secret !== old.secret) throw new CoreError('SCHEMA_EVOLUTION_DENIED', `Field ${old.key} type and secret attributes are immutable`);
    }
    const removed = previous.filter((f) => !nextByKey.has(f.key));
    if (removed.length && !confirmFieldDeletion) throw new CoreError('SCHEMA_EVOLUTION_DENIED', 'Field deletion requires confirmation');
    const count = (this.db.prepare('SELECT COUNT(*) count FROM datasource_instances WHERE datasource_id = ?').get(datasourceId) as { count: number }).count;
    if (count && next.some((f) => !oldByKey.has(f.key) && f.required)) throw new CoreError('SCHEMA_EVOLUTION_DENIED', 'Required fields may only be added to an empty datasource');
    if (count && next.some((field) => field.required && oldByKey.get(field.key)?.required === false)) {
      throw new CoreError('SCHEMA_EVOLUTION_DENIED', 'Optional fields may only become required in an empty datasource');
    }
    const now = new Date().toISOString(), nextVersion = row.schema_version + 1;
    this.db.transaction(() => {
      for (const removedField of removed) this.removeFieldValues(datasourceId, removedField);
      this.db.prepare('UPDATE datasources SET schema_json = ?, schema_version = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), nextVersion, now, datasourceId);
      this.db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), datasourceId, row.schema_version, nextVersion, JSON.stringify({ previous, next }), now);
    })();
  }
  private removeFieldValues(datasourceId: string, field: SchemaField): void {
    const rows = this.db.prepare('SELECT id, data_json, secrets_json FROM datasource_instances WHERE datasource_id = ?').all(datasourceId) as Array<{ id: string; data_json: string; secrets_json: string }>;
    for (const row of rows) {
      const data = JSON.parse(row.data_json) as Record<string, unknown>, refs = JSON.parse(row.secrets_json) as Record<string, string>;
      delete data[field.key];
      const secretId = refs[field.key];
      if (secretId) { this.db.prepare('DELETE FROM secrets WHERE id = ?').run(secretId); delete refs[field.key]; }
      this.db.prepare('UPDATE datasource_instances SET data_json = ?, secrets_json = ? WHERE id = ?').run(JSON.stringify(data), JSON.stringify(refs), row.id);
    }
  }
}
