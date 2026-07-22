import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildGenerationContext, createCore, parseDatasourceReferences, parseGeneratedFiles, type CoreContext } from './index.js';
import type { SchemaField } from '@activesource/shared';

const schema: SchemaField[] = [
  { key: 'host', label: 'Host', type: 'string', secret: false, required: true, description: 'hostname' },
  { key: 'password', label: 'Password', type: 'string', secret: true, required: true, description: 'credential' },
];
let core: CoreContext;
beforeEach(() => { core = createCore({ databasePath: ':memory:', masterKey: randomBytes(32) }); });
afterEach(() => core.close());

describe('generation pipeline inputs', () => {
  it('resolves multiple datasource references in first-use order and removes duplicates', () => {
    const first = core.registry.createDatasource({ name: '服务器', schema });
    const second = core.registry.createDatasource({ name: '监控', schema });
    expect(parseDatasourceReferences('用 @监控 和 @服务器，再结合 @监控', core.registry.listDatasources()).map((value) => value.id)).toEqual([second.id, first.id]);
  });

  it('rejects unknown datasource references', () => {
    expect(() => parseDatasourceReferences('使用 @不存在', core.registry.listDatasources())).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  it('includes schema metadata and instance names but no instance field values', () => {
    const datasource = core.registry.createDatasource({ name: '服务器', schema });
    core.registry.createInstance(datasource.id, '生产', { host: 'secret-host.example', password: 'hidden-value' });
    const serialized = JSON.stringify(buildGenerationContext(core.registry, [datasource]));
    expect(serialized).toContain('生产');
    expect(serialized).toContain('password');
    expect(serialized).toContain('"secret":true');
    expect(serialized).not.toContain('secret-host.example');
    expect(serialized).not.toContain('hidden-value');
  });

  it('rejects path traversal and absolute generated paths', () => {
    for (const path of ['../escape.ts', 'dir/../../escape.ts', '/absolute.ts', 'C:\\escape.ts']) {
      expect(() => parseGeneratedFiles(JSON.stringify({ files: [{ path, content: '' }] }))).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    }
  });

  it('fails explicitly before generation when no provider is enabled', async () => {
    const artifact = core.artifacts.create({ kind: 'service', name: 'test', prompt: '纯逻辑', templateKey: 'mcp-service', path: 'tmp/generated-test' });
    const pipeline = core.createGenerationPipeline({ templatesDirectory: 'templates', commandRunner: async () => ({ stdout: '', stderr: '' }) });
    await expect(pipeline.generate({ artifactId: artifact.id })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'No enabled LLM provider is configured' });
    expect(pipeline.listSessions(artifact.id)).toHaveLength(0);
  });
});
