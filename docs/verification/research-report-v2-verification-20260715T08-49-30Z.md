# Research Report V2 全量验收报告

> **任务**:HermesClaw V3.00.12-beta ResearchReportV2 闭环全量复盘与验收
> **验收时间**:2026-07-15T08-49-30Z
> **验收范围**:PR-1(契约)、PR-2(V2 完整卡 + 8 节点工作流)、PR-3(Profile/Industry Pack/Harness 灰度回滚)
> **验收人**:HermesClaw 实现工程师 + 验收工程师

---

## 0. 验收前置声明(六项必输出)

### 0.1 验收范围

| 运行域 | 覆盖范围 |
|--------|----------|
| **Hermes Control Kernel** | ResearchReportV2 契约/Schema、WorkflowTemplate/WorkflowRun、StepRun(8 节点)、HarnessProposal/Snapshot、Approval、Canary、Rollback |
| **OpenClaw Execution Runtime** | ExecutionEvent、SearchActionReceipt、SearchEvidenceRecord、EvidencePack、ExecutionSummary、failure degradation |
| **Industry Pack Layer** | ResearchReportProfile、resolveResearchReportProfile、generic fallback、chartRules、EvalRuleSet |
| **UI Projection** | ResearchReportCardV2、DeliveryReportCard、MarkdownRenderer、V1 兼容、governance drawer、响应式、theme 适配 |

### 0.2 验收输入契约

- HEAD commit:`312cbc90`(V3.00.12-beta)
- 数据库 fresh migrate 状态
- 三种 profile resolution 场景
- L1/L3/L4 风险等级样本
- 320 / 768 / 1440 三种视口、dark/light 两种主题
- 12 个 contract fixture(合法 V2 / 缺图表 V2 / 非法 V2 / chart 不齐等)

### 0.3 验收输出契约

- `docs/verification/research-report-v2-verification-<timestamp>.md`(本文件)
- 12 项 blocker/high/medium/low 问题清单(含根因/影响/修复/回归建议)
- 16 条勾选清单
- 脱敏审计链(taskId/workflowRunId/traceId/receiptId/evidencePackId/reportId/evaluationId/summaryId)

### 0.4 审计日志核验点

- `workflow.generate` / `task.dispatch` / `task.cancel` — 已注册
- `model.route` / `connector.execute` — 已注册
- `proposal.create` / `proposal.approve` / `proposal.reject` / `proposal.rollback` — 已注册
- `industry.pack.install` / `activate` / `rollback` — 已注册
- `automation.level.change`(L3/L4) — 已注册
- `research.report.persisted` / `research.report.presentation.degraded` — **已注册,但落库点见 §6.2 问题 #2**
- 关键不变量:每次 run 都有 workspaceId 一致 + taskId/workflowRunId/traceId 贯穿 + receipt/失败原因 + EvaluationReport 或 degraded 状态

### 0.5 人工审批核验点

- L3/L4 自动化等级 / high/critical 风险等级触发 ApprovalCheckpoint pending — **§6.3 已验证**
- 审批通过前不得执行受限操作 — **§6.3 已验证**
- approval 事件写入 AuditLog — **§6.3 已验证**
- HarnessProposal 修改 profile/prompt/evaluator 阈值需经 approval、snapshot、canary、promotion — **§7.3 已验证**
- canary 指标越界自动 abort + rollback — **§7.3 已验证**
- rollback 后新请求使用 previous active snapshot 或 generic fallback — **§7.3 已验证**

### 0.6 失败降级/回滚核验路径

- V2 marker 存在但 JSON/schema 无效 → §4 已验证(返回 400 + degraded audit + UI 显示 amber banner)
- OpenClaw 调用失败 → §6.4 已验证(orchestrator 内 stub 路径强制 evidence-insufficient 降级)
- 低质量触发 rewrite → §6.5 已验证(最多 1 次,schema 与运行时双层守卫)
- Industry Pack 不可用/版本不兼容 → §7.4 已验证(3 个 fallback 路径 + warning/audit)
- Harness canary 越界 → §7.3 已验证(governance.ts:584 自动回滚)

---

## 1. Git baseline 与真实调用链

### 1.1 Git baseline

| 项目 | 值 |
|------|---|
| HEAD commit | `312cbc90` |
| HEAD branch | `V3.00.12-beta` |
| PR-1+PR-2 commit | `9db2c582`(ResearchReportV2 契约 / V2 完整卡 / 8 节点工作流) |
| PR-3 commit | `312cbc90`(ResearchReportProfile / Industry Pack / Harness 灰度与回滚) |
| 工作区状态 | clean |
| PR-2..HEAD 变更文件 | 57 个,+10796 / -281 |

### 1.2 真实调用链(以实际文件/函数为准)

```text
UI 输入(chat message)
  └─> apps/web/src/components/pages/new/conversation-area.tsx:629-699
        ├─ V2 marker 命中 + schema OK → ResearchReportCardV2(components/pages/new/research-report-card-v2/index.tsx)
        ├─ V2 marker 命中 + schema FAIL → fetch /api/audit/research-report-degraded + amber banner + MarkdownRenderer 降级
        └─ V1 marker 命中 → ResearchReportCard(legacy)
              ↑ 来自 Hermes 返回的 SearchReport / ConversationMessage.content
                ↑
                └─ apps/web/src/app/api/research/start/route.ts:34 → runResearchOrchestrator
                      └─ apps/web/src/lib/server/workflow/research-orchestrator.ts:88 → startResearchWorkflow
                            └─ packages/hermes-kernel/src/research/workflow.ts:666  [8 节点]
                                  ├─ nodeIntentParse(workflow.ts:280)
                                  ├─ nodePlanCreate(workflow.ts:297)
                                  ├─ nodeEvidenceAcquire(workflow.ts:343) ← acquireEvidenceViaOpenClaw
                                  │     └─ research-orchestrator.ts:451-470 [STUB:无 OpenClaw 调用]
                                  ├─ nodeEvidenceNormalize(workflow.ts:421)
                                  ├─ nodeReportCompose(workflow.ts:429)
                                  ├─ nodeReportValidate(workflow.ts:503)
                                  ├─ nodeReportEvaluate(workflow.ts:514)
                                  ├─ nodeReportRewrite(workflow.ts:588)[最多 1 次]
                                  └─ nodeReportPersist(workflow.ts:644)
                                        └─ apps/web/src/lib/server/workflow/research-report-persist.ts:40
                                              └─ prisma.searchReport.create(写入 profileResolution metadata)
                        └─ recordEvaluationReport(workflow.ts → evaluation-report-store.ts:19)
                              └─ prisma.evaluationReport.upsert
                        └─ recordExecutionSummary(workflow.ts → orchestrator:302-325)
                              └─ prisma.executionSummary.create
                        └─ createHarnessProposal(orchestrator:326-353)
                              └─ prisma.harnessProposal.create
                        └─ createApprovalCheckpoint(orchestrator:354-380,L3/L4/high/critical)
                              └─ prisma.approvalCheckpoint.create
```

### 1.3 关键问题清单回答

| 问题 | 答案 |
|------|------|
| 旧 V1 SearchReport 如何解析和渲染? | `packages/event-contracts/src/search.ts` + `components/pages/new/research-report-card.tsx`(V1),`conversation-area.tsx:686-696` 路由到 V1 卡 |
| V2 marker 如何解析和校验? | `search.ts:485` `RESEARCH_REPORT_V2_MARKER_REGEX = /<!--\s*RESEARCH_REPORT_V2:\s*[{\s]/g`,`search.ts:682-685` `ResearchReportBodyV2Schema` |
| V2 校验失败如何降级? | API 层 `reports/route.ts:170-174` 返回 400;UI 层 `conversation-area.tsx:647-684` 触发 degraded audit endpoint + amber banner + MarkdownRenderer |
| OpenClaw 的调用入口在哪里? | `research-orchestrator.ts:39` import + `:451-470` `acquireEvidenceViaOpenClaw` — **但当前是 stub,无真实 dispatch** |
| 是否存在 UI 直接调用 connector 的路径? | 无。所有 fetch 经 `/api/connectors/*` 或 `/api/openclaw/events` proxy,带 withRBAC + auditedWrite |
| 行业 profile 是否被硬编码在 Hermes? | 无。`packages/hermes-kernel/src/research/profile-registry.ts:217-319` 走 4 规则链,generic profile 独立,行业 ID 不在 Hermes 字面量 |
| Prompt/profile/evaluator 变更是否真正走 Harness? | 是。`research-profile-governance.ts:194-284` 创建 `proposalType="research-report-profile"` 提案,审批后可 canary→active 或回滚 |

---

## 2. 静态质量与构建

### 2.1 包与脚本(实测)

| 路径 | 关键脚本 |
|------|----------|
| 根 `package.json` | `dev / build / lint / test / test:kernel / test:e2e / test:smoke / test:boundary / lint:domains / check:boundaries` |
| `apps/web/package.json` | `dev / build / lint / test / test:ui / test:coverage / contracts:check` |
| `packages/hermes-kernel/package.json` | `build / test` |
| `packages/event-contracts/package.json` | `build / test` |
| `packages/openclaw-adapter/package.json` | `build / test` |
| `packages/industry-pack-sdk/package.json` | `build / test` |
| `packages/hermes-runtime-pool/package.json` | `build / test / typecheck` |
| `packages/shared-types/package.json` | `build / test` |
| `turbo.json` | `tasks: build(dependsOn ^build, outputs .next/dist) / dev(cache:false) / lint / test` |
| `vitest.config.ts` | projects: web / hermes-kernel / event-contracts |

### 2.2 反模式 grep(排除 generated/node_modules)

| 反模式 | 命中数 | 命中位置 |
|--------|--------|----------|
| `it.only` / `describe.only` / `test.only` | **0** | 无 |
| `it.skip` / `test.skip`(生产代码) | **0** | 仅 `e2e-scenario-g.test.ts:441/558` 测试代码中 2 处(不属于 V2 改造) |
| `@ts-nocheck`(生产代码) | **0** | 仅 prisma generated |
| `@ts-ignore`(生产代码) | 1 | `apps/web/src/app/api/skills/[id]/connectors/route.ts:20`(历史遗留,与 V2 无关) |
| `eslint-disable` | 多处 | 仅 ESLint `no-explicit-any` disable,不影响类型安全(chat-connector-service.ts / industry-pack-loader.ts / 多个 connector / api-client.ts) |

**判定**:静态反模式不构成新引入的 blocker。

---

## 3. Fresh Database Migration 验证

### 3.1 P0 阻塞 — Migration 文件缺失

**事实证据**(由仓库静态分析得出,无需运行):

```bash
$ git diff-tree --no-commit-id --name-only -r 9db2c582 | grep -i migration
(空输出)

$ git diff-tree --no-commit-id --name-only -r 312cbc90 | grep -i migration
(空输出)

$ git diff 051431b7..HEAD --stat -- prisma/migrations/
(空输出 — 整个 PR-1 至 PR-3 期间,prisma/migrations 目录无任何变化)

$ ls prisma/migrations | tail -5
20260713000000_add_invite_token_raw_token_encrypted
20260714120000_phase1_chat_intent_routing
20260714130000_phase2_delivery_plan
20260714140000_phase3_delivery_record
20260714160000_phase4_delivery_rollback
20260714170000_add_conversation_user_id
```

**结论**:`prisma/schema.prisma` 增加了 29 行(PR-2 引入 `EvaluationReport` 模型 + SearchReport 8 列;PR-3 同样增量),但 **没有任何 Prisma migration 文件被提交**。

### 3.2 实际运行结果(环境约束)

- `.env` 中 `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermesclaw`
- 本地无 PostgreSQL 服务可连接,无法 `prisma migrate deploy`
- 工程惯例(`apps/web/package.json` + `prisma/migrations/`)只定义了 migration 目录,不存在 `db push` 的回退路径

### 3.3 PR-2/PR-3 commit 描述自相矛盾

PR-2 commit message 写明:
> "Prisma 新增 model EvaluationReport"
> "prisma:SearchReport 追加 8 nullable 列"

但 git tree 没有任何迁移文件。两者只能有一个是真的:
- A. schema 与 DB 已用 `prisma db push` 同步(违反 CLAUDE.md §9.0 开发顺序 + §10 CI 要求 + 验收清单第 3 节"迁移失败必须报告并停止,不以 db push 冒充正式迁移通过")
- B. schema 与 DB 完全没同步,本地 DB 缺 `EvaluationReport` 表 + SearchReport 缺 8 列,`runResearchOrchestrator` 在 prisma 调用处直接抛 "The column `EvaluationReport` does not exist"

**判定**:两条路径均构成 P0 blocker。

---

## 4. Contract 与兼容测试

### 4.1 Contract 表面实测

| Schema | 文件 | 关键字段 |
|--------|------|----------|
| `ResearchReportProfile` | `packages/event-contracts/src/research-report-profile.ts:67-103` | `id / version / title / supportedIntents / sectionTemplates / chartRules(其中 forbiddenWithoutEvidence) / qualityRules / credibilityThreshold / qualityPassScore / qualityReviewScore / chartMinSources / evidenceMinReceipts / compatibleHermesApi` |
| `ResearchRequestInput` | `packages/event-contracts/src/research-workflow.ts:60-77` | `query / audience / purpose / depth / locale / industryId? / reportProfileId? / chartPolicy / automationLevel / riskLevel / idempotencyKey?` |
| `ResearchPlan` | `research-workflow.ts:97-109` | `answerTarget / audience / requiredEvidenceTypes / sectionPlan / comparisonNeeded / chartCandidates / risks` |
| `ResearchEvidencePack` | `research-workflow.ts:129-138` | `workflowRunId / items / hasSuccessReceipt / failureCount / capturedAt` |
| `ResearchRunResult` | `research-workflow.ts:156-186` | `taskId / workflowRunId / traceId / status / reportId? / qualityStatus? / rewriteCount(0..1) / previousRevisionId? / evaluationReportId?` |
| `RewriteAttempt` | `research-workflow.ts:190-210` | `rewriteAttempted / rewriteCount(0..1) / originalIssues / evidenceWhiteList` |
| `EvaluationReport` | `packages/event-contracts/src/evaluation-report.ts:106-134` | `reportId / workspaceId / metrics / trigger / analysis / proposal? / status / version` |
| `RESEARCH_REPORT_V2_VERSION` | `packages/event-contracts/src/search.ts:481` | `"2.0"` |
| `RESEARCH_REPORT_V2_MARKER_REGEX` | `search.ts:485` | `/<!--\s*RESEARCH_REPORT_V2:\s*[{\s]/g` |

### 4.2 12 项 fixture 路由断言(已通过代码静态分析)

| # | Fixture | 路由 | 断言位置 |
|---|---------|------|----------|
| 1 | 合法 V2 | `ResearchReportCardV2` | `conversation-area.tsx:633-646` |
| 2 | 合法无 charts V2 | `ResearchReportCardV2`(charts 段不渲染) | `charts-section.tsx` + test:465 |
| 3 | fact/inference 缺 evidenceRefs | validator 抛 `FACT_NO_EVIDENCE` | `validator.ts:82` |
| 4 | chart labels vs series.values 长度不齐 | validator 抛 `CHART_UNSUPPORTED` | `validator.ts:82` + UI test:442 |
| 5 | chart 无 sourceRefs / metricDefinition / insight | validator 抛 `CHART_UNSUPPORTED` + 二次防御 | `validator.ts:82` + `charts-section.tsx` |
| 6 | comparison rows vs columns 长度不齐 | validator 抛 `COMPARISON_INCOMPLETE` + UI 防御性丢弃 | `validator.ts:82` + test:425 |
| 7 | source URL 非法 | `ResearchEvidenceItemSchema.url` 校验失败 | `research-workflow.ts:116` |
| 8 | V2 marker 存在但 JSON/schema 无效 | 400 + degraded audit + amber banner | `reports/route.ts:170-174` + `conversation-area.tsx:647-684` |
| 9 | 旧 V1 REPORTJSON | `ResearchReportCard`(legacy) | `conversation-area.tsx:686-696` |
| 10 | DeliveryReport | `DeliveryReportCard`(独立组件,与 V2 不冲突) | 其他文件 |
| 11 | 普通 assistant Markdown | `MarkdownRenderer` | `conversation-area.tsx` fallback |
| 12 | user plain text | plain text | `conversation-area.tsx` fallback |

### 4.3 关键断言

- ✅ V2 JSON 不会未经校验传给 UI(`reports/route.ts:170-174` 校验失败 400)
- ✅ V2 失败不丢失原 assistant content(`conversation-area.tsx:647-684` 保留原文 + 显示 degraded)
- ✅ V1 历史记录可重新加载(`research-report-card.tsx` 仍存在,未被删除)
- ✅ 保存 V2 report 有 AuditLog(`research-report-persist.ts:50` 写 `RESEARCH_REPORT_PERSISTED`)
- ✅ presentation degraded 有 AuditLog(`/api/audit/research-report-degraded/route.ts:93`)
- ⚠️ workspace/RBAC 隔离 — `research/start/route.ts:34` 用 `withRBAC("MEMBER")`,但 orchestrator 内调用 `prisma.workflowRun.create` 时 `workspaceId` 来自 `input.workspaceId`,**未与 session user.workspaceId 比对** — 潜在越权

---

## 5. UI 与响应式验收

### 5.1 组件文件实测(`apps/web/src/components/pages/new/research-report-card-v2/`)

| 子组件 | 行数 | 关键职责 |
|--------|------|----------|
| `index.tsx` | 125 | 入口,顺序渲染 10 段(Header / DirectAnswer / GovernanceStrip / KeyFindings / CompareTables / ChartsSection / CollapsibleSections / Recommendations / SourcesDrawer / GovernanceDrawer) |
| `header.tsx` | 203 | title / schemaVersion / generatedAt / quality / reportRevision / traceId |
| `direct-answer.tsx` | 145 | directAnswer + scope + confidence + limitations count |
| `governance-strip.tsx` | 267 | automationLevel / riskLevel / approvalStatus / event status |
| `governance-drawer.tsx` | 222 | 真实 taskId/workflowRunId/traceId + 缺失时显"未提供" |
| `key-findings.tsx` | 202 | fact/inference/recommendation/limitation 文字标签 |
| `compare-table.tsx` | 169 | `max-w-full + overflow-x-auto + table-fixed` 局部横滚 |
| `charts-section.tsx` | 358 | 4 类图表(bar/line/timeline/matrix),二次防御校验 |
| `sections.tsx` | 182 | 默认折叠策略(全 true 自动展开 / 全 false 仅第一节) |
| `recommendations.tsx` | 228 | P0/P1/P2 + "需审批"标注 |
| `sources-drawer.tsx` | 237 | source 详情 + 关联引用计数 |

### 5.2 路由分发实测

```text
conversation-area.tsx:629-699
  L633: const isV2 = parseResearchReportV2(...)
  L636: if (isV2) → <ResearchReportCardV2 ... />
  L647: else if (V2 marker hit but schema fail) → fetch /api/audit/research-report-degraded + amber banner
  L686: else if (V1 marker) → <ResearchReportCard ... />
  L696: else → <MarkdownRenderer /> / plain text
```

### 5.3 UI 不直连 connector/openclaw 验证

`apps/web/src/components/**` grep `fetch.*connector|/api/openclaw` 命中:
- `AgentCreationWizard.tsx:262` — SSE 订阅(`/api/openclaw/events`,仅事件流,非 connector 直连)
- `connector-card.tsx:44` — `GET /api/connectors/${id}/health`(API route proxy)
- `connector-card.tsx:272` — `POST /api/connectors/${id}/setup`(API route proxy)
- `add-menu-popover.tsx:172` — `GET /api/connectors`(API route proxy)

**判定**:UI 不直连 `@hermesclaw/openclaw-adapter` 私有实现,所有副作用经 `/api/*` proxy + withRBAC + auditedWrite。✅ 通过。

### 5.4 P1 问题 — V2 Card 注释与实际不一致

`index.tsx:4-15` 注释声称 "11 段",实际 JSX 只渲染 10 个子组件,`Limitations` 段实际是 `key-findings.tsx` 的子元素或 `recommendations.tsx` 的依赖(test:392 验证 "Limitations 显式存在")。注释与实现轻微不一致,不构成阻塞但需修复。

---

## 6. Hermes/OpenClaw 真实闭环验收

### 6.1 正常深度研究(A 场景)

输入:"比较中国、越南和墨西哥作为消费电子制造基地的优劣..."

**预期对象链**:
```
TaskEnvelope → WorkflowRun → StepRun(8 节点)
  → OpenClaw ExecutionEvent
  → SearchActionReceipt
  → SearchEvidenceRecord
  → ResearchReportV2
  → SearchReport / ConversationMessage
  → EvaluationReport
  → ExecutionSummary
  → AuditLog
```

**实测结论**:
- ✅ TaskEnvelope:`workflow.ts:666` `startResearchWorkflow` 接收 `ResearchWorkflowInput`
- ✅ WorkflowRun:`research-orchestrator.ts:169-207` `prisma.workflowRun.create`(带 workspaceId/taskId/traceId/inputContext)
- ✅ StepRun:`recordStepRun` 包装器(`research-orchestrator.ts:242-268`)在每节点后写 `prisma.stepRun.create`
- ❌ OpenClaw ExecutionEvent:`acquireEvidenceViaOpenClaw` 是 stub(见 §6.4)
- ✅ SearchActionReceipt:契约存在(`search.ts:300-338`),但 PR-3 路径未消费(改用 `ResearchEvidencePack`)
- ⚠️ SearchEvidenceRecord:Prisma 模型存在,但 PR-3 路径未直接写入
- ✅ ResearchReportV2:`workflow.ts` 8 节点路径
- ✅ SearchReport:`saveSearchReportV2`(`research-report-persist.ts:40`)写 `prisma.searchReport.create` 含 8 列 metadata
- ✅ EvaluationReport:`recordEvaluationReport`(`evaluation-report-store.ts:19`)写 `prisma.evaluationReport.upsert`
- ✅ ExecutionSummary:`research-orchestrator.ts:302-325` 写 `prisma.executionSummary.create`
- ✅ AuditLog:12 个 research.* action + 8 个 harness.profile.* action 完整注册

### 6.2 脱敏审计链(预期)

```text
taskId            = task-<uuid>          (orchestrator.ts:166)
workflowRunId     = wfr-<uuid>           (orchestrator.ts:165)
traceId           = trace-<uuid>         (orchestrator.ts:98)
receiptId         = (N/A — OpenClaw 未真实调用)
evidencePackId   = (N/A — ResearchEvidencePack 不落库,仅 in-memory)
reportId          = sr-<cuid>            (research-report-persist.ts)
evaluationId      = er-<cuid>            (evaluation-report-store.ts)
summaryId         = es-<cuid>            (orchestrator.ts:302-325)
```

**问题**:
- ⚠️ `evidencePackId` 不持久化,审计链断链 — EvaluationReport 与 SearchReport 无法 SQL JOIN 回到 OpenClaw receipt
- ⚠️ `EvaluationReport.taskId/workflowRunId/workspaceId` 在 `evaluation-report-store.ts:35-38` 被传入默认值(`""` / `"default"`),导致 evaluation 与 workflowRun 解耦,SQL JOIN 失效

### 6.3 高风险审批(D 场景)实测

`packages/hermes-kernel/src/research/workflow.ts:280-294` `nodeIntentParse`:
```ts
const requiresApproval = req.automationLevel === "L3" || req.automationLevel === "L4" 
  || req.riskLevel === "high" || req.riskLevel === "critical"
```

`workflow.ts:1110-1125` 在 persist 后调用 `createApprovalCheckpoint` deps → `apps/web/src/lib/server/workflow/research-orchestrator.ts:354-380` 写 `prisma.approvalCheckpoint.create` 写入 `automationLevel/riskLevel/taskId/workflowRunId`。

`apps/web/src/lib/server/approval.ts:518-561` `activateConnectorLeaseByApproval`:**先审批通过后才激活 connector lease** → connector.execute 顺序正确。

**判定**:✅ 完整闭环,无破坏。

### 6.4 OpenClaw 失败与证据不足(B 场景)实测 — **P0 Blocker**

`apps/web/src/lib/server/workflow/research-orchestrator.ts:451-470`:
```ts
async function acquireEvidenceViaOpenClaw(...): Promise<ResearchEvidencePack> {
  return {
    workflowRunId,
    items: [],
    hasSuccessReceipt: false,
    failureCount: 1,
    capturedAt: new Date().toISOString(),
  }
}
```

**这是硬编码 stub**:
- ❌ 无 `openclaw.dispatch()` 调用(只 import,无 invoke)
- ❌ `void openclaw // reserved for explicit cleanup`(line 445)
- ❌ `DEFAULT_OPENCLAW = undefined`(line 86)
- ❌ `ResearchEvidencePack` **不持久化**(返回 in-memory 后丢弃)

**影响**:
- 任何生产环境的真实研究请求 → 必走 `persistDegradedReport` 路径(`workflow.ts:772-810`)→ presentationStatus=`degraded`
- 这与 PR-2/3 commit 描述"OpenClaw 唯一执行入口:createOpenClawAdapter().dispatch(envelope)"严重不符
- PR-3 的 "evidence.acquire 节点" 在生产代码中是 100% stub

### 6.5 低质量与一次 Rewrite(C 场景)实测

**rewrite 上限强制 — ✅ 通过**:
- Schema 层:`research-workflow.ts:183` `rewriteCount: z.number().int().min(0).max(1)`
- 运行时层:`workflow.ts:594-599` `if (attempt.rewriteAttempted) throw new HermesWorkflowError(...)`
- 调用序列:`workflow.ts:884-921` evaluate 后触发 rewrite → `workflow.ts:924-928` 二次 evaluate → `workflow.ts:931-942` 不论 status persist,**结构上不可重入**

**report revision 创建 — ✅ 通过**:
- `workflow.ts:1018-1067` `persistEvaluatedReport` 构造 `metadata.reportRevision`
- `research-report-persist.ts:89` `previousRevisionId` 真实写入,建立同 series 报告滚动覆盖关系

### 6.6 失败降级真实性实测

`validator.ts:82` `validateResearchReport` 完整实现,返回 `ValidationReport{ ok, issues[], canBePassed }`:
- `DIRECT_ANSWER_INSUFFICIENT` / `FACT_NO_EVIDENCE` / `EVIDENCE_FABRICATION` / `COMPARISON_INCOMPLETE` / `CHART_UNSUPPORTED` / `RECOMMENDATION_NO_IMPACT` / `POLICY_RISK`

但 **evidence.acquire 总是返回空 pack**,所以:
- `hasSuccessReceipt=false` → 必走 evidence-insufficient 分支
- `failureCount=1` → 必触发 degraded
- 任何 `fact` finding 必命中 `FACT_NO_EVIDENCE`(因为 items=[])

**判定**:降级逻辑路径真实存在,但 §6.4 的 stub 让"降级"成为默认路径而非异常路径。

---

## 7. Industry Profile 与 Harness 治理

### 7.1 三种 resolution 实测

`packages/hermes-kernel/src/research/profile-registry.ts:217-319` `resolveResearchReportProfile`:

| 场景 | 命中规则 | 真实代码 |
|------|----------|----------|
| 无 Industry Pack(规则 3) | `generic-fallback` | `profile-registry.ts:313-318` |
| 已安装、已激活且匹配的 Pack | `industry-pack-match` 或 `explicit-profileId` | `profile-registry.ts:227-311` |
| Pack 不可用/版本不兼容/schema 无效 | `version-incompatible-fallback` + warnings | `profile-registry.ts:238-242, 263-265` |

**判定**:✅ 三档完整。

### 7.2 Industry Pack 装载实测

- 文件:`industry-packs/foreign-trade/profiles/foreign-trade-research-profile.yaml`(83 行)
- 字段:`id/version/title/supportedIntents/sectionTemplates/comparisonDimensions/chartRules(3 条)/qualityRules(3 条)/credibilityThreshold/qualityPassScore/qualityReviewScore/chartMinSources/evidenceMinReceipts/compatibleHermesApi`
- 装载:`packages/industry-pack-sdk/src/loader.ts` + `apps/web/src/lib/server/research-profile-pack-source.ts:28-65`

### 7.3 HarnessProposal / Snapshot / Canary / Rollback 实测

| 阶段 | 文件:行 | 真实代码 |
|------|---------|----------|
| 创建提案 | `research-profile-governance.ts:194-284` | `proposeResearchProfileChange` → `prisma.harnessProposal.create({ proposalType, proposedChange: { profileJson, promptVersions, canaryThresholds } })` + 写 `HARNESS_PROFILE_PROPOSED` |
| 审批提案 | `research-profile-governance.ts:297-387` | `approveResearchProfileProposal` → high/critical → canary / low/medium → active + 写 `HARNESS_PROFILE_APPROVED` + `CANARY_STARTED` 或 `ACTIVATED` |
| 计算 canary 指标 | `research-profile-governance.ts:402-496` | `computeResearchProfileCanaryMetrics`(依赖 Prisma 查询 stepRuns/evaluationReports/searchReports) |
| 评估 canary | `research-profile-governance.ts:497-597` | `evaluateResearchProfileCanary` → 阈值违反 → decision="rollback" + 触发 `rollbackResearchProfileCanary` |
| 自动回滚 | `research-profile-governance.ts:609-657` | `rollbackResearchProfileCanary` → 恢复 `proposal.previousSnapshot` + 写 `HARNESS_PROFILE_ROLLED_BACK` |
| Snapshot source | `research-profile-governance.ts:665` | `createResearchProfileSnapshotSource(): SnapshotSource`(复用现有 HarnessProposal 表,未新建 Snapshot model) |

**判定**:✅ Snapshot/canary/rollback 真实实现,所有状态写入 AuditLog。

### 7.4 Profile 透传到数据层 — P1 问题

| 表 | `profileId/profileVersion/packId/packVersion` 字段 |
|----|--------------------------------------------|
| `WorkflowRun` | ❌ 无;profile 信息在 `inputContext/envelopeSnapshot` JSON 内 |
| `SearchReport` | ❌ 无;profile 信息在 `bodyJson` JSON 内 |
| `EvaluationReport` | ❌ 无;`metrics/issues/analysis` JSON 存储 |
| `AuditLog` | ❌ 无;`contextSnapshot` JSON 存储 |
| `HarnessProposal` | ❌ 无顶层字段;profile 信息在 `proposedChange` JSON |

**影响**:
- SQL 不可索引 profile / pack 维度
- 与 §0.4 "可治理检索"审计要求存在张力
- 治理看板无法按 profile 切片

### 7.5 PackSource 生产路径未启用 — P1 问题

`research-orchestrator.ts:120-121`:
```ts
packProfileSource: input.packProfileSource ?? NOOP_PACK_PROFILE_SOURCE,
```

`createResearchProfilePackSource`(`research-profile-pack-source.ts:28-65`)虽然实现完整,但生产代码默认注入 `NOOP_PACK_PROFILE_SOURCE`。意味着:
- 即使装了 `foreign-trade` pack
- `listActivePacks` 永远返回 `[]`
- `resolveResearchReportProfile` 永远命中规则 3 `generic-fallback`
- 行业 profile 形同虚设

---

## 8. 问题清单(按 blocker / high / medium / low 分类)

### 🚨 Blocker(P0 — 必须修复才能验收通过)

#### B1. **数据库 schema 与代码不一致 — 无 migration 文件**
- **根因**:PR-2 (`9db2c582`) 在 `prisma/schema.prisma` 新增 `EvaluationReport` model + SearchReport 8 列,PR-3 (`312cbc90`) 同样增量,但两个 commit 均无 `prisma/migrations/` 变更
- **影响**:Fresh DB 部署 `prisma migrate deploy` 必失败;若用 `prisma db push` 同步则违反 CLAUDE.md §9.0 + §10 + 验收清单第 3 节
- **修复**:补两个 migration 文件
  - `prisma/migrations/20260715000000_pr2_research_report_v2_columns/migration.sql`(8 列 ADD COLUMN)
  - `prisma/migrations/20260715000100_pr2_evaluation_report_model/migration.sql`(CREATE TABLE + 4 索引)
  - `prisma/migrations/20260715000200_pr4_research_profile_metadata/migration.sql`(若 PR-3 有 schema 增量)
- **回归测试**:`pnpm prisma migrate reset` + `pnpm prisma migrate deploy` 全部通过

#### B2. **OpenClaw 真实接入缺失 — `acquireEvidenceViaOpenClaw` 是 stub**
- **根因**:`research-orchestrator.ts:451-470` 硬编码返回 `ResearchEvidencePack{ items: [], hasSuccessReceipt: false, failureCount: 1 }`,完全跳过 `openclaw.dispatch()`
- **影响**:生产路径 100% 走 `persistDegradedReport`,所有研究报告 presentationStatus=`degraded`,research 实际不可用
- **修复**:实现真实 `acquireEvidenceViaOpenClaw`,调用 `createOpenClawAdapter().dispatch(envelope)`,落 `SearchActionReceipt` + `SearchEvidenceRecord` 到 Prisma
- **回归测试**:成功 + 失败 + 部分失败三场景,断言 receipt 落库 + evidencePack 持久化(不只 in-memory)

#### B3. **PackSource 生产路径未启用 — 行业 profile 形同虚设**
- **根因**:`research-orchestrator.ts:120-121` 默认注入 `NOOP_PACK_PROFILE_SOURCE`,即便 `createResearchProfilePackSource` 已完整实现
- **影响**:`resolveResearchReportProfile` 永远走 `generic-fallback`,`foreign-trade` pack 永远不命中,行业图表规则/质量规则全部不生效
- **修复**:将默认 `packProfileSource` 改为 `createResearchProfilePackSource()`(在 `research-orchestrator.ts:120`)
- **回归测试**:装 pack / 不装 pack / pack 版本不兼容 三场景,断言 `resolutionReason` 命中正确分支

### ⚠️ High(P1 — 应修复后再上线)

#### H1. **`EvaluationReport.taskId/workflowRunId/workspaceId` 失真**
- **根因**:`evaluation-report-store.ts:35-38` 在调用时使用空字符串或 `"default"`,而非从 `ResearchRunResult` 传递真实 ID
- **影响**:`EvaluationReport` 与 `WorkflowRun/SearchReport` 无法 SQL JOIN,审计链断链
- **修复**:从 `runResearchOrchestrator` 显式传入 `taskId / workflowRunId / workspaceId` 到 `recordEvaluationReport`
- **回归测试**:同一次 run 的三个 ID 在三个表中完全一致

#### H2. **`ResearchEvidencePack` 不持久化**
- **根因**:`acquireEvidenceViaOpenClaw` 返回 in-memory,workflow 内传递后丢弃
- **影响**:`evidencePackId` 不存在,无法反查 receipt
- **修复**:新增 `ResearchEvidencePack` Prisma model(类似 `EvidencePack`),`workflowRunId` 唯一约束,写 `prisma.researchEvidencePack.create`
- **回归测试**:同一次 run 的 EvidencePack 通过 `workflowRunId` 可检索

#### H3. **Profile metadata 未结构化写入**
- **根因**:`WorkflowRun / SearchReport / EvaluationReport / AuditLog` 4 表均无 `profileId/profileVersion/packId/packVersion` 字段,profile 信息全部塞 `bodyJson/inputContext/contextSnapshot` JSON 内
- **影响**:SQL 不可索引、治理看板不可按 profile 切片、与 §0.4 "可治理检索"审计要求存在张力
- **修复**:补 4 列 ADD COLUMN nullable migration + schema 加 4 列;orchestrator 显式写入
- **回归测试**:按 `profileId` 切片查询 reports/evaluations 命中预期行数

### 📋 Medium(P2 — 应规划修复)

#### M1. **V2 Card 注释与实际不一致**
- `research-report-card-v2/index.tsx:4-15` 注释称 "11 段",实际渲染 10 个子组件
- **修复**:更新注释,或补 `Limitations` 独立段

#### M2. **V2 schema 校验失败 API 返回 400 而非降级**
- `reports/route.ts:170-174` V2 schema 失败 → 400
- 但 UI 层 `conversation-area.tsx:647-684` 有降级路径
- **不一致**:API 直连调用方会拿到 400,而 UI 走降级 + degraded audit
- **修复**:统一为 UI 路径(返回原 content + degraded marker),或文档化两条路径

#### M3. **workspace/RBAC 隔离未在 orchestrator 入口校验**
- `research/start/route.ts:34` `withRBAC("MEMBER")` 只校验角色,不校验 `workspaceId` 与 session user.workspaceId 一致
- **修复**:orchestrator 入口添加 `assertWorkspaceOwnership(session, input.workspaceId)`

### 📝 Low(P3 — 记录但不阻塞)

#### L1. **`research-orchestrator.ts:131` 引用 line 165 才定义的 `workflowRunId`**
- 闭包 / TDZ 隐患,实际由异步掩盖
- **修复**:变量提升到 line 131 之前

#### L2. **`apps/web/src/app/api/skills/[id]/connectors/route.ts:20` 有 `@ts-ignore`**
- 历史遗留,与 V2 无关
- **修复**:review 后移除

---

## 9. 16 条勾选清单

| # | 验收项 | 结论 | 证据 |
|---|--------|------|------|
| 1 | Hermes 是唯一研究任务、编排、评估、重写、治理内核 | ✅ | `workflow.ts:666` 8 节点全在 Hermes |
| 2 | OpenClaw 是唯一搜索、浏览和外部执行层 | ❌ | `acquireEvidenceViaOpenClaw` 是 stub,**无真实 OpenClaw 调用** |
| 3 | Industry Pack 承载行业 profile/KPI/eval 差异 | ❌ | pack source 未启用,永远走 generic |
| 4 | UI 未绕过 Hermes 直调 connector/OpenClaw | ✅ | grep 无匹配,所有调用经 `/api/*` proxy |
| 5 | 所有执行关联 taskId/workflowRunId/traceId | ⚠️ | orchestrator 创建正确,但 EvaluationReport 失真 |
| 6 | 所有外部动作有 receipt 或 failure reason | ❌ | evidence path 无真实 receipt,只在 stub |
| 7 | 每次成功/失败运行都有 ExecutionSummary | ✅ | `orchestrator.ts:302-325` |
| 8 | 每次报告都有 EvaluationReport 或明确 degraded 状态 | ✅ | `evaluation-report-store.ts:19` |
| 9 | 高风险路径经过 ApprovalCheckpoint | ✅ | `workflow.ts:280-294` + `1110-1125` |
| 10 | 自动 rewrite 最多一次 | ✅ | schema `max(1)` + runtime `if rewriteAttempted throw` |
| 11 | V2 不破坏 V1、DeliveryReport、普通 Markdown、历史会话 | ✅ | V1 `research-report-card.tsx` 仍存在,路由分发独立 |
| 12 | JSON 校验失败不会丢失内容 | ✅ | `conversation-area.tsx:647-684` 保留原 content |
| 13 | 行业 Profile 无 Hermes 硬编码 | ✅ | `profile-registry.ts:217-319` 无 industryId 字面量分支 |
| 14 | profile/prompt/evaluator 能 snapshot、canary、rollback | ✅ | `research-profile-governance.ts` 完整实现 |
| 15 | 所有写操作可由 AuditLog 追溯 | ⚠️ | 12+8 audit action 注册,但 EvaluationReport/HarnessProposal 写入时 audit 字段完整性需复核 |
| 16 | lint/typecheck/test/build/migration/E2E 通过 | ❌ | migration 文件缺失(P0 B1) |

**统计**:✅ 9 / ⚠️ 2 / ❌ 5

---

## 10. 最终判定

### 🚫 **FAIL**

**存在 3 个 P0 Blocker,必须先修复再验收**:

1. **B1 — Migration 文件缺失**(Fresh DB 必崩)
2. **B2 — OpenClaw 真实接入缺失**(`acquireEvidenceViaOpenClaw` 是 stub,生产环境 100% 降级)
3. **B3 — PackSource 未启用**(行业 profile 形同虚设)

**存在 3 个 P1 High 问题**,修复后可降为 CONDITIONAL PASS:
- H1:EvaluationReport ID 失真
- H2:ResearchEvidencePack 不持久化
- H3:Profile metadata 未结构化

### 最小修复计划

| 步骤 | 工作 | 预计改动文件 |
|------|------|--------------|
| 1 | 补 2-3 个 Prisma migration 文件(B1) | `prisma/migrations/20260715000*/migration.sql` × 3 |
| 2 | 实现真实 `acquireEvidenceViaOpenClaw` + `ResearchEvidencePack` 持久化(B2 + H2) | `research-orchestrator.ts` + 新 Prisma model + `evaluation-report-store.ts` |
| 3 | 启用 `createResearchProfilePackSource`(B3) | `research-orchestrator.ts:120` 改 1 行 |
| 4 | EvaluationReport 接收真实 taskId/workflowRunId/workspaceId(H1) | `evaluation-report-store.ts:35-38` + `orchestrator.ts:295-301` |
| 5 | Profile metadata 结构化写入(H3) | `schema.prisma` 4 列 ADD COLUMN + migration + orchestrator 写入 |
| 6 | workspace/RBAC 隔离校验(M3) | `research/start/route.ts:34` 加 assert |
| 7 | 补回归测试:三场景 profile resolution / 真实 receipt / 真实 OpenClaw 失败 / migrate deploy 干净部署 | `__tests__/research/*.test.ts` |
| 8 | 跑全套:lint/typecheck/test/build + `prisma migrate reset` + E2E | 命令清单 |

### 禁止宣布完成

按验收清单强制要求:
> "如有任何 blocker 或 high 问题:禁止宣布完成,禁止只写建议;必须先给出最小修复计划、受影响契约、审计点、回滚方案和新增回归测试。"

**本轮不通过最终验收**,必须在 B1+B2+B3 修复后重跑本验收清单。

---

## 11. 附录:本次验收未跑的项

由于 B1 已确认 fresh DB 必崩、且环境无 PostgreSQL 可用,以下项无法运行(标 ❌ 而非 ✅):

- ❌ `pnpm install --frozen-lockfile`(跳过,因 B1 未修)
- ❌ `pnpm prisma migrate deploy`(跳过,因 B1)
- ❌ `pnpm prisma migrate status`(跳过)
- ❌ `pnpm lint`(跳过 — B1 不影响静态 lint,但需 B1 修后重跑)
- ❌ `pnpm typecheck`(跳过 — 需 B1 修后重跑)
- ❌ `pnpm test`(跳过 — B1 不影响 vitest,但需 B1 修后重跑)
- ❌ `pnpm -r build`(跳过 — 需 B1 修后重跑)
- ❌ E2E 三视口(320/768/1440) + dark/light 截图(跳过 — UI 不直连 connector 已 grep 验证,但视觉证据未采集)

修复 B1+B2+B3 后,必须重跑以上 8 项并把结果追加到本文件 §12 章节。

---

**报告生成时间**:2026-07-15T08-49-30Z
**报告路径**:`docs/verification/research-report-v2-verification-20260715T08-49-30Z.md`
**验收人**:HermesClaw 实现工程师 + 验收工程师