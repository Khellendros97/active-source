import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createCore, loadMasterKey } from '@activesource/core';
import { createApp } from './app.js';
import { PiBridge } from './pi-bridge.js';
import { Supervisor } from './supervisor.js';

export { createApp } from './app.js';
export { AppHosting } from './app-hosting.js';
export { PiBridge, type BuildEvent, type BuildEventListener, type BuildSessionInfo, type PiBridgeOptions } from './pi-bridge.js';
export { Supervisor, type RuntimeStatus, type SupervisorOptions } from './supervisor.js';

const dataDirectory = resolve(process.env.ACTIVESOURCE_DATA_DIR ?? '.data');
const core = createCore({ databasePath: resolve(dataDirectory, 'activesource.sqlite'), masterKey: loadMasterKey(dataDirectory) });
const port = Number(process.env.PORT ?? 3000);
const coreUrl=`http://127.0.0.1:${port}`;
const supervisor=new Supervisor({core,coreUrl});
const templatesDirectory=resolve(fileURLToPath(new URL('../../../templates',import.meta.url)));
const generation=core.createGenerationPipeline({templatesDirectory});
const piBridge=new PiBridge({core,templatesDirectory,artifactsDirectory:resolve('artifacts'),agentDir:resolve(dataDirectory,'pi-agent'),coreUrl});
const server = serve({ fetch: createApp(core,{supervisor,generation,piBridge}).fetch, hostname: '127.0.0.1', port }, (info) => console.log(`ActiveSource server listening on ${coreUrl}`));
const shutdown = () => { void supervisor.close().finally(()=>server.close(() => { core.close(); process.exit(0); })); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
