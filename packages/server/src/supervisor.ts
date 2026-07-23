import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { CoreError, type CoreContext } from '@activesource/core';

export type RuntimeStatus = {
  artifactId: string;
  status: 'running' | 'stopped' | 'error';
  port: number | null;
  pid: number | null;
  error: string | null;
};

type RuntimeProcess = { child: ChildProcess; port: number; stopping: boolean };

export interface SupervisorOptions {
  core: CoreContext;
  coreUrl: string;
  artifactsRoot?: string;
  stopTimeoutMs?: number;
}

export class Supervisor {
  readonly #core: CoreContext;
  readonly #coreUrl: string;
  readonly #artifactsRoot: string;
  readonly #stopTimeoutMs: number;
  readonly #processes = new Map<string, RuntimeProcess>();

  constructor(options: SupervisorOptions) {
    this.#core = options.core;
    this.#coreUrl = new URL(options.coreUrl).toString().replace(/\/$/, '');
    this.#artifactsRoot = resolve(options.artifactsRoot ?? process.cwd());
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
  }

  async start(artifactId: string): Promise<RuntimeStatus> {
    const existing = this.#processes.get(artifactId);
    if (existing && existing.child.exitCode === null && existing.child.signalCode === null) {
      throw new CoreError('CONFLICT', 'Artifact is already running');
    }
    const artifact = this.#core.artifacts.get(artifactId);
    if (!artifact) throw new CoreError('NOT_FOUND', 'Artifact not found');
    if (artifact.status === 'building') throw new CoreError('CONFLICT', 'Artifact is still building');

    const port = await reserveLoopbackPort();
    const token = this.#core.artifacts.issueToken(artifactId);
    const cwd = resolve(this.#artifactsRoot, artifact.path);
    const command = packageManagerCommand();
    let child: ChildProcess;
    try {
      child = spawn(command.executable, command.args, {
        cwd,
        env: {
          ...process.env,
          PORT: String(port),
          HOSTNAME: '127.0.0.1',
          ACTIVESOURCE_CORE_URL: this.#coreUrl,
          ACTIVESOURCE_ARTIFACT_ID: artifactId,
          ACTIVESOURCE_ARTIFACT_TOKEN: token,
          ACTIVESOURCE_BASE_PATH: `/apps/${artifactId}`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32' && command.executable.endsWith('.cmd'),
      });
    } catch (error) {
      this.#core.artifacts.revokeToken(artifactId);
      const message = errorMessage(error);
      this.#core.artifacts.update(artifactId, { status: 'error', port: null, error: message });
      throw new CoreError('INTERNAL_ERROR', message);
    }

    const runtime: RuntimeProcess = { child, port, stopping: false };
    this.#processes.set(artifactId, runtime);
    this.#captureOutput(artifactId, child.stdout, 'info');
    this.#captureOutput(artifactId, child.stderr, 'error');
    child.once('error', (error) => this.#handleExit(artifactId, runtime, errorMessage(error)));
    child.once('exit', (code, signal) => {
      const failure = runtime.stopping || code === 0 ? null : `Artifact exited with ${signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`}`;
      this.#handleExit(artifactId, runtime, failure);
    });
    this.#core.artifacts.update(artifactId, { status: 'running', port, error: null });
    return this.status(artifactId);
  }

  async stop(artifactId: string): Promise<RuntimeStatus> {
    const artifact = this.#core.artifacts.get(artifactId);
    if (!artifact) throw new CoreError('NOT_FOUND', 'Artifact not found');
    this.#core.artifacts.revokeToken(artifactId);
    const runtime = this.#processes.get(artifactId);
    if (runtime && runtime.child.exitCode === null && runtime.child.signalCode === null) {
      runtime.stopping = true;
      await terminateProcess(runtime.child, this.#stopTimeoutMs);
    }
    this.#processes.delete(artifactId);
    this.#core.artifacts.update(artifactId, { status: 'stopped', port: null, error: null });
    return this.status(artifactId);
  }

  status(artifactId: string): RuntimeStatus {
    const artifact = this.#core.artifacts.get(artifactId);
    if (!artifact) throw new CoreError('NOT_FOUND', 'Artifact not found');
    const runtime = this.#processes.get(artifactId);
    const alive = Boolean(runtime && runtime.child.exitCode === null && runtime.child.signalCode === null);
    return {
      artifactId,
      status: alive ? 'running' : artifact.status === 'error' ? 'error' : 'stopped',
      port: alive ? runtime!.port : null,
      pid: alive ? runtime!.child.pid ?? null : null,
      error: artifact.error,
    };
  }

  getLoopbackUrl(artifactId: string): URL {
    const status = this.status(artifactId);
    if (status.status !== 'running' || status.port === null) throw new CoreError('CONFLICT', 'Artifact is not running');
    return new URL(`http://127.0.0.1:${status.port}/`);
  }

  async close(): Promise<void> {
    await Promise.all([...this.#processes.keys()].map((id) => this.stop(id)));
  }

  #captureOutput(artifactId: string, stream: NodeJS.ReadableStream | null, level: 'info' | 'error'): void {
    if (!stream) return;
    const lines = createInterface({ input: stream });
    lines.on('line', (message) => {
      if (!message) return;
      this.#core.registry.appendServiceLog(randomUUID(), {
        service: artifactId,
        level,
        message,
        timestamp: new Date().toISOString(),
      });
    });
  }

  #handleExit(artifactId: string, runtime: RuntimeProcess, failure: string | null): void {
    if (this.#processes.get(artifactId) !== runtime) return;
    this.#processes.delete(artifactId);
    this.#core.artifacts.revokeToken(artifactId);
    this.#core.artifacts.update(artifactId, {
      status: failure ? 'error' : 'stopped',
      port: null,
      error: failure,
    });
  }
}

function packageManagerCommand(): { executable: string; args: string[] } {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath) return { executable: process.execPath, args: [npmExecPath, 'run', 'start'] };
  return { executable: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: ['run', 'start'] };
}

async function reserveLoopbackPort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Unable to allocate loopback port');
  }
  const port = address.port;
  server.close();
  await once(server, 'close');
  return port;
}
async function terminateProcess(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    await once(killer, 'exit');
  } else {
    child.kill('SIGTERM');
  }
  await waitForExit(child, timeoutMs);
}


async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await Promise.race([
    once(child, 'exit').then(() => undefined),
    delay(timeoutMs).then(() => undefined),
  ]);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
