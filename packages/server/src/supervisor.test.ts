import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type CoreContext } from '@activesource/core';
import { createApp } from './app.js';
import { Supervisor } from './supervisor.js';

let core: CoreContext;
let root: string;
let supervisor: Supervisor;

beforeEach(async () => {
  core = createCore({ databasePath: ':memory:', masterKey: randomBytes(32) });
  root = await mkdtemp(join(tmpdir(), 'activesource-supervisor-'));
  supervisor = new Supervisor({ core, coreUrl: 'http://127.0.0.1:3000', artifactsRoot: root, stopTimeoutMs: 1_000 });
});

afterEach(async () => {
  await supervisor.close();
  core.close();
  await rm(root, { recursive: true, force: true });
});

async function createRunnableArtifact(): Promise<{ id: string; tokenFile: string }> {
  const artifactDirectory = join(root, 'demo');
  await mkdir(artifactDirectory);
  await writeFile(join(artifactDirectory, 'package.json'), JSON.stringify({ scripts: { start: 'node server.mjs' } }));
  await writeFile(join(artifactDirectory, 'server.mjs'), `
    import { writeFileSync } from 'node:fs';
    import { createServer } from 'node:http';
    writeFileSync('token.txt', process.env.ACTIVESOURCE_ARTIFACT_TOKEN);
    console.log('runtime-ready');
    console.error('runtime-diagnostic');
    createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ url: request.url, host: process.env.HOSTNAME, artifactId: process.env.ACTIVESOURCE_ARTIFACT_ID }));
    }).listen(Number(process.env.PORT), process.env.HOSTNAME);
  `);
  const artifact = core.artifacts.create({ kind: 'app', name: 'demo', prompt: '', templateKey: 'next-app', path: 'demo', status: 'ready' });
  const datasource = core.registry.createDatasource({ name: 'bound', schema: [{ key: 'value', label: 'Value', type: 'string', secret: false, required: true, description: '' }] });
  core.artifacts.addBinding(artifact.id, datasource.id, datasource.name);
  return { id: artifact.id, tokenFile: join(artifactDirectory, 'token.txt') };
}

async function waitForFile(path: string): Promise<string> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    try { return await readFile(path, 'utf8'); } catch { await delay(20); }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

describe('Supervisor and AppHosting', () => {
  it('starts with a scoped token, captures output, and revokes the token on stop', async () => {
    const { id, tokenFile } = await createRunnableArtifact();
    const datasourceId = core.artifacts.listBindings(id)[0]!.datasourceId;
    const started = await supervisor.start(id);
    expect(started).toMatchObject({ artifactId: id, status: 'running' });
    expect(started.port).toBeTypeOf('number');
    const token = await waitForFile(tokenFile);
    expect(core.artifacts.authorize(token, datasourceId)).toBe(id);

    await delay(50);
    const logs = core.registry.queryServiceLogs({ service: id });
    expect(logs.map((entry) => entry.data.message)).toEqual(expect.arrayContaining(['runtime-ready', 'runtime-diagnostic']));

    const stopped = await supervisor.stop(id);
    expect(stopped).toEqual({ artifactId: id, status: 'stopped', port: null, pid: null, error: null });
    expect(() => core.artifacts.authorize(token, datasourceId)).toThrow('Invalid or revoked artifact token');
    expect(core.artifacts.get(id)).toMatchObject({ status: 'stopped', port: null });
  });

  it('exposes lifecycle APIs and proxies only to the running loopback app', async () => {
    const { id } = await createRunnableArtifact();
    const app = createApp(core, { supervisor });
    const startResponse = await app.request(`/api/artifacts/${id}/start`, { method: 'POST' });
    expect(startResponse.status, await startResponse.clone().text()).toBe(200);

    let response: Response | undefined;
    for (let attempt = 0; attempt < 250; attempt += 1) {
      response = await app.request(`/apps/${id}/nested/path?mode=test`);
      if (response.status === 200) break;
      await delay(20);
    }
    expect(response?.status, await response?.clone().text()).toBe(200);
    expect(await response!.json()).toEqual({ url: `/apps/${id}/nested/path?mode=test`, host: '127.0.0.1', artifactId: id });
    expect(await (await app.request(`/api/artifacts/${id}/status`)).json()).toMatchObject({ status: 'running' });
    expect((await app.request(`/api/artifacts/${id}/stop`, { method: 'POST' })).status).toBe(200);
    const unavailable = await app.request(`/apps/${id}/`);
    expect(unavailable.status).toBe(409);
  });
});
