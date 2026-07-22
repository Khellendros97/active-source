import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, CoreError, type CoreContext } from './index.js';
import type { SchemaField } from '@activesource/shared';

const fields: SchemaField[] = [
  { key:'host',label:'Host',type:'string',secret:false,required:true,description:'' },
  { key:'password',label:'Password',type:'string',secret:true,required:true,description:'' },
];
let core: CoreContext | undefined;
beforeEach(()=>{ core=createCore({databasePath:':memory:',masterKey:randomBytes(32)}); });
afterEach(()=>core?.close());

describe('core foundation',()=>{
  it('seeds the fixed builtin folder and datasources idempotently',()=>{
    expect(core.registry.listFolders()).toContainEqual(expect.objectContaining({id:'folder_builtin',builtin:true}));
    expect(['ds_system','ds_llm','ds_logs'].map((id)=>core.registry.getDatasource(id)?.id)).toEqual(['ds_system','ds_llm','ds_logs']);
  });
  it('enforces builtin datasource, folder, schema and service-log protection',()=>{
    expect(()=>core.registry.deleteDatasource('ds_system')).toThrowError(expect.objectContaining({code:'BUILTIN_PROTECTED'}));
    expect(()=>core.registry.deleteFolder('folder_builtin')).toThrowError(expect.objectContaining({code:'BUILTIN_PROTECTED'}));
    expect(()=>core.schemas.evolve('ds_llm',fields)).toThrowError(expect.objectContaining({code:'BUILTIN_PROTECTED'}));
    expect(()=>core.registry.createInstance('ds_logs','manual',{service:'s',level:'info',message:'m',timestamp:'t'})).toThrowError(expect.objectContaining({code:'LOG_WRITE_DENIED'}));
    const log=core.registry.appendServiceLog('runtime',{service:'s',level:'info',message:'m',timestamp:'t'});
    expect(log.datasourceId).toBe('ds_logs');
  });
  it('applies conservative schema evolution and audits successful changes',()=>{
    const ds=core.registry.createDatasource({name:'servers',schema:fields});
    core.registry.createInstance(ds.id,'primary',{host:'localhost',password:'secret'});
    expect(()=>core.schemas.evolve(ds.id,[...fields,{key:'port',label:'Port',type:'number',secret:false,required:true,description:''}])).toThrowError(expect.objectContaining({code:'SCHEMA_EVOLUTION_DENIED'}));
    expect(()=>core.schemas.evolve(ds.id,fields.map((f)=>f.key==='host'?{...f,type:'number'}:f))).toThrow(CoreError);
    const next=[{...fields[0]!,label:'Hostname'},fields[1]!,{key:'note',label:'Note',type:'string' as const,secret:false,required:false,description:''}];
    core.schemas.evolve(ds.id,next);
    expect(()=>core.schemas.evolve(ds.id,next.map((f)=>f.key==='note'?{...f,required:true}:f))).toThrowError(expect.objectContaining({code:'SCHEMA_EVOLUTION_DENIED'}));
    expect(core.registry.getDatasource(ds.id)).toMatchObject({schemaVersion:2,schema:next});
    expect((core.db.prepare('SELECT COUNT(*) count FROM schema_migrations').get() as {count:number}).count).toBe(1);
  });
  it('stores secret values encrypted and excludes them from public reads',()=>{
    const plaintext='never-store-this-plaintext';
    const ds=core.registry.createDatasource({name:'credentials',schema:fields});
    const instance=core.registry.createInstance(ds.id,'prod',{host:'example.com',password:plaintext});
    expect(instance.data).toEqual({host:'example.com'});
    expect(core.registry.listInstances(ds.id)[0]?.data).toEqual({host:'example.com'});
    const stored=core.db.prepare('SELECT data_json,secrets_json FROM datasource_instances WHERE id=?').get(instance.id) as {data_json:string;secrets_json:string};
    const secretId=(JSON.parse(stored.secrets_json) as Record<string,string>).password!;
    const cipher=(core.db.prepare('SELECT ciphertext FROM secrets WHERE id=?').get(secretId) as {ciphertext:Buffer}).ciphertext;
    expect(stored.data_json).not.toContain(plaintext);
    expect(cipher.includes(Buffer.from(plaintext))).toBe(false);
    expect(core.secrets.get(secretId)).toBe(plaintext);
  });
});
