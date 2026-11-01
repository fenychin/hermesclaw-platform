# SPEC.md — ORRIX OS 底座操作系统规格书

> 版本: V1.0.0-draft
> 日期: 2026-10-21
> 状态: **待 Workspace OWNER 批准**（批准后方可进入 Stage 3 剥离执行）
> 共识来源: 2026-10-21 架构反向采访 8 问 8 答（附录 A）
> 治理依据: HermesClaw-v3 `AGENTS.md` V3.44.08-dev / `CLAUDE.md` v3.7（剥离期间继续生效）
> 血统依据: AGENTS.md §12.9 血统清单（UCA-2026-001）

---

## 第一章：产品定位与设计原则

### 1.1 一句话定义

ORRIX OS 是从 HermesClaw-v3 剥离出的**通用 AI 数字员工操作系统底座**：稳定、安全、可扩展，
面向 B2B 市场的企业定制与个性化业务，**不绑定任何行业**（外贸只是其上的第一个发行版）。

### 1.2 四层架构定位（对原三域架构的升维）

| 层 | 名称 | 职责 | 剥离后形态 |
|---|---|---|---|
| L5 | **插件层 Plugin Layer** | 行业包 / 官方插件包 / 企业定制包 / Skills | `industry-packs/*`，可装卸、可签名、可升级 |
| L4 | **应用层 Application** | ORRIX Console 治理控制台 + 通用对话助手 + LLM Gateway | `apps/web`（瘦身后） |
| L3 | **内核层 Kernel** | 意图/编排/策略/记忆/评估/提案/审批/审计 + 契约 + 运行时池 | `packages/agent-os`（五入口不变） |
| L2 | **执行域 Execution** | 自持执行核 + 浏览器舰队 + 子服务 + 记忆桥 | 树内接管 OpenClaw；保留 hermes-bridge 🟢 |
| L1 | **Provider 中立层** | LLM / 搜索等多供应商抽象与降级链 | 新增 LLM Gateway 契约 |

### 1.3 不可协商的设计原则（继承自 AGENTS.md，改写为 ORRIX OS 语境）

1. **内核不执行业务，插件不侵蚀内核**：插件只能通过 manifest + 公开 schema 注入资产，禁止侵入内核与执行核。
2. **治理门禁不可绕过**：审批防线（§6.5/§6.6）、审计留痕（§6.2）、对话机密防护（§6.7）原文级继承。
3. **Provider 中立**：底座不绑死任何 LLM/搜索厂商；降级哲学（db-fallback 范式）上升为**底座强制契约**。
4. **闭源商业**：ORRIX OS 为闭源商业产品（Q8 决议）；Pack SDK 生态文档 Phase 3 才对外开放。
5. **执行核完全自持**：OpenClaw 🔴 冻结上游加速树内接管，接管完成后 ORRIX OS 执行域 100% self-built（§7.3 血统清单更新）。
6. **零生产影响**：ORRIX OS 全程在 `orrix-os` 分支孵化，不部署、不切流、不影响 HermesClaw 现网蓝绿。

---

## 第二章：边界判定（Q1 决议落地）

### 2.1 模块归属裁决表

| # | 模块 | 归属 | 去向 |
|---|---|---|---|
| ① | 行业情报中心大屏（A1-A5 心跳 Agent、Three.js 星云、9 个 intel skills） | **官方插件包** | `industry-packs/industry-intelligence-v2`（SSE/心跳**基础设施**留底座，展示与 Agent 资产进包） |
| ② | 内容工厂/视频生成 + 营销出站域（~35 个 model + studio/content-factory UI） | **官方插件包** | `industry-packs/content-factory`（outbound 与内容工厂是否拆两包，Stage 3 依内聚度定，默认一包两模块） |
| ③ | 浏览器舰队（browser-vnc / browser-orchestrator / browser-use-svc + SearchTask 等模型） | **底座** | 通用执行能力，B2B OS 必备 |
| ④ | 计费增长域（Subscription / Invoice / CreditLedger / Invite / Waitlist 等 ~17 model） | **底座** | B2B 计量计费必备 |
| ⑤ | marketing 官网页面 | **不进底座** | 留在 HermesClaw-v3 原仓库，ORRIX OS 不携带 |
| — | 外贸业务（4 model + `app/api/foreign-trade|inquiries|quotations|exchange-rates` + lib/server ~58 文件 + 13 个 ft-* 技能） | **官方插件包** | `industry-packs/foreign-trade`（回归样板） |

### 2.2 底座开箱定义（Q6 决议）

裸 ORRIX OS（一个包都不装）= **纯管理控制台 + 通用对话助手**：
- 控制台：工作区/成员/RBAC、Agent 管理、技能与连接器、审批中心、审计、包管理、模型与 Provider 配置。
- 通用助手：可对话、可编排通用工作流，但无任何行业技能。
- 附带 **`office-starter` 通用办公员工示例包**（官方签名，作为企业定制包的最小参考实现）。

---

## 第三章：系统架构

### 3.1 总体分层架构

```mermaid
flowchart TB
    subgraph PL["L5 插件层 · 可装卸（industry-packs/*）"]
        FTP["foreign-trade<br/>外贸官方包"]
        CFP["content-factory<br/>内容工厂 + 营销出站官方包"]
        IIP["industry-intelligence<br/>行业情报官方包"]
        OSP["office-starter<br/>通用办公示例包"]
        ECP["企业定制包<br/>B2B 交付物（未来）"]
    end

    subgraph APP["L4 应用层 · apps/web（瘦身后）"]
        CONSOLE["ORRIX Console<br/>治理控制台：/brain /settings /approvals /packs"]
        CHAT["通用对话助手<br/>会话/编排/项目空间"]
        GW["LLM Gateway<br/>Provider 中立路由 + 降级链"]
    end

    subgraph KER["L3 内核层 · packages/agent-os（@orrix/*）"]
        EC["event-contracts<br/>三域契约单源"]
        HK["kernel<br/>意图/编排/策略/记忆/评估/提案"]
        SDK["sdk<br/>manifest 验签 + 装载 + 强 schema provision"]
        RP["runtime-pool<br/>运行时租约/心跳/回收"]
    end

    subgraph EXE["L2 执行域 · 完全自持"]
        ADP["adapter<br/>执行适配（树内接管 OpenClaw）"]
        FLEET["浏览器舰队<br/>vnc / orchestrator / use-svc"]
        SUBS["子服务<br/>research-service / vision-ocr-service"]
        HB["hermes-bridge 记忆桥<br/>🟢 v0.21.0 选点冻结"]
    end

    subgraph PROV["L1 Provider 中立层"]
        LLMP["LLM：OpenAI 兼容 / Anthropic / Gemini / 本地 Ollama·vLLM"]
        SRCH["搜索：Tavily → Bing → DuckDuckGo 降级链"]
    end

    DB[("PostgreSQL<br/>底座 schema + PackDataRecord + pack 强 schema 表")]

    PL -->|"manifest + Ed25519 签名"| SDK
    CONSOLE --> HK
    CHAT --> HK
    GW --> LLMP
    HK --> EC
    SDK --> EC
    HK --> RP
    RP --> ADP
    ADP --> FLEET
    ADP --> SUBS
    HK <-->|"记忆读写"| HB
    SUBS --> SRCH
    HK --> DB
    ADP --> DB
    SDK --> DB
```

### 3.2 插件安装生命周期（强制验签）

```mermaid
sequenceDiagram
    participant U as Workspace OWNER（自助安装）
    participant API as POST /api/packs/install
    participant SDK as sdk（验签 + manifest 校验）
    participant DB as PostgreSQL
    participant CR as Capability Registry

    U->>API: manifest + signature + signingKeyId
    API->>SDK: Ed25519 验签 + zod 强校验
    SDK-->>API: 失败 → 403 signature.invalid（终止）
    API->>API: OS 版本兼容门禁（semver：compatibleOsVersion）
    API->>DB: 二阶段审计 pack.install.started（pending）
    API->>DB: 强 schema 表 provision（pack_<id>__* 受控 migration）
    API->>CR: 版本化能力注册（幂等，重复视为已装跳过）
    API->>DB: 审计更新 pack.installed / pack.install.failed（含回滚 deprecate）
    API-->>U: 安装结果 + 健康度端点
```

### 3.3 LLM Gateway 降级链（底座强制契约）

```mermaid
flowchart LR
    REQ["路由请求"] --> P1["provider #1（priority 最高）"]
    P1 -->|"超时/5xx/限流"| P2["provider #2"]
    P2 -->|"仍失败"| PN["provider #N（含本地模型兜底）"]
    PN -->|"全部不可用"| FB["db-fallback<br/>只读统计/缓存结果<br/>显式标记 mode:db-fallback"]
    FB -->|"无缓存可用"| ERR["结构化错误<br/>message + reason + nextStep"]
    P1 & P2 & PN -->|"成功"| OK["正常响应 + ModelUsageRecord 计量"]
```

规则（沿 §9.4 精神，升级为底座契约）：
- 降级**不允许**抛未捕获错误中断调用方（Agent 心跳、工作流节点均受保护）。
- 降级输出必须显式携带 `mode: "db-fallback"`，前端可区分数据可信度。
- 降级只写 `logger.warn/error`，**禁止**写 AuditLog 高风险日志（配置问题不污染审计链）。

---

## 第四章：数据库 Schema 设计

### 4.1 总量与拆分

| 类别 | 数量 | 处置 |
|---|---|---|
| 外贸专属（Inquiry / Quotation / MarketIntelligence / ExchangeRate） | 4 | 移出 → foreign-trade 包强 schema 表 |
| 营销出站 + 内容工厂 + studio | ~35 | 移出 → content-factory 包 |
| 底座保留（认证/租户/Agent/项目/记忆/连接器/工作流/治理/运行时池/ORRIX 能力注册/工件/浏览器搜索/计费增长/调度/IM） | ~142 | 瘦身保留 |
| **新增底座 model** | 3 + 若干扩展 | 见 4.2 |

### 4.2 新增与扩展 model（Prisma 片段）

```prisma
// 新增：包签名公钥登记（manifest 强制验签，Q4 决议）
model PackSigningKey {
  id        String         @id @default(cuid())
  keyName   String         @unique
  algorithm String         @default("ed25519")
  publicKey String
  status    PackKeyStatus  @default(active)
  createdAt DateTime       @default(now())
}

enum PackKeyStatus {
  active
  retired
  compromised
}

// 新增：插件包长尾数据统一 JSONB 存储（Q2 混合持久化 C 方案）
model PackDataRecord {
  id          String   @id @default(cuid())
  workspaceId String
  packId      String
  collection  String   // 包内自定义集合，如 "outreach.drafts"
  refKey      String?  // 可选业务键：幂等 / upsert / 精确检索
  data        Json
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@index([workspaceId, packId, collection])
  @@index([packId, collection, refKey])
}

// 新增：Provider 中立模型端点注册表（Q6 决议）
model ModelProviderConfig {
  id        String          @id @default(cuid())
  provider  String          // openai | anthropic | gemini | openai-compatible | ollama | vllm
  label     String
  baseUrl   String
  apiKeyRef String?         // 指向 Secret 表，禁止明文（沿 §6.7.2-4）
  modelId   String
  priority  Int             @default(100)  // 降级链顺序，小者优先
  enabled   Boolean         @default(true)
  health    ProviderHealth  @default(unknown)

  @@index([provider, enabled, priority])
}

enum ProviderHealth {
  healthy
  degraded
  unknown
  down
}

// 扩展：IndustryPackInstallation 增列（安装凭据与 schema 声明）
//   signedManifestHash String?   规范化 manifest 摘要
//   signature          String?   Ed25519 签名值
//   signingKeyId       String?   → PackSigningKey.id
//   schemaDeclarations Json?     强 schema 表声明（受控白名单 DSL）
//   installedTables    Json?     已建 pack_<id>__* 表清单
```

Phase 2 预留（本期只留迁移位，不实现）：`SsoConnection`（OIDC/SAML）、`RoleDefinition`（租户自定义角色）、`ScimToken`。

### 4.3 混合持久化规则（Q2-C 决议）

1. **强 schema 表**：包在 `schemaDeclarations` 中声明少量核心表，安装器生成 `pack_<packId>__<Table>` 前缀表。
   - 类型白名单：`String / Int / Float / Boolean / DateTime / Json` + 强制 `workspaceId` 列。
   - **禁止外键指向底座核心表**（防插件侵蚀底座，对应原 §2.3 边界）。
   - Phase 1 由安装器输出受控 migration 模板人工执行；Phase 2.3 完成自动化。
2. **长尾数据**：一律走 `PackDataRecord` JSONB 集合，包内自定义 `collection` 命名空间。
3. **卸载语义**：Graceful Deprecation——软标记废弃、数据保留，**禁止物理删除**（沿 §3.5 维护清理约定）。

### 4.4 Migration 策略（Q2 决议）

- 底座从**全新 `0001_orrix_os_init`** 起步，不继承 HermesClaw-v3 迁移历史。
- 交付采用 `prisma migrate deploy`；HermesClaw 现网数据库与本底座**无任何迁移交集**（物理隔离）。
- 包强 schema 表变更 = 包版本升级的一部分，必须携带 `migrationRules`（沿 CLAUDE.md §6.3）。

---

## 第五章：核心 API 契约

> 形态约定：核心契约一律 **API Route + Zod schema 单源**（`packages/agent-os/src/event-contracts`），
> 延续现有 TanStack Query 消费范式；Server Actions 仅限控制台表单等低风险 UI 场景，**禁止双轨**。
> 所有写操作走既有审计范式（顶层 `workspaceId/targetType/targetId` 强关联 + 二阶段审计）。

### 5.1 插件包生命周期（新增）

| 端点 | 方法 | 请求要点 | 成功响应 | 审计动作 |
|---|---|---|---|---|
| `/api/packs/install` | POST | `manifestUrl` 或上传 + `signature` + `signingKeyId` | `{ installationId, status: installed, capabilities[] }` | `pack.install.started` → `pack.installed / pack.install.failed` |
| `/api/packs` | GET | — | 包清单 + 健康度聚合 | — |
| `/api/packs/:packId/health` | GET | — | 能力健康 + 24h 调用统计 | — |
| `/api/packs/:packId/activate` | POST | `confirm: true` | `{ status: active }` | `pack.activated` |
| `/api/packs/:packId/deactivate` | POST | `confirm: true` | `{ status: inactive }` | `pack.deactivated` |
| `/api/packs/:packId/upgrade` | POST | `targetVersion` + 新签名 | `{ status, migrationReport }` | `pack.upgrade.started/completed/failed` |
| `/api/packs/:packId` | DELETE | `confirm: true`（high 风险二次确认） | `{ status: uninstalled }` | `pack.uninstalled`（graceful，不物理删） |

错误契约（三段式，沿 CLAUDE.md §14.4）：`signature.invalid` / `osVersion.incompatible` / `schema.provision.failed` 均返回 `{ message, reason, nextStep }`。

### 5.2 LLM Gateway（新增）

| 端点 | 方法 | 请求要点 | 响应 |
|---|---|---|---|
| `/api/llm/route` | POST | `{ capability, input, preferences? }`（taskId/workflowRunId 如适用） | `{ content, provider, modelId, mode: "normal" \| "db-fallback", usage }` |
| `/api/llm/providers` | GET | — | 供应商清单 + health + priority + 配额 |
| `/api/llm/providers` | POST/PATCH | ADMIN+ | 增改端点配置（`apiKeyRef` 仅存 Secret 引用） |

Provider 官方支持矩阵（Phase 1）：

| 类别 | 供应商 |
|---|---|
| OpenAI 兼容 | OpenAI、DeepSeek、通义 Qwen、GLM、Kimi（Moonshot）、任意兼容端点 |
| 原生协议 | Anthropic、Google Gemini |
| 本地 | Ollama、vLLM（OpenAI 兼容端点形态） |
| 搜索（执行域） | Tavily → Bing HTML → DuckDuckGo（research-service 既有降级链平移） |

### 5.3 认证（Q7 决议：Phase 1 保留现状）

- 保留：邮箱密码（AuthJS 现状）+ `ApiKey`（企业系统集成）。
- Phase 2 追加：`/api/auth/sso/oidc/*`、`/api/auth/sso/saml/*`、`/api/scim/v2/*`、审计导出 `GET /api/admin/audit/export`。
- 认证层在底座预留 `AuthProvider` 扩展点（strategy 模式），保证 Phase 2 无破坏性变更。

### 5.4 既有核心 API 平移清单（不重写，仅随剥离收敛）

`/api/workflow-runs*`、`/api/approvals*`、`/api/rollbacks*`、`/api/brain/*`、`/api/schedules*`、
`/api/projects*`、`/api/agents*`、`/api/connectors*`、`/api/models`、`/api/capabilities*`、`/api/cron/*` —— 契约与审计动作不变；`CONTRACT_VERSION` 升 `2.0`（manifest 兼容门禁字段同步更名 `compatibleHermesApi` → `compatibleOsVersion`）。

---

## 第六章：分阶段里程碑（Phase 1-3）

### Phase 1 — 底座孵化（分支期，即本计划 Stage 3/4）

| # | 里程碑 | 验收标准 |
|---|---|---|
| 1.1 | `orrix-os` 分支创建（干净基线切出，不触碰现网分支） | 分支存在；`main`/`V3.00.24.20-Beta` 零 diff |
| 1.2 | 外贸 + 内容工厂 + marketing 代码剥离（API 路由、lib/server、UI 分区、ft-* 技能移出） | 底座树 `grep "foreign-trade\|inquiry\|quotation"` 业务命中为 0（插件目录除外） |
| 1.3 | Schema 瘦身（移出 4+~35）+ 全新 `0001_orrix_os_init` + 新 model（4.2 节） | `prisma migrate deploy` 于空库成功；`pnpm -r build` + 全量测试绿 |
| 1.4 | LLM Gateway Provider 中立化 + db-fallback 强制契约 | 降级链单测（模拟 provider 全挂 → db-fallback → 结构化错误）；ModelUsageRecord 计量可见 |
| 1.5 | 品牌中性化 + ORRIX OS 治理宪法（重写 AGENTS.md/README，见第七章映射） | 文档评审通过；UI 无 HermesClaw/外贸文案残留 |
| 1.6 | docker compose 单客户交付件（Q3 决议：postgres/app/cron/research/vision-ocr + browser profile 可选） | `docker compose up` 全健康；**不部署任何现网** |
| 1.7 | `office-starter` 示例包 + 三大官方插件包（foreign-trade / content-factory / industry-intelligence）拆分与 Ed25519 签名 | 每包 manifest 过验签装载 |
| 1.8 | **插件回归验收**：裸底座 → 安装 foreign-trade 包 → 询盘/报价/工作流闭环跑通 | 即插即用样板成立 = Stage 4 通过 |

### Phase 2 — 企业能力

| # | 里程碑 | 验收标准 |
|---|---|---|
| 2.1 | SSO（OIDC 优先，SAML 随后）+ SCIM + 审计导出 + 租户自定义角色 | Q7 全部诉求闭环 |
| 2.2 | **执行核树内接管完成**（OpenClaw 彻底 self-built，血统清单更新） | 执行域零上游镜像依赖；CVE 响应自担流程成文 |
| 2.3 | 包强 schema 表 migration 自动化（安装即受控建表/升级/回滚） | 1.7 的人工模板流程废止 |
| 2.4 | 计量计费强化（per-seat / per-action，CreditLedger 贯通 ModelUsageRecord） | 企业账单可生成 |

### Phase 3 — SaaS 化与生态（Q5 终局）

| # | 里程碑 | 验收标准 |
|---|---|---|
| 3.1 | **独立 repo 升格**：ORRIX OS 成为上游；HermesClaw-v3 转型为"底座之上的外贸发行版" | 双仓引用关系建立；分支孵化期结束 |
| 3.2 | 多租户 SaaS 形态（Q3-C：形态无关，此时启用 B 形态） | 租户隔离策略配置化并压测 |
| 3.3 | Pack SDK 开发文档 + 模板仓库对外（Q4 暂缓项至此开放） | 第三方可开发并签名送审 |

---

## 第七章：治理红线继承映射（ORRIX OS 宪法要点）

| 原章程 | 处置 |
|---|---|
| §1/§2 三域架构与所有权 | 改写为四层（1.2 节）；插件不得侵蚀内核条款原文保留 |
| §3 运行时契约（TaskEnvelope/ExecutionEvent/幂等/审批引擎） | **原文保留**；`CONTRACT_VERSION → 2.0` |
| §3.5 各补充约定（四层日志链、二阶段审计、枚举强契约等） | **原文保留** |
| §4 Harness 生命周期（提案/审批/灰度/回滚） | **原文保留** |
| §6.1-6.2 RBAC 与审计必备 | **原文保留** |
| §6.5/§6.5/§6.6 审批防线 + 租约回校验 | **原文保留** |
| §6.7 对话输出机密防护 | **原文保留**（ORRIX OS 版系统提示词同受保护） |
| §12 UIRR 上游接口优先审查 | 改写：上游仅剩 hermes-agent 🟢（选点冻结 v0.21.0）；OpenClaw 接管完成后退出"上游"范畴，§12.9.4 血统清单同步更新（须 HEP 决策记录） |
| 第十三章 蓝绿部署硬约束 | ORRIX OS Phase 1-2 无现网部署；重写为轻量交付章节，**"先读后动、逐版本批准"元规则原文保留**，Phase 3 SaaS 化时重新成文 |

---

## 第八章：开放问题（不阻塞 SPEC 批准，Stage 3 内裁定）

1. content-factory 与营销出站（outbound）拆一个包还是两个包——默认一包两模块，依代码内聚度定。
2. Ed25519 签名私钥 Phase 1 管理方式——默认 OWNER 人工离线保管，`PackSigningKey` 仅登记公钥。
3. 计费 Phase 2 对接支付渠道（国内/海外）——Phase 2.4 前另议。

---

## 附录 A：反向采访共识记录（2026-10-21）

| # | 议题 | 决议 |
|---|---|---|
| Q1 | 灰色模块归属 | ①②拆官方插件包；③④进底座；⑤独立不进底座 |
| Q2 | 包持久化 / migration | C 混合（强 schema 表 + JSONB 长尾）；全新 migration 0001 起步 |
| Q3 | 交付形态 | C 形态无关；Phase 1 单客户 docker compose，SaaS 放 Phase 3 |
| Q4 | 插件治理 | OWNER 自助安装审批；manifest 强制 Ed25519 签名；Pack SDK 生态暂不开放（Phase 3） |
| Q5 | 仓库拓扑 | 分支仅为孵化期 → 验证后升格独立 repo，ORRIX OS 为上游，HermesClaw 转型外贸发行版 |
| Q6 | 开箱体验 / Provider | 控制台 + 通用助手 + office-starter 示例包；Provider 中立（OpenAI 兼容/Anthropic/Gemini/本地），官方支持国内外主流模型；db-fallback 升为强制契约 |
| Q7 | 身份授权 | Phase 1 邮箱密码 + API Key；SSO/SCIM/审计导出/自定义角色放 Phase 2 |
| Q8 | 开源与血统 | 闭源商业；执行核完全自持（OpenClaw 树内接管，hermes-agent 维持 🟢 冻结） |
