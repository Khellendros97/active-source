export interface DatasourceInstance<TPublic extends Record<string, unknown>> { id: string; name: string; data: TPublic }

export interface DatasourceClient<TPublic extends Record<string, unknown>> {
  readonly id: string;
  readonly name: string;
  listInstances(): Promise<Array<DatasourceInstance<TPublic>>>;
  getInstance(name: string): Promise<DatasourceInstance<TPublic> | null>;
  resolveSecrets(name: string, fields?: string[]): Promise<Record<string, string>>;
}

export interface DatasourceReference { id: string };
export interface DatasourceNameReference { name: string };

export class ActiveSourceSdkError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = 'ActiveSourceSdkError';
  }
}

export function useDatasource<TPublic extends Record<string, unknown>>(ref: DatasourceReference | DatasourceNameReference): DatasourceClient<TPublic> {
  const baseUrl = requiredEnvironment('ACTIVESOURCE_CORE_URL').replace(/\/+$/, '');
  const token = requiredEnvironment('ACTIVESOURCE_ARTIFACT_TOKEN');
  if (!('id' in ref)) throw new Error('Datasource name references are not supported by this SDK transport; use an id reference');

  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${baseUrl}/sdk/datasources/${encodeURIComponent(ref.id)}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init?.headers },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      throw new ActiveSourceSdkError(payload?.error?.code ?? 'HTTP_ERROR', payload?.error?.message ?? `Core returned HTTP ${response.status}`, response.status);
    }
    return await response.json() as T;
  };

  return {
    get id() { return ref.id; },
    get name() { return ''; },
    async listInstances() { return await request<Array<DatasourceInstance<TPublic>>>('/instances'); },
    async getInstance(name) {
      return await request<DatasourceInstance<TPublic> | null>(`/instances/${encodeURIComponent(name)}`);
    },
    async resolveSecrets(name, fields) {
      return await request<Record<string, string>>(`/instances/${encodeURIComponent(name)}/resolve-secrets`, {
        method: 'POST', body: JSON.stringify(fields ? { fields } : {}),
      });
    },
  };
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
