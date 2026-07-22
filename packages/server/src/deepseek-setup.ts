import type { CoreContext } from '@activesource/core';
import { CoreError } from '@activesource/core';
import type { DeepSeekModel, DeepSeekSetupStatus } from '@activesource/shared';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const INSTANCE_NAME = 'DeepSeek';

export interface DeepSeekSetupOptions { fetch?: typeof globalThis.fetch }

export class DeepSeekSetupService {
  readonly #fetch: typeof globalThis.fetch;
  constructor(private readonly core: CoreContext, options: DeepSeekSetupOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  status(): DeepSeekSetupStatus {
    const instance = this.core.registry.getInstanceByName('ds_llm', INSTANCE_NAME);
    return {
      configured: Boolean(instance),
      instanceId: instance?.id ?? null,
      model: typeof instance?.data.model === 'string' ? instance.data.model : null,
      enabled: instance?.data.enabled === true,
    };
  }

  async inspect(apiKey: string): Promise<DeepSeekModel[]> {
    const response = await this.#fetch(`${DEEPSEEK_BASE_URL}/models`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const message = response.status === 401 || response.status === 403
        ? 'DeepSeek API Key 无效或没有访问权限'
        : `DeepSeek 连接失败（HTTP ${response.status}）`;
      throw new CoreError('VALIDATION_ERROR', message);
    }
    const payload = await response.json() as { data?: Array<{ id?: unknown; owned_by?: unknown }> };
    const models = (payload.data ?? [])
      .filter((model): model is { id: string; owned_by?: string } => typeof model.id === 'string' && model.id.length > 0)
      .map((model) => ({ id: model.id, ...(typeof model.owned_by === 'string' ? { ownedBy: model.owned_by } : {}) }))
      .sort((left, right) => left.id.localeCompare(right.id));
    if (models.length === 0) throw new CoreError('VALIDATION_ERROR', 'DeepSeek 未返回可用模型');
    return models;
  }

  async register(apiKey: string, model: string): Promise<DeepSeekSetupStatus> {
    const models = await this.inspect(apiKey);
    if (!models.some((candidate) => candidate.id === model)) {
      throw new CoreError('VALIDATION_ERROR', `模型 ${model} 不在当前 DeepSeek 账户的可用列表中`);
    }
    const values = { provider: INSTANCE_NAME, model, baseUrl: DEEPSEEK_BASE_URL, apiKey, enabled: true };
    const existing = this.core.registry.getInstanceByName('ds_llm', INSTANCE_NAME);
    if (existing) this.core.registry.updateInstance('ds_llm', existing.id, { name: INSTANCE_NAME, values });
    else this.core.registry.createInstance('ds_llm', INSTANCE_NAME, values);
    return this.status();
  }
}
