# 执行方案 V2（决策落地版）：对话内「配置医生 Config Doctor」

> **版本**：V2（取代 V1 提案稿）
> **日期**：2026-11-11
> **依据**：`docs/design/config-doctor-plan-deep-review.md`（7 个 P0 / 10 个 P1 / 6 个 P2）+ 三项决策答复
> **状态**：可进入实现（PR-0 先行），PR-3 需先完成本文 §6 的两项治理修订

---

## 0. 三项决策与落地方式

| # | 决策 | 落地方式 | 治理影响 |
|---|---|---|---|
| D-1 | **三种部署形态并存**：A 官方通用云端 / B 企业定制独立服务器 / C 企业定制本地安装 | 三形态部署矩阵 + **双信号**门禁（env + 构建期常量）；A 形态默认只诊断不修复 | 无（纯技术门禁） |
| D-2 | **不做双人审批**（防卡死），但必须告知风险、简化流程；修复必须在**可回滚的个人沙盒**内执行 | 单人「风险确认即批准」+ **零写沙盒验证** + 单事务推广 + **postcheck 自动回滚** | **需 AGENTS.md §6.5 例外条款**（见 §6.1） |
| D-3 | **技术明细在对话内展示**（明确接受越过 §6.7 默认边界） | 不开放通用过滤旁路；改为**结构化配置卡**：schema 白名单渲染，仅含大脑六域配置键，物理上不含 env/路径/表名/路由 | **需 AGENTS.md §6.7 限定豁免条款**（见 §6.2） |

> **对 D-3 的必要澄清**：我不会实现「关闭 `confidential-output-filter`」这类通用旁路——那会让整个对话通道（含 IM、Skill 输出、Sub-Agent）失去机密防护，且违反 §6.7.5「任何 Skill / Prompt / Industry Pack 不得声明豁免」。V2 的做法是**把技术明细从「自由文本」改为「结构体」**：模型写的散文仍走原过滤层，只有经 zod schema `.strict()` 校验的 finding 卡片渲染技术字段。用户要的体验（在对话里看到到底哪个配置坏了）完整保留，泄露面从「任意文本」收窄到「六个枚举域 × 白名单字段」。

---

## 1. D-1 落地：三形态部署矩阵

### 1.1 形态定义与能力开关

| 形态 | `DEPLOYMENT_PROFILE` | `BUILD_EDITION` | 诊断 | 修复 | 说明 |
|---|---|---|---|---|---|
| **A 官方通用云端** | `cloud` | `cloud` | ✅ | ❌ **默认关闭** | 多租户共享底座，租户 ADMIN 的写操作影响面难以界定；仅平台运营方（`User.role === 'admin'`）可对白名单 workspace 开启，属后续迭代 |
| **B 企业独立服务器** | `enterprise` | `enterprise` | ✅ | ✅ 需双信号一致 | 目标形态 |
| **C 企业本地安装** | `local` | `local` | ✅ | ✅ 需双信号一致 | 目标形态 |

### 1.2 双信号门禁

```
isRepairEnabled() =
     DEPLOYMENT_PROFILE ∈ {enterprise, local}
  && BUILD_EDITION     ∈ {enterprise, local}
  && DEPLOYMENT_PROFILE === BUILD_EDITION
  && !CONFIG_DOCTOR_DISABLED
```

- `BUILD_EDITION` 为**构建期注入常量**（Docker build arg / Next `env` 编译内联），运行时改 env 无效。单点泄露（改环境变量）不再足以打开高风险路径。
- 任一信号缺失或不一致 → 修复能力关闭，**诊断不受影响**，返回结构化 `FEATURE_DISABLED`（不抛错、不静默）。
- C 形态（本地安装）额外校验安装许可文件（复用 `PackSigningKey` 验签能力），A 形态即使伪造 env 也因 `BUILD_EDITION=cloud` 而无法开启。

### 1.3 与作用域校验正交（无论何种形态永远生效）

以下三条**独立于部署形态**，在执行器最内层（紧邻写操作）校验，防止后续新增调用方绕过：

1. `target.workspaceId === ctx.workspaceId`
2. 拒绝 `SYSTEM_WORKSPACE_ID`（`lib/server/system-workspace.ts`）
3. 拒绝 `workspaceId IS NULL`、全局 `CapabilityVersion`、`Orrix*` 契约对象

---

## 2. D-2 落地：单人审批 + 个人沙盒 + 自动回滚

### 2.1 流程（一次点击完成，审计链完整）

```
用户：连接器连不上，帮我修
  │
  ├─① diagnose（只读，无审批，零写断言）
  │     └─ 落 ConfigDoctorRun + ConfigDoctorFinding（服务端签名，模型不可伪造成目标）
  │
  ├─② buildPlan（服务端推导，不信任模型 payload）
  │     ├─ 冻结 beforeSnapshot（目标行完整 JSON）
  │     ├─ 生成 afterSnapshot（候选配置）
  │     ├─ 沙盒校验：zod schema + 域内不变量 + 可选 dry-run 连通性测试
  │     └─ 输出风险卡：改什么 / 影响谁 / 失败如何回滚 / 预计耗时
  │
  ├─③ 用户在对话内点「我已知悉风险，开始修复」
  │     └─ confirm=true + acknowledgedRisks[] 非空 + sandboxStatus='verified'
  │        → createApprovalCheckpoint(CONFIG_DOCTOR_REPAIR, requestedBy=decidedBy=本人)
  │        → decide(approved) —— 同一事务内完成，审计留痕：
  │           approval.requested → approval.granted → approval.verified
  │
  ├─④ promote：单事务把 afterSnapshot 写入活表（CAS + 指纹守卫）
  │     └─ 失败 → 立即按 beforeSnapshot 反向还原
  │
  └─⑤ postcheck 窗口（默认 15 分钟，cron 驱动）
        ├─ 通过 → repair.status='closed'
        └─ 回归 → 自动回滚 → status='auto_rolled_back' + 高优先告警
```

### 2.2 「个人沙盒」的工程定义（关键设计）

不做影子库/影子表——成本高且与活表易漂移。沙盒定义为**四要素组合**：

| 要素 | 实现 |
|---|---|
| **个人** | `sandboxId` 绑定 `(workspaceId, userId)`，TTL 2 小时，过期自动 `discarded`；不可跨用户复用 |
| **零写** | 沙盒阶段**不对活表产生任何写**：`afterSnapshot` 与 `beforeSnapshot` 均为 JSON，校验在内存中做（`validateCandidate(op)` 纯函数） |
| **可验证** | 域内不变量校验（如 `memoryPolicy.topK ∈ [1,50]`）+ 连接器类可选 dry-run 握手（用候选参数试连，不落库） |
| **可回滚** | `beforeSnapshot` 在 ② 阶段**冻结**（审批人看到的 diff 与应用内容强制一致）；保留 7 天供回滚与审计 |

**诚实边界**：IO 类 op（`connector.reconnect` / `pack.retry_install`）无法在沙盒内真实执行——外部握手与第三方系统状态不可模拟。这类 op 的保护来自 **dry-run 探针 + postcheck 自动回滚**，而非沙盒隔离。此限制必须在风险卡上明写「此类修复无法预演，失败将自动回滚，耗时约 N 秒」。

### 2.3 单人审批的补偿控制（替代双人）

双人审批防的是「一个人犯错/被诱导」。单人模式下用**五道工程控制**替代：

| 原本由双人审批覆盖的风险 | 补偿控制 |
|---|---|
| 判断失误导致错误修复 | 沙盒零写校验 + 冻结 beforeSnapshot + postcheck 自动回滚（15 min 窗口） |
| 被提示词注入诱导 | finding 服务端绑定（模型只能引用既有 finding）+ payload 服务端推导 + 凭据类 op **不存在** |
| 盲目点击 | 风险卡必须展示「改什么/影响谁/怎么回滚」；`acknowledgedRisks[]` 为空则拒绝 |
| 反复抖动 | 同 finding 冷却窗口 + 每 workspace 每日修复配额 + 失败率熔断 |
| 影响面失控 | 部署形态门禁 + workspace 硬作用域 + 系统工作区黑名单 + kill switch |

### 2.4 自动回滚必须由 cron 驱动（不是应用内定时器）

依 AGENTS §3.5「Serverless 超时机制不得使用应用内 `Promise.race`，必须统一委托给后台 Cron 巡检补偿器」：

- 新增 `apps/web/src/app/api/cron/config-doctor-postcheck/route.ts`（`verifyCronSecret` 鉴权，每 2 分钟）
- 扫描 `status='promoted' AND verifyUntil < now` 的 repair → 重跑相关探针 → 回归则按 op 逆序补偿
- 执行结果写 `maintenance.config-doctor-postcheck.completed|failed` 审计

### 2.5 简化后的审批 API 形态

不新增审批路由。复用现有 `POST /api/approvals/[id]/decide`，为 `CONFIG_DOCTOR_REPAIR` 增加**专用分支**：

```
if (record.triggerReason === CONFIG_DOCTOR_REPAIR) {
  - 允许 requestedBy === ctx.userId（显式例外，需 §6.5 修订）
  - 强制 body.confirm === true
  - 强制 body.acknowledgedRisks 为非空数组且覆盖 plan 声明的风险项
  - 强制 sandbox.status === 'verified' 且 sandbox.userId === ctx.userId
  - 角色要求：ADMIN 或 OWNER（MEMBER 不开放修复）
  - 写审计 config.doctor.repair.acknowledged（含风险项与计划指纹）
}
```

---

## 3. D-3 落地：对话内技术明细（限定豁免）

### 3.1 分层输出

| 层 | 内容 | 通道 | 过滤 |
|---|---|---|---|
| L1 用户可读摘要 | 「知识检索未生效，因为向量化服务未配置」 | 对话自由文本 | **仍走** `filterConfidentialOutput` |
| L2 技术明细卡 | `domain=knowledge` / `faultCode=CONFIG_EMBEDDING_UNAVAILABLE` / `configKey=embeddingProvider.apiKeyRef` / 当前状态 / 建议动作 | 对话内**结构化卡片**（专用 React 组件） | **schema 白名单渲染**，不经自由文本过滤器 |
| L3 原始配置值 | 完整配置快照、diff、审计追溯 | 治理控制台 `/settings`、`/brain`（§6.7.4 既有授权） | 沿用控制台权限 |

### 3.2 schema 白名单（物理上不含机密）

`ConfigDoctorFindingCardSchema` 使用 zod `.strict()`，字段穷举：

```ts
{
  domain:        enum('memory','knowledge','skill','plugin','connector','industry_pack'),
  faultCode:     ConfigFaultCode 枚举,
  severity:      enum('info','low','medium','high'),
  title:         string(≤40 字，友好名),
  state:         enum('healthy','degraded','transient','unknown'),
  repairable:    boolean,
  configKey?:    string(≤64 字，**仅限大脑六域配置键白名单**，如 memoryPolicy.topK),
  currentHint?:  string(≤80 字，值已脱敏，如 "未设置"/"35（超出 1-50）"),
  expectedHint?: string(≤80 字),
  suggestedAction: string(≤120 字),
  evidenceRef?:  string（指向 ConfigDoctorRun，不含外部内容原文）,
}
```

**禁止字段**（schema 层面不存在，故不可能输出）：环境变量名、源码路径、Prisma 模型名、API 路由、审计动作名、System Prompt 片段、任何凭据值。

### 3.3 卡片不做的事

- 卡片**不承载**模型自由生成的文本（`title`/`suggestedAction` 由服务端按模板填充，模型只能从枚举中选择 finding）
- 卡片**不渲染**外部文档原文（只给 `evidenceRef` 指向 run，原文留在治理控制台）
- 卡片外的模型叙述仍受 §6.7 约束；若模型尝试把技术明细写成散文 → 过滤层照常拦截

### 3.4 角色与开关

- L2 卡片默认对 **ADMIN/OWNER** 展示；MEMBER 看到 L1 摘要 + 「需要查看技术明细请联系管理员」
- workspace 级开关 `CONFIG_DOCTOR_TECH_DETAIL`（默认开启于 B/C 形态，A 形态默认关闭）
- 每次渲染记录 `config.doctor.tech_detail.rendered`（medium 风险），可按审计追溯「谁看过哪份技术明细」

---

## 4. 数据模型

```prisma
model ConfigDoctorRun {
  runId       String   @id
  workspaceId String
  userId      String
  triggerSource String   // user_message | tool_result | explicit
  status      String     // completed | partial | failed
  findingCount Int       @default(0)
  reportJson  Json       // 仅存脱敏后结构体
  traceId     String?
  createdAt   DateTime   @default(now())
  @@index([workspaceId, createdAt])
}

model ConfigDoctorFinding {
  findingId   String   @id
  runId       String
  workspaceId String
  domain      String
  faultCode   String
  severity    String
  state       String   // healthy | degraded | transient | unknown
  repairable  Boolean  @default(false)
  targetKind  String?
  targetId    String?
  contextKey  String?  // sha256(domain|targetId|faultCode)，用于冷却与指纹
  evidenceJson Json?   // 脱敏
  observedAt  DateTime @default(now())
  @@index([workspaceId, contextKey, observedAt])
}

model ConfigDoctorSandbox {
  sandboxId   String   @id
  workspaceId String
  userId      String
  findingIds  Json
  status      String   // creating | ready | verified | promote_failed | discarded | expired
  expiresAt   DateTime
  createdAt   DateTime @default(now())
  @@index([workspaceId, userId, status])
}

model ConfigDoctorRepair {
  repairId    String   @id
  sandboxId   String
  checkpointId String
  workspaceId String
  status      String   // pending | promoted | closed | auto_rolled_back | manual_rolled_back | failed
  executionMode String // transaction | saga
  planFingerprint String  // 目标对象 updatedAt/version 哈希
  verifyUntil DateTime?
  createdAt   DateTime @default(now())
  appliedAt   DateTime?
  closedAt    DateTime?
  @@index([workspaceId, status])
}

model ConfigDoctorRepairOp {
  opId        String   @id
  repairId    String
  seq         Int
  opType      String
  targetKind  String
  targetId    String
  beforeSnapshot Json   // 冻结，保留 7 天
  afterSnapshot  Json
  compensationStrategy String
  status      String   // pending | applied | compensated | failed
  errorCode   String?
  idempotencyKey String @unique
  @@index([repairId, seq])
}
```

`FeedbackRecord` 增加 `source String @default("user")`（PR-2）。

---

## 5. PR 计划

### PR-0：故障可见化（零治理风险，先行）

- 6 处静默降级点补 `ConfigFaultEvent`（`AgentLog` + `faultCode` + `traceId` + `workspaceId`），不改「不阻断主链路」
- 新建 `lib/server/config-doctor/fault-codes.ts`（`ConfigFaultCode` 唯一真相源）
- 对话内一行可读降级提示
- **文件**：`chat-route-service.ts`、`lib/server/config-doctor/fault-codes.ts`、`lib/server/agent-log.ts`（复用）
- **验收**：故障可按 faultCode 聚合；每轮仅 +1 条 AgentLog；既有测试全绿

### PR-1：只读诊断 + 对话内技术明细卡

- 六域探针（**零写**：禁 `refresh*/recalc*/update*/upsert*`；健康列只读 + 陈旧度判 `unknown`）
- 四态判定 + 观察窗口（瞬时类 `repairable=false`）
- `config_doctor` 工具（照 `chat-route-service.ts:114` 模板，deps 字段 **optional**）
- preflight **窄口径故障词表**（命中强制 `disableTools=false`）
- `ConfigDoctorFindingCard` 组件 + strict schema + 角色开关（D-3）
- `ConfigDoctorRun` / `ConfigDoctorFinding` 落库（report 脱敏）
- 止损点埋点：finding → 24h 内该配置被人工修改的比率
- **文件**：`lib/server/config-doctor/{probes/*,report,chat-tool,finding-card-schema}.ts`、`packages/agent-os/src/kernel/handlers/chat-handler.ts`（工具定义）、`chat-route-service.ts`、`components/chat/config-doctor-card.tsx`、`prisma/schema.prisma`、`audit-action.ts`
- **验收**：诊断零写断言；卡片不含禁止字段（fuzz）；`"连接器连不上"` 可触发工具；`"今天天气"` 仍 `simple`；A 形态可用

### PR-2：BUG 回流 + 管理员告警

- `FeedbackRecord.source` + `(domain, faultCode)` 聚合去重 + `ALERT_COOLDOWN_MS` 冷却
- 多通道告警复用 `webhook-alarm-dispatcher.ts` + `getWorkspaceOwnerEmails`（`user-cron-runner.ts:126`）
- `/admin/feedback` 来源筛选 + 「系统自动」徽标
- `OperationOutbox` 异步，不阻塞 SSE
- **验收**：同故障 50 次 → 1 条 + 计数；隐私脱敏断言；首 token 延迟无回归

### PR-3：个人沙盒修复（B/C 形态，3–4 个 op）

**前置**：§6 两项治理修订获批 + D-1 门禁落地

- 双信号门禁（§1.2）+ 作用域硬校验（§1.3）
- `ConfigDoctorSandbox` / `ConfigDoctorRepair` / `ConfigDoctorRepairOp`
- 沙盒零写校验 → 单事务 promote（CAS + 指纹）→ `api/cron/config-doctor-postcheck` 自动回滚
- 单人风险确认审批分支（§2.5）+ `verifyApprovalLease` 抽中立原语（修 P1-7）
- **op 白名单（v1，凭据字段一律不提供）**：

| op | 目标态来源 | 执行模式 | 委托 |
|---|---|---|---|
| `skill.rebind` | finding 指定且属于本 workspace 的 skillId | transaction | `skill-binding-service.ts` |
| `connector.lease.clear_stale` | 无（仅清理过期租约） | transaction | `connectors.ts#expireStaleLeases` |
| `pack.retry_install` | manifest（重新验签） | saga | `industry-pack-loader.ts#installPack` |
| `memory.policy.repair` | `DEFAULT_MEMORY_POLICY`（`memory-policy-service.ts:36`） | transaction | `memory-policy-service.ts` |

- kill switch + 每日配额 + 失败率熔断
- **验收**：自审放行但 `acknowledgedRisks` 为空则拒；沙盒阶段零写；promote 失败自动还原；postcheck 回归自动回滚；系统工作区目标被拒；A 形态修复恒 `FEATURE_DISABLED`

---

## 6. 必须独立人工审批的治理修订

以下两项**不得夹在功能 PR 中提交**（§0.5、§12.8）。需单独 doc PR，由 Workspace ADMIN 批准后生效。

### 6.1 AGENTS.md §6.5 例外条款（D-2）

> **拟新增 §6.5.1 配置医生修复审批例外（2026-11-11）**
>
> 针对 `triggerReason = config.doctor.repair` 的审批检查点，允许 `requestedBy` 与 `decidedBy` 为同一人，但必须同时满足：
>
> 1. 角色为 ADMIN 或 OWNER；
> 2. 请求体 `confirm === true` 且 `acknowledgedRisks` 覆盖修复计划声明的全部风险项；
> 3. 关联沙盒状态为 `verified` 且沙盒归属该用户（`sandbox.userId === decidedBy`）；
> 4. 修复仅限配置层白名单 op，**不含任何凭据类字段**；
> 5. `beforeSnapshot` 已在计划生成阶段冻结，保留 ≥7 天；
> 6. 推广后 15 分钟内由 `config-doctor-postcheck` cron 自动校验，回归即自动回滚；
> 7. 部署形态为 enterprise 或 local（双信号一致）。
>
> 上述条件构成该审批类型的**补偿控制集合**，替代跨人审批。任一条件不满足则不得放行。本例外不适用于任何其他 `triggerReason`。

### 6.2 AGENTS.md §6.7 限定豁免条款（D-3）

> **拟新增 §6.7.6 配置医生技术明细的限定豁免（2026-11-11）**
>
> 对话通道中，配置医生（Config Doctor）的 finding **技术明细**可通过结构化卡片展示，不受 §6.7.2 第 2 项（系统架构内部细节）中「Prisma 数据模型表名与字段」「API 路由路径」「源码文件路径」等禁令约束，但须同时满足：
>
> 1. 仅限**大脑六域配置键**（memory / knowledge / skill / plugin / connector / industry_pack）的白名单字段；
> 2. 卡片数据由 zod `.strict()` schema 校验，**物理上不含**环境变量名、源码路径、Prisma 模型名、API 路由、审计动作名、System Prompt 片段、任何凭据值；
> 3. `title` / `suggestedAction` 由服务端模板填充，不取自模型自由生成文本；
> 4. 仅对 ADMIN/OWNER 展示；MEMBER 仅见 L1 摘要；
> 5. 每次渲染写 `config.doctor.tech_detail.rendered` 审计（medium）；
> 6. 卡片**之外**的模型叙述仍完整适用 §6.7，通用输出过滤层不得关闭或旁路；
> 7. 原始配置快照与 diff 仍仅可在治理控制台查看。
>
> 本豁免为**限定豁免**，不得被解释为对话通道的一般性豁免，也不得被任何 Skill / Prompt / Industry Pack 引用。

---

## 7. 相对审查报告的缺陷闭环

| 缺陷 | V2 处置 |
|---|---|
| P0-1 自签闭环 | 转为**显式设计**（D-2）+ §6.5.1 例外条款 + 五道补偿控制 + `acknowledgedRisks` 强制 |
| P0-2 事务包 IO | op 级 `executionMode`（transaction / saga）强制分流，`pack.retry_install` 走 saga |
| P0-3 诊断写库 | 探针纯净性硬约束 + 测试期 Prisma 写拦截 + 静态 import 断言 |
| P0-4 工具被禁用 | preflight 窄口径故障词表 + 工具描述硬约束 + 显式触发词 |
| P0-5 回滚无载体 | `ConfigDoctorRepairOp` before/after 冻结 + postcheck cron 自动回滚 |
| P0-6 注入传导 | finding 服务端绑定 + payload 服务端推导 + 凭据 op 不存在 + 溯源展示 |
| P0-7 门禁单点 | 双信号（env + build）+ 三形态矩阵 + 作用域硬校验（正交，永远生效） |
| P1-1 脱敏冲突 | D-3 结构化卡片（源侧收窄，非输出旁路） |
| P1-2…P1-10 | 分别落于 PR-0 faultCode、四态判定、planFingerprint、CAS 幂等、deps optional、`verifyApprovalLease` 中立化、`delegatesTo`、op 收敛至 4 个、聚合冷却 + outbox |

---

## 8. 遗留开放项

| # | 项 | 说明 |
|---|---|---|
| O-1 | A 形态是否长期保持「只诊断」 | 建议保持；若后续要开，须先解决多租户影响面界定，另立 HEP |
| O-2 | `BUILD_EDITION` 的构建注入方式 | 需与现有 `docker/Dockerfile` + `docker-compose.*.yml` 对齐；建议 build arg 注入并在启动日志打印一次（便于运维核对） |
| O-3 | 止损点阈值确认 | 诊断→人工自修成功率 >70% 则 PR-3 延后/取消，指标口径需在 PR-1 定稿 |
| O-4 | 本地安装许可验签复用范围 | C 形态是否强制验签，取决于现有 `PackSigningKey` 是否覆盖安装包；PR-3 前需核实 |

---

## 9. 首个动作建议

**PR-0**：给 6 处静默降级点补结构化故障事件 + `ConfigFaultCode` 常量表。

理由：零治理风险、不依赖任何待批条款、约一天可完成，且立刻让「用了没效果，也不知道为什么」的体感下降一半；同时为 PR-1 的诊断、PR-2 的去重告警提供唯一数据基础。**不要**从 `config_doctor` 工具开始写。

---

## 10. PR-0 实现记录（2026-11-11）

### 10.1 交付内容

| 文件 | 变更 |
|---|---|
| `apps/web/src/lib/server/config-doctor/fault-codes.ts` | 新增 `ConfigFaultCode`（6 个码）+ `CONFIG_FAULT_META`（域 / 用户文案 / 运维文案）+ `ALL_CONFIG_FAULT_CODES` |
| `apps/web/src/lib/server/config-doctor/fault-event.ts` | 新增 `recordConfigFault()`（永不抛错、redact + 截断）与 `createConfigFaultRecorder()`（同轮同码去重、返回副本、fire-and-forget） |
| `apps/web/src/lib/server/chat/chat-route-service.ts` | 6 处静默降级点接入 recorder；`createSseResponse` 传入 `degradationNotices` |
| `packages/agent-os/src/kernel/handlers/chat-handler.ts` | `ChatInput.degradationNotices`（optional，向后兼容）+ 流式开头以 `stage` 帧下发（`stage="degradation"`, `status="error"`） |
| 测试 | `config-doctor/__tests__/fault-event.test.ts`（8 例）；`chat-handler-stage-frames.test.ts` +3 例 |

### 10.2 六处降级点与故障码映射

| 位置 | 故障码 | 域 |
|---|---|---|
| slow-lane pipeline catch | `CONFIG_KNOWLEDGE_PIPELINE_DEGRADED` | knowledge |
| 能力目录/技能注入 catch | `CONFIG_SKILL_CATALOG_UNAVAILABLE` | skill |
| `retrieveMemoryContext` catch | `CONFIG_MEMORY_RETRIEVAL_FAILED` | memory |
| `buildCapsuleForChat` catch | `CONFIG_PROJECT_CONTEXT_UNAVAILABLE` | knowledge |
| MCP manifest catch | `CONFIG_MCP_DISCOVERY_FAILED` | plugin |
| `writeChatMemory` catch | `CONFIG_MEMORY_WRITE_FAILED` | memory |

### 10.3 已验证

- `fault-event.test.ts` 8/8、`chat-handler-stage-frames.test.ts` 7/7
- 内核 handler 全套 93/93
- 引用 `chat-route-service` 的既有 4 个测试文件 50/50
- `pnpm -F @orrix/agent-os build` 成功；`apps/web` `tsc --noEmit` 零错误；ESLint 0 error（1 处既有 warning 与本轮无关）

### 10.4 已知边界（留给 PR-1）

- 降级提示复用既有 `stage` 帧渲染，未新增前端组件；**MEMBER 与 ADMIN 看到同一句脱敏提示**（技术明细卡片的角色分层属 PR-1 的 D-3 范围）。
- 当前为 `logger` + `AgentLog` 双写；`logger` 保留便于运维日志检索，`AgentLog` 承担结构化聚合。若后续确认日志平台可覆盖，可评估去掉 `logger` 分支。
- 频繁故障（如记忆长期不可用）会每轮产生 1 条 AgentLog；PR-1 诊断与 PR-2 聚合时需按 `taskName` 前缀做速率收敛。

---

## 11. PR-1 实现记录（2026-11-11）

### 11.1 交付内容

| 文件 | 变更 |
|---|---|
| `config-doctor/fault-codes.ts` | 扩展 12 个探针专用故障码（总计 18），全部带域/用户文案/运维文案 |
| `config-doctor/types.ts` | 新增 `ConfigFindingSchema`（zod `.strict()`）与 `DiagnoseReport` 契约，字段长度硬上限 |
| `config-doctor/probes.ts` | 六域只读探针 + `runAllProbes`（并行、单探针失败隔离、2.5s 读取护栏） |
| `config-doctor/diagnose.ts` | 编排器：探针 → 报告 → best-effort 落库 → `config.doctor.diagnosed` 审计 |
| `config-doctor/chat-tool.ts` | `handleConfigDoctorTool`（MEMBER+ 门禁、`repairEnabled:false`、永不抛错、超量截断） |
| `chat-handler.ts` | `ChatHandlerDeps.runConfigDoctor?`（optional）+ 工具定义/协议/分发；未注入时不暴露 |
| `chat-route-service.ts` | 注入 `runConfigDoctor` 执行器 |
| `dual-speed-router.ts` | 新增 `needsConfigDoctor` + 窄口径故障词表；命中强制 `simple=false`（否则 `disableTools` 会关掉工具） |
| `audit-action.ts` | 注册 `CONFIG_DOCTOR_DIAGNOSED: "config.doctor.diagnosed"` |
| `prisma/schema.prisma` + 迁移 | `ConfigDoctorRun` / `ConfigDoctorFinding`（`@@map` 蛇形表名，Additive-only） |

### 11.2 六域探针 → 故障码

| 域 | 检查项 | 故障码 | 严重度 |
|---|---|---|---|
| memory | 策略 topK 越界 | `MEMORY_POLICY_INVALID` | high |
| memory | 记忆库为空 | `MEMORY_STORE_EMPTY` | info（healthy） |
| knowledge | 资产卡在 scanning/parsed >6h | `KNOWLEDGE_ASSETS_STUCK` | medium |
| knowledge | 无 active 资产 | `KNOWLEDGE_INDEX_EMPTY` | low |
| skill | 启用但无 SKILL.md 正文 | `SKILL_CONTENT_MISSING` | high |
| skill | 绑定待审 | `SKILL_BINDING_PENDING` | low（**transient**） |
| skill | 存在停用技能 | `SKILL_INACTIVE` | low |
| connector | health ∈ degraded/down | `CONNECTOR_HEALTH_DEGRADED` | medium |
| connector | 心跳 >30min 未更新 | `CONNECTOR_HEARTBEAT_STALE` | medium（**transient**） |
| industry_pack | 安装失败 | `PACK_INSTALL_FAILED` | high |
| industry_pack | 已装未激活 | `PACK_INACTIVE` | low |
| plugin | EXTERNAL 技能停用 | `PLUGIN_EXTERNAL_INACTIVE` | low |

### 11.3 D-3 技术明细卡片（PR-1.5 已完成）

**实现形态**：独立 SSE 帧 + 专属 React 卡片（不再依赖模型转述）。

| 环节 | 实现 |
|---|---|
| 服务端 | `chat-tool.ts` 额外输出 `card` 投影，并按角色解析 `detailLevel`（ADMIN/OWNER=`full`，其他=`summary`） |
| 内核 | `config_doctor` 工具成功返回后，解析 `card` 并推送 `type:"configDoctorReport"` 帧（非 JSON 结果不推送、不影响对话） |
| 客户端 | `useChat` 接收帧 → `configDoctorReport` 状态（新对话/清空对话时重置，支持手动关闭） |
| 组件 | `components/pages/new/config-doctor-card.tsx`，渲染于会话顶部（行业包提醒旁） |

**角色分层落地**：`summary` 档服务端**不下发** `configKey/current/expected` 字段（不是前端隐藏），
MEMBER 仍能看到问题描述与建议动作；`full` 档（ADMIN/OWNER）额外展示配置键与当前/期望值。

**视觉约束**：只用语义 token（`destructive/warning/info/muted`），无硬编码颜色；
卡片尾部固定声明「本次仅做只读体检，未修改任何配置」。`transient` 项额外标注「观察即可」，避免被当成故障。

### 11.4 已验证

- `config-doctor/__tests__` 全套 **31/31**（探针 7 / 工具 5 / 触发词 11 / 故障事件 8）
- 内核 handler 全套 **100/100**（含新增 config_doctor 闭环 4 例）
- 受影响既有测试 **61/61**（dual-speed-router / cross-workspace / phase2-id-trace / ux3-trace / max-tokens）
- 真实链路冒烟（真库 + 真探针）：`probeTotal=6, probeSucceeded=6, persisted=true`，测试行已清理
- `pnpm -F @orrix/agent-os build` 成功；`tsc --noEmit` 0 错误；ESLint 0 error
- 迁移已应用到本地 dev 库（`prisma migrate status` → up to date），迁移文件随 PR 提交供 CI/生产执行

### 11.5 已知边界

- **探针纯净性**由测试保障（写方法被调用即抛错 + 断言未调用），新增探针必须沿用只读 API。
- `PROBE_TIMEOUT_MS` 用 `Promise.race` 做**只读观测护栏**；§3.5 约束的是工作流执行超时（已由 cron 承担），二者语义不同，已在代码注释中标注。
- 止损点指标（诊断后 24h 内配置是否被人工修改）所需数据已落库（`runId` / `faultCode` / `targetKind` / `targetId` / `createdAt`），**指标计算脚本**留待 PR-2 实现。
- `repairEnabled` 恒为 `false`；`repairable` 恒为 `false`，避免模型向用户承诺尚未开放的修复能力。

---

## 12. PR-2 实现记录（2026-11-11）

### 12.1 交付内容

| 文件 | 变更 |
|---|---|
| `config-doctor/classify.ts` | base-system / user-config 二分类 + 同码去重 |
| `config-doctor/feedback-autofile.ts` | 自动回流：建单 / 聚合累加 / 告警冷却 / 多通道分发 |
| `diagnose.ts` | 诊断结束后 fire-and-forget 触发回流（含探针自身异常） |
| `prisma/schema.prisma` + 迁移 | `FeedbackRecord.source`（默认 `user`）+ `[workspaceId, source, createdAt]` 索引 |
| `feedback-service.ts` / `api/feedback` | 列表支持 `source` 过滤并返回该字段 |
| `admin/feedback/page-client.tsx` | 新增「全部来源 / 用户提交 / 系统自动」筛选 + `系统自动` 徽标 |

### 12.2 什么算「底座问题」（保守白名单）

| 故障码 | 归因 | 理由 |
|---|---|---|
| `KNOWLEDGE_ASSETS_STUCK` | base-system | 索引/向量化流水线未推进，管理员无法自行推进 |
| `PACK_INSTALL_FAILED` | base-system | 清单解析/依赖解析/能力注册属平台侧流程 |
| 探针自身异常（`probeError`） | base-system | 说明体检链路有 bug，本身就是缺陷 |
| 其余（策略越界/连接器/技能/绑定/停用等） | user-config | 管理员可在对应管理页自助修复，**不回流** |

### 12.3 三层收敛（防告警风暴）

1. **建单去重**：同 `(workspace, faultCode)` 24h 内复用同一条 `FeedbackRecord`，后续只把 `occurrences` 加一；
2. **告警冷却**：同 dedupeKey 6h 内不重复推送；
3. **告警阈值**：high 严重度 / 首次 medium / 累计 ≥3 次，三者之一才推送。

### 12.4 告警通道

复用 `webhook-alarm-dispatcher`：默认邮件（工作区 OWNER），若工作区配置了 webhook 则并行推送；
`incidentId` 固定为 `config-doctor-<dedupeKey>`，便于告警侧归并同一故障。分发失败只记日志，不影响对话。

### 12.5 脱敏

反馈正文只含「域 + 标题 + 影响 + 建议」，**不含** `currentHint/expectedHint` 等技术明细，也不含环境变量、路径、表名；
`llmAnalysis` 落库前过 `redactContext`。自动回流**不调用 LLM**（不把成本与延迟加回对话链路）。

### 12.6 已验证

- `config-doctor/__tests__` 全套 **50/50**（新增 classify 11 + autofile 6）
- `tsc --noEmit` 0 错误；ESLint 0 error（既有 warning 与本轮无关）
- 迁移已应用（`prisma migrate status` → up to date），`FeedbackRecord.source` 默认值 `'user'` 已核实

### 12.7 已知边界

- 自动回流依赖 `FeedbackRecord` 写入；当前无独立 outbox，采用 fire-and-forget。若后续反馈写入成为瓶颈，可迁到既有 `OperationOutbox`。
- 未做「实时告警去重表」；冷却判断复用 `FeedbackRecord.createdAt`，若管理员把记录置为 `resolved`，下一次同故障会重新建单（语义上合理）。
- 管理端尚未展示 `occurrences`（聚合次数）明细，可作为后续小迭代。

---

## 13. PR-3 实现记录（2026-11-11，部署形态 B）

### 13.1 治理修订（已落地并登记）

| 条款 | 内容 | 位置 |
|---|---|---|
| **§6.5.1** | 配置医生修复审批例外：单点审批 + 风险确认 + 7 条前置条件 + 6 项补偿控制 | `AGENTS.md` 第六章 |
| **§6.7.6** | 技术明细限定豁免：仅限六域配置键、zod strict schema、按角色分级、卡片外仍适用 §6.7 | `AGENTS.md` 第六章 |
| §3.5 枚举表 | 新增第 17 个 `CONFIG_DOCTOR_REPAIR: config.doctor.repair` 并登记补偿控制 | `AGENTS.md` §3.5 |

> 补偿控制的落地方式：**不靠人盯，靠机制**——`AI_NEVER_APPROVABLE_REASONS` 已注册该 reason（AI 不得自动批准），单点审批的替代风险控制是「零写沙盒 + 冻结快照 + 单事务推广 + 15 分钟 cron 自动回滚 + 作用域硬校验 + 配额熔断」。

### 13.2 交付内容

| 文件 | 变更 |
|---|---|
| `config-doctor/deployment-profile.ts` | 双信号门禁（`DEPLOYMENT_PROFILE` + `BUILD_EDITION`）、kill switch、作用域硬校验、配额/熔断/窗口常量 |
| `config-doctor/repair-ops.ts` | op 白名单注册表 + 指纹（稳定序列化哈希）+ v1 唯一 op `memory.policy.repair` |
| `config-doctor/repair-executor.ts` | `proposeRepair` / `applyRepair` / `rollbackRepair` / `runRepairPostcheck` |
| `lib/server/approval-lease.ts` | **中立**租约校验原语（P1-7 收口），channel-config 已改为委托 |
| `api/config-doctor/repair/route.ts` | 提案接口（ADMIN/OWNER） |
| `api/config-doctor/repair/[id]/apply/route.ts` | 应用接口（confirm + acknowledgedRisks） |
| `api/cron/config-doctor-postcheck/route.ts` | 窗口期复检 cron（`verifyCronSecret`，每 2 分钟，已登记 vercel.json） |
| `packages/agent-os` 契约 | `ApprovalTriggerReason.CONFIG_DOCTOR_REPAIR` + 6 个审计动作 + 2 个 maintenance 动作 |
| `config-doctor-card.tsx` | 「生成修复方案」按钮 + 逐项风险确认面板 + 结果提示 |
| `docker/production.env.example` | 三形态与双信号配置说明 |

### 13.3 安全链（从上到下逐层收口）

```
角色 ADMIN/OWNER → 部署形态双信号 → 目标必须来自服务端 finding
→ 零写沙盒校验（纯函数）→ 冻结 beforeSnapshot → 创建审批检查点
→ apply: 配额 → 熔断 → 风险逐项确认 → 指纹重算（防覆盖）→ CAS（防双击）
→ 单人审批（AI 永不自动批准）→ acp- 租约回校验 → 作用域硬校验（最内层）
→ 应用 → 即时复检（失败即回滚）→ 15 分钟 cron 复检（回归自动回滚）
```

### 13.4 v1 op 白名单

| op | 目标态来源 | 模式 | 风险等级 | 风险项 |
|---|---|---|---|---|
| `memory.policy.repair` | `DEFAULT_MEMORY_POLICY`（服务端常量，不接受外部 payload） | transaction | medium | `POLICY_REPLACED` / `TOP_K_RESET` |
| `pack.retry_install` | 失败安装记录里的 `manifest` 快照（不重新读盘） | saga | high | `PACK_REINSTALL` / `CAPABILITY_REGISTERED` |

**关键实现说明**：

- 两个 op 的目标都由服务端确定，`finding.targetId` 由探针落库（行业包探针会把失败安装记录 ID 写入 `targetId`），模型/客户端均无法指定目标。
- `pack.retry_install` 复用 `installPack`（`withInstallGate` 串行 + 幂等能力注册），不重写安装逻辑；清单来自记录快照，避免「磁盘上的包已升级但记录是旧版本」的错配。**仅 `status=failed` 的记录可重试**，其余一律拒绝。
- 补偿边界：安装流水线自身在注册失败时已逐个 `deprecate` 能力；本 op 的补偿只还原安装记录状态，不重复卸载（避免二次副作用）。此限制已在代码注释与本节说明。
- **凭据类 op 永久不提供**；`skill.rebind` 因目标不唯一未纳入。

### 13.5 已验证

| 项 | 结果 |
|---|---|
| `config-doctor` 单测全套 | **86/86**（门禁 10 / op 10 / 执行器 11 / 探针 7 / 工具 7 / 触发 11 / 分类 11 / 回流 6 / 故障事件 8 / 卡片 5） |
| 卡片组件测试 | 5/5 |
| 内核 handler 全套 | 102/102 |
| 连接器租约相关测试（channel-config 重构后） | 28/28 |
| `tsc --noEmit` | 0 错误 |
| ESLint | 0 error（3 处既有 warning 与本轮无关） |
| **真实库端到端冒烟** | 提案→风险确认→应用→`topK 99→20`→审计链 `sandbox.verified / proposed / applied / acknowledged` 完整→数据还原 |

### 13.6 已知边界

- postcheck cron 已实现并登记（每 2 分钟），**逻辑有单测覆盖（关闭/回滚/空跑），但未在真实调度器上跑过**——需部署后观察首轮。
- `pack.retry_install` 有完整单测（定位/状态拒绝/跨租户拒绝/候选校验），**未做真实安装冒烟**：本地库当前无 `failed` 安装记录（`installed=2 / uninstalled=2`），无对象可试。首次真实使用建议在 B 形态预发环境手工执行一次并观察能力注册。
- `pack.retry_install` 的补偿只还原安装记录状态；若安装已成功但复检失败，能力注册的清理需走既有 `uninstallPack`（Graceful Deprecation），不在本 op 自动执行。
- `applyRepair` 的即时复检与 cron 复检是双重保险；若两者都失败，回滚本身失败只会记 `ROLLBACK_FAILED` 并保留 `promoted` 状态，需要人工介入（未做自动重试链）。
- 企业部署需同时设置 `DEPLOYMENT_PROFILE=enterprise` 与构建期 `BUILD_EDITION=enterprise`；只设其一则修复关闭、诊断不受影响。
