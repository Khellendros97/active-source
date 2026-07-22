import { z } from 'zod';

export const schemaFieldSchema = z.object({
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
  label: z.string().min(1),
  type: z.enum(['string', 'number', 'boolean']),
  secret: z.boolean(),
  required: z.boolean(),
  description: z.string(),
});
export type SchemaField = z.infer<typeof schemaFieldSchema>;

export const datasourceFolderSchema = z.object({
  id: z.string().min(1), name: z.string().min(1), sortOrder: z.number().int(), builtin: z.boolean(),
  createdAt: z.string(), updatedAt: z.string(),
});
export type DatasourceFolder = z.infer<typeof datasourceFolderSchema>;

export const datasourceSchema = z.object({
  id: z.string().min(1), folderId: z.string().nullable(),
  kind: z.enum(['custom', 'system_settings', 'llm_provider', 'service_log']),
  builtin: z.boolean(), name: z.string().min(1), description: z.string(),
  schemaVersion: z.number().int().positive(), schema: z.array(schemaFieldSchema).min(1),
  createdAt: z.string(), updatedAt: z.string(),
});
export type Datasource = z.infer<typeof datasourceSchema>;

export const instanceSchema = z.object({
  id: z.string().min(1), datasourceId: z.string().min(1), name: z.string().min(1),
  data: z.record(z.unknown()), secretFields: z.array(z.string()), createdAt: z.string(), updatedAt: z.string(),
});
export type Instance = z.infer<typeof instanceSchema>;

export const artifactSchema = z.object({
  id: z.string().min(1), kind: z.enum(['service', 'app']), name: z.string().min(1), description: z.string(),
  prompt: z.string(), templateKey: z.enum(['mcp-service', 'next-app']), path: z.string().min(1),
  status: z.enum(['building', 'ready', 'running', 'stopped', 'error']),
  port: z.number().int().positive().nullable(), error: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
});
export type Artifact = z.infer<typeof artifactSchema>;

export const bindingSchema = z.object({
  artifactId: z.string().min(1), datasourceId: z.string().min(1), alias: z.string().min(1), position: z.number().int().nonnegative(),
});
export type Binding = z.infer<typeof bindingSchema>;

export const generatedFileSchema = z.object({ path: z.string().min(1), content: z.string() });
export const generatedFilesSchema = z.object({ files: z.array(generatedFileSchema).min(1) });
export type GeneratedFile = z.infer<typeof generatedFileSchema>;
export type GeneratedFiles = z.infer<typeof generatedFilesSchema>;

export const generationMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
});
export type GenerationMessage = z.infer<typeof generationMessageSchema>;

export const generationSessionSchema = z.object({
  id: z.string().min(1), artifactId: z.string().min(1), messages: z.array(generationMessageSchema),
  createdAt: z.string(), updatedAt: z.string(),
});
export type GenerationSession = z.infer<typeof generationSessionSchema>;

export const generationRequestSchema = z.object({ artifactId: z.string().min(1), prompt: z.string().min(1).optional() });
export type GenerationRequest = z.infer<typeof generationRequestSchema>;

export interface GenerationDatasourceContext {
  id: string;
  name: string;
  kind: Datasource['kind'];
  description: string;
  schema: SchemaField[];
  instanceNames: string[];
  capability?: string;
}

export const createFolderRequestSchema = z.object({ name: z.string().trim().min(1) });
export const createDatasourceRequestSchema = z.object({
  name: z.string().trim().min(1), folderId: z.string().min(1).nullable().optional(), description: z.string().optional(),
  schema: z.array(schemaFieldSchema).min(1),
});
export const updateDatasourceRequestSchema = z.object({
  name: z.string().trim().min(1).optional(), folderId: z.string().min(1).nullable().optional(), description: z.string().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required');
export const evolveSchemaRequestSchema = z.object({ schema: z.array(schemaFieldSchema).min(1), confirmFieldDeletion: z.boolean().optional() });
export const createInstanceRequestSchema = z.object({ name: z.string().trim().min(1), data: z.record(z.unknown()).default({}), secrets: z.record(z.string()).default({}) });
export const updateInstanceRequestSchema = z.object({ name: z.string().trim().min(1).optional(), data: z.record(z.unknown()).optional(), secrets: z.record(z.string()).optional() })
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');
export const logQuerySchema = z.object({
  service: z.string().min(1).optional(), level: z.string().min(1).optional(), search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
});

export const createArtifactRequestSchema = z.object({
  kind: z.enum(['service', 'app']), name: z.string().trim().min(1), description: z.string().optional(), prompt: z.string(),
  templateKey: z.enum(['mcp-service', 'next-app']), path: z.string().min(1),
  status: artifactSchema.shape.status.optional(), port: z.number().int().positive().nullable().optional(), error: z.string().nullable().optional(),
});
export const updateArtifactRequestSchema = createArtifactRequestSchema.partial().refine((value) => Object.keys(value).length > 0, 'At least one field is required');
export const createBindingRequestSchema = z.object({ datasourceId: z.string().min(1), alias: z.string().trim().min(1).optional(), position: z.number().int().nonnegative().optional() });
export const replaceBindingsRequestSchema = z.object({ bindings: z.array(z.object({ datasourceId: z.string().min(1), alias: z.string().trim().min(1) })) });
export const resolveSecretsRequestSchema = z.object({ fields: z.array(z.string().min(1)).optional() });
export const deepSeekInspectRequestSchema = z.object({ apiKey: z.string().trim().min(1) });
export const deepSeekRegisterRequestSchema = z.object({ apiKey: z.string().trim().min(1), model: z.string().trim().min(1) });
export const deepSeekModelSchema = z.object({ id: z.string().min(1), ownedBy: z.string().optional() });
export const deepSeekSetupStatusSchema = z.object({ configured: z.boolean(), instanceId: z.string().nullable(), model: z.string().nullable(), enabled: z.boolean() });
export type DeepSeekInspectRequest = z.infer<typeof deepSeekInspectRequestSchema>;
export type DeepSeekRegisterRequest = z.infer<typeof deepSeekRegisterRequestSchema>;
export type DeepSeekModel = z.infer<typeof deepSeekModelSchema>;
export type DeepSeekSetupStatus = z.infer<typeof deepSeekSetupStatusSchema>;

export const apiErrorCodeSchema = z.enum([
  'VALIDATION_ERROR', 'UNAUTHORIZED', 'NOT_FOUND', 'CONFLICT', 'BUILTIN_PROTECTED', 'FOLDER_NOT_EMPTY',
  'SCHEMA_EVOLUTION_DENIED', 'LOG_WRITE_DENIED', 'NOT_SECRET', 'BINDING_DENIED', 'INTERNAL_ERROR',
]);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
export const apiErrorSchema = z.object({ error: z.object({ code: apiErrorCodeSchema, message: z.string(), details: z.unknown().optional() }) });
export type ApiError = z.infer<typeof apiErrorSchema>;

export type CreateFolderRequest = z.infer<typeof createFolderRequestSchema>;
export type CreateDatasourceRequest = z.infer<typeof createDatasourceRequestSchema>;
export type UpdateDatasourceRequest = z.infer<typeof updateDatasourceRequestSchema>;
export type EvolveSchemaRequest = z.infer<typeof evolveSchemaRequestSchema>;
export type CreateInstanceRequest = z.infer<typeof createInstanceRequestSchema>;
export type UpdateInstanceRequest = z.infer<typeof updateInstanceRequestSchema>;
export type CreateArtifactRequest = z.infer<typeof createArtifactRequestSchema>;
export type UpdateArtifactRequest = z.infer<typeof updateArtifactRequestSchema>;
export type CreateBindingRequest = z.infer<typeof createBindingRequestSchema>;
