# ActiveSource 产品与架构设计文档

> 版本：v0.1（草案）  日期：2026-07-21
> 状态：头脑风暴共识稿，作为 Phase 1 开发基准

---

## 1. 产品定位

**一句话**：ActiveSource 是一个 AI 原生的数据管理平台——数据源不只是"被增删改查的数据"，而是携带**语义与能力**的一等公民；用户用自然语言基于数据源生成可运行的**服务**与**应用**，平台负责生成、托管与生命周期管理。

### 1.1 与传统方案的区别

| 维度 | 传统数据库 | Retool / n8n | v0 / Bolt | ActiveSource |
|---|---|---|---|---|
| 数据语义 | 无（只有表结构） | 人工连线 | 无持久数据源 | 数据源带类型语义与能力声明 |
| 构建方式 | SQL | 人拖组件 | AI 生成 | AI 生成 |
| 产物托管 | 不管 | 平台内运行 | 不托管/导出 | 平台托管（进程级） |
| 数据绑定 | 连接串硬编码 | 平台连接池 | 无 | **活绑定**：运行时凭证注入 |
| 产物对外协议 | — | Web | Web | Web + **MCP**（可被任何 AI agent 消费） |

### 1.2 产品形态

- **单用户桌面应用**（Electron），Windows 优先，数据全部本地。
- LLM 能力**可插拔**：OpenAI 兼容 API（GLM / DeepSeek / 通义等）、Anthropic、本地 Ollama，用户配自己的 key。

---

## 2. 核心概念模型

```mermaid
graph LR
    subgraph 数据源域
        DT[DatasourceType<br/>数据源类型] --> CAP[Capability<br/>能力声明]
        DS[Datasource<br/>数据源] --> DT
        DS --> INS[Instance<br/>实例记录]
    end
    subgraph 产物域
        ART[Artifact<br/>产物: 服务/应用] --> BIND[Binding<br/>绑定]
        BIND --> DS
    end
    subgraph 平台域
        PIPE[GenerationPipeline<br/>生成管线] --> ART
        RT[Runtime<br/>托管运行时] --> ART
        SEC[SecretStore<br/>密钥库] --> BIND
    end
```

| 概念 | 定义 | 示例 |
|---|---|---|
| **DatasourceType** | 数据源类型。内置预置，声明 schema（字段定义）与 capabilities（能干什么），并附带平台侧 SDK 实现 | `server_connection`（SSH 服务器连接） |
| **Capability** | 能力的结构化描述：名称、说明、参数、SDK 方法签名。是 AI 生成时的"菜单" | `ssh.exec(command)`、`sftp.upload(local, remote)` |
| **Datasource** | 某类型下的一个数据集合，用户创建并命名 | "远程服务器连接" |
| **Instance** | 数据源里的一条记录；非敏感字段明文存，敏感字段存密钥库引用 | "生产A"：host=10.0.0.1（明文），password→secret#7（引用） |
| **Artifact** | AI 生成并注册进平台的产物。`kind ∈ {service, app, job, cli}`（Phase 1 只做 service，Phase 2 加 app） | MCP 服务、SFTP 文件管理器 |
| **Binding** | 产物 ↔ 数据源的绑定关系，凭证注入的逻辑通道 | MCP 服务绑定"远程服务器连接"，别名为其 `@名` |
| **GenerationSession** | 产物的生成/迭代对话上下文，支撑对话式修改 | "把文件列表默认改成网格视图" |

### 2.1 铁律：凭证永远不进 LLM 上下文

- **生成时**：LLM 只看到数据源的 schema、capability 描述、实例的**名称与非敏感字段**（host 可配置脱敏）。
- **运行时**：产物进程通过平台 SDK 按需解析凭证引用，真实密码只在产物**进程内存**中出现（见 §8.3 信任模型）。
- 效果：prompt 被截屏、代码被分享、LLM 供应商留日志，均不泄露密码。

---

## 3. 关键用户场景（端到端流程）

### 3.1 案例①：生成 MCP 服务（Phase 1 验收场景）

1. 用户创建数据源"远程服务器连接"（类型 `server_connection`），录入 2 台服务器实例。
2. 用户输入提示词：`@远程服务器连接 帮我构建一个mcp服务器…connect/exec…`。
3. 平台解析 `@引用` → 收集该数据源的 schema + capabilities + SDK 文档片段 → 组装生成请求。
4. LLM 基于 **MCP 服务模板**生成业务逻辑（tool 定义、connect/exec 实现）。
5. 平台落盘 → `pnpm install` → `tsc` 构建 → **冒烟**（启动后 MCP `list_tools` 握手成功）→ 失败则错误回喂自愈（≤3 轮）。
6. 注册到"数据源 > 服务"页，状态 `ready`；用户点击启动 → 平台 fork 子进程，注入绑定 → 状态 `running`，暴露 HTTP/SSE 端点（附 stdio 桥接说明供本地 agent 接入）。
7. 外部 AI agent 连接该 MCP 端点，调用 `connect 生产A` → 产物经 SDK 向平台解析"生产A"的凭证 → 建立 SSH 连接 → `exec ls` 执行成功。

### 3.2 案例②：生成 SFTP 文件管理器（Phase 2 验收场景）

1–3 同上。4. LLM 基于 **Next.js 应用模板**生成页面（下拉框、路径栏、三视图文件列表、拖拽上传下载）。5. `next build` 出 standalone → 平台分配端口托管。6. 反向代理挂载到 `/apps/<id>/`，注册到"数据源 > 应用"页。7. 用户在同一域下访问，复用平台登录态。

### 3.3 对话式迭代（贯穿所有阶段）

产物不是一次性生成物。用户对已有产物追加需求 → 平台在 **GenerationSession** 上下文中让 LLM **patch 现有代码**（而非重新生成）→ 重新构建冒烟 → 保留旧版本快照可回滚。

---

## 4. 设计原则

1. **凭证不进 LLM**（§2.1，架构铁律）。
2. **模板 + AI 填空，而非全自由生成**：平台模板预置工程化的一切（依赖、构建、SDK 接线、注册逻辑），AI 只写业务逻辑。质量可控，自愈成本低。
3. **数据源是活绑定**：数据变更（加一台服务器）不需要重新生成，产物运行时自然可见。这是相对"AI 生成一次性代码"的核心红利。
4. **生成必须冒烟**：产物注册前必须通过构建 + 启动验证；"看起来能跑"不算数。
5. **进程级托管，不上容器**：单用户桌面场景，子进程监管足够；容器化是未来选项而非现在。
6. **平台与产物同一语言生态**（全 TypeScript）：SDK 才能无缝，模板才能预接线。

---

## 5. 系统架构

```mermaid
graph TD
    subgraph Electron
        UI[Renderer<br/>React 前端] -->|IPC/HTTP| CORE[Platform Core<br/>主进程内 Hono 服务]
    end
    subgraph PlatformCore[Platform Core 模块]
        CORE --> REG[DatasourceRegistry<br/>数据源注册表]
        CORE --> AREG[ArtifactRegistry<br/>产物注册表]
        CORE --> PIPE[GenerationPipeline<br/>生成管线]
        CORE --> SUP[Supervisor<br/>进程监管]
        CORE --> PROXY[AppHosting<br/>反向代理 /apps/*]
        CORE --> LLM[LLM Provider 抽象层]
        CORE --> SEC[SecretStore<br/>safeStorage 加密]
        PIPE --> LLM
        PIPE --> TPL[(产物模板<br/>mcp-service / next-app)]
        REG --> DB[(SQLite)]
        AREG --> DB
        SEC --> DB
    end
    subgraph Artifacts[产物进程]
        SUP --> SVC[MCP 服务进程<br/>node artifacts/xxx]
        PROXY --> APP[Next.js 应用进程<br/>:动态端口]
        SVC -->|SDK 本地调用| CORE
        APP -->|SDK 本地调用| CORE
    end
```

### 5.1 模块职责

| 模块 | 职责 |
|---|---|
| **DatasourceRegistry** | 数据源类型注册、数据源/实例 CRUD、schema 校验（zod）、敏感字段分流到 SecretStore |
| **SecretStore** | 凭证加解密。用 Electron `safeStorage`（Windows 上走 DPAPI，密钥绑定当前用户），密文存 SQLite |
| **LLM Provider 抽象** | 统一 `chat()` 接口 + 结构化输出；适配 OpenAI 兼容 / Anthropic / Ollama |
| **GenerationPipeline** | prompt 组装（@引用解析、schema/capability/SDK 文档注入）→ 生成 → 落盘 → install/build → 冒烟 → 自愈循环 → 注册 |
| **ArtifactRegistry** | 产物元数据、状态机、绑定关系、版本快照、生成会话 |
| **Supervisor** | 服务类产物：fork 子进程、环境变量注入、启停、崩溃捕获与日志落盘、端口分配 |
| **AppHosting** | 应用类产物：构建产物托管 + `/apps/<id>/` 反代到动态端口 |
| **SDK（@activesource/sdk）** | 产物侧库：经 loopback HTTP（带 per-artifact token）调 Core，查询实例、解析凭证、上报心跳 |

### 5.2 仓库结构（pnpm monorepo）

```
ActiveSource/
  apps/desktop/        # Electron shell（main + renderer）
  packages/core/       # Platform Core（注册表/管线/监管/密钥库/LLM 抽象）
  packages/sdk/        # @activesource/sdk，产物侧库
  templates/
    mcp-service/       # MCP 服务模板（Phase 1）
    next-app/          # Next.js 应用模板（Phase 2）
  artifacts/           # 生成的产物（gitignore，平台管理）
  docs/
```

---

## 6. 数据模型（SQLite 草案）

```sql
-- 数据源类型（内置 seed + 未来自定义）
CREATE TABLE datasource_types (
  key          TEXT PRIMARY KEY,          -- 'server_connection'
  name         TEXT NOT NULL,
  schema_json  TEXT NOT NULL,             -- 字段定义（含哪些字段是敏感字段）
  caps_json    TEXT NOT NULL,             -- capability 描述（供 prompt 注入）
  builtin      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE datasources (
  id          TEXT PRIMARY KEY,           -- uuid
  type_key    TEXT NOT NULL REFERENCES datasource_types(key),
  name        TEXT NOT NULL,              -- '远程服务器连接'
  description TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE datasource_instances (
  id            TEXT PRIMARY KEY,
  datasource_id TEXT NOT NULL REFERENCES datasources(id),
  name          TEXT NOT NULL,            -- '生产A'
  data_json     TEXT NOT NULL,            -- 非敏感字段明文
  secrets_json  TEXT NOT NULL DEFAULT '{}',-- {字段名: secret_id}
  UNIQUE(datasource_id, name)
);

CREATE TABLE secrets (                    -- 仅存密文，明文从不落盘
  id         TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE artifacts (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,            -- service | app | job | cli
  name          TEXT NOT NULL,
  description   TEXT,
  prompt        TEXT NOT NULL,            -- 原始提示词（审计/再生成用）
  template_key  TEXT NOT NULL,            -- mcp-service | next-app
  path          TEXT NOT NULL,            -- artifacts/<id>/
  status        TEXT NOT NULL,            -- building|ready|running|stopped|error
  port          INTEGER,
  error         TEXT,                     -- 最近错误摘要
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE artifact_bindings (
  artifact_id   TEXT NOT NULL REFERENCES artifacts(id),
  datasource_id TEXT NOT NULL REFERENCES datasources(id),
  alias         TEXT NOT NULL,            -- prompt 中的 @名
  PRIMARY KEY (artifact_id, datasource_id)
);

CREATE TABLE generation_sessions (        -- 对话式迭代上下文
  id           TEXT PRIMARY KEY,
  artifact_id  TEXT NOT NULL REFERENCES artifacts(id),
  messages_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
```

产物**版本快照**：不做成表，直接对 `artifacts/<id>/` 建 git 仓库（每次成功构建一个 commit），零成本获得 diff/回滚。

---

## 7. 生成管线详细设计

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as Pipeline
    participant L as LLM
    participant B as 构建器
    U->>P: prompt（含 @远程服务器连接）
    P->>P: 解析 @引用 → 拉取 schema/capability/SDK 文档片段
    P->>L: system(模板规范+SDK 契约+输出格式) + user(prompt+数据源描述)
    L-->>P: 结构化输出 {files: [{path, content}]}
    P->>B: 模板拷贝 → 业务文件覆盖落盘 → install → build → 冒烟
    alt 失败（≤3 轮）
        B-->>P: 错误日志（截断）
        P->>L: 修复请求（错误+相关文件）
        L-->>P: patch 后的文件
    end
    B-->>P: 冒烟通过
    P->>P: 注册产物 + 建绑定 + git 快照
    P-->>U: 状态 ready（可启动）
```

### 7.1 Prompt 注入内容（生成时 LLM 可见的信息边界）

- ✅ 数据源名称、类型、字段名与类型、capability 列表与签名、实例的**名称**列表（供 `connect 服务器名称` 这类交互）
- ✅ `@activesource/sdk` 的 API 文档片段（按模板预置，不依赖 LLM 记忆）
- ✅ 产物规范：入口文件、必须实现的接口、禁止事项（如禁止硬编码凭证、禁止新增重型依赖）
- ❌ 任何 secret 明文；❌ 实例敏感字段值；host 等半敏感字段默认脱敏（可配置）

### 7.2 冒烟标准

| 产物类型 | 冒烟 |
|---|---|
| MCP 服务 | 进程启动 5s 不退出；MCP `initialize` + `tools/list` 握手成功，且返回的 tool 数 ≥ prompt 要求的命令数 |
| Next.js 应用 | `next build` 成功；启动后 HTTP GET `/` 返回 200 |

---

## 8. 产物托管与 SDK 契约

### 8.1 服务（Service）

- `Supervisor` fork 子进程，注入环境变量：`ACTIVESOURCE_CORE_URL`、`ACTIVESOURCE_TOKEN`（per-artifact，启动时签发）、绑定关系。
- 崩溃捕获 stdout/stderr → 日志文件 + 状态 `error`；MVP 不做自动重启，Phase 3 加策略。
- MCP 服务对外暴露 **HTTP/SSE**（通用）；文档给出 stdio 桥接方式（供 Claude Code 等 stdio-only agent 经 `mcp-remote` 接入）。

### 8.2 应用（App）

- Next.js standalone 构建；Core 分配端口并托管进程；反代 `/apps/<id>/` → `127.0.0.1:<port>`，统一域与登录态。

### 8.3 SDK 契约与信任模型

```ts
// @activesource/sdk（产物侧）
import { useDatasource } from "@activesource/sdk";

const ds = useDatasource("远程服务器连接");           // 经 ACTIVESOURCE_TOKEN 鉴权
const instances = await ds.listInstances();           // [{ name, host, port, username, …非敏感 }]
const creds = await ds.resolveCredentials("生产A");    // { username, password } 真实凭证
```

- **模式 A（MVP）**：`resolveCredentials` 把明文凭证送进产物进程内存。单用户桌面、产物即用户自己授意生成的代码——信任模型等同"用户自己写的脚本"。
- **模式 B（未来）**：连接由 Core 持有（`ds.sshExec("生产A", "ls")`），凭证不出 Core。更安全但延迟高、API 受限。SDK 接口设计上预留。
- 明确取舍写进文档，不假装模式 A 是沙箱。

---

## 9. 数据源类型体系

Phase 1 内置 1 个、预留 4 个：

| 类型 | 状态 | Capabilities（示例） |
|---|---|---|
| `server_connection` | **Phase 1 实现** | `sshExec(instance, cmd)`、`sftpUpload/Download`、`listInstances()`；SDK 底层用 `ssh2` |
| `database` | 预留 | `query(sql)`、`listTables()` |
| `api_credential` | 预留 | `request(endpoint, params)`（带鉴权头注入） |
| `object_storage` | 预留 | `put/get/list` |
| `message_queue` | 预留 | `publish/subscribe` |

类型 = `schema（zod）` + `caps_json（prompt 用能力描述）` + `SDK 模块（平台侧实现）`。自由 schema（AI 纯推断语义）留作 Phase 3 探索，不进 MVP。

---

## 10. LLM Provider 抽象

```ts
interface LLMProvider {
  chat(req: {
    system: string;
    messages: { role: "user" | "assistant"; content: string }[];
    responseFormat: "json";           // 结构化输出
    maxTokens?: number;
  }): Promise<{ content: string }>;
}
```

- 适配器：`openai-compat`（baseURL 可配，覆盖 GLM/DeepSeek/通义/Kimi 等）、`anthropic`、`ollama`。
- 生成与修复走同一接口；provider 配置存 `settings`（API key 同样进 SecretStore）。
- 模型选择建议默认留给用户配置，不在文档里锁死。

---

## 11. 安全模型

| 层 | 措施 |
|---|---|
| 凭证落盘 | Electron `safeStorage`（Win: DPAPI）加密后存 SQLite；明文从不写盘 |
| LLM 上下文 | 只注入 schema/capability/实例名；secret 与敏感值零暴露（§7.1） |
| SDK 通道 | loopback HTTP + per-artifact token；token 不进产物代码（启动时 env 注入） |
| 生成代码 | 生成前展示将要创建/覆盖的文件清单；版本快照（git）支持审计与回滚 |
| API key | 用户 LLM key 同样走 SecretStore |
| 明确不做 | MVP 不做进程沙箱/容器隔离（单用户桌面，见 §8.3） |

---

## 12. MVP 路线图与验收标准

### Phase 1 —— 数据源 + MCP 服务生成（跑通案例①）
- 范围：Electron 骨架、Core 模块、SQLite、`server_connection` 类型、LLM 抽象、MCP 服务模板、生成管线（含自愈）、Supervisor、服务启停 UI、日志查看。
- **DoD**：录入 1 台测试服务器 → 用 §3.1 提示词生成 MCP 服务 → 从外部 agent（如 Claude Code）连接并执行 `connect` / `exec` 成功 → 平台可启停服务并查看日志。

### Phase 2 —— 应用生成与托管（跑通案例②）
- 范围：`next-app` 模板、AppHosting 反代、应用页 UI、GenerationSession 对话式迭代 + 版本回滚。
- **DoD**：用 §3.2 提示词生成文件管理器，页面可访问；服务器选择/路径导航/三视图切换可用；拖拽上传下载真实生效；追加一句修改指令能 patch 成功。

### Phase 3 —— 扩展
- 更多数据源类型、产物组合（应用调用服务）、`job/cli` 产物类型、自由 schema 数据源、模式 B 凭证代理、产物市场。

---

## 13. 技术选型汇总

| 项 | 选择 | 理由 |
|---|---|---|
| 桌面壳 | Electron | 全 TS 单语言、主进程直接承载 Core，免 sidecar 复杂度；Tauri 为备选（需 Rust 链，收益仅体积） |
| 前端 | React + Vite | 与产物模板同生态 |
| Core API | Hono | 轻量、同时供 IPC 与 loopback HTTP |
| 存储 | better-sqlite3 | 单用户桌面、零依赖、同步 API 简单可靠 |
| LLM | 自建 Provider 抽象（§10） | 可插拔，不锁定 |
| SSH | ssh2 | `server_connection` 类型 SDK 底层 |
| MCP | @modelcontextprotocol/sdk | 产物模板预置 |
| 应用模板 | Next.js（standalone 输出） | 案例②指定，托管友好 |
| 校验 | zod | schema/生成输出/patch 统一校验 |
| 版本快照 | 产物目录 git | 零成本 diff/回滚 |

---

## 14. 开放问题（不阻塞 Phase 1）

1. **自定义数据源类型**：用户能否自己定义 schema + 让 AI 生成该类型的 SDK 实现？（Phase 3 探索）
2. **实例选择 UI 标准**：产物如何选择"当前实例"——connect 命令式（案例①）、下拉框（案例②）、还是绑定默认实例？需要在 SDK 层统一抽象。
3. **多数据源产物**：一个产物绑定多个数据源（如"把服务器日志同步进数据库"）——Binding 表已支持，prompt 语法与生成规范待定。
4. **凭证轮换**：改密码后如何优雅失效已运行产物的连接（MVP：重启产物即可）。
5. **崩溃重启策略**：Supervisor 的 restart policy（次数/退避）Phase 3 细化。
