import type { Context } from 'hono';
import { CoreError } from '@activesource/core';
import type { Supervisor } from './supervisor.js';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export class AppHosting {
  constructor(private readonly supervisor: Supervisor, private readonly fetch: typeof globalThis.fetch = globalThis.fetch) {}

  async proxy(context: Context): Promise<Response> {
    const artifactId = context.req.param('id');
    if (!artifactId) throw new CoreError('VALIDATION_ERROR', 'Artifact ID is required');
    const prefix = `/apps/${artifactId}`;
    const artifactPath = context.req.path.startsWith(prefix) ? context.req.path.slice(prefix.length) : '/';
    const base = this.supervisor.getLoopbackUrl(artifactId);
    const target = new URL(artifactPath.startsWith('/') ? artifactPath.slice(1) : artifactPath, base);
    target.search = new URL(context.req.url).search;

    const headers = new Headers(context.req.raw.headers);
    headers.delete('host');
    for (const header of HOP_BY_HOP_HEADERS) headers.delete(header);
    const method = context.req.method;
    let upstream: Response;
    try {
      upstream = await this.fetch(target, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : context.req.raw.body,
        redirect: 'manual',
        duplex: method === 'GET' || method === 'HEAD' ? undefined : 'half',
      } as RequestInit);
    } catch (error) {
      throw new CoreError('INTERNAL_ERROR', `App proxy failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    const responseHeaders = new Headers(upstream.headers);
    for (const header of HOP_BY_HOP_HEADERS) responseHeaders.delete(header);
    const location = responseHeaders.get('location');
    if (location?.startsWith('/')) responseHeaders.set('location', `/apps/${encodeURIComponent(artifactId)}${location}`);
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
  }
}
