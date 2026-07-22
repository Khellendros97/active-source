import { randomUUID } from 'node:crypto';
import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  Artifact,
  Datasource,
  GeneratedFiles,
  GenerationDatasourceContext,
  GenerationMessage,
  GenerationRequest,
  GenerationSession,
} from '@activesource/shared';
import { generatedFilesSchema } from '@activesource/shared';
import type { SqliteDatabase } from './database.js';
import type { DatasourceRegistry } from './registry.js';
import type { ArtifactRegistry, ArtifactWithBindings } from './artifact-registry.js';
import { CoreError } from './errors.js';

const BUILTIN_CAPABILITIES: Partial<Record<Datasource['kind'], string>> = {
  system_settings: 'Application settings records may be listed, created, updated, and deleted through the datasource SDK.',
  llm_provider: 'LLM provider configurations may be managed through the datasource SDK. API keys are secret and server-side only.',
  service_log: 'Runtime service logs may be queried and cleared. Records are runtime append-only.',
};
const SYSTEM_PROMPT = `You generate an ActiveSource artifact. Return only valid JSON in this exact shape: {"files":[{"path":"relative/path","content":"file contents"}]}. Do not use Markdown fences. Never include credentials or datasource instance field values. Keep the supplied template runnable and use @activesource/sdk for datasource access.`;
const execFileAsync = promisify(execFile);

export interface SmokeTester {
  testMcp(cwd: string): Promise<void>;
  testHttp(cwd: string): Promise<void>;
}

export interface CommandResult { stdout: string; stderr: string }
export type CommandRunner = (command: string, args: readonly string[], options: { cwd: string }) => Promise<CommandResult>;

export interface GenerationPipelineOptions {
  db: SqliteDatabase;
  datasources: DatasourceRegistry;
  artifacts: ArtifactRegistry;
  templatesDirectory: string;
  artifactsDirectory?: string;
  fetch?: typeof globalThis.fetch;
  commandRunner?: CommandRunner;
  smokeTester?: SmokeTester;
}

export interface GenerationResult {
  artifact: ArtifactWithBindings;
  session: GenerationSession;
  attempts: number;
  snapshot: string;
}

interface ProviderConfig { model: string; baseUrl: string; apiKey: string }
type SessionRow = { id: string; artifact_id: string; messages_json: string; created_at: string; updated_at: string };

export function parseDatasourceReferences(prompt: string, datasources: readonly Datasource[]): Datasource[] {
  const byName = new Map(datasources.map((datasource) => [datasource.name, datasource]));
  const referenced: Datasource[] = [];
  const seen = new Set<string>();
  const referencePattern = /@([^\s@,，。.!！?？;；:：()[\]{}]+)/gu;
  for (const match of prompt.matchAll(referencePattern)) {
    const name = match[1]!;
    const datasource = byName.get(name);
    if (!datasource) throw new CoreError('VALIDATION_ERROR', `Unknown datasource reference: @${name}`, { reference: name });
    if (!seen.has(datasource.id)) {
      seen.add(datasource.id);
      referenced.push(datasource);
    }
  }
  return referenced;
}

export function buildGenerationContext(datasources: DatasourceRegistry, bindings: readonly Datasource[]): GenerationDatasourceContext[] {
  return bindings.map((datasource) => {
    const capability = BUILTIN_CAPABILITIES[datasource.kind];
    return {
      id: datasource.id,
      name: datasource.name,
      kind: datasource.kind,
      description: datasource.description,
      schema: datasource.schema.map(({ key, label, type, secret, required, description }) => ({ key, label, type, secret, required, description })),
      instanceNames: datasources.listInstances(datasource.id).map((instance) => instance.name),
      ...(capability ? { capability } : {}),
    };
  });
}

export class GenerationPipeline {
  private readonly fetch: typeof globalThis.fetch;
  private readonly runCommand: CommandRunner;

  constructor(private readonly options: GenerationPipelineOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.runCommand = options.commandRunner ?? defaultCommandRunner;
  }

  async generate(request: GenerationRequest): Promise<GenerationResult> {
    const artifact = this.options.artifacts.get(request.artifactId);
    if (!artifact) throw new CoreError('NOT_FOUND', 'Artifact not found');
    const prompt = request.prompt ?? artifact.prompt;
    const references = parseDatasourceReferences(prompt, this.options.datasources.listDatasources());
    const provider = this.selectProvider();
    const context = buildGenerationContext(this.options.datasources, references);
    const messages: GenerationMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify({ task: prompt, artifact: { kind: artifact.kind, templateKey: artifact.templateKey }, datasources: context }) },
    ];
    const session = this.createSession(artifact.id, messages);
    this.options.artifacts.replaceBindings(artifact.id, references.map((datasource) => ({ datasourceId: datasource.id, alias: datasource.name })));
    this.options.artifacts.update(artifact.id, { status: 'building', error: null, prompt });

    const template = resolve(this.options.templatesDirectory, artifact.templateKey);
    await assertDirectory(template, `Template not found: ${artifact.templateKey}`);
    const artifactsRoot = resolve(this.options.artifactsDirectory ?? 'artifacts');
    const artifactDirectory = resolve(artifactsRoot, artifact.id);
    const relativeArtifactPath = relative(artifactsRoot, artifactDirectory);
    if (!relativeArtifactPath || relativeArtifactPath.startsWith(`..${sep}`) || relativeArtifactPath === '..') {
      throw new CoreError('VALIDATION_ERROR', 'Artifact path escapes the artifacts directory');
    }
    this.options.artifacts.update(artifact.id, { path: artifactDirectory });
    await rm(artifactDirectory, { recursive: true, force: true });
    await mkdir(dirname(artifactDirectory), { recursive: true });
    await cp(template, artifactDirectory, { recursive: true });

    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await this.complete(provider, messages);
        messages.push({ role: 'assistant', content: response });
        this.updateSession(session.id, messages);
        const files = parseGeneratedFiles(response);
        await writeGeneratedFiles(artifactDirectory, files);
        await this.runCommand('pnpm', ['install', '--ignore-workspace', '--no-frozen-lockfile'], { cwd: artifactDirectory });
        await this.runCommand('pnpm', ['build'], { cwd: artifactDirectory });
        if (this.options.smokeTester) {
          if (artifact.templateKey === 'mcp-service') await this.options.smokeTester.testMcp(artifactDirectory);
          else await this.options.smokeTester.testHttp(artifactDirectory);
        }
        const snapshot = await createGitSnapshot(artifactDirectory, this.runCommand, `generation ${session.id} attempt ${attempt}`);
        const ready = this.options.artifacts.update(artifact.id, { status: 'ready', error: null });
        return { artifact: ready, session: this.requireSession(session.id), attempts: attempt, snapshot };
      } catch (error) {
        lastError = error;
        if (attempt < 3) {
          messages.push({ role: 'user', content: `The generated artifact failed validation, build, or smoke testing. Repair it and return the complete files JSON again. Error:\n${errorText(error)}` });
          this.updateSession(session.id, messages);
        }
      }
    }
    const message = errorText(lastError);
    this.options.artifacts.update(artifact.id, { status: 'error', error: message });
    throw new CoreError('INTERNAL_ERROR', `Generation failed after 3 attempts: ${message}`);
  }

  listSessions(artifactId: string): GenerationSession[] {
    return (this.options.db.prepare('SELECT * FROM generation_sessions WHERE artifact_id=? ORDER BY created_at').all(artifactId) as SessionRow[]).map(sessionFrom);
  }

  getSession(id: string): GenerationSession | null {
    const row = this.options.db.prepare('SELECT * FROM generation_sessions WHERE id=?').get(id) as SessionRow | undefined;
    return row ? sessionFrom(row) : null;
  }

  private selectProvider(): ProviderConfig {
    const enabled = this.options.datasources.listInstances('ds_llm').filter((instance) => instance.data.enabled === true);
    if (enabled.length === 0) throw new CoreError('NOT_FOUND', 'No enabled LLM provider is configured');
    const instance = enabled[0]!;
    const model = instance.data.model;
    const baseUrl = instance.data.baseUrl;
    if (typeof model !== 'string' || !model.trim() || typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new CoreError('VALIDATION_ERROR', `Enabled LLM provider ${instance.name} is missing model or baseUrl`);
    }
    const apiKey = this.options.datasources.resolveSecrets('ds_llm', instance.name, ['apiKey']).apiKey;
    if (!apiKey) throw new CoreError('VALIDATION_ERROR', `Enabled LLM provider ${instance.name} is missing apiKey`);
    return { model, baseUrl, apiKey };
  }

  private async complete(provider: ProviderConfig, messages: readonly GenerationMessage[]): Promise<string> {
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const response = await this.fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: provider.model, messages, response_format: { type: 'json_object' } }),
    });
    if (!response.ok) throw new Error(`LLM provider returned HTTP ${response.status}: ${await response.text()}`);
    const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content) throw new Error('LLM provider response did not contain choices[0].message.content');
    return content;
  }

  private createSession(artifactId: string, messages: GenerationMessage[]): GenerationSession {
    const id = randomUUID(), now = new Date().toISOString();
    this.options.db.prepare('INSERT INTO generation_sessions VALUES (?,?,?,?,?)').run(id, artifactId, JSON.stringify(messages), now, now);
    return this.requireSession(id);
  }

  private updateSession(id: string, messages: GenerationMessage[]): void {
    this.options.db.prepare('UPDATE generation_sessions SET messages_json=?,updated_at=? WHERE id=?').run(JSON.stringify(messages), new Date().toISOString(), id);
  }

  private requireSession(id: string): GenerationSession {
    const session = this.getSession(id);
    if (!session) throw new CoreError('NOT_FOUND', 'Generation session not found');
    return session;
  }
}

export function parseGeneratedFiles(content: string): GeneratedFiles {
  let value: unknown;
  try { value = JSON.parse(content); } catch { throw new CoreError('VALIDATION_ERROR', 'LLM response is not valid JSON'); }
  const parsed = generatedFilesSchema.safeParse(value);
  if (!parsed.success) throw new CoreError('VALIDATION_ERROR', 'LLM response does not match the generated files schema', parsed.error.flatten());
  const seen = new Set<string>();
  for (const file of parsed.data.files) {
    validateGeneratedPath(file.path);
    if (seen.has(file.path)) throw new CoreError('VALIDATION_ERROR', `Duplicate generated file path: ${file.path}`);
    seen.add(file.path);
  }
  return parsed.data;
}

export function validateGeneratedPath(path: string): void {
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0')) throw new CoreError('VALIDATION_ERROR', `Unsafe generated file path: ${path}`);
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) throw new CoreError('VALIDATION_ERROR', `Unsafe generated file path: ${path}`);
}

async function writeGeneratedFiles(root: string, generated: GeneratedFiles): Promise<void> {
  const absoluteRoot = resolve(root);
  for (const file of generated.files) {
    validateGeneratedPath(file.path);
    const destination = resolve(absoluteRoot, ...file.path.split('/'));
    const rel = relative(absoluteRoot, destination);
    if (rel.startsWith(`..${sep}`) || rel === '..') throw new CoreError('VALIDATION_ERROR', `Unsafe generated file path: ${file.path}`);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.content, 'utf8');
  }
}

async function assertDirectory(path: string, message: string): Promise<void> {
  try { if ((await stat(path)).isDirectory()) return; } catch { /* handled below */ }
  throw new CoreError('NOT_FOUND', message);
}

async function createGitSnapshot(cwd: string, runner: CommandRunner, message: string): Promise<string> {
  await runner('git', ['init'], { cwd });
  await runner('git', ['config', 'user.name', 'ActiveSource'], { cwd });
  await runner('git', ['config', 'user.email', 'activesource@localhost'], { cwd });
  await runner('git', ['add', '--all', '--', '.', ':!node_modules', ':!.next', ':!dist', ':!vendor/sdk/dist'], { cwd });
  await runner('git', ['commit', '--allow-empty', '-m', message], { cwd });
  return (await runner('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim();
}

const sessionFrom = (row: SessionRow): GenerationSession => ({ id: row.id, artifactId: row.artifact_id, messages: JSON.parse(row.messages_json) as GenerationMessage[], createdAt: row.created_at, updatedAt: row.updated_at });
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

const defaultCommandRunner: CommandRunner = async (command, args, options) => {
  try {
    const result = await execFileAsync(command, [...args], { cwd: options.cwd, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string };
    throw new Error(`${command} ${args.join(' ')} failed: ${failure.stderr || failure.stdout || failure.message}`);
  }
};
