export interface DatasourceInstance<TPublic extends Record<string, unknown>> { id: string; name: string; data: TPublic }

export interface DatasourceClient<TPublic extends Record<string, unknown>> {
  readonly id: string;
  readonly name: string;
  listInstances(): Promise<Array<DatasourceInstance<TPublic>>>;
  getInstance(name: string): Promise<DatasourceInstance<TPublic> | null>;
  resolveSecrets(name: string, fields?: string[]): Promise<Record<string, string>>;
}

export interface DatasourceReference { id: string }
export interface DatasourceNameReference { name: string }

export class ActiveSourceSdkError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = 'ActiveSourceSdkError';
  }
}

export function useDatasource<TPublic extends Record<string, unknown>>(
  ref: DatasourceReference | DatasourceNameReference,
): DatasourceClient<TPublic> {
  const coreUrl = process.env.ACTIVESOURCE_CORE_URL;
  if (!coreUrl) throw new Error('ACTIVESOURCE_CORE_URL is required');
  const token = process.env.ACTIVESOURCE_ARTIFACT_TOKEN;
  if (!token) throw new Error('ACTIVESOURCE_ARTIFACT_TOKEN is required');
  const baseUrl = coreUrl.replace(/\/+$/, '');
  const selector = 'id' in ref ? `id=${encodeURIComponent(ref.id)}` : `name=${encodeURIComponent(ref.name)}`;

  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${baseUrl}/sdk/datasources/by-ref${path}?${selector}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init?.headers },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      throw new ActiveSourceSdkError(
        payload?.error?.code ?? 'HTTP_ERROR',
        payload?.error?.message ?? `Core returned HTTP ${response.status}`,
        response.status,
      );
    }
    return await response.json() as T;
  };

  return {
    get id() { return 'id' in ref ? ref.id : ''; },
    get name() { return 'name' in ref ? ref.name : ''; },
    async listInstances() { return await request<Array<DatasourceInstance<TPublic>>>('/instances'); },
    async getInstance(name) {
      return await request<DatasourceInstance<TPublic> | null>(`/instances/${encodeURIComponent(name)}`);
    },
    async resolveSecrets(name, fields) {
      return await request<Record<string, string>>(`/instances/${encodeURIComponent(name)}/resolve-secrets`, {
        method: 'POST',
        body: JSON.stringify(fields ? { fields } : {}),
      });
    },
  };
}
