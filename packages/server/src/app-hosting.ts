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
    const base = this.supervisor.getLoopbackUrl(artifactId);
    const target = new URL(context.req.path.startsWith('/') ? context.req.path.slice(1) : context.req.path, base);
    target.search = new URL(context.req.url).search;

    const headers = new Headers(context.req.raw.headers);
    headers.set('accept-encoding', 'identity');
    for (const header of HOP_BY_HOP_HEADERS) headers.delete(header);
    const incomingHost = context.req.header('host');
    const origin = context.req.header('origin');
    let forwardedHost = incomingHost;
    if (origin) {
      try {
        forwardedHost = new URL(origin).host;
      } catch {
        // 非标准 origin 时回退到 host
      }
    }
    if (forwardedHost) headers.set('x-forwarded-host', forwardedHost);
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
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    const location = responseHeaders.get('location');
    if (location?.startsWith('/') && location !== `/apps/${artifactId}` && !location.startsWith(`/apps/${artifactId}/`)) responseHeaders.set('location', `/apps/${encodeURIComponent(artifactId)}${location}`);
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
  }
}
