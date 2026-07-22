import Database from 'better-sqlite3';

const ddl = `
CREATE TABLE IF NOT EXISTS datasource_folders (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0, builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS datasources (id TEXT PRIMARY KEY, folder_id TEXT NULL REFERENCES datasource_folders(id) ON DELETE RESTRICT, kind TEXT NOT NULL CHECK(kind IN ('custom','system_settings','llm_provider','service_log')), builtin INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '', schema_version INTEGER NOT NULL DEFAULT 1, schema_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS datasource_instances (id TEXT PRIMARY KEY, datasource_id TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE, name TEXT NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', secrets_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(datasource_id,name));
CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, ciphertext BLOB NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('service','app')), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL, template_key TEXT NOT NULL CHECK(template_key IN ('mcp-service','next-app')), path TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN ('building','ready','running','stopped','error')), port INTEGER NULL, error TEXT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifact_bindings (artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, datasource_id TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE, alias TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(artifact_id,datasource_id), UNIQUE(artifact_id,alias));
CREATE TABLE IF NOT EXISTS generation_sessions (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, messages_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, datasource_id TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE, from_version INTEGER NOT NULL, to_version INTEGER NOT NULL, operation_json TEXT NOT NULL, created_at TEXT NOT NULL);
`;

export type SqliteDatabase = Database.Database;
export function openDatabase(path: string): SqliteDatabase {
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.exec(ddl);
  seedBuiltins(db);
  return db;
}

const field = (key: string, label: string, type: 'string' | 'number' | 'boolean', secret = false, required = true) => ({ key, label, type, secret, required, description: '' });
const builtins = [
  ['ds_system', 'system_settings', '系统设置', [field('key','键','string'), field('value','值','string'), field('scope','作用域','string'), field('description','说明','string',false,false)]],
  ['ds_llm', 'llm_provider', 'llm provider', [field('provider','供应商','string'), field('model','模型','string'), field('baseUrl','基础 URL','string'), field('apiKey','API Key','string',true), field('enabled','启用','boolean')]],
  ['ds_logs', 'service_log', '服务日志', [field('service','服务','string'), field('level','级别','string'), field('message','消息','string'), field('timestamp','时间','string'), field('traceId','追踪 ID','string',false,false)]],
] as const;

function seedBuiltins(db: SqliteDatabase): void {
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO datasource_folders VALUES (?, ?, 0, 1, ?, ?)').run('folder_builtin', '系统内置', now, now);
    const insert = db.prepare('INSERT OR IGNORE INTO datasources VALUES (?, ?, ?, 1, ?, ?, 1, ?, ?, ?)');
    for (const [id, kind, name, schema] of builtins) insert.run(id, 'folder_builtin', kind, name, '', JSON.stringify(schema), now, now);
  })();
}
