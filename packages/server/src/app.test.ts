import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type CoreContext } from '@activesource/core';
import { createApp } from './app.js';
import { DeepSeekSetupService } from './deepseek-setup.js';

const fields=[
  {key:'host',label:'Host',type:'string' as const,secret:false,required:true,description:''},
  {key:'password',label:'Password',type:'string' as const,secret:true,required:true,description:''},
];
let core:CoreContext,app:ReturnType<typeof createApp>;
beforeEach(()=>{core=createCore({databasePath:':memory:',masterKey:randomBytes(32)});app=createApp(core);});
afterEach(()=>core.close());
const request=(path:string,method='GET',json?:unknown,token?:string)=>app.request(path,{method,headers:{...(json===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:`Bearer ${token}`}:{})},...(json===undefined?{}:{body:JSON.stringify(json)})});

async function createDatasource(name='credentials'){
  const response=await request('/api/datasources','POST',{name,description:'',schema:fields});
  expect(response.status).toBe(201);
  return await response.json() as {id:string};
}
async function createArtifact(name='manager'){
  const response=await request('/api/artifacts','POST',{kind:'app',name,description:'',prompt:'build',templateKey:'next-app',path:`artifacts/${name}`});
  expect(response.status, await response.clone().text()).toBe(201);
  return await response.json() as {id:string};
}

describe('business Hono API',()=>{
  it('supports folder, datasource and instance CRUD without secret echo',async()=>{
    const folderResponse=await request('/api/folders','POST',{name:'Production'}),folder=await folderResponse.json() as {id:string};
    expect(folderResponse.status).toBe(201);
    const datasourceResponse=await request('/api/datasources','POST',{name:'servers',folderId:folder.id,description:'hosts',schema:fields}),datasource=await datasourceResponse.json() as {id:string};
    expect(datasourceResponse.status).toBe(201);
    const instanceResponse=await request(`/api/datasources/${datasource.id}/instances`,'POST',{name:'primary',data:{host:'example.com'},secrets:{password:'never-echo'}}),instance=await instanceResponse.json() as {id:string;data:Record<string,unknown>;secretFields:string[]};
    expect(instance).toMatchObject({data:{host:'example.com'},secretFields:['password']});
    expect(JSON.stringify(instance)).not.toContain('never-echo');
    const updated=await (await request(`/api/datasources/${datasource.id}/instances/${instance.id}`,'PATCH',{data:{host:'new.example.com'}})).json() as {data:Record<string,unknown>;secretFields:string[]};
    expect(updated).toMatchObject({data:{host:'new.example.com'},secretFields:['password']});
    expect((await request(`/api/datasources/${datasource.id}/instances/${instance.id}`,'DELETE')).status).toBe(204);
    expect((await request(`/api/datasources/${datasource.id}`,'DELETE')).status).toBe(204);
    expect((await request(`/api/folders/${folder.id}`,'DELETE')).status).toBe(204);
  });

  it('maps validation, conflicts and builtin protections to stable errors',async()=>{
    const invalid=await request('/api/folders','POST',{name:''});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({error:{code:'VALIDATION_ERROR'}});
    const protectedResponse=await request('/api/datasources/ds_system','DELETE');
    expect(protectedResponse.status).toBe(403);
    expect(await protectedResponse.json()).toEqual({error:{code:'BUILTIN_PROTECTED',message:'Builtin datasource cannot be deleted'}});
    await request('/api/folders','POST',{name:'same'});
    const conflict=await request('/api/folders','POST',{name:'same'});
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({error:{code:'CONFLICT'}});
  });

  it('evolves schema and queries and clears runtime service logs',async()=>{
    const datasource=await createDatasource();
    const schema=[...fields,{key:'note',label:'Note',type:'string',secret:false,required:false,description:''}];
    const evolved=await request(`/api/datasources/${datasource.id}/schema`,'PATCH',{schema});
    expect(evolved.status).toBe(200);
    expect(await evolved.json()).toMatchObject({schemaVersion:2,schema});
    core.registry.appendServiceLog('one',{service:'svc',level:'error',message:'failed',timestamp:'2026-01-01'});
    core.registry.appendServiceLog('two',{service:'other',level:'info',message:'ok',timestamp:'2026-01-02'});
    expect(await (await request('/api/logs?service=svc')).json()).toHaveLength(1);
    expect(await (await request('/api/logs?level=error','DELETE')).json()).toEqual({deleted:1});
  });

  it('supports multi-binding, SDK authorization, revocation and denied bindings',async()=>{
    const first=await createDatasource('first'),second=await createDatasource('second'),unbound=await createDatasource('unbound'),artifact=await createArtifact();
    await request(`/api/datasources/${first.id}/instances`,'POST',{name:'prod',data:{host:'one'},secrets:{password:'secret-one'}});
    await request(`/api/artifacts/${artifact.id}/bindings`,'POST',{datasourceId:first.id,alias:'primary'});
    await request(`/api/artifacts/${artifact.id}/bindings`,'POST',{datasourceId:second.id,alias:'secondary'});
    const detail=await (await request(`/api/artifacts/${artifact.id}`)).json() as {bindings:Array<{position:number}>};
    expect(detail.bindings.map((binding)=>binding.position)).toEqual([0,1]);
    const token=(await (await request(`/api/artifacts/${artifact.id}/token`,'POST')).json() as {token:string}).token;
    const publicResponse=await request(`/sdk/datasources/${first.id}/instances`, 'GET',undefined,token);
    expect(publicResponse.status).toBe(200);
    expect(JSON.stringify(await publicResponse.json())).not.toContain('secret-one');
    const secrets=await request(`/sdk/datasources/${first.id}/instances/prod/resolve-secrets`,'POST',{fields:['password']},token);
    expect(await secrets.json()).toEqual({password:'secret-one'});
    const denied=await request(`/sdk/datasources/${unbound.id}/instances`,'GET',undefined,token);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({error:{code:'BINDING_DENIED'}});
    await request(`/api/artifacts/${artifact.id}/bindings/${second.id}`,'DELETE');
    const revoked=await request(`/sdk/datasources/${first.id}/instances`,'GET',undefined,token);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toMatchObject({error:{code:'UNAUTHORIZED'}});
  });
  it('inspects and registers DeepSeek without echoing the API key',async()=>{
    const calls:string[]=[];
    const setup=new DeepSeekSetupService(core,{fetch:async(_url,init)=>{calls.push(String(new Headers(init?.headers).get('authorization')));return new Response(JSON.stringify({data:[{id:'deepseek-chat',owned_by:'deepseek'},{id:'deepseek-reasoner'}]}),{status:200,headers:{'content-type':'application/json'}});}});
    app=createApp(core,{deepSeekSetup:setup});
    const inspected=await request('/api/setup/deepseek/inspect','POST',{apiKey:'ds-secret'});
    expect(inspected.status).toBe(200);
    expect(await inspected.json()).toEqual({models:[{id:'deepseek-chat',ownedBy:'deepseek'},{id:'deepseek-reasoner'}]});
    const registered=await request('/api/setup/deepseek/register','POST',{apiKey:'ds-secret',model:'deepseek-chat'});
    expect(registered.status).toBe(200);
    expect(await registered.json()).toEqual({configured:true,instanceId:expect.any(String),model:'deepseek-chat',enabled:true});
    const publicInstance=core.registry.getInstanceByName('ds_llm','DeepSeek');
    expect(JSON.stringify(publicInstance)).not.toContain('ds-secret');
    expect(core.registry.resolveSecrets('ds_llm','DeepSeek',['apiKey'])).toEqual({apiKey:'ds-secret'});
    expect(calls).toEqual(['Bearer ds-secret','Bearer ds-secret']);
  });

  it('does not persist a provider when DeepSeek rejects the key',async()=>{
    const setup=new DeepSeekSetupService(core,{fetch:async()=>new Response('{}',{status:401})});
    app=createApp(core,{deepSeekSetup:setup});
    const response=await request('/api/setup/deepseek/register','POST',{apiKey:'bad-key',model:'deepseek-chat'});
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({error:{code:'VALIDATION_ERROR'}});
    expect(core.registry.getInstanceByName('ds_llm','DeepSeek')).toBeNull();
  });
});
