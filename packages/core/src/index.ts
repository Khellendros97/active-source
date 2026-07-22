import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { openDatabase, type SqliteDatabase } from './database.js';
import { DatasourceRegistry } from './registry.js';
import { ArtifactRegistry } from './artifact-registry.js';
import { SchemaManager } from './schema-manager.js';
import { SecretStore } from './secret-store.js';
import { GenerationPipeline, type GenerationPipelineOptions } from './generation-pipeline.js';

export { CoreError } from './errors.js';
export { openDatabase, type SqliteDatabase } from './database.js';
export { DatasourceRegistry } from './registry.js';
export { SchemaManager, validateInstance, validateSchema } from './schema-manager.js';
export { SecretStore } from './secret-store.js';
export { ArtifactRegistry, type ArtifactWithBindings } from './artifact-registry.js';
export {
  GenerationPipeline,
  buildGenerationContext,
  parseDatasourceReferences,
  parseGeneratedFiles,
  validateGeneratedPath,
  type CommandResult,
  type CommandRunner,
  type GenerationPipelineOptions,
  type GenerationResult,
  type SmokeTester,
} from './generation-pipeline.js';

export interface CoreContext { db: SqliteDatabase; registry: DatasourceRegistry; schemas: SchemaManager; secrets: SecretStore; artifacts: ArtifactRegistry; createGenerationPipeline(options: Omit<GenerationPipelineOptions, 'db' | 'datasources' | 'artifacts'>): GenerationPipeline; close(): void }

export function createCore(options: { databasePath: string; masterKey: Buffer }): CoreContext {
  mkdirSync(dirname(resolve(options.databasePath)), { recursive: true });
  const db = openDatabase(options.databasePath), secrets = new SecretStore(db, options.masterKey);
  const registry = new DatasourceRegistry(db, secrets);
  const artifacts = new ArtifactRegistry(db, registry);
  return { db, secrets, registry, schemas: new SchemaManager(db), artifacts, createGenerationPipeline: (pipelineOptions) => new GenerationPipeline({ ...pipelineOptions, db, datasources: registry, artifacts }), close: () => db.close() };
}

export function loadMasterKey(dataDirectory: string, encodedKey = process.env.ACTIVESOURCE_MASTER_KEY): Buffer {
  if (encodedKey) {
    const key = Buffer.from(encodedKey, 'base64');
    if (key.length !== 32) throw new Error('ACTIVESOURCE_MASTER_KEY must be a base64-encoded 32-byte key');
    return key;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ACTIVESOURCE_MASTER_KEY is required in production');
  }
  const path = resolve(dataDirectory, 'master.key');
  try {
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64');
    if (key.length !== 32) throw new Error('invalid key length');
    return key;
  } catch (error) {
    if (error instanceof Error && !('code' in error && error.code === 'ENOENT')) throw error;
    mkdirSync(dataDirectory, { recursive: true });
    const key = randomBytes(32);
    writeFileSync(path, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
    return key;
  }
}
