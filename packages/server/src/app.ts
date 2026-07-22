import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { GenerationResult } from '@activesource/core';
import { AppHosting } from './app-hosting.js';
import type { PiBridge } from './pi-bridge.js';
import type { Supervisor } from './supervisor.js';
import { DeepSeekSetupService } from './deepseek-setup.js';
import { CoreError, type CoreContext } from '@activesource/core';
import {
  createArtifactRequestSchema, createBindingRequestSchema, createDatasourceRequestSchema, createFolderRequestSchema,
  createInstanceRequestSchema, deepSeekInspectRequestSchema, deepSeekRegisterRequestSchema, evolveSchemaRequestSchema,
  logQuerySchema, replaceBindingsRequestSchema, resolveSecretsRequestSchema, updateArtifactRequestSchema,
  updateDatasourceRequestSchema, updateInstanceRequestSchema,
} from '@activesource/shared';
import { z, ZodError, type ZodType } from 'zod';

const idParams=z.object({id:z.string().min(1)});
const datasourceParams=z.object({id:z.string().min(1),instanceId:z.string().min(1)});
const bindingParams=z.object({id:z.string().min(1),datasourceId:z.string().min(1)});
const sdkParams=z.object({id:z.string().min(1),name:z.string().min(1)});


export interface GenerationService {
  generate(request: { artifactId: string; prompt?: string }): Promise<GenerationResult>;
}

export interface AppServices {
  supervisor?: Supervisor;
  generation?: GenerationService;
  deepSeekSetup?: DeepSeekSetupService;
  piBridge?: PiBridge;
}
export function createApp(core:CoreContext,services:AppServices={}):Hono {
  const app=new Hono();
  const hosting=services.supervisor ? new AppHosting(services.supervisor) : null;
  const deepSeekSetup=services.deepSeekSetup ?? new DeepSeekSetupService(core);
  app.onError((error,context)=>{const mapped=mapError(error);return context.json({error:{code:mapped.code,message:mapped.message,...(mapped.details===undefined?{}:{details:mapped.details})}},mapped.status);});
  app.get('/health',(context)=>{core.db.prepare('SELECT 1').get();return context.json({status:'ok' as const});});
  app.get('/api/setup/deepseek',(context)=>context.json(deepSeekSetup.status()));
  app.post('/api/setup/deepseek/inspect',async(context)=>{const input=await body(context,deepSeekInspectRequestSchema);return context.json({models:await deepSeekSetup.inspect(input.apiKey)});});
  app.post('/api/setup/deepseek/register',async(context)=>{const input=await body(context,deepSeekRegisterRequestSchema);return context.json(await deepSeekSetup.register(input.apiKey,input.model));});

  app.get('/api/folders',(context)=>context.json(core.registry.listFolders()));
  app.post('/api/folders',async(context)=>context.json(core.registry.createFolder((await body(context,createFolderRequestSchema)).name),201));
  app.patch('/api/folders/:id',async(context)=>{const {id}=idParams.parse(context.req.param());return context.json(core.registry.updateFolder(id,(await body(context,createFolderRequestSchema)).name));});
  app.delete('/api/folders/:id',(context)=>{const {id}=idParams.parse(context.req.param());core.registry.deleteFolder(id);return context.body(null,204);});

  app.get('/api/datasources',(context)=>context.json(core.registry.listDatasources()));
  app.post('/api/datasources',async(context)=>context.json(core.registry.createDatasource(await body(context,createDatasourceRequestSchema)),201));
  app.get('/api/datasources/:id',(context)=>{const {id}=idParams.parse(context.req.param());const datasource=core.registry.getDatasource(id);if(!datasource)throw new CoreError('NOT_FOUND','Datasource not found');return context.json(datasource);});
  app.patch('/api/datasources/:id',async(context)=>{const {id}=idParams.parse(context.req.param());return context.json(core.registry.updateDatasource(id,await body(context,updateDatasourceRequestSchema)));});
  app.delete('/api/datasources/:id',(context)=>{const {id}=idParams.parse(context.req.param());core.registry.deleteDatasource(id);return context.body(null,204);});
  app.patch('/api/datasources/:id/schema',async(context)=>{const {id}=idParams.parse(context.req.param()),input=await body(context,evolveSchemaRequestSchema);core.schemas.evolve(id,input.schema,input.confirmFieldDeletion);return context.json(core.registry.getDatasource(id)!);});
  app.get('/api/datasources/:id/bindings',(context)=>{const {id}=idParams.parse(context.req.param());return context.json(core.artifacts.listDatasourceBindings(id));});

  app.get('/api/datasources/:id/instances',(context)=>{const {id}=idParams.parse(context.req.param());return context.json(core.registry.listInstances(id));});
  app.post('/api/datasources/:id/instances',async(context)=>{const {id}=idParams.parse(context.req.param()),input=await body(context,createInstanceRequestSchema);return context.json(core.registry.createInstance(id,input.name,{...input.data,...input.secrets}),201);});
  app.get('/api/datasources/:id/instances/:instanceId',(context)=>{const params=datasourceParams.parse(context.req.param()),instance=core.registry.getInstance(params.id,params.instanceId);if(!instance)throw new CoreError('NOT_FOUND','Instance not found');return context.json(instance);});
  app.patch('/api/datasources/:id/instances/:instanceId',async(context)=>{const params=datasourceParams.parse(context.req.param()),input=await body(context,updateInstanceRequestSchema);return context.json(core.registry.updateInstance(params.id,params.instanceId,{name:input.name,values:{...input.data,...input.secrets}}));});
  app.delete('/api/datasources/:id/instances/:instanceId',(context)=>{const params=datasourceParams.parse(context.req.param());core.registry.deleteInstance(params.id,params.instanceId);return context.body(null,204);});

  app.get('/api/logs',(context)=>context.json(core.registry.queryServiceLogs(logQuerySchema.parse(context.req.query()))));
  app.delete('/api/logs',(context)=>context.json({deleted:core.registry.clearServiceLogs(logQuerySchema.pick({service:true,level:true}).parse(context.req.query()))}));

  app.get('/api/artifacts',(context)=>{const kind=z.enum(['service','app']).optional().parse(context.req.query('kind'));return context.json(core.artifacts.list(kind));});
  app.post('/api/artifacts',async(context)=>context.json(core.artifacts.create(await body(context,createArtifactRequestSchema)),201));
  app.get('/api/artifacts/:id',(context)=>{const {id}=idParams.parse(context.req.param()),artifact=core.artifacts.get(id);if(!artifact)throw new CoreError('NOT_FOUND','Artifact not found');return context.json(artifact);});
  app.patch('/api/artifacts/:id',async(context)=>{const {id}=idParams.parse(context.req.param());return context.json(core.artifacts.update(id,await body(context,updateArtifactRequestSchema)));});
  app.delete('/api/artifacts/:id',(context)=>{const {id}=idParams.parse(context.req.param());core.artifacts.delete(id);return context.body(null,204);});
  app.get('/api/artifacts/:id/bindings',(context)=>{const {id}=idParams.parse(context.req.param());if(!core.artifacts.get(id))throw new CoreError('NOT_FOUND','Artifact not found');return context.json(core.artifacts.listBindings(id));});
  app.post('/api/artifacts/:id/bindings',async(context)=>{const {id}=idParams.parse(context.req.param()),input=await body(context,createBindingRequestSchema),datasource=core.registry.getDatasource(input.datasourceId);if(!datasource)throw new CoreError('NOT_FOUND','Datasource not found');return context.json(core.artifacts.addBinding(id,input.datasourceId,input.alias??datasource.name,input.position),201);});
  app.put('/api/artifacts/:id/bindings',async(context)=>{const {id}=idParams.parse(context.req.param()),input=await body(context,replaceBindingsRequestSchema);return context.json(core.artifacts.replaceBindings(id,input.bindings));});
  app.delete('/api/artifacts/:id/bindings/:datasourceId',(context)=>{const params=bindingParams.parse(context.req.param());core.artifacts.removeBinding(params.id,params.datasourceId);return context.body(null,204);});
  app.post('/api/artifacts/:id/token',(context)=>{const {id}=idParams.parse(context.req.param());return context.json({token:core.artifacts.issueToken(id)},201);});
  app.delete('/api/artifacts/:id/token',(context)=>{const {id}=idParams.parse(context.req.param());core.artifacts.revokeToken(id);return context.body(null,204);});
  app.post('/api/artifacts/:id/start',async(context)=>{const {id}=idParams.parse(context.req.param());if(!services.supervisor)throw new CoreError('INTERNAL_ERROR','Artifact supervisor is not configured');return context.json(await services.supervisor.start(id));});
  app.post('/api/artifacts/:id/stop',async(context)=>{const {id}=idParams.parse(context.req.param());if(!services.supervisor)throw new CoreError('INTERNAL_ERROR','Artifact supervisor is not configured');return context.json(await services.supervisor.stop(id));});
  app.get('/api/artifacts/:id/status',(context)=>{const {id}=idParams.parse(context.req.param());if(!services.supervisor)throw new CoreError('INTERNAL_ERROR','Artifact supervisor is not configured');return context.json(services.supervisor.status(id));});
  app.post('/api/artifacts/:id/generate',async(context)=>{
    const {id}=idParams.parse(context.req.param());
    if(!services.generation)throw new CoreError('INTERNAL_ERROR','Generation pipeline is not configured');
    const input=await body(context,z.object({prompt:z.string().min(1).optional()}));
    return context.json(await services.generation.generate({artifactId:id,...(input.prompt===undefined?{}:{prompt:input.prompt})}));
  });

  const requireBridge=():PiBridge=>{
    if(!services.piBridge)throw new CoreError('INTERNAL_ERROR','Pi bridge is not configured');
    return services.piBridge;
  };
  app.get('/api/build/status',(context)=>context.json(requireBridge().status()));
  app.get('/api/build/events',(context)=>{
    const bridge=requireBridge();
    return streamSSE(context,async(stream)=>{
      let closed=false;
      const unsubscribe=bridge.subscribe((event)=>{
        if(closed)return;
        void stream.writeSSE({data:JSON.stringify(event),id:String(event.seq??0)}).catch(()=>{});
      });
      stream.onAbort(()=>{closed=true;unsubscribe();});
      while(!closed){
        await stream.sleep(15000);
        try{await stream.writeSSE({event:'ping',data:'{}'});}
        catch{closed=true;unsubscribe();break;}
      }
    });
  });
  app.post('/api/build/messages',async(context)=>{
    const bridge=requireBridge();
    const input=await body(context,z.object({text:z.string().min(1)}));
    if(bridge.status().busy)throw new CoreError('CONFLICT','上一条消息仍在处理中');
    await bridge.ensureReady();
    void bridge.prompt(input.text);
    return context.json({ok:true},202);
  });
  app.post('/api/build/abort',async(context)=>{await requireBridge().abort();return context.json({ok:true});});
  app.get('/api/build/sessions',(context)=>context.json(requireBridge().listSessions()));
  app.post('/api/build/sessions',(context)=>context.json(requireBridge().createSession(),201));
  app.post('/api/build/sessions/:id/activate',(context)=>{const {id}=idParams.parse(context.req.param());requireBridge().activateSession(id);return context.json({ok:true});});
  app.delete('/api/build/sessions/:id',async(context)=>{const {id}=idParams.parse(context.req.param());await requireBridge().deleteSession(id);return context.body(null,204);});

  app.all('/apps/:id',async(context)=>{if(!hosting)throw new CoreError('INTERNAL_ERROR','App hosting is not configured');return hosting.proxy(context);});
  app.all('/apps/:id/*',async(context)=>{if(!hosting)throw new CoreError('INTERNAL_ERROR','App hosting is not configured');return hosting.proxy(context);});

  const resolveDatasourceRef=(query:{id?:string|undefined;name?:string|undefined}):string=>{if(query.id){if(!core.registry.getDatasource(query.id))throw new CoreError('NOT_FOUND','Datasource not found');return query.id;}if(query.name){const match=core.registry.listDatasources().find((candidate)=>candidate.name===query.name);if(!match)throw new CoreError('NOT_FOUND','Datasource not found');return match.id;}throw new CoreError('VALIDATION_ERROR','Datasource id or name is required');};
  const refQuery=(context:{req:{query():Record<string,string|undefined>}})=>z.object({id:z.string().optional(),name:z.string().optional()}).parse(context.req.query());
  app.get('/sdk/datasources/by-ref/instances',(context)=>{const datasourceId=resolveDatasourceRef(refQuery(context));authorize(core,context.req.header('authorization'),datasourceId);return context.json(core.registry.listInstances(datasourceId));});
  app.get('/sdk/datasources/by-ref/instances/:name',(context)=>{const datasourceId=resolveDatasourceRef(refQuery(context));authorize(core,context.req.header('authorization'),datasourceId);const instance=core.registry.getInstanceByName(datasourceId,z.object({name:z.string().min(1)}).parse(context.req.param()).name);if(!instance)throw new CoreError('NOT_FOUND','Instance not found');return context.json(instance);});
  app.post('/sdk/datasources/by-ref/instances/:name/resolve-secrets',async(context)=>{const datasourceId=resolveDatasourceRef(refQuery(context));authorize(core,context.req.header('authorization'),datasourceId);const name=z.object({name:z.string().min(1)}).parse(context.req.param()).name;const input=await body(context,resolveSecretsRequestSchema);return context.json(core.registry.resolveSecrets(datasourceId,name,input.fields));});

  app.get('/sdk/datasources/:id/instances',(context)=>{const {id}=idParams.parse(context.req.param());authorize(core,context.req.header('authorization'),id);return context.json(core.registry.listInstances(id));});
  app.get('/sdk/datasources/:id/instances/:name',(context)=>{const params=sdkParams.parse(context.req.param());authorize(core,context.req.header('authorization'),params.id);const instance=core.registry.getInstanceByName(params.id,params.name);if(!instance)throw new CoreError('NOT_FOUND','Instance not found');return context.json(instance);});
  app.post('/sdk/datasources/:id/instances/:name/resolve-secrets',async(context)=>{const params=sdkParams.parse(context.req.param());authorize(core,context.req.header('authorization'),params.id);const input=await body(context,resolveSecretsRequestSchema);return context.json(core.registry.resolveSecrets(params.id,params.name,input.fields));});
  return app;
}

async function body<T>(context:{req:{json():Promise<unknown>}},schema:ZodType<T>):Promise<T>{let value:unknown;try{value=await context.req.json();}catch{throw new CoreError('VALIDATION_ERROR','Request body must be valid JSON');}return schema.parse(value);}
function authorize(core:CoreContext,header:string|undefined,datasourceId:string):void{if(!header?.startsWith('Bearer '))throw new CoreError('UNAUTHORIZED','Bearer token is required');core.artifacts.authorize(header.slice(7),datasourceId);}
function mapError(error:unknown):{status:400|401|403|404|409|500;code:string;message:string;details?:unknown}{if(error instanceof ZodError)return{status:400,code:'VALIDATION_ERROR',message:'Request validation failed',details:error.flatten()};if(error instanceof CoreError){const statuses:Record<string,400|401|403|404|409>={VALIDATION_ERROR:400,UNAUTHORIZED:401,NOT_FOUND:404,CONFLICT:409,BUILTIN_PROTECTED:403,FOLDER_NOT_EMPTY:409,SCHEMA_EVOLUTION_DENIED:409,LOG_WRITE_DENIED:403,NOT_SECRET:400,BINDING_DENIED:403};return{status:statuses[error.code]??500,code:error.code,message:error.message,details:error.details};}if(error&&typeof error==='object'&&'code'in error){const code=error.code;if(code==='SQLITE_CONSTRAINT_UNIQUE'||code==='SQLITE_CONSTRAINT_PRIMARYKEY')return{status:409,code:'CONFLICT',message:'Resource already exists'};if(typeof code==='string'&&code.startsWith('SQLITE_CONSTRAINT'))return{status:400,code:'VALIDATION_ERROR',message:'Database constraint rejected the request'};}return{status:500,code:'INTERNAL_ERROR',message:'Internal server error'};}
