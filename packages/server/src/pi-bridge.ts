import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, resolve, sep } from 'node:path';
import { buildGenerationContext, CoreError, type CoreContext } from '@activesource/core';
import {
  createAgentSession,
  createBashToolDefinition,
  defineTool,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
  type BashSpawnContext,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export interface BuildEvent {
  type: string;
  seq?: number;
  ts?: string;
  sessionId?: string;
  [key: string]: unknown;
}
export type BuildEventListener = (event: BuildEvent) => void;

export interface BuildSessionInfo {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  busy: boolean;
  active: boolean;
  messageCount: number;
}

export interface PiBridgeOptions {
  core: CoreContext;
  templatesDirectory: string;
  artifactsDirectory: string;
  agentDir: string;
  coreUrl: string;
}

interface ProviderSelection {
  provider: string;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  instanceName: string;
}

interface TemplateMeta {
  key: string;
  kind?: string;
  name?: string;
  description?: string;
  entry?: string;
  build?: string;
  smoke?: string;
}

interface ArtifactBuild {
  artifactId: string;
  dir: string;
  templateKey: string;
}

interface SessionEntry {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  piSession: AgentSession | null;
  starting: Promise<AgentSession> | null;
  log: BuildEvent[];
  seq: number;
  busy: boolean;
  titled: boolean;
  builds: ArtifactBuild[];
}

const LOG_LIMIT = 4000;
const TITLE_LENGTH = 24;

const AGENTS_CONTRACT = `# ActiveSource 构建工作台

你是 ActiveSource 的构建 agent。本目录（artifacts/）是所有产物的根目录，每个产物一个子目录。

## 平台工具

- list_templates：查询可用构建模板（含 kind、入口、构建与冒烟标准）。
- list_datasources：查询数据源列表（id、名称、kind、描述）。
- get_datasource_schema：按 id 或名称查询数据表的 Schema、实例名称列表与内置能力说明。
- list_artifacts：查询已有产物（服务/应用）及其数据源绑定。
- create_artifact：创建产物——按模板脚手架生成 artifacts/<id>/ 并建立数据源绑定。构建期凭证会自动注入，无需也不允许手动获取。

## 构建流程约定

1. 先用 list_datasources / get_datasource_schema 了解数据，用 list_templates 选型，再 create_artifact。
2. 只在 create_artifact 返回的产物目录内写代码；除阅读模板与 AGENTS.md 外，不要读取 artifacts/ 之外的文件，禁止访问 .data/ 目录与任何 SQLite 数据库。
3. 平台能力一律通过上述工具获取——它们是工具调用，不是 CLI；禁止尝试 npx @activesource/cli 之类的命令。
3. 数据源访问一律使用模板内置的 @activesource/sdk：useDatasource({ name: '<数据源名>' })。listInstances/getInstance 永不返回敏感字段；resolveSecrets 只能在 Next.js route handler / server action 等服务端代码中调用，敏感值不得进入浏览器 bundle 或响应体。
4. ACTIVESOURCE_CORE_URL / ACTIVESOURCE_ARTIFACT_TOKEN 会在产物目录内执行 bash 时自动注入。严禁打印、记录或硬编码这些值。
5. 依赖安装与构建：优先 pnpm install && pnpm build；若 pnpm 不可用，使用 npx --yes pnpm@10.13.1（如 npx --yes pnpm@10.13.1 install）。
6. 构建完成后必须冒烟：自行选择空闲端口设置 PORT 启动应用，用 curl 验证页面与数据接口返回正常，再汇报结果。
`;

export class PiBridge {
  private readonly sessions = new Map<string, SessionEntry>();
  private activeId: string;
  private readonly listeners = new Set<BuildEventListener>();
  private readonly buildTokens = new Map<string, { artifactId: string; token: string }>();

  constructor(private readonly options: PiBridgeOptions) {
    const first = this.newEntry();
    this.activeId = first.id;
  }

  status(): { configured: boolean; provider: string | null; model: string | null; busy: boolean; activeSessionId: string } {
    const busy = this.active().busy;
    try {
      const provider = this.selectProvider();
      return { configured: true, provider: provider.instanceName, model: provider.modelId, busy, activeSessionId: this.activeId };
    } catch {
      return { configured: false, provider: null, model: null, busy, activeSessionId: this.activeId };
    }
  }

  listSessions(): BuildSessionInfo[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => this.info(entry));
  }

  createSession(): BuildSessionInfo {
    const entry = this.newEntry();
    this.activeId = entry.id;
    this.broadcast({ type: 'session_switched', sessionId: entry.id, busy: false });
    this.broadcast({ type: 'sessions_changed' });
    return this.info(entry);
  }

  activateSession(id: string): void {
    const entry = this.sessions.get(id);
    if (!entry) throw new CoreError('NOT_FOUND', '会话不存在');
    if (id === this.activeId) return;
    this.activeId = id;
    this.broadcast({ type: 'session_switched', sessionId: id, busy: entry.busy });
    for (const event of entry.log) this.broadcast(event);
    this.broadcast({ type: 'sessions_changed' });
  }

  async deleteSession(id: string): Promise<void> {
    const entry = this.sessions.get(id);
    if (!entry) throw new CoreError('NOT_FOUND', '会话不存在');
    this.sessions.delete(id);
    if (entry.piSession) {
      try {
        await entry.piSession.abort();
      } catch {
        // 忽略中止失败，继续销毁
      }
      entry.piSession.dispose();
    }
    if (this.activeId === id) {
      const rest = [...this.sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const next = rest[0] ?? this.newEntry();
      this.activeId = next.id;
      this.broadcast({ type: 'session_switched', sessionId: next.id, busy: next.busy });
      for (const event of next.log) this.broadcast(event);
    }
    this.broadcast({ type: 'sessions_changed' });
  }

  subscribe(listener: BuildEventListener): () => void {
    const entry = this.active();
    listener({ type: 'session_switched', sessionId: entry.id, busy: entry.busy, ts: new Date().toISOString() });
    for (const event of entry.log) listener(event);
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async ensureReady(): Promise<void> {
    await this.ensureSession(this.active());
  }

  async prompt(text: string): Promise<void> {
    const entry = this.active();
    if (entry.busy) throw new CoreError('CONFLICT', '上一条消息仍在处理中');
    const session = await this.ensureSession(entry);
    entry.busy = true;
    entry.updatedAt = new Date().toISOString();
    if (!entry.titled) {
      entry.title = text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH)}…` : text;
      entry.titled = true;
    }
    this.emit(entry, { type: 'user_message', text });
    this.broadcast({ type: 'sessions_changed' });
    try {
      await session.prompt(text);
    } catch (error) {
      this.emit(entry, { type: 'bridge_error', message: errorText(error) });
    } finally {
      entry.busy = false;
      entry.updatedAt = new Date().toISOString();
      this.broadcast({ type: 'sessions_changed' });
    }
  }

  async abort(): Promise<void> {
    await this.active().piSession?.abort();
  }

  private active(): SessionEntry {
    const entry = this.sessions.get(this.activeId);
    if (!entry) throw new CoreError('INTERNAL_ERROR', '当前会话不存在');
    return entry;
  }

  private newEntry(): SessionEntry {
    const now = new Date().toISOString();
    const entry: SessionEntry = {
      id: randomUUID(),
      title: '新会话',
      createdAt: now,
      updatedAt: now,
      piSession: null,
      starting: null,
      log: [],
      seq: 0,
      busy: false,
      titled: false,
      builds: [],
    };
    this.sessions.set(entry.id, entry);
    return entry;
  }

  private info(entry: SessionEntry): BuildSessionInfo {
    return {
      id: entry.id,
      title: entry.title,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      busy: entry.busy,
      active: entry.id === this.activeId,
      messageCount: entry.log.filter((event) => event.type === 'user_message').length,
    };
  }

  private emit(entry: SessionEntry, event: BuildEvent): void {
    const stamped: BuildEvent = { ...event, seq: ++entry.seq, ts: new Date().toISOString(), sessionId: entry.id };
    entry.log.push(stamped);
    if (entry.log.length > LOG_LIMIT) entry.log.splice(0, entry.log.length - LOG_LIMIT);
    if (entry.id === this.activeId) this.broadcast(stamped);
    if (event.type === 'agent_end') void this.finalizeBuilds(entry);
  }

  private broadcast(event: BuildEvent): void {
    const stamped: BuildEvent = { ts: new Date().toISOString(), ...event };
    for (const listener of this.listeners) listener(stamped);
  }

  private async finalizeBuilds(entry: SessionEntry): Promise<void> {
    for (const build of entry.builds) {
      const artifact = this.options.core.artifacts.get(build.artifactId);
      if (!artifact || artifact.status !== 'building') continue;
      const built = await this.hasBuildOutput(build);
      const status = built ? 'ready' : 'error';
      const error = built ? null : '构建未产生可运行的产物（缺少构建输出）';
      this.options.core.artifacts.update(build.artifactId, { status, error });
      this.emit(entry, { type: 'artifact_status', artifactId: build.artifactId, name: artifact.name, status, error });
    }
  }

  private async hasBuildOutput(build: ArtifactBuild): Promise<boolean> {
    const marker = build.templateKey === 'mcp-service' ? 'dist/index.js' : '.next/BUILD_ID';
    try {
      return (await stat(resolve(build.dir, marker))).isFile();
    } catch {
      return false;
    }
  }

  private async ensureSession(entry: SessionEntry): Promise<AgentSession> {
    if (entry.piSession) return entry.piSession;
    entry.starting ??= this.createAgentSession(entry).finally(() => {
      entry.starting = null;
    });
    return entry.starting;
  }

  private async createAgentSession(entry: SessionEntry): Promise<AgentSession> {
    const provider = this.selectProvider();
    const { agentDir, artifactsDirectory } = this.options;
    await mkdir(agentDir, { recursive: true });
    await mkdir(artifactsDirectory, { recursive: true });
    await writeFile(resolve(artifactsDirectory, 'AGENTS.md'), AGENTS_CONTRACT, 'utf8');
    const modelDefinition = {
      id: provider.modelId,
      name: `${provider.instanceName} (${provider.modelId})`,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 8_192,
    };
    await writeFile(
      resolve(agentDir, 'models.json'),
      JSON.stringify({
        providers: {
          [provider.provider]: {
            baseUrl: provider.baseUrl,
            api: 'openai-completions',
            apiKey: provider.apiKey,
            models: [modelDefinition],
          },
        },
      }),
      'utf8',
    );
    const { session } = await createAgentSession({
      cwd: artifactsDirectory,
      agentDir,
      tools: ['read', 'write', 'edit', 'grep', 'find', 'ls', 'bash', 'list_templates', 'list_datasources', 'get_datasource_schema', 'list_artifacts', 'create_artifact'],
      customTools: [
        this.bashTool(artifactsDirectory),
        this.listTemplatesTool(),
        this.listDatasourcesTool(),
        this.getDatasourceSchemaTool(),
        this.listArtifactsTool(),
        this.createArtifactTool(entry),
      ],
      sessionManager: SessionManager.inMemory(),
      model: {
        ...modelDefinition,
        api: 'openai-completions',
        provider: provider.provider,
        baseUrl: provider.baseUrl,
        input: ['text'],
      },
    });
    session.subscribe((event: AgentSessionEvent) => this.emit(entry, event as BuildEvent));
    entry.piSession = session;
    return session;
  }

  private bashTool(cwd: string): ToolDefinition {
    return defineTool(createBashToolDefinition(cwd, {
      spawnHook: (context: BashSpawnContext): BashSpawnContext => {
        const env: NodeJS.ProcessEnv = { ...context.env, ACTIVESOURCE_CORE_URL: this.options.coreUrl };
        const grant = this.buildTokens.get(this.normalizeDir(context.cwd));
        if (grant) {
          env.ACTIVESOURCE_ARTIFACT_ID = grant.artifactId;
          env.ACTIVESOURCE_ARTIFACT_TOKEN = grant.token;
          env.ACTIVESOURCE_BASE_PATH = `/apps/${grant.artifactId}`;
        }
        return { ...context, env };
      },
    }));
  }

  private normalizeDir(path: string): string {
    const normalized = resolve(path);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }

  private listTemplatesTool(): ToolDefinition {
    return defineTool({
      name: 'list_templates',
      label: '查询应用模板',
      description:
        '查询 ActiveSource 可用的构建模板列表，返回每个模板的 key、kind(service/app)、名称、描述、入口文件、构建命令与冒烟标准。用户询问可用模板、需要进行模板选型或开始构建前调用。',
      promptSnippet: 'list_templates — 查询可用的应用/服务构建模板',
      parameters: Type.Object({}),
      execute: async () => {
        const templates = await this.readTemplates();
        if (templates.length === 0) {
          return { content: [{ type: 'text', text: '当前没有可用模板。' }], details: { templates } };
        }
        const lines = templates.map(
          (t) =>
            `- ${t.key} (${t.kind ?? 'unknown'}): ${t.name ?? t.key}\n  ${t.description ?? ''}\n  入口: ${t.entry ?? '-'} | 构建: ${t.build ?? '-'} | 冒烟: ${t.smoke ?? '-'}`,
        );
        return {
          content: [{ type: 'text', text: `共 ${templates.length} 个可用模板：\n${lines.join('\n')}` }],
          details: { templates },
        };
      },
    });
  }

  private listDatasourcesTool(): ToolDefinition {
    return defineTool({
      name: 'list_datasources',
      label: '查询数据源列表',
      description: '查询 ActiveSource 全部数据源，返回 id、名称、kind、描述。需要了解可用数据或按名称引用数据源时调用。',
      promptSnippet: 'list_datasources — 查询全部数据源',
      parameters: Type.Object({}),
      execute: async () => {
        const datasources = this.options.core.registry.listDatasources().map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          description: d.description,
          builtin: d.builtin,
        }));
        return { content: [{ type: 'text', text: JSON.stringify(datasources, null, 2) }], details: { datasources } };
      },
    });
  }

  private getDatasourceSchemaTool(): ToolDefinition {
    return defineTool({
      name: 'get_datasource_schema',
      label: '查询数据表 Schema',
      description:
        '按数据源 id 或名称查询 Schema 字段定义、实例名称列表与内置能力说明。不含任何实例字段值。构建需要访问某个数据源的产物前必须调用。',
      promptSnippet: 'get_datasource_schema — 查询数据表 Schema 与实例名',
      parameters: Type.Object({ ref: Type.String({ description: '数据源 id 或完整名称' }) }, { additionalProperties: false }),
      execute: async (_toolCallId, params) => {
        const datasource = this.options.core.registry
          .listDatasources()
          .find((d) => d.id === params.ref || d.name === params.ref);
        if (!datasource) throw new Error(`数据源不存在: ${params.ref}`);
        const [context] = buildGenerationContext(this.options.core.registry, [datasource]);
        return { content: [{ type: 'text', text: JSON.stringify(context, null, 2) }], details: { schema: context } };
      },
    });
  }

  private listArtifactsTool(): ToolDefinition {
    return defineTool({
      name: 'list_artifacts',
      label: '查询应用/服务列表',
      description: '查询已创建的产物（服务/应用），返回 id、kind、名称、状态、模板与数据源绑定。',
      promptSnippet: 'list_artifacts — 查询已有应用/服务',
      parameters: Type.Object({}),
      execute: async () => {
        const artifacts = this.options.core.artifacts.list().map((a) => ({
          id: a.id,
          kind: a.kind,
          name: a.name,
          status: a.status,
          templateKey: a.templateKey,
          bindings: a.bindings.map((b) => ({ datasourceId: b.datasourceId, alias: b.alias })),
        }));
        return { content: [{ type: 'text', text: JSON.stringify(artifacts, null, 2) }], details: { artifacts } };
      },
    });
  }

  private createArtifactTool(entry: SessionEntry): ToolDefinition {
    return defineTool({
      name: 'create_artifact',
      label: '创建应用/服务',
      description:
        '基于模板创建产物：在 artifacts/<id>/ 生成模板脚手架、建立数据源绑定并签发构建凭证。凭证会在该目录内执行 bash 时自动注入。构建完成后平台会依据构建产物自动更新状态。',
      promptSnippet: 'create_artifact — 基于模板创建应用/服务并自动注入凭证',
      promptGuidelines: [
        '创建产物前先确认模板与要绑定的数据源（用 list_templates / list_datasources）。',
        '产物目录由 create_artifact 返回，之后只在该目录内编写与构建代码。',
      ],
      parameters: Type.Object({
        name: Type.String({ description: '产物名称' }),
        templateKey: Type.String({ description: '模板 key，如 next-app / mcp-service' }),
        description: Type.Optional(Type.String({ description: '产物描述' })),
        datasources: Type.Optional(Type.Array(Type.String(), { description: '要绑定的数据源名称或 id 列表，参数名必须是 datasources' })),
      }, { additionalProperties: false }),
      execute: async (_toolCallId, params) => {
        const template = await this.readTemplate(params.templateKey);
        const kind = template.kind === 'service' ? ('service' as const) : ('app' as const);
        const artifact = this.options.core.artifacts.create({
          kind,
          name: params.name,
          description: params.description ?? '',
          prompt: '',
          templateKey: params.templateKey as 'mcp-service' | 'next-app',
          path: 'pending',
          status: 'building',
        });
        const dir = resolve(this.options.artifactsDirectory, artifact.id);
        const relative = resolve(this.options.artifactsDirectory);
        if (!dir.startsWith(relative + sep)) throw new CoreError('VALIDATION_ERROR', 'Artifact path escapes the artifacts directory');
        await rm(dir, { recursive: true, force: true });
        await mkdir(dirname(dir), { recursive: true });
        await cp(resolve(this.options.templatesDirectory, params.templateKey), dir, { recursive: true });
        this.options.core.artifacts.update(artifact.id, { path: dir });
        const bound: Array<{ datasourceId: string; alias: string }> = [];
        for (const ref of params.datasources ?? []) {
          const datasource = this.options.core.registry.listDatasources().find((d) => d.id === ref || d.name === ref);
          if (!datasource) throw new Error(`数据源不存在: ${ref}`);
          bound.push({ datasourceId: datasource.id, alias: datasource.name });
        }
        if (bound.length > 0) this.options.core.artifacts.replaceBindings(artifact.id, bound);
        const token = this.options.core.artifacts.issueToken(artifact.id);
        this.buildTokens.set(this.normalizeDir(dir), { artifactId: artifact.id, token });
        entry.builds.push({ artifactId: artifact.id, dir, templateKey: params.templateKey });
        const result = {
          id: artifact.id,
          kind,
          path: dir,
          bindings: bound.map((b) => b.alias),
          note: '脚手架已生成；构建期 ACTIVESOURCE_CORE_URL / ACTIVESOURCE_ARTIFACT_TOKEN 会在该目录执行 bash 时自动注入，无需手动设置。',
        };
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], details: result };
      },
    });
  }

  private async readTemplate(key: string): Promise<TemplateMeta> {
    try {
      const meta = JSON.parse(await readFile(resolve(this.options.templatesDirectory, key, 'template.json'), 'utf8')) as TemplateMeta;
      return { ...meta, key };
    } catch {
      throw new Error(`模板不存在: ${key}`);
    }
  }

  private async readTemplates(): Promise<TemplateMeta[]> {
    const entries = await readdir(this.options.templatesDirectory, { withFileTypes: true });
    const templates: TemplateMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const meta = JSON.parse(
          await readFile(resolve(this.options.templatesDirectory, entry.name, 'template.json'), 'utf8'),
        ) as TemplateMeta;
        templates.push({ ...meta, key: entry.name });
      } catch {
        // 目录缺少 template.json 时跳过，不视为模板
      }
    }
    return templates;
  }

  private selectProvider(): ProviderSelection {
    const instances = this.options.core.registry
      .listInstances('ds_llm')
      .filter((instance) => instance.data.enabled === true);
    if (instances.length === 0) {
      throw new CoreError('NOT_FOUND', '尚未配置启用的 LLM provider，请先在「系统设置 / llm provider」中完成配置');
    }
    const instance = instances[0]!;
    const model = instance.data.model;
    const baseUrl = instance.data.baseUrl;
    if (typeof model !== 'string' || !model.trim() || typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new CoreError('VALIDATION_ERROR', `启用的 LLM provider「${instance.name}」缺少 model 或 baseUrl`);
    }
    const apiKey = this.options.core.registry.resolveSecrets('ds_llm', instance.name, ['apiKey']).apiKey;
    if (!apiKey) {
      throw new CoreError('VALIDATION_ERROR', `启用的 LLM provider「${instance.name}」缺少 apiKey`);
    }
    const rawProvider = typeof instance.data.provider === 'string' ? instance.data.provider : 'custom';
    const provider = rawProvider.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'custom';
    return { provider, modelId: model.trim(), baseUrl: baseUrl.trim(), apiKey, instanceName: instance.name };
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
