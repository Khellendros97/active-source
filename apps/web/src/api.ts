export type Field={key:string;label:string;type:'string'|'number'|'boolean';secret:boolean;required:boolean;description:string};
export type Folder={id:string;name:string;sortOrder:number;builtin:boolean};
export type Datasource={id:string;folderId:string|null;kind:'custom'|'system_settings'|'llm_provider'|'service_log';builtin:boolean;name:string;description:string;schemaVersion:number;schema:Field[]};
export type Instance={id:string;datasourceId:string;name:string;data:Record<string,unknown>;secretFields:string[]};
export type Binding={artifactId:string;datasourceId:string;alias:string;position:number};
export type Artifact={id:string;kind:'service'|'app';name:string;description:string;prompt:string;templateKey:'mcp-service'|'next-app';path:string;status:'building'|'ready'|'running'|'stopped'|'error';port:number|null;error:string|null;bindings:Binding[]};
export type DeepSeekModel={id:string;ownedBy?:string};
export type DeepSeekStatus={configured:boolean;instanceId:string|null;model:string|null;enabled:boolean};
export type BuildStatus={configured:boolean;provider:string|null;model:string|null;busy:boolean;activeSessionId:string};
export type BuildSessionInfo={id:string;title:string;createdAt:string;updatedAt:string;busy:boolean;active:boolean;messageCount:number};
export class ApiError extends Error{constructor(public code:string,message:string){super(message)}}
async function request<T>(path:string,init?:RequestInit):Promise<T>{const response=await fetch(path,{...init,headers:{'content-type':'application/json',...init?.headers}});if(!response.ok){const body=await response.json().catch(()=>null) as {error?:{code?:string;message?:string}}|null;throw new ApiError(body?.error?.code??'HTTP_ERROR',body?.error?.message??`请求失败 (${response.status})`)}if(response.status===204)return undefined as T;return response.json() as Promise<T>}
export const api={
 folders:()=>request<Folder[]>('/api/folders'),createFolder:(name:string)=>request<Folder>('/api/folders',{method:'POST',body:JSON.stringify({name})}),
 datasources:()=>request<Datasource[]>('/api/datasources'),datasource:(id:string)=>request<Datasource>(`/api/datasources/${id}`),
 createDatasource:(body:unknown)=>request<Datasource>('/api/datasources',{method:'POST',body:JSON.stringify(body)}),
 evolve:(id:string,schema:Field[],confirmFieldDeletion=false)=>request<Datasource>(`/api/datasources/${id}/schema`,{method:'PATCH',body:JSON.stringify({schema,confirmFieldDeletion})}),
 instances:(id:string)=>request<Instance[]>(`/api/datasources/${id}/instances`),createInstance:(id:string,body:unknown)=>request<Instance>(`/api/datasources/${id}/instances`,{method:'POST',body:JSON.stringify(body)}),
 removeInstance:(ds:string,id:string)=>request<void>(`/api/datasources/${ds}/instances/${id}`,{method:'DELETE'}),
 updateInstance:(ds:string,id:string,body:unknown)=>request<Instance>(`/api/datasources/${ds}/instances/${id}`,{method:'PATCH',body:JSON.stringify(body)}),
 artifacts:(kind?:'service'|'app')=>request<Artifact[]>(`/api/artifacts${kind?`?kind=${kind}`:''}`),
 createArtifact:(body:unknown)=>request<Artifact>('/api/artifacts',{method:'POST',body:JSON.stringify(body)}),
 generate:(id:string,prompt?:string)=>request<unknown>(`/api/artifacts/${id}/generate`,{method:'POST',body:JSON.stringify(prompt?{prompt}:{})}),
 start:(id:string)=>request<unknown>(`/api/artifacts/${id}/start`,{method:'POST'}),stop:(id:string)=>request<unknown>(`/api/artifacts/${id}/stop`,{method:'POST'}),
 addBinding:(id:string,datasourceId:string)=>request<Binding>(`/api/artifacts/${id}/bindings`,{method:'POST',body:JSON.stringify({datasourceId})}),
 removeBinding:(id:string,ds:string)=>request<void>(`/api/artifacts/${id}/bindings/${ds}`,{method:'DELETE'}),
 deepSeekStatus:()=>request<DeepSeekStatus>('/api/setup/deepseek'),
 inspectDeepSeek:(apiKey:string)=>request<{models:DeepSeekModel[]}>('/api/setup/deepseek/inspect',{method:'POST',body:JSON.stringify({apiKey})}),
 registerDeepSeek:(apiKey:string,model:string)=>request<DeepSeekStatus>('/api/setup/deepseek/register',{method:'POST',body:JSON.stringify({apiKey,model})}),
 buildStatus:()=>request<BuildStatus>('/api/build/status'),
 sendBuildMessage:(text:string)=>request<{ok:true}>('/api/build/messages',{method:'POST',body:JSON.stringify({text})}),
 abortBuild:()=>request<{ok:true}>('/api/build/abort',{method:'POST'}),
 buildSessions:()=>request<BuildSessionInfo[]>('/api/build/sessions'),
 createBuildSession:()=>request<BuildSessionInfo>('/api/build/sessions',{method:'POST'}),
 activateBuildSession:(id:string)=>request<{ok:true}>(`/api/build/sessions/${id}/activate`,{method:'POST'}),
 deleteBuildSession:(id:string)=>request<void>(`/api/build/sessions/${id}`,{method:'DELETE'}),
};
