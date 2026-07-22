import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { CoreError, type CoreContext } from '@activesource/core';
import {
  createAgentSession,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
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
  agentDir: string;
  workspace: string;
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
}

const LOG_LIMIT = 4000;
const TITLE_LENGTH = 24;

export class PiBridge {
  private readonly sessions = new Map<string, SessionEntry>();
  private activeId: string;
  private readonly listeners = new Set<BuildEventListener>();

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
  }

  private broadcast(event: BuildEvent): void {
    const stamped: BuildEvent = { ts: new Date().toISOString(), ...event };
    for (const listener of this.listeners) listener(stamped);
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
    const { agentDir, workspace } = this.options;
    await mkdir(agentDir, { recursive: true });
    await mkdir(workspace, { recursive: true });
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
      cwd: workspace,
      agentDir,
      noTools: 'builtin',
      customTools: [this.listTemplatesTool()],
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

  private listTemplatesTool(): ToolDefinition {
    return {
      name: 'list_templates',
      label: '查询应用模板',
      description:
        '查询 ActiveSource 可用的构建模板列表，返回每个模板的 key、kind(service/app)、名称、描述、入口文件、构建命令与冒烟标准。用户询问可用模板、需要进行模板选型或开始构建前调用。',
      promptSnippet: 'list_templates — 查询可用的应用/服务构建模板',
      promptGuidelines: ['用户询问模板、应用类型或构建选型时，先调用 list_templates 再作答。'],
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
    };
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
