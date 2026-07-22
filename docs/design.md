# ActiveSource 产品与架构设计文档

> 版本：v0.2
> 日期：2026-07-21
> 状态：静态原型验证完成，作为 MVP 实施基准

---

## 1. 产品定位

**一句话**：ActiveSource 是一个 AI 原生的数据管理平台——数据源不仅保存记录，还携带可被 AI 理解的 Schema 与语义；用户通过自然语言将一个或多个数据源绑定到可运行的**服务**与**应用**，平台负责生成、构建、托管和生命周期管理。

### 1.1 与传统方案的区别

| 维度 | 传统数据库 | Retool / n8n | v0 / Bolt | ActiveSource |
|---|---|---|---|---|
| 数据语义 | 只有表结构 | 人工配置节点 | 无持久数据源 | 自由 Schema、字段说明和内置能力声明 |
| 构建方式 | SQL / 手写代码 | 人工拖拽和连线 | AI 生成页面 | AI 基于多数据源生成服务与应用 |
| 产物托管 | 不负责 | 平台内运行 | 导出或第三方部署 | 本地进程级托管 |
| 数据绑定 | 连接串硬编码 | 平台连接配置 | 无 | 多对多活绑定，运行时鉴权 |
| 凭证边界 | 由应用自行处理 | 平台保存 | 常进入生成上下文 | 密钥库加密，生成上下文零暴露 |
| 对外协议 | 自定义 | Web / webhook | Web | Web + MCP |

### 1.2 产品形态与信息架构

- 单用户本地 Web 应用：Node.js 服务端监听 loopback，React Web UI 通过 HTTP API 访问；业务数据与生成产物全部保存在本机。
- 平台与生成模板采用 TypeScript 生态。
- LLM Provider 可插拔：OpenAI 兼容 API、Anthropic 和本地 Ollama；用户使用自己的 API key。
- 全局侧栏固定包含：**数据源 / 服务 / 应用 / AI 构建 / 密钥库 / 系统设置**。
- “服务”和“应用”是全局产物页，不属于任一数据源的子页面。
- “系统设置”入口直接打开内置数据源 `ds_system`。
- 数据源详情只包含：**实例 / Schema / 绑定与凭证**；“绑定与凭证”展示反向关联的全局产物。

### 1.3 已验证的 UI 基线

- Codex 风格亮色主题：白色主背景、浅灰导航和次级面板、近黑文本与主按钮、低饱和状态色。
- 数据源列表标题栏右侧使用 `+` 菜单，精确包含“新建目录”和“新建数据源”；列表底部不提供重复的新建入口。
- 所有模态框 footer 的取消和确认按钮统一为 `104px × 36px`。
- MVP 不实现主题切换；亮色主题是首个版本的固定视觉基线。

---

## 2. 核心概念模型

```mermaid
graph LR
    subgraph 数据源域
        F[DatasourceFolder<br/>一级目录] --> DS[Datasource<br/>自由 Schema 数据表]
        DS --> SF[SchemaField<br/>字段定义]
        DS --> INS[Instance<br/>实例记录]
        INS -.敏感字段引用.-> SEC[SecretStore<br/>密钥库]
    end
    subgraph 产物域
        ART[Artifact<br/>service / app] --> BIND[Binding<br/>多对多绑定]
        BIND --> DS
        ART --> GS[GenerationSession<br/>生成与迭代会话]
    end
    subgraph 平台域
        PIPE[GenerationPipeline<br/>生成管线] --> ART
        RT[Runtime<br/>托管运行时] --> ART
    end
```

| 概念 | 固定定义 | 关键约束 |
|---|---|---|
| **DatasourceFolder** | 组织数据源的一级目录 | MVP 不嵌套；名称全局唯一；非空目录不可删除 |
| **Datasource** | 自带 Schema 的命名数据表 | 名称全局唯一；`kind ∈ {custom, system_settings, llm_provider, service_log}` |
| **SchemaField** | `{ key, label, type, secret, required, description }` | MVP `type ∈ {string, number, boolean}` |
| **Instance** | 系统级 `name` 加 Schema 驱动的 `data` | `name` 不属于用户 Schema；同一数据源内名称唯一 |
| **Artifact** | AI 生成并由平台注册的全局产物 | MVP `kind ∈ {service, app}` |
| **Binding** | Artifact 与 Datasource 的多对多关系 | 决定运行时 token 可访问的数据源范围 |
| **GenerationSession** | 首次生成和后续对话式迭代的上下文 | 保存消息、构建结果并关联版本快照 |

`Capability` 不再是每个自定义数据源必须实现的平台插件：

- 自定义数据源通过通用 Schema CRUD SDK 暴露数据；生成时注入 Schema 和字段说明。
- 三张内置表可额外提供平台维护的能力说明，帮助 AI 理解用途，但仍使用相同的 Binding 和 SDK 通道。
- 例如，用户可自行建立“远程服务器”数据源并定义 host、port、username、password 字段；AI 可在产物内生成基于 `ssh2` 的实现。平台不将 `server_connection` 固化为 MVP 数据源类型。

### 2.1 安全铁律：凭证永远不进 LLM 上下文

- **生成时**：只注入数据源 ID、名称、kind、描述、Schema、实例名称列表和内置能力说明；默认不注入任何实例字段值。
- **敏感字段**：`secret=true` 的字段只注入字段元数据，值始终不进入首次生成、修复或迭代上下文。
- **样例数据**：未来如需辅助生成，必须由用户显式选择并脱敏；不属于 MVP 自动流程。
- **运行时**：产物经 `@activesource/sdk` 按需读取公开字段或解析敏感字段；明文只短暂存在于获授权的产物进程内存。
- 因此 prompt、生成代码、构建日志和 LLM 供应商日志均不得包含密钥明文。

---

## 3. 数据源行为规则

### 3.1 目录

- MVP 只支持一级目录；数据源可不属于任何目录。
- 目录名全局唯一。
- “系统内置”目录由平台创建，禁止重命名和删除。
- 普通目录仅可在为空时删除；非空时必须先移动或删除其中的数据源。
- 折叠状态属于用户界面偏好，通过 `ds_system` 设置记录跨应用重启持久化，不写入目录业务模型。

### 3.2 新建自定义数据源

新建流程依次填写名称、可选目录、描述和字段定义，不展示类型模板选择器。提交必须满足：

1. 数据源名称非空且全局唯一。
2. 至少定义一个字段。
3. 每个字段 `key` 非空并匹配 `^[A-Za-z][A-Za-z0-9_]*$`。
4. 同一 Schema 内字段 `key` 唯一。
5. 每个字段类型属于 `string | number | boolean`。

实例的系统级 `name` 始终存在，不允许用户在 Schema 中再次定义该列。

### 3.3 自定义 Schema 的保守演进

| 操作 | 空表 | 已有实例 | 处理 |
|---|---:|---:|---|
| 修改 `label` / `description` | 允许 | 允许 | 只改元数据 |
| 新增可选字段 | 允许 | 允许 | 旧实例视为缺少该字段 |
| 新增必填字段 | 允许 | 禁止 | 不提供隐式默认值 |
| 修改 `key` / `type` / `secret` | 禁止 | 禁止 | 字段创建后不可变 |
| 删除字段 | 二次确认 | 二次确认 | 级联删除普通值或密钥引用 |

每次成功变更将 `schema_version + 1`，并写入 `schema_migrations`。MVP 不实现类型转换、字段 key 重命名，以及普通字段和敏感字段之间的迁移。

### 3.4 删除自定义数据源

- 删除前列出所有受影响的 Artifact bindings 并要求二次确认。
- 删除事务依次清理实例引用的密钥、实例、bindings、Schema 迁移记录和数据源本身。
- 三张内置表不显示删除入口；Core API 同样拒绝移动、重命名或删除内置表，不能只依赖 UI 保护。

### 3.5 三张内置表

三张内置表固定放在只读目录“系统内置”，表名、目录、Schema 及 ID 均由平台维护。

| ID | kind | 名称 | 固定 Schema | 记录权限 | 内置能力说明 |
|---|---|---|---|---|---|
| `ds_system` | `system_settings` | 系统设置 | `key/value/scope/description` | UI 可增删改 | `getSetting`、`updateSetting`、`listSettings` |
| `ds_llm` | `llm_provider` | llm provider | `provider/model/baseUrl/apiKey/enabled` | UI 可增删改 | `chat`、`listModels`、`testConnection` |
| `ds_logs` | `service_log` | 服务日志 | `service/level/message/timestamp/traceId` | 运行时追加；UI 查询、过滤、清理 | `queryLogs`、`tailLogs`、`summarizeErrors` |

其中 `ds_llm.apiKey.secret=true`。业务需要调整内置 Schema 时，必须通过版本化数据库迁移与固定 seed 发布，不能经过用户 Schema 编辑器。

---

## 4. 全局产物与 AI 构建

### 4.1 服务和应用

- 服务页与应用页是数据源页的同级全局页面。
- 服务卡和应用卡展示数据源绑定 chips，支持添加和解除多个绑定。
- 一个产物允许零绑定；UI 必须明确显示“未绑定数据源”。
- 数据源详情的“绑定与凭证”页签提供反向产物列表，不承担产物 CRUD 主入口。
- 绑定变更不自动重新生成代码。变更会撤销当前运行 token，并把运行中的产物置为“需要重启”；新范围在下次启动签发新 token 后生效。

### 4.2 全局 AI 构建入口

- 全局侧栏提供 AI 构建入口；服务页和应用页可保留带产物类型上下文的快捷按钮。
- 两种入口调用同一个 `GenerationPipeline`，区别只在模板选择：`mcp-service` 或 `next-app`。
- 产物不是一次性输出：用户可在关联的 `GenerationSession` 中追加需求，平台 patch 现有代码、重新构建和冒烟，通过后生成新的 git 版本快照。

### 4.3 `@数据源` 引用规则

1. 数据源名称全局唯一，因此不使用“目录/名称”引用语法。
2. Pipeline 扫描提示词中与完整数据源名称匹配的 `@名称`。
3. 可解析多个引用；按首次出现顺序建立 bindings；重复引用去重。
4. 未找到的 `@名称` 在提交前显示校验错误，不静默忽略。
5. 零引用允许生成纯逻辑产物。
6. Binding 的 `alias` 保存 prompt 中使用的名称，`position` 保存首次出现顺序。

### 4.4 MVP 生成示例

1. `@系统设置`：生成可查询和修改应用配置的 MCP 服务。
2. `@llm provider`：生成供应商管理 Web 应用，展示模型、连接状态和默认模型并支持连接测试。
3. `@服务日志 @llm provider`：生成日志诊断服务，聚合 error/warn 日志并调用已启用 Provider 给出处置建议；该案例验证多数据源绑定。

远程服务器 MCP 和 SFTP 文件管理器保留为自由 Schema 的扩展示例，不再定义 MVP 的唯一数据源模型。

---

## 5. 设计原则

1. **凭证不进 LLM**：Schema 可见，敏感值不可见。
2. **自由 Schema 优先**：用户设计数据，而不是先选择平台预置连接器。
3. **模板 + AI 填空**：模板预置依赖、构建、SDK 接线和注册逻辑，AI 聚焦业务代码。
4. **多数据源活绑定**：实例数据变化无需重新生成；授权范围由 Binding 和运行 token 决定。
5. **生成必须冒烟**：构建和启动验证通过后才注册为 `ready`。
6. **进程级托管**：单用户本地 Web 场景使用子进程监管，MVP 不引入容器。
7. **前后端最小暴露**：生成应用的敏感数据访问只能发生在服务端代码。

---

## 6. 系统架构

```mermaid
graph TD
    subgraph WebApplication[本地 Web 应用]
        UI[Browser<br/>React + Vite] -->|HTTP API| CORE[Platform Server<br/>Node.js + Hono]
    end
    subgraph CoreModules[Platform Core 模块]
        CORE --> FREG[DatasourceFolderRegistry]
        CORE --> DREG[DatasourceRegistry]
        CORE --> SM[SchemaManager]
        CORE --> AREG[ArtifactRegistry]
        CORE --> PIPE[GenerationPipeline]
        CORE --> SUP[Supervisor]
        CORE --> PROXY[AppHosting<br/>/apps/*]
        CORE --> LLM[LLM Provider 抽象]
        CORE --> SEC[SecretStore<br/>AES-256-GCM]
        FREG --> DB[(SQLite)]
        DREG --> DB
        SM --> DB
        AREG --> DB
        SEC --> DB
        PIPE --> LLM
        PIPE --> TPL[(mcp-service / next-app)]
    end
    subgraph ArtifactProcesses[产物进程]
        SUP --> SVC[MCP Service<br/>Node.js]
        PROXY --> APP[Next.js standalone<br/>动态端口]
        SVC -->|SDK + token| CORE
        APP -->|服务端 SDK + token| CORE
    end
```

### 6.1 模块职责

| 模块 | 职责 |
|---|---|
| **DatasourceFolderRegistry** | 一级目录 CRUD、名称唯一校验和内置目录保护 |
| **DatasourceRegistry** | 自由 Schema 数据源与实例 CRUD、内置表策略、数据源名称唯一校验、敏感字段分流 |
| **SchemaManager** | Schema 校验、版本管理、保守演进规则；使用 Zod 动态生成实例校验器 |
| **SecretStore** | 服务端使用 `ACTIVESOURCE_MASTER_KEY` 派生密钥，以 AES-256-GCM 加解密；SQLite 只保存带认证密文 |
| **LLM Provider 抽象** | 统一结构化 `chat()`；配置来源为 `ds_llm`，API key 经 SecretStore 解析 |
| **GenerationPipeline** | `@` 解析、上下文组装、生成、落盘、安装、构建、冒烟、最多 3 轮自愈、注册与快照 |
| **ArtifactRegistry** | 全局 service/app、bindings、状态、GenerationSession 和版本元数据 |
| **Supervisor** | 产物子进程启停、环境注入、token 签发/撤销、崩溃捕获和日志写入 `ds_logs` |
| **AppHosting** | Next.js standalone 进程托管、动态端口和 `/apps/<artifactId>/` 反向代理 |
| **@activesource/sdk** | 产物侧 loopback 客户端；查询绑定数据源公开记录、按需解析敏感字段 |

### 6.2 仓库结构（pnpm monorepo）

```text
ActiveSource/
  apps/web/            # React + Vite Web UI
  packages/server/     # Hono Node 服务、API、Supervisor、AppHosting
  packages/core/       # Registry、Schema、Pipeline、Secret、LLM
  packages/shared/     # 跨层 DTO、Zod schema 和错误契约
  packages/sdk/        # @activesource/sdk
  templates/
    mcp-service/       # TypeScript MCP 服务模板
    next-app/          # Next.js standalone 应用模板
  artifacts/           # 生成产物，平台管理并 gitignore
  docs/
```

---

## 7. 数据模型（SQLite MVP）

SQLite 启动时必须启用 `PRAGMA foreign_keys = ON`。时间统一保存为 ISO 8601 UTC 字符串。

```sql
CREATE TABLE datasource_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  builtin    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE datasources (
  id             TEXT PRIMARY KEY,
  folder_id      TEXT NULL REFERENCES datasource_folders(id) ON DELETE RESTRICT,
  kind           TEXT NOT NULL CHECK (
    kind IN ('custom', 'system_settings', 'llm_provider', 'service_log')
  ),
  builtin        INTEGER NOT NULL DEFAULT 0,
  name           TEXT NOT NULL UNIQUE,
  description    TEXT NOT NULL DEFAULT '',
  schema_version INTEGER NOT NULL DEFAULT 1,
  schema_json    TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE datasource_instances (
  id            TEXT PRIMARY KEY,
  datasource_id TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  data_json     TEXT NOT NULL DEFAULT '{}',
  secrets_json  TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (datasource_id, name)
);

CREATE TABLE secrets (
  id         TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE artifacts (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('service', 'app')),
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  prompt       TEXT NOT NULL,
  template_key TEXT NOT NULL CHECK (template_key IN ('mcp-service', 'next-app')),
  path         TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL CHECK (
    status IN ('building', 'ready', 'running', 'stopped', 'error')
  ),
  port         INTEGER NULL,
  error        TEXT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE artifact_bindings (
  artifact_id   TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  datasource_id TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE,
  alias         TEXT NOT NULL,
  position      INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, datasource_id),
  UNIQUE (artifact_id, alias)
);

CREATE TABLE generation_sessions (
  id            TEXT PRIMARY KEY,
  artifact_id   TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  messages_json TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE schema_migrations (
  id             TEXT PRIMARY KEY,
  datasource_id  TEXT NOT NULL REFERENCES datasources(id) ON DELETE CASCADE,
  from_version   INTEGER NOT NULL,
  to_version     INTEGER NOT NULL,
  operation_json TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
```

### 7.1 存储不变量

- `data_json` 只保存非敏感字段；`secrets_json` 只保存 `{ fieldKey: secretId }` 引用。
- SecretStore 写入和实例引用更新必须在同一业务事务内完成；删除字段、实例或数据源时同步删除不再引用的 secret。
- `schema_json` 保存有序 `SchemaField[]`，字段顺序用于表格和表单展示。
- `schema_migrations` 记录字段新增、元数据修改和删除，用于审计，不承担自动回滚。
- 产物版本快照不建表：每个 `artifacts/<id>/` 目录独立使用 git，每次成功构建产生一个 commit。

### 7.2 内置 seed

首次启动在单一事务内创建固定 ID 的“系统内置”目录、`ds_system`、`ds_llm` 和 `ds_logs`。后续启动按固定 ID 幂等补齐缺失结构：

- 不覆盖已有实例值。
- 内置 Schema 升级只通过显式数据库迁移执行。
- Core 校验 `builtin` 与固定 ID，拒绝普通 CRUD 绕过保护规则。

---

## 8. 生成管线

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as GenerationPipeline
    participant D as DatasourceRegistry
    participant L as LLM Provider
    participant B as Builder / Smoke
    participant A as ArtifactRegistry
    U->>P: kind + prompt（0..N 个 @引用）
    P->>D: 严格解析引用与绑定顺序
    D-->>P: Schema、实例名、内置能力（无实例值）
    P->>L: 模板规范 + SDK 契约 + 数据源元数据
    L-->>P: 结构化文件输出
    P->>B: 拷贝模板 → 覆盖业务文件 → install → build → smoke
    alt 构建或冒烟失败，最多 3 轮
        B-->>P: 截断且脱敏的错误和相关文件
        P->>L: 请求最小 patch
        L-->>P: patch 文件
        P->>B: 重新 build + smoke
    end
    B-->>P: 通过
    P->>A: 注册 Artifact、bindings、session、git 快照
    A-->>U: ready
```

### 8.1 LLM 可见边界

允许注入：

- 数据源 ID、名称、kind、描述。
- Schema 字段的 key、label、type、secret、required、description。
- 实例名称列表。
- 三张内置表的平台能力说明。
- `@activesource/sdk` 的相关 API 文档片段。
- 模板入口、输出格式、禁止硬编码凭证等产物规范。

禁止注入：

- 任意实例字段值，包括非敏感值。
- secret 明文、密文、secretId 和运行 token。
- 未经脱敏的构建环境变量或日志。

### 8.2 模板与冒烟标准

| kind | template_key | 构建 | 冒烟 |
|---|---|---|---|
| `service` | `mcp-service` | TypeScript 编译成功 | 进程启动 5 秒不退出；MCP `initialize` 和 `tools/list` 成功 |
| `app` | `next-app` | Next.js standalone 构建成功 | 分配动态端口后，HTTP GET 应用根路径返回 200 |

注册前必须同时通过构建与冒烟。三轮自愈仍失败则状态为 `error`，保存脱敏错误摘要，不注册为可运行产物。

---

## 9. 托管、绑定与 SDK 契约

### 9.1 服务托管

- Supervisor fork Node.js 子进程，注入 `ACTIVESOURCE_CORE_URL` 和启动时签发的 `ACTIVESOURCE_TOKEN`。
- MCP 服务对外暴露 HTTP/SSE；文档提供供 stdio-only agent 使用的本地桥接方式。
- stdout/stderr 经脱敏后写入 `ds_logs`；异常退出将状态设为 `error`。
- MVP 不自动重启崩溃进程，由用户手工重启。

### 9.2 应用托管

- Core 启动 Next.js standalone，分配空闲 loopback 端口。
- AppHosting 将 `/apps/<artifactId>/` 反向代理到该端口；首个版本只监听 loopback，不提供远程访问或多用户登录。
- 生成应用只能在 Next.js route handler 或 server action 中调用敏感 SDK；浏览器端 bundle 不包含 token，网络响应不得包含完整敏感记录。

### 9.3 SDK 契约

```ts
interface DatasourceClient<TPublic extends Record<string, unknown>> {
  readonly id: string;
  readonly name: string;

  listInstances(): Promise<
    Array<{ id: string; name: string; data: TPublic }>
  >;

  getInstance(
    name: string,
  ): Promise<{ id: string; name: string; data: TPublic } | null>;

  resolveSecrets(
    name: string,
    fields?: string[],
  ): Promise<Record<string, string>>;
}

declare function useDatasource<TPublic extends Record<string, unknown>>(
  ref: { id: string } | { name: string },
): DatasourceClient<TPublic>;
```

行为不变量：

- `listInstances()` 和 `getInstance()` 永不返回敏感字段；敏感字段不以空字符串或占位值出现。
- `resolveSecrets()` 仅允许访问当前 Artifact 已绑定的数据源。
- `fields` 省略时返回该实例的全部敏感字段。
- 错误码固定为：实例不存在 `NOT_FOUND`；请求字段不是敏感字段 `NOT_SECRET`；数据源未绑定 `BINDING_DENIED`。
- MVP 的信任模型允许明文进入获授权产物的服务端进程内存，等同用户运行自己授意生成的本地脚本；不宣称产物运行在沙箱中。

### 9.4 Token 与绑定变更

- 每次启动为 Artifact 签发单独 token，Core 根据当时的 `artifact_bindings` 建立授权范围。
- token 不写入生成代码或 SQLite，仅通过进程环境注入。
- 添加或解除绑定时立即撤销旧 token；若产物正在运行，Supervisor 将其停止并标记“需要重启”。
- 用户重启后签发包含新绑定范围的 token。因此绑定元数据立即保存，实际能力在下次运行生效。

---

## 10. LLM Provider 抽象

```ts
interface LLMProvider {
  chat(req: {
    system: string;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
    responseFormat: "json";
    maxTokens?: number;
  }): Promise<{ content: string }>;
}
```

- 适配器：OpenAI 兼容、Anthropic、Ollama。
- Provider 配置直接读取 `ds_llm` 的启用实例；`apiKey` 在发起请求前由 SecretStore 解析。
- 生成、修复和对话式迭代使用同一接口。
- 默认模型由用户在 `ds_llm` 记录中配置，设计文档不锁定供应商。

---

## 11. 安全模型

| 层 | MVP 措施 |
|---|---|
| 凭证落盘 | 服务端以 `ACTIVESOURCE_MASTER_KEY` 派生 AES-256-GCM 密钥；开发态可首次生成 `.data/master.key`；SQLite 仅存带认证密文与引用 |
| LLM 上下文 | 只注入 Schema、实例名和能力元数据；不注入任何实例字段值 |
| SDK 授权 | loopback HTTP + per-artifact token + Binding 白名单 |
| 应用前端 | 敏感 SDK 仅限服务端；token 和敏感记录不得进入浏览器 bundle/响应 |
| 生成代码 | 创建或覆盖前展示文件清单；成功构建后 git 快照可 diff/回滚 |
| 构建日志 | 进入 LLM 修复前截断并脱敏环境变量、token 和疑似凭证 |
| 内置表 | UI 与 Core 双重保护，禁止删除、移动、重命名和改 Schema |
| 明确不做 | MVP 不做进程沙箱、容器隔离或 Core 持有连接的凭证代理模式 |

---

## 12. MVP 路线图与验收标准

MVP 是一个完整交付，不再按“先服务、后应用”拆成两个发布阶段。

### 12.1 实施范围

- Node.js + Hono 本地 Web 服务、React/Vite Web UI、Codex 风格亮色全局导航和统一模态交互。
- 一级目录、自由 Schema、自定义数据源、实例 CRUD 和保守 Schema 演进。
- `系统设置`、`llm provider`、`服务日志`三张内置表及其差异化记录权限。
- SQLite、SchemaManager、SecretStore、LLM Provider 抽象和通用 SDK。
- 全局 AI 构建、严格 `@` 引用、多数据源绑定和 GenerationSession。
- `mcp-service` 与 `next-app` 两套模板、构建、冒烟、最多 3 轮自愈和 git 快照。
- Supervisor、服务启停、应用反代、运行日志和绑定 token 生命周期。

### 12.2 端到端 DoD

1. **自由数据源持久化**
   新建目录和自由 Schema 数据源，录入含敏感字段的实例；重启 Web 服务后目录、Schema 和实例仍存在；直接检查 SQLite 时敏感值不以明文出现。

2. **内置表策略**
   三张内置表不可删除或修改 Schema；系统设置和 llm provider 记录可增删改；服务日志只能由运行时追加，并可在 UI 查询、过滤和清理。

3. **MCP 服务闭环**
   使用 `@系统设置` 生成 MCP 服务，构建和 MCP 冒烟通过；从外部 MCP client 调用查询/更新配置后，`ds_system` 中可观察到变更；平台可启停服务并查看日志。

4. **Web 应用闭环**
   使用 `@llm provider` 生成 Web 应用，Next.js 构建和 HTTP 冒烟通过；从应用页打开 `/apps/<id>/` 后可列出 Provider；浏览器 bundle 和网络响应均不包含 API key。

5. **多绑定授权闭环**
   使用 `@服务日志 @llm provider` 生成日志诊断服务；服务卡显示两个 bindings。解除 `llm provider` 绑定后旧 token 被撤销；重启服务后访问该数据源得到 `BINDING_DENIED`，仍可访问 `服务日志`。

### 12.3 后续增强

- 嵌套目录。
- `date/json/enum/relation` 等字段类型。
- Schema 类型迁移、字段 key 重命名和敏感属性迁移。
- 进程沙箱或容器隔离。
- Core 持有连接、产物仅调用代理能力的凭证代理模式 B。
- `job` / `cli` 产物和产物市场。
- Supervisor 自动重启、退避与熔断策略。

### 12.4 已决策的运行取舍

- 凭证或绑定变更通过停止并手工重启产物生效；不尝试热替换进程内连接。
- Supervisor 捕获崩溃并记录错误，但 MVP 不自动重启。
- 数据源名称全局唯一，确保 `@名称` 可确定解析；若迁移遇到重名，保留最早记录名称，其余按 `-2`、`-3` 追加后缀并记录迁移日志。

---

## 13. 技术选型汇总

| 项 | 选择 | 理由 |
|---|---|---|
| 运行形态 | 本地 Node.js Web 服务 | 暂不引入 Electron；loopback 部署，服务端统一持有数据库与密钥 |
| 前端 | React + Vite | 独立 Web UI，浏览器不接触数据库与主密钥 |
| Core API | Hono | 轻量 Node HTTP API，同时服务管理 UI 与产物 SDK |
| 存储 | better-sqlite3 | 单用户本地应用、事务明确、部署简单 |
| 校验 | Zod | 动态 Schema、生成输出和 patch 统一校验 |
| LLM | 自建 Provider 抽象 | 可插拔，不锁定模型供应商 |
| MCP | `@modelcontextprotocol/sdk` | 标准协议与 TypeScript 模板支持 |
| 应用模板 | Next.js standalone | 服务端 SDK 边界清晰，便于本地托管 |
| 密钥 | Node `crypto` AES-256-GCM | 环境主密钥派生；开发态本地密钥文件不进入版本库 |
| 版本快照 | 产物目录 git | 原生 diff、审计和回滚 |

---

## 14. MVP 非目标

- 不提供固定连接器类型市场；自由 Schema 是 MVP 默认模型。
- 不自动把实例数据值发送给 LLM。
- 不允许浏览器端直接解析敏感字段。
- 不提供嵌套目录和跨字段关系。
- 不执行自动 Schema 类型转换或字段重命名。
- 不提供容器沙箱、自动崩溃重启、集群部署或多用户权限系统。
