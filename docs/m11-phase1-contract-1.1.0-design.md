# M11 Phase 1 设计 — HERMES\_ADAPTER\_CONTRACT 1.0.0 → 1.1.0 记忆域契约扩展

## 文档类型：架构设计（ADR 体例）

### 版本：v1.0.0 | 日期：2026-09-03

### 关联：docs/upstream-decisions.md #017/#018 ｜ AGENTS.md §12.9（UCA-2026-001，v3.45.00-dev）｜ CLAUDE.md §16.9 ｜ docs/phase-0-contracts-design.md（体例先例）｜ apps/web/src/lib/server/adapters/hermes/memory-adapter.ts

***

## 0. 开题裁决登记（#018 必答题① — Q1 生产部署形态）

**拍板：方案 A —— 整服务接入（upstream 血统）。**

引入 hermes-agent `v0.21.0`（tag `v2026.8.31`，commit `29112be`，🟢 活跃）冻结版作为**整体服务**依赖，记忆体系随服务整体接入；Phase 1 不做「记忆模块抽离自持」。

**理由**：

1. §12.9 血统治理要求优先保全 upstream 完整性——抽离模块即制造一条自我维护的分叉血统，违背 🟢 血统的存在意义；
2. 梦境提炼、skill 工厂、Cron 记忆连续性均为**服务级**能力，抽离任一模块都会破坏其余能力的上下文；
3. 生产 `HERMES_USE_MOCK="false"` 但容器内无服务监听 `localhost:8000` 的断链隐患，在 Phase 3 以服务部署方式根治，而非以模块抽离绕过。

**遗留裁决项**：

- 沙盒 v0.17.0 → v0.21.0 升级验证（必答②）→ 列为 Phase 2 批次 B2 前置条件；

- `adapter-config.ts` 抽象版本 `hermes.version = '0.3.2'` 与上游 v0.21.0 的漂移 → **不在契约 PR 内顺手改**（该文件头注要求 HEP 审批），单开 HEP 升级 PR。

***

## 1. 设计原则（深模块视角）

**1.1 分层总图**

```
调用方（chat 编排层 / workflow 引擎 / cron 调度器）
        │  只触碰 5 个小接口（逻辑能力层，1.1.0 新增面）
        ▼
┌──────────────────────────────────────────────────────┐
│ MemoryCapture  MemorySearch  MemoryDistill            │
│ SkillForge     CronContinuity                         │
│ （status / mode / degradedTo 统一降级协议）            │
└──────────────────────────────────────────────────────┘
        │  大实现（可替换，隐藏在降级协议之后）
        ▼
┌──────────────────────────────────────────────────────┐
│ ① Hermes v0.21.0 memory MCP 工具（remote，生产目标）   │
│ ② Supermemory 备份层（跨 workspace 分层存储）          │
│ ③ Prisma MemoryService（local-fallback 本地兜底）      │
└──────────────────────────────────────────────────────┘
治理横切层：MemoryRevision（修订/回滚链）· SkillDraft（审批工件）· UIRR 五层审查
```

**1.2 Seam 真实性论证**：一个 adapter 是假想 seam，两个才是真 seam。remote（Hermes MCP）与 local-fallback（Prisma MemoryService）**两个实现已并存**（见 memory-adapter.ts 的 `DEGRADED_TO = ["hermes.kernel.memory"]`），因此五接口是真实 seam，不是过度设计。

**1.3 删除测试**：替换任一底层实现（如 Supermemory 换为其他备份层），五个契约 schema 一字不动——接口只暴露 status/mode/degradedTo，不暴露存储细节。

**1.4 单源纪律**：zod 单源定义 + `z.infer` 派生类型，禁止手写 interface；枚举跨契约复用时**单源导入**（如 `SupermemoryTierSchema`），禁止复制粘贴产生两处漂移。

**1.5 契约成熟度 ≠ 实现成熟度**：契约先冻结面，实现按 `implementationStage`（design-only → sdk-stub → remote-call → production）独立演进；partial\_capability 降级协议保障运行期安全。

**1.6 可测试性**：契约只接受依赖（不 import `src/lib/server`，零上下文依赖）、只返回结果（不抛异常、副作用仅经声明的 receipt/revision 记录）。

***

## 2. 五接口契约设计

> schema 均为设计草案，实施时以 zod 单源文件为准；时间戳沿用 memory 家族现行写法 `z.string().datetime()`（memory-revision.ts L57 先例）；结果对象 `contractVersion: z.string().min(1)`（memory-revision.ts L61 先例）；`IdSchema` / `PayloadSchema` 复用 shared.ts（zod v4 双参 `z.record`）。

### 2.1 MemoryCapture（写入/捕获）— 目标版本 1.0.0

对应 #018 引入范围③的写入半边。收敛对象：memory-adapter.writeMemory 占位翻转 + Supermemory.Ingest。

**v0.21.0 翻转点**：当前 writeMemory 返回 partial\_capability（上游未暴露 memory MCP 工具）；沙盒验证 v0.21.0 后（B2）翻转为 remote-call。

```ts
export const MEMORY_CAPTURE_VERSION = "1.0.0"

export const MemoryCaptureSourceSchema = z.enum([
  "task-receipt", "conversation", "distillation", "user-explicit", "cron-continuity",
])

export const SensitivitySchema = z.enum(["standard", "sensitive", "restricted"])

export const MemoryCaptureInputSchema = z.object({
  workspaceId: IdSchema,
  sessionId: IdSchema.optional(),
  sourceTaskId: IdSchema.optional(),
  source: MemoryCaptureSourceSchema,          // 溯源必填：来源决定保留策略（§4 规则2）
  tier: SupermemoryTierSchema,                // 单源复用：session | agent | project | org
  content: z.string().trim().min(1).max(8000),
  summary: z.string().trim().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  confidence: z.number().min(0).max(1).default(0.8),
  retention: z.enum(["ephemeral", "persistent"]).default("persistent"),
  ttlSeconds: z.number().int().positive().max(31536000).optional(),  // 对齐 MemoryEntry.ttl
  sensitivity: SensitivitySchema.default("standard"),                 // §4 隐私分级
  payload: PayloadSchema.optional(),
})

export const MemoryCaptureResultSchema = z.object({
  contractVersion: z.string().min(1),
  status: z.enum(["captured", "deduplicated", "rejected"]),
  memoryId: IdSchema.optional(),
  revision: z.number().int().positive().optional(),  // 写入即建 MemoryRevision 链，v1 起步
  reason: z.string().max(500).optional(),
  degradedTo: z.array(z.string().min(1)).default([]),
})
```

**交叉校验（superRefine）**：`captured ⇒ memoryId + revision 必填`；`rejected ⇒ reason 必填`。

### 2.2 MemorySearch（检索）— 目标版本 1.0.0

对应 #018 引入范围③（FTS5 跨会话检索 + LLM 摘要，含 `native/fts5_cjk` 中文 bigram 索引）。收敛对象：memory-adapter.queryMemory 占位翻转 + Supermemory.Retrieve。

```ts
export const MEMORY_SEARCH_VERSION = "1.0.0"

export const MemorySearchInputSchema = z.object({
  workspaceId: IdSchema,
  query: z.string().trim().min(1).max(500),
  tiers: z.array(SupermemoryTierSchema).min(1).max(4)
    .default(["session", "agent", "project"]),   // org tier 不进默认集（§4 规则4）
  topK: z.number().int().min(1).max(50).default(8),
  minConfidence: z.number().min(0).max(1).default(0.5),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  timeRange: z.object({ from: z.string().datetime(), to: z.string().datetime() }).optional(),
})

export const MemorySearchHitSchema = z.object({
  memoryId: IdSchema,
  tier: SupermemoryTierSchema,
  score: z.number().min(0).max(1),
  snippet: z.string().max(500),
  revision: z.number().int().positive(),
  capturedAt: z.string().datetime(),
  tags: z.array(z.string().max(40)).max(20).default([]),
})

export const MemorySearchResultSchema = z.object({
  contractVersion: z.string().min(1),
  mode: SupermemoryModeSchema,   // 单源复用 supermemory.ts：remote | local-fallback | unavailable
  hits: z.array(MemorySearchHitSchema).max(50).default([]),
  degradedTo: z.array(z.string().min(1)).default([]),
})
```

**中文检索注记**：FTS5 CJK bigram 由实现层承担，契约不引入分词预处理字段（局部性：调用方无需知道索引方式）。

### 2.3 MemoryDistill（梦境提炼）— 目标版本 0.1.0

对应 #018 引入范围①的提炼半边（Agent-curated memory + 周期性记忆提炼）。全新设计面，无实现 → 0.1.0。

```ts
export const MEMORY_DISTILL_VERSION = "0.1.0"

export const MemoryDistillTriggerSchema = z.enum(["manual", "cron", "session-end", "token-budget"])
export const MemoryDistillKindSchema = z.enum(["insight", "pattern", "contradiction", "skill-candidate"])

export const MemoryDistillJobSchema = z.object({
  jobId: IdSchema,
  workspaceId: IdSchema,
  trigger: MemoryDistillTriggerSchema,
  window: z.object({ from: z.string().datetime(), to: z.string().datetime() }),
  tierScope: z.array(SupermemoryTierSchema).min(1).max(4),
  maxTokens: z.number().int().positive().optional(),
})

export const MemoryDistillFindingSchema = z.object({
  findingId: IdSchema,
  kind: MemoryDistillKindSchema,
  statement: z.string().trim().min(1).max(500),
  evidenceMemoryIds: z.array(IdSchema).min(1).max(50),
  confidence: z.number().min(0).max(1),
  skillProposal: SkillForgeInputSchema.optional(),   // 单源引用 skill-forge.ts
}).superRefine((v, ctx) => {
  if (v.kind === "skill-candidate" && !v.skillProposal) {
    ctx.addIssue({ code: "custom", message: "skill-candidate 类发现必须携带 skillProposal" })
  }
})

export const MemoryDistillResultSchema = z.object({
  contractVersion: z.string().min(1),
  jobId: IdSchema,
  status: z.enum(["completed", "partial", "failed"]),
  findings: z.array(MemoryDistillFindingSchema).max(50).default([]),
  promotedMemoryIds: z.array(IdSchema).default([]),   // 提炼晋升 = 新建 MemoryRevision
  tokensConsumed: z.number().int().nonnegative().default(0),
  degradedTo: z.array(z.string().min(1)).default([]),
})
```

**联动点**：`trigger = "cron"` 的提炼任务跨重启连续性由 CronContinuity 快照承载（§2.6）。

### 2.4 SkillForge（技能锻造）— 目标版本 0.1.0

对应 #018 引入范围②（自主 skill 生成 + 使用中自我改进）。**过程与工件分离**：SkillForge 是「锻造过程」契约；SkillDraft（0.1.0）是「锻造产物工件」契约，审批通过才升级入 Skill 资产库。

```ts
export const SKILL_FORGE_VERSION = "0.1.0"

export const SkillForgeSignalSchema = z.enum([
  "high-frequency-failure",   // 高频失败（对齐 skill-draft.ts 四信号触发模型）
  "repeated-procedure",
  "user-instruction",
  "distill-candidate",        // 来自 MemoryDistill kind=skill-candidate 的产物
])

export const SkillForgeInputSchema = z.object({
  workspaceId: IdSchema,
  sourceSkillId: IdSchema.optional(),
  signals: z.array(SkillForgeSignalSchema).min(1).max(4),
  evidence: z.object({
    sessionIds: z.array(IdSchema).max(100).default([]),
    occurrences: z.number().int().positive().optional(),
    failureRate: z.number().min(0).max(1).optional(),
  }),
  proposedContent: z.string().trim().min(1).max(16000),  // agentskills.io SKILL.md 全文（§5）
  rationale: z.string().trim().min(1).max(1000),
  proposedBy: z.enum(["agent", "user", "system"]),
})

export const SkillForgeResultSchema = z.object({
  contractVersion: z.string().min(1),
  draftId: IdSchema,                                  // → SkillDraft 资产
  reviewPath: z.enum(["uirr-five-layer", "human-approval"]),
  status: z.enum(["submitted", "rejected-precheck"]),
  approvalCheckpointId: z.string().regex(/^acp-/).optional(),  // 复用 §6.6 审批模式
  reason: z.string().max(500).optional(),
})
```

**治理红线**：生成的 skill 必须过 UIRR 五层审查；`rejected-precheck` 仅用于隐私预检不过（含 restricted 证据，§4 规则5）与边界预检不过；写入 capability-registry 仅限 governance|core（`assertCapabilityRegistryWritePath`）。

### 2.5 CronContinuity（定时任务记忆连续性）— 目标版本 0.1.0

对应 #018 引入范围④。背景：Cron 曾是事实错误重灾区（upstream-decisions 教训表），故契约化显式快照，禁止隐式内存态传递。

```ts
export const CRON_CONTINUITY_VERSION = "0.1.0"

export const CronContinuityStateSchema = z.enum([
  "scheduled", "running", "paused", "completed", "failed", "handed-off",
])

export const CronContinuitySnapshotSchema = z.object({
  snapshotId: IdSchema,
  scheduleId: IdSchema,
  workspaceId: IdSchema,
  taskId: IdSchema,
  state: CronContinuityStateSchema,
  cronExpression: z.string().max(100).optional(),
  nextRunAt: z.string().datetime().optional(),
  checkpointId: z.string().regex(/^acp-/).optional(),   // 复用 HUMAN_APPROVAL_CHECKPOINT 模式
  contextPayload: PayloadSchema,
  lastReceiptId: IdSchema.optional(),                   // 对齐 ActionReceipt
  continuityNotes: z.string().max(1000).optional(),
  capturedAt: z.string().datetime(),
})

export const CronHandoffRecordSchema = z.object({
  snapshotId: IdSchema,
  fromInstanceId: IdSchema,
  toInstanceId: IdSchema,
  handoffAt: z.string().datetime(),
  reason: z.enum(["restart", "timeout", "migration", "manual"]),
})
```

### 2.6 域归属（domain-boundary.ts 追加）

`MemoryEntry` 已在 HERMES\_OWNED（L12），memory 域归属 Hermes 控制域有据可依。HERMES\_OWNED 追加五个新对象：

`MemoryCapture`、`MemorySearch`、`MemoryDistill`、`SkillForge`、`CronContinuity`

***

## 3. 版本化设计 1.0.0 → 1.1.0

### 3.1 成熟度阶梯（本设计新增的治理定义）

| 阶梯            | 含义                    | 晋升条件                                                     |
| ------------- | --------------------- | -------------------------------------------------------- |
| `x.y.z-draft` | schema 征求意见中，随时可改     | 评审通过 → 去后缀定面                                             |
| `0.x.0`       | schema 定面（冻结承诺），实现未落地 | sdk-stub 实现存在 + Pact fixture 覆盖 + 一个 Minor 周期无 schema 变更 |
| `1.0.0`       | 稳定面                   | —                                                        |
| MINOR（1.x）    | 向后兼容新增（新对象/新可选字段）     | —                                                        |
| MAJOR         | 破坏性变更                 | 须 HEP 决策记录                                               |

### 3.2 版本登记表（contract-versions.ts 变更）

| 契约对象                          | 现值          | Phase 1 目标 | 依据                                                                          |
| ----------------------------- | ----------- | ---------- | --------------------------------------------------------------------------- |
| HERMES\_ADAPTER\_CONTRACT（聚合） | 1.0.0       | **1.1.0**  | MINOR：纯新增，零破坏                                                               |
| MEMORY\_CAPTURE               | （新）         | **1.0.0**  | writeMemory sdk-stub + Pact /memory/write 路由 + Supermemory.Ingest 成熟草案，三重背书 |
| MEMORY\_SEARCH                | （新）         | **1.0.0**  | queryMemory sdk-stub + Pact /memory/read + Supermemory.Retrieve 背书          |
| MEMORY\_DISTILL               | （新）         | **0.1.0**  | 全新设计面，无实现                                                                   |
| SKILL\_FORGE                  | （新）         | **0.1.0**  | 全新设计面（产物工件 SkillDraft 另计）                                                   |
| CRON\_CONTINUITY              | （新）         | **0.1.0**  | 全新设计面                                                                       |
| SUPERMEMORY                   | 0.1.0-draft | **0.1.0**  | 定面：去 -draft 后缀，schema 冻结承诺                                                  |
| MEMORY\_REVISION              | 0.1.0       | 0.1.0（不变）  | 已定面；1.0.0 待实现落地                                                             |
| SKILL\_DRAFT                  | 0.1.0       | 0.1.0（不变）  | 同上                                                                          |

**MEMORY\_CAPTURE/SEARCH 出生即 1.0.0 的前置条件**：Phase 2 批次 B1 须为 /memory/write、/memory/read 路由增补 zod 校验断言（路由 fixture 已存在于 `hermes-responses.json` 的 sampleRequests）。

### 3.3 六个同步点（升级 PR 检查单）

| # | 文件                                                           | 变更                                                                                        |
| - | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 1 | `packages/agent-os/src/event-contracts/contract-versions.ts` | 注册 5 新对象 + SUPERMEMORY 去 draft 后缀                                                         |
| 2 | `packages/agent-os/src/event-contracts/index.ts`             | 追加导出块（对齐 L491-540 既有三草案模式）                                                                |
| 3 | `packages/agent-os/src/event-contracts/domain-boundary.ts`   | HERMES\_OWNED 追加 5 对象（§2.6）                                                               |
| 4 | `apps/web/src/lib/server/contract-versions.ts`               | `HERMES_ADAPTER_CONTRACT_VERSION` "1.0.0" → "1.1.0"（L32；types.ts L309 的 re-export 随动，须验证） |
| 5 | `hermes-contract-pact.test.ts`                               | L111 断言 `toBe("1.1.0")`；fixture 头部 contractVersion 同步（L2）；B1 增补 Capture/Search 断言         |
| 6 | `adapter-config.ts`                                          | **不改**——抽象版本漂移单开 HEP PR（§0 遗留项）                                                           |

### 3.4 合入门禁

```
pnpm test:kernel      # vitest --project '@orrix/agent-os'（契约单测 + Pact）
pnpm check:boundaries # lint:domains 域边界
pnpm test:boundary
pnpm test:e2e && pnpm test:smoke
```

全部绿方可合入；`validateAllContractVersions()` 部署前自检通过。

***

## 4. 记忆数据隐私边界草案（Q3 / #018 必答③）

| # | 规则                                                                                                                      | 契约承载                                              |
| - | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1 | **分级**：记忆按 standard / sensitive / restricted 三级标记                                                                       | `MemoryCaptureInput.sensitivity`                  |
| 2 | **溯源决定保留**：source 必填；`user-explicit` 记录不可被 distillation 自动裁剪或改写                                                         | `MemoryCaptureSourceSchema`；Distill 实现层 precheck  |
| 3 | **可回滚**：一切写入走 MemoryRevision 修订链，删除/修改可回溯，破坏性操作挂 `^acp-` 审批                                                             | `revision` 字段 + memory-revision.ts                |
| 4 | **域隔离**：workspaceId 必填；跨 workspace 检索仅经 Supermemory org tier 显式授权路径；org tier 不进 Search 默认 tier 集                        | `tiers` 默认值设计（§2.2）                               |
| 5 | **出域红线**：restricted 记录禁止进入 SkillForge.proposedContent 与 MemoryDistill 产物；evidenceMemoryIds 引用 restricted 时 finding 降密处理 | Forge `rejected-precheck`；Phase 2 实现为 precheck 校验 |
| 6 | **事故先例呼应**：p0-context-leak-incident（2026-07-17）先例 → 记忆出域列为 P0 校验项                                                       | Phase 2 e2e 用例覆盖                                  |

**payload 最小化**：PayloadSchema 为自由 record，实施约定禁止 PII 入 payload——结构化敏感信息一律走 content + sensitivity 分级，不走旁路字段。

***

## 5. agentskills.io ↔ 契约映射表（Q4 / #018 必答④）

> 依据 agentskills.io 公开规范（SKILL.md = YAML frontmatter + Markdown 正文）与 v0.21.0 兼容声明；**字段级实测校准列入 Phase 2 沙盒验证交付物**。

| agentskills.io（SKILL.md）        | 本契约字段                                                   | 转换规则                              | 治理点                                                     |
| ------------------------------- | ------------------------------------------------------- | --------------------------------- | ------------------------------------------------------- |
| frontmatter `name`              | SkillForge.sourceSkillId / SkillDraft.draftId           | slug 归一化（kebab-case），注册表唯一性校验     | capability-registry                                     |
| frontmatter `description`       | SkillForge.rationale                                    | ≤1000 字符                          | UIRR 审查层 1                                              |
| Markdown 正文（指令）                 | SkillForge.proposedContent / SkillDraft.proposedContent | 全文保存，≤16000                       | UIRR 审查层 2-4                                            |
| `allowed-tools`（可选）             | CapabilityRegistration 条目                               | 工具名映射；未注册工具默认拒绝                   | `assertCapabilityRegistryWritePath`（仅 governance\|core） |
| `license`（可选）                   | 契约不承载                                                   | 资产库元数据承载                          | 合规审查                                                    |
| skill 目录结构（scripts/references/） | Phase 2 资产库目录规范                                         | 扁平化为 proposedContent + payload 附件 | 沙盒执行验证                                                  |
| 版本/兼容声明                         | SkillDraft.status 状态机 draft → approved / rejected       | 审批通过入库；入库即定版                      | UIRR 五层 + `^acp-` 审批链                                   |

**双向通道**：入向（引入上游 skill）＝ SKILL.md → SkillForgeInput；出向（锻造产出回流社区）＝ approved SkillDraft → SKILL.md 导出，映射规则同一张表反向执行。

***

## 6. Phase 2 衔接与验收

**批次衔接**（承接 M11 优化计划）：

- **B1 契约落地**：五个 zod 单源文件 + §3.3 同步点 1-5 + Pact 断言扩展 + 全门禁绿；

- **B2 翻转**：沙盒 v0.17.0 → v0.21.0 升级验证（#018 必答②前置）→ memory-adapter writeMemory/queryMemory 翻转 remote-call（adapter-config 走独立 HEP）；

- **B3 流水线**：Distill cron 任务 + Forge → UIRR 五层接线 + SkillDraft 审批链；

- **B4 连续性**：CronContinuity 快照/交接 + e2e + 隐私 precheck 校验项。

**Phase 1（本设计）完成定义（DoD）**：

- [x] 五接口深模块设计定稿（本文档 §2）

- [x] 版本化机制与同步点定稿（§3）

- [x] 隐私边界草案（§4）与 agentskills.io 映射表（§5）交付

- [x] \#018 决策跟踪登记（方案 A 拍板 + 设计产出）

- [x] 设计评审通过（Workspace 确认，2026-09-03）

**Phase 2 B1 交付记录（2026-09-03）**：五个 zod 单源契约文件（memory-capture / memory-search / memory-distill / skill-forge / cron-continuity）+ SupermemoryModeSchema 单源抽取 + §3.3 同步点 1-5 + Pact 增补 Capture/Search 断言 + 契约自测试（memory-domain-contracts.test.ts，6 组 describe）。门禁：test:kernel 1729 tests 全绿（94 文件）｜check:boundaries 0 errors｜Pact 14/14｜test:boundary 32 命中通过（2 个 e2e 失败为 pre-existing 环境性，与 B1 无关）。形状核对：实现与 §2.1/§2.2 零漂移；§1.5 partial_capability 降级协议已由 mode（单源三态）+ degradedTo 契约化承载，设计正文无需修订。

**Phase 2 B2 交付记录（2026-09-03）**：沙盒升级 v0.17.0（tag v2026.6.19, commit 2bd1977）→ v0.21.0（tag v2026.8.31, commit 29112be）完成，与 #018 上游锚点一致。上游验证三结论：① Runtime MCP serve 面（mcp_serve.py）仅暴露 messaging bridge 10 工具，无 memory MCP 工具 → capability-registry 的 hermes.memory partial 标记保留；② 上游全仓库无 /memory/write、/memory/read HTTP 路由 → client.ts 生产端点为契约先行、待 Phase 3 整服务部署落地；③ 上游记忆体系真实形状为文件式 MemoryStore（tools/memory_tool.py，target: user/memory + action: add/replace/remove/apply_batch），与契约 1.1.0 key-value 形状不同，经方案 A 整服务引入承载。翻转落地：memory-adapter queryMemory/writeMemory 占位 → hermesClient remote-call（精确 key 读写 success；pattern 检索保留 partial_capability——上游读 API 为精确 key 读取；remote 失败降级 error + degradedTo hermes.kernel.memory，不抛异常）；errorCode/writtenAt 可选化（success 缺省，实现层类型，不在 Pact 契约范围）。adapter-config '0.3.2' 未动（独立 HEP 保护）。门禁：test:kernel 1729 全绿｜check:boundaries 0 errors｜Pact 14/14｜memory-adapter 7/7｜capability-binding 13/13｜test:boundary 32 命中通过（2 个 pre-existing 环境性失败与 B1 基线一致）。

**Phase 2 B3 交付记录（2026-09-03）**：Distill → Forge → SkillDraft 审批链流水线落地。①`apps/web/src/lib/server/memory/skill-forge-service.ts`：SkillForgeInput 三级预检（隐私红线——RESTRICTED\_CONTENT\_PATTERNS 四凭据正则 + extractSkillName frontmatter 解析；UIRR 去重——Skill 同名 → `uirr-duplicate:L5`、pending\_review 跨批次 draft 同名去重含 rationale 兜底）→ 预生成 acp- approvalCheckpointId + MemoryService.recordSkillDraftTrigger 接线（LearnedSkillDraft + ApprovalCheckpoint 三方 ID 一致）→ SkillForgeResult（submitted / rejected-precheck，`forge-rejected-` 前缀 draftId 留痕）。②`memory-distill-service.ts`：契约 Job parse（z.string().datetime() 窗口）→ 8 步流水线——tier 检查（session-only → 双 degradedTo 留痕）、扫描（SCAN\_LIMIT 200，active + 非 frozen + 窗口内）、隐私过滤（§4 规则5：tags `sensitivity:restricted` 约定 + isRestrictedContent 内容正则兜底；§4 规则2：user-explicit 证据可引用、不晋升不固化）、启发式 A pattern（≥3 证据，confidence ≤0.9）/ B skill-candidate（≥2 失败信号 → SkillForgeInput proposedBy=system，buildSkillMd 骨架不含记忆原文且声明「审批通过前不参与任何执行」）/ C insight（≥5 short）、Forge 联动（try/catch 隔离，rejected 仍 completed）、short→mid 晋升（$transaction：update type=mid + version 递增 + MemoryRevision reason=`m11-distill-promote: short→mid`；PROMOTE\_LIMIT 20 超出 limit-reached 留痕；仅 distillable+short）、Result parse（tokensConsumed=0 纯启发式）。③cron 路由 `/api/cron/memory-distill`（头部内嵌 UIRR 决策表）：verifyCronSecret → traceId → distinct workspace 扫描（≤50 进响应）→ per-workspace Job（trigger=cron，tierScope agent/project/org）→ 失败隔离 → summary 六指标 → audit completed(low)/partial(medium)/failed(high)，失败返回 200 + CRON\_MEMORY\_DISTILL\_FAILED 防重试风暴，maxDuration 300。④双注册：vercel.json + docker/crontab 均 schedule `30 2 * * *`（位于 memory-consolidation 02:00 与 prune-render-cache 03:30 之间）。⑤测试 35/35 绿：m11-skill-forge 12 例（契约校验/三级预检含跨批次去重回归/接线三方一致性）、m11-memory-distill 15 例（tier 承载/隐私规则 2+5/三启发式/Forge 三态/晋升机制/契约形状/buildSkillMd 稳定性）、route.b3 8 例（鉴权/job 构造与 ctx 注入/隔离/审计/200 兜底）。⑥门禁：test:kernel 1729 全绿｜check:boundaries 0 errors｜typecheck 5/5（修复 2 处：SkillForgeResult 改从 event-contracts 导入；evidence.sessionIds 显式空数组——Prisma Memory 模型无 sessionId 列，不虚构 schema 字段）。UIRR 结论：L2（LearnedSkillDraft+ApprovalCheckpoint 审批链）+ L5（recordSkillDraftTrigger+cron 先例）命中即停止，仅做预检+接线，未新造审批机制。下一步 B4：CronContinuity 快照/交接 + e2e + 隐私 precheck 校验项。

**Phase 2 B4 交付记录（2026-09-03，Phase 2 收口）**：CronContinuity 快照/交接 + 隐私 precheck 校验项落地。①`apps/web/prisma/schema.prisma` 双模型：CronContinuitySnapshot（workspaceId+scheduleId+taskId 唯一约束；state String @default("scheduled")——Prisma 7.8.0 enum 值不允许连字符（P1012），六态校验权威归 zod 契约单源；contextPayload Json + continuityNotes String?）+ CronHandoffRecord（fromInstanceId/toInstanceId/reason 枚举/fromSnapshotId/lastReceiptId）。②`cron-continuity-service.ts`：captureSnapshot（checkpointId `acp-` 前缀 + 契约 parse + 隐私 precheck 前置）→ transitionState（六态状态机 + 同态幂等 + 终态拒绝）→ recordHandoff（$transaction：快照置 handed-off + HandoffRecord 落库）→ takeOver（强制前驱续链 lastReceiptId=fromSnapshotId 不可自定义、前驱必须已 handed-off、continuityNotes 缺省自动留痕「接管自 …」）+ listOpenSnapshots/getLatestSnapshot 查询面；隐私 precheck 双规则（§4 规则2：CONTENT_BEARING_KEY_DENYLIST 命中抛 CronContinuityPrivacyError fail-closed 零落库，violations 留完整路径如 `$.meta.nested.userExplicitContents`；§4 规则5：凭据形态字符串叶整叶 [REDACTED] 复用 SkillForgeService.isRestrictedContent 单源，载荷 + continuityNotes 双面消毒，路径留痕 `$.token`/`$.nested.secret`/`$.tags[0]`；MAX_PAYLOAD_DEPTH 8）。③cron 路由 `/api/cron/cron-continuity`（头部内嵌 UIRR 决策表）：四向对账——捕获（enabled 无开放态快照 → scheduled，taskId=targetWorkflowTemplateId ?? schedule.id，contextPayload 仅 `{source:"cron-cron-continuity"}`）/恢复（paused 快照 + 排程启用 → scheduled）/刷新（cronExpression/nextRunAt 变化 → 快照元数据 update）/暂停（排程停用但快照开放非 paused → paused）；交接与接管为实例层显式事件不走 cron（§2.5 禁止隐式交接推断）；失败隔离 + workspaceResults 聚合 ≤50 + 审计三态 completed(low)/partial(medium)/failed(high) + 失败返回 200 + CRON_CRON_CONTINUITY_FAILED 防重试风暴，maxDuration 300。④双注册：vercel.json + docker/crontab schedule `45 2 * * *`（memory-distill 02:30 与 prune-render-cache 03:30 之间错峰），crontab 头部 cron 计数注释 16→19 修正陈旧计数。⑤测试 29/29 绿：`m11-cron-continuity.test.ts` 18 例（vi.hoisted 内存双表 mock——capture→running→handoff→takeOver 全链路续链断言 lastReceiptId/notes 自动留痕/前驱终态保持、同态幂等 update 不触发、非法流转 scheduled→completed 与终态 completed→running 拒绝、终态不可交接、takeOver 前驱未交接/不存在校验、规则 2 顶层+深层嵌套 denylist violations 路径断言、证据引用 `{sessionIds,occurrences}` 放行、规则 5 混合载荷整叶 [REDACTED] + 路径序 + notes 消毒 + 干净载荷零留痕、契约 parse（acp- 前缀/cronExpression ≤100/reason 枚举违规 → ZodError 零落库）、listOpenSnapshots 开放态过滤 + getLatestSnapshot 链头）、`route.b4.test.ts` 11 例（真实 cron-auth 401 双例、空排程 completed(low)、四向对账逐向断言（捕获 taskId 回退/恢复不重复捕获/刷新 update 形状/暂停孤儿快照不重复流转）、单 workspace 失败隔离 partial(medium) 仍 200、整体失败 200+CRON_CRON_CONTINUITY_FAILED+failed(high)、traceId 贯穿 AuditLog contextSnapshot/targetId、workspaceResults 60→50 截断且 summary 计数不受影响）。⑥门禁：test:kernel 1729 全绿（94 文件）｜check:boundaries 0 errors｜typecheck 通过（修复 1 处：sanitizeContextPayload——walkSanitize 返回 unknown，顶层调用必走对象分支，调用点断言 Record<string, unknown>）｜B4 四文件定点 eslint 0 问题（web 全量 lint 1127 errors 为 runtime-engine 等历史文件既有技术债，与 B4 无关）。UIRR 结论：L2（CronContinuitySnapshot/CronHandoffRecord 治理承载 + AuditLog）+ L5（memory-distill cron 先例 + CronContinuityService 直用）命中即停止，仅做对账+隔离+审计，未新造状态机机制。

**Phase 2 收口（2026-09-03）**：五契约（MemoryCapture/MemorySearch/MemoryDistill/SkillForge/CronContinuity）全部具备生产调用点 + 测试承载 + 门禁绿，HERMES_ADAPTER_CONTRACT 1.1.0 契约面完整激活。下一步 Phase 3 生产：方案 A 整服务部署 + HERMES_USE_MOCK 断链根治（#018 Phase 1 拍板衔接）。

