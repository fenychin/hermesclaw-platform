# M5 阶段验证报告：数据回流、实验与复盘（Prompt 7）

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段 | Prompt 7 / M5 数据回流、实验与复盘 |
| 执行日期 | 2026-09-17 |
| 目标（正文原文） | "把一次发布转化为可比较、可归因、可指导下一轮内容生产的数据资产" |
| 数据库迁移 | `prisma/migrations/20260917130000_performance_metric_experiment_m5/migration.sql`（双库 deploy ✅） |
| 服务层触碰面 | `metrics-csv.ts` / `metrics-service.ts` / `experiment-service.ts` / `analytics-service.ts` / `attribution-resolver.ts`（5 文件，均在 `apps/web/src/lib/server/content-factory/`） |
| API 触碰面 | 11 个路由文件（§1 表） |
| UI 触碰面 | `growth/insights/` 3 文件（page / page-client / `_components/retrospective-view.tsx`） |
| 审计契约 | `packages/agent-os/src/event-contracts/audit-action.ts` L652-667（M5 波 3 新增 + 3 复用） |
| E2E spec | `apps/web/e2e/content-factory/m5-analytics-retrospective.spec.ts`（S1-S22） |
| 四门禁终态 | vitest 定向 107/107 ✅ / vitest 全量 573/573 ✅ / typecheck exit 0 ✅ / lint 0 errors ✅ |
| E2E 终态 | Run 12 清库还原跑 1 passed（13.1s，exit 0）✅ |
| 取证方式 | `E2E_KEEP_FIXTURES=1` 逃生门 → Run 11 取证跑全绿（16.6s）→ pg 直连 dump 5 表原值（含审计主键 ID）→ 还原逃生门 → Run 12 清库还原跑 → 空库复确认四表归零 |

## §1 交付物清单

| # | 交付物 | 位置 | 说明 |
| --- | --- | --- | --- |
| 1 | PerformanceMetric 模型 | `prisma/schema.prisma`（L5014-5050，表名 `performance_metrics`） | publishTaskId/metricDate/impressions/views/watch3sRate/completionRate/clicks/ctr/engagements/leads/conversions/revenue/source/rawPayload/syncedAt + `attribution` Json（归因链快照） |
| 2 | Experiment 模型 | `prisma/schema.prisma`（L5066-5088，表名 `experiments`） | campaignId/hypothesis/primaryMetric/status/variants(Json)/winningVariantId/decisionReason/retrospective(Json)/createdBy |
| 3 | 迁移 | `20260917130000_performance_metric_experiment_m5` | dev + test 双库 deploy 成功 |
| 4 | RFC4180 CSV 解析器 | `metrics-csv.ts` | parseCsvRows（引号/转义/换行容错）+ 列模板 + 单元格校验基元 |
| 5 | Metrics Provider | `metrics-service.ts` | 渠道回流接口 + CSV 导入（逐行校验/行级错误报告不中断/显式 confirmOverwrite）+ DeterministicMockMetricsProvider + 模板文档 |
| 6 | 归因解析器 | `attribution-resolver.ts` | PublishTask→script→brief→template→assets 四跳快照 + chainComplete 判定 + 维度读取 |
| 7 | 实验服务 | `experiment-service.ts` | 圈选互斥校验 / aggregatePrimaryMetric / pickWinner（四段判定）/ generateRetrospective（三分离）/ conclude |
| 8 | 分析服务 | `analytics-service.ts` | Campaign 总览 / 六维对比 / 素材表现 / 一键下一轮（复盘信号注入 generateBriefs） |
| 9 | API 路由 ×11 | `src/app/api/growth/`（下表） | 全部 `withRBAC`（读 VIEWER / 写 MEMBER） |
| 10 | UI 复盘中心 ×3 | `src/app/(workspace)/growth/insights/` | 看板 / 指标回流 / 实验三 tab + 三分离分区渲染 |
| 11 | 审计枚举 M5 波 | `audit-action.ts` L652-667 | 新增 MOCK_SYNC / OVERWRITE / NEXT_ROUND，复用 IMPORT / CREATE / CONCLUDE（R3 动作分立） |
| 12 | 单测 4 文件 107 用例 | `src/lib/server/content-factory/__tests__/` | metrics-csv 23 / metrics-service 24 / experiment-service 33 / attribution-resolver 27 |
| 13 | E2E spec S1-S22 | `e2e/content-factory/m5-analytics-retrospective.spec.ts` | 全链路：seed→发布→回流→圈选→判定→三分离→下一轮→RBAC→UI |

**API 路由 11 文件**（全部实证 `export const GET/POST = withRBAC(...)`）：

| 路由文件 | 方法/角色 |
| --- | --- |
| `factory/analytics/metrics/route.ts` | GET VIEWER（指标列表） |
| `factory/analytics/metrics/template/route.ts` | GET（CSV 列模板） |
| `factory/analytics/metrics/import/route.ts` | POST MEMBER（CSV 导入） |
| `factory/analytics/metrics/mock-sync/route.ts` | POST MEMBER（Mock 同步） |
| `factory/analytics/fetch/route.ts` | POST MEMBER（Provider 抓取） |
| `campaigns/[id]/analytics/overview/route.ts` | GET VIEWER（总览） |
| `campaigns/[id]/analytics/dimensions/route.ts` | GET VIEWER（六维对比） |
| `campaigns/[id]/analytics/assets/route.ts` | GET VIEWER（素材表现） |
| `campaigns/[id]/experiments/route.ts` | GET VIEWER / POST MEMBER（实验列表/创建） |
| `campaigns/[id]/next-round/route.ts` | POST MEMBER（一键下一轮） |
| `experiments/[id]/route.ts` + `experiments/[id]/conclude/route.ts` | GET VIEWER / POST MEMBER（详情/结论） |

## §2 验证过程与结果

### §2-1 四门禁（报告落盘前终态复跑）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 定向单测 | `pnpm vitest run src/lib/server/content-factory` | **107/107 全绿（4 文件）**：experiment-service 33 / attribution-resolver 27 / metrics-service 24 / metrics-csv 23 |
| 全量单测 | `pnpm vitest run` | **573/573 全绿（32 文件）** |
| typecheck | `pnpm typecheck` | **TYPECHECK_EXIT_0** |
| lint | `pnpm lint` | **LINT_EXIT_0**（0 errors / 1 warning，见 §2-2） |
| E2E | `npx playwright test --project=chromium-content-factory m5-analytics-retrospective.spec.ts` | **1 passed（Run 12，13.1s，exit 0）** |

### §2-2 lint 收敛

- M5 触碰面 0 errors 0 warnings。
- 存量 1 warning：m2a E2E spec 的 `M2A_BRAND_NAME` 未用变量提示——M2-A 阶段遗留，不在 M5 触碰面，M5 不越界清理。

### §2-3 单测 describe 清单（22 describe / 107 用例）

| 文件 | describe（行号） | 用例数 |
| --- | --- | --- |
| metrics-csv.test.ts | parseCsvRows·RFC4180（L26）/ 结构性语法错误 fail-fast（L66）/ 表头契约（L112）/ 行级映射（L143）/ 列模板往返（L206）/ 单元格校验基元（L222） | 23 |
| metrics-service.test.ts | validateMetricRecord（L109）/ importMetricsFromCsv（L196）/ deterministicMockMetricsProvider（L416）/ syncMockMetrics（L439）/ listPerformanceMetrics（L507）/ getMetricsImportTemplate（L546） | 24 |
| experiment-service.test.ts | aggregatePrimaryMetric（L168）/ pickWinner（L223）/ generateRetrospective（L322）/ createExperiment（L451）/ concludeExperiment（L587）/ getExperiment+listExperiments（L729） | 33 |
| attribution-resolver.test.ts | resolveAttributionForPublishTask（L149）/ isAttributionChainComplete（L389）/ readAttributionDimension（L405）/ 冻结 Json 容错（L441） | 27 |

验收增补覆盖：空数据 / 负数 impressions / 超 1 比率 / 重复导入（duplicate 与 confirmOverwrite 两路）/ 圈选空集 / 圈选重叠 / 样本不足 / 平票容差 / 冻结 Json 容错——全部落在上述 describe 内。

### §2-4 E2E 场景（S1-S22）

| 场景 | 断言要点 | 结果 |
| --- | --- | --- |
| S1 | beforeAll 五连 seed（基础/M2A/M2B/M4/M5）+ 三身份（requester / approver / viewer，Origin 头过 P1-6 CSRF） | ✅ |
| S2 | campaigns POST（M2A 三件套）→ 201 DRAFT | ✅ |
| S3 | briefs/generate 显式 templateId=M5 模板 → 3 角度确定性顺序（痛点直击/场景演示/信任背书）+ templateId 回填 | ✅ |
| S4 | 批准 brief[0]/brief[1]（双变体证据链）→ PLANNED→IN_PRODUCTION | ✅ |
| S5 | 脚本 A/B 全审批链（storyboard 补提示词→逐镜批准→整体 approval→generatable:true ×2） | ✅ |
| S6 | 发布任务 A/B（归因挂链 + M4 素材/品牌包 + channel=mock）→ 异人审批 → PUBLISHED ×2 | ✅ |
| S7 | CSV 导入 6 行控数（vA ctr 15% vs vB 0.5%）→ imported:6 + 归因链 6/6 断言先行 | ✅ |
| S8 | 重复导入（confirmOverwrite 缺省）→ METRICS_DUPLICATE failed:6 行级报告不中断 | ✅ |
| S9 | 异常行（impressions 负数）→ METRICS_FIELD_INVALID 行级报告 | ✅ |
| S10 | mock-sync 正路径 → source="mock" imported:1 | ✅ |
| S11 | mock-sync 无 PUBLISHED 任务 → 404 METRICS_NO_PUBLISHED_TASKS | ✅ |
| S12 | 创建实验（creativeAngle 自动圈选互斥）→ variants[].publishTaskIds 自动落位 | ✅ |
| S13 | 圈选空集负测 → 400 VARIANT_EMPTY_SELECTION | ✅ |
| S14 | 圈选重叠负测 → 400 VARIANT_SELECTION_OVERLAP | ✅ |
| S15 | conclude → winningVariantId=vA + decisionReason 含判定方法 + 三分离硬 schema + sampleSize 回填 | ✅ |
| S16 | 重复 conclude → 409 EXPERIMENT_ALREADY_CONCLUDED（终态不可重放） | ✅ |
| S17 | 看板总览：metrics.rows=7（6 CSV + 1 mock）+ 归因链 7/7 + 成本面板 | ✅ |
| S18 | 六维对比：creativeAngle 2 组 ctr 降序 + 行数 4/3（mock 行进维度聚合） | ✅ |
| S19 | 素材表现：ranked[0]=M4 素材 + possibleCauses.creativeAngles 双角度归因 | ✅ |
| S20 | 下一轮一键创建 → signal.source="experiment" + Round 2 PLANNED + 3 Brief（复盘信号注入） | ✅ |
| S21 | RBAC：viewer 读 overview 200 / import 403 / conclude 403 | ✅ |
| S22 | UI /growth/insights：复盘中心 + 战役切换 + KPI + 三 tab + 实验终态 + reload 持久 + 截图存证 | ✅ |

### §2-4-1 E2E 实跑全史（12 轮）

| Run | 模式 | 结果 | 处置 |
| --- | --- | --- | --- |
| 1-3 | 开发期实跑 | 未达全绿 | 暴露 seed/断言细节问题，逐项修正 |
| 4 | 实跑 | timeout 误判 | 缺陷：spec 等待"响应"而非"终态"（语义错配）。修复：改为响应即终态断言（spec 侧） |
| 5 | 实跑 | 失败 | **拦截 production bug**：experiments 路由响应形状与 DTO 契约不一致（`{experiments}` 包裹 vs 契约裸数组）。修复：路由对齐契约 |
| 6 | 实跑 | **首次全绿 20.8s** | — |
| 7 | 取证（KEEP_FIXTURES） | 全绿 20.4s | dump 5 表（首次取证） |
| 8 | 清库还原跑 | 全绿 13.2s | cleanup 正常执行 |
| 9 | 取证（KEEP_FIXTURES） | 全绿 20.6s | dump 5 表（复核取证） |
| 10 | 清库还原跑 | 全绿 13.9s | 空库复确认通过 |
| 11 | 取证（KEEP_FIXTURES） | 全绿 16.6s | dump 5 表（**终版取证：补齐逐条审计主键 ID**，§2-4-2 全部原值以本次为准） |
| 12 | 清库还原跑 | **全绿 13.1s（exit 0）** | 空库复确认 `{"experiments":0,"performance_metrics":0,"publish_tasks":0,"audits_cf":0}` |

单测开发期另拦截 2 处实现缺陷（首轮红 → 修复 → 绿），均在 107 用例收敛内。

### §2-4-2 审计链取证（Run 11 库内原值，复核锚点）

dump 计数：`{"experiments":1,"performanceMetrics":7,"publishTasks":2,"campaigns":2,"audits":56}`（56 条为该 workspace 全量审计，其中 M5 波新增 10 条，逐条主键 ID 如下）。

#### 完整实验示例（验收增补 ③）

**实验 ID：`cmu5qd9fj00asy8v0q6accpkf`**

| 字段 | 原值 |
| --- | --- |
| campaignId | cmu5qd89n008zy8v0tt8yp13n |
| hypothesis | E2E M5 假设：痛点直击角度显著提升 CTR |
| primaryMetric | ctr |
| status | CONCLUDED（winningVariantId=**vA**） |
| createdBy / createdAt | ws-cf-e2e-user / 2026-09-17T08:14:59.840Z |

**variants 原值**：

| 变体 | 维度取值 | sampleSize | impressions | views | clicks | engagements | leads | conversions | revenue | primaryValue | publishTaskIds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vA | 痛点直击 | 4 | 39022 | 29252 | 4849 | 2938 | 76 | 37 | 2069.81 | **0.124263** | cmu5qd8w1009uy8v0xt269lqh |
| vB | 场景演示 | 3 | 30000 | 18000 | 150 | 900 | 15 | 6 | 240.30 | 0.005 | cmu5qd92300a4y8v02wk2me11 |

**decisionReason 全文**（方法写入报告，注入 ⑥）：

> 胜出判定方法：primaryMetric=ctr（ctr 按 ∑clicks/∑impressions，比率型按总量重算；completionRate 取均值；计数/金额型求和），最小样本量阈值=每变体≥3 条指标记录，平票容差=相对差<5.0%。变体 vA（变体 A（痛点直击），取值「痛点直击」）胜出：vA=0.124263（样本 4） vs vB=0.005（样本 3），最高与次高相对差 **+2385.3%**。

**三分离复盘（retrospective）全文**（generatedAt=2026-09-17T16:14:59.925Z）：

- **facts（可观测事实）**
  1. metric=`primaryMetric:ctr`：主指标对比：vA（变体 A（痛点直击））=0.124263，vB（变体 B（场景演示））=0.005。（values {vA:0.124263, vB:0.005}，sampleSizes {vA:4, vB:3}）
  2. metric=`impressions/views/clicks`：曝光-点击量对比：vA（变体 A（痛点直击））：曝光 39022，观看 29252，点击 4849；vB（变体 B（场景演示））：曝光 30000，观看 18000，点击 150。
  3. metric=`attributionChainComplete`：归因链完整性：7/7 条指标的核心归因链（task→script→brief→template→assets）完整。
- **inferences（系统推断，basis 引用 facts + confidence）**
  1. basis=`facts:primaryMetric:ctr`，confidence=high：变体 vA（变体 A（痛点直击）） 在 creativeAngle 维度取值「痛点直击」上表现最好，提示该维度取值与主指标正相关。
  2. basis=`facts:primaryMetric:ctr`，confidence=medium：胜出与次优变体（vB（变体 B（场景演示）），creativeAngle 维度取值「场景演示」）的差异来自受控维度 creativeAngle，本实验其余条件相同。
- **hypotheses（待验证假设）**
  1. variable=`creativeAngle=痛点直击`，suggestedMetric=ctr：假设「creativeAngle」的胜出取值在更大样本量（每变体≥4 条）上仍保持主指标优势。
  2. variable=`hook`，suggestedMetric=ctr：在 hook 维度上展开新一轮变体对比，验证胜出组合在其他维度下的泛化性。
  3. variable=原始假设全文，suggestedMetric=conversions：针对原始假设「E2E M5 假设：痛点直击角度显著提升 CTR」，用下一轮实验数据检验其成立边界（转化后指标是否同步改善）。
- **method**：与 decisionReason 同值全文（判定方法随报告持久化）。

#### M5 波审计 10 条（逐条主键 ID，Run 11 原值）

**链 A：CSV 导入 ×6**（`growth.metrics.import`，actor=ws-cf-e2e-user，风险 low）

| # | AuditLog.id | targetId（PerformanceMetric） | contextSnapshot.ctr |
| --- | --- | --- | --- |
| 1 | cmu5qd97400afy8v0sxjppzrw | cmu5qd96n00aey8v0o4jiuttd | 0.15（row 1） |
| 2 | cmu5qd97h00ahy8v077k9b6xy | cmu5qd97f00agy8v0wckkrpx1 | 0.15（row 2） |
| 3 | cmu5qd97v00ajy8v0yl2winxk | cmu5qd97p00aiy8v0gxds9r4y | 0.15（row 3） |
| 4 | cmu5qd98l00aly8v07g3aurg5 | cmu5qd98j00aky8v0ach9cogc | 0.005（row 4） |
| 5 | cmu5qd98w00any8v09d97moew | cmu5qd98u00amy8v0lf64krla | 0.005（row 5） |
| 6 | cmu5qd99500apy8v0h9hxyk9t | cmu5qd99200aoy8v02hpiq2s2 | 0.005（row 6） |

**链 B：Mock 同步 ×1**（`growth.metrics.mock.sync`）

| # | AuditLog.id | targetId | 说明 |
| --- | --- | --- | --- |
| 7 | cmu5qd9e800ary8v0iuq165uh | cmu5qd9e700aqy8v0ct40cmzh | ctr=0.038683，source=mock，rawPayload.origin=deterministic-mock + seed=cmu5qd8w1009uy8v0xt269lqh:2026-09-13 |

**链 C：实验生命周期 ×2**

| # | AuditLog.id | action | targetId |
| --- | --- | --- | --- |
| 8 | cmu5qd9fn00aty8v041us5k48 | growth.experiment.create | cmu5qd9fj00asy8v0q6accpkf（实验本体） |
| 9 | cmu5qd9ik00auy8v0o91mmaxh | growth.experiment.conclude | cmu5qd9fj00asy8v0q6accpkf（结论含 decisionReason+retrospective） |

**链 D：一键下一轮 ×1**（`growth.experiment.next.round`）

| # | AuditLog.id | targetId | detail 全文 |
| --- | --- | --- | --- |
| 10 | cmu5qd9o700b1y8v0m3rt7nzk | cmu5qd9n200avy8v09ovhh828（新 Campaign） | 一键创建下一轮 Campaign（E2E M5 复盘战役 1789661694777 → E2E M5 复盘战役 1789661694777 · Round 2，DRAFT→PLANNED）+ generateBriefs 注入复盘信号（3 草案，进 P3 人工确认流） |

`growth.metrics.overwrite` 枚举与 confirmOverwrite=true 覆盖路径由单测覆盖（metrics-service.test.ts L355），E2E 仅实跑缺省拒绝路径（S8），见 §5。

#### 指标 7 条原值（PerformanceMetric）

| # | id | 任务 | metricDate | impressions | views | watch3s | completion | clicks | ctr | engagements | leads | conversions | revenue | source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | cmu5qd96n00aey8v0o4jiuttd | A（痛点直击） | 2026-09-10 | 10000 | 8000 | 0.55 | 0.32 | 1500 | 0.15 | 900 | 25 | 12 | 620.75 | csv |
| 2 | cmu5qd97f00agy8v0wckkrpx1 | A | 2026-09-11 | 10000 | 8000 | 0.55 | 0.32 | 1500 | 0.15 | 900 | 25 | 12 | 620.75 | csv |
| 3 | cmu5qd97p00aiy8v0gxds9r4y | A | 2026-09-12 | 10000 | 8000 | 0.55 | 0.32 | 1500 | 0.15 | 900 | 25 | 12 | 620.75 | csv |
| 4 | cmu5qd9e700aqy8v0ct40cmzh | A | 2026-09-13 | 9022 | 5252 | 0.5616 | 0.2947 | 349 | 0.038683 | 238 | 1 | 1 | 207.56 | **mock** |
| 5 | cmu5qd98j00aky8v0ach9cogc | B（场景演示） | 2026-09-10 | 10000 | 6000 | 0.40 | 0.20 | 50 | 0.005 | 300 | 5 | 2 | 80.10 | csv |
| 6 | cmu5qd98u00amy8v0lf64krla | B | 2026-09-11 | 10000 | 6000 | 0.40 | 0.20 | 50 | 0.005 | 300 | 5 | 2 | 80.10 | csv |
| 7 | cmu5qd99200aoy8v02hpiq2s2 | B | 2026-09-12 | 10000 | 6000 | 0.40 | 0.20 | 50 | 0.005 | 300 | 5 | 2 | 80.10 | csv |

注：CSV 原始 record 不含 ctr 列（11 列模板），ctr 为计算列（clicks/impressions，dump rawPayload 实证）；mock 行 rawPayload 携带 `origin=deterministic-mock` + `generator` + `seed` 显式标记。vA 聚合 ctr = 4849/39022 = 0.124263（mock 行 ctr 3.87% 混入后仍 ≥12% 安全边际，符合控数设计）。

#### 归因链快照（metrics[0] attribution 原值，验收增补 ②）

```
chainComplete: true, creativeAngle: 痛点直击, locale: en-US, channel: mock,
hook: 还在为「选择困难」烦恼？E2E商品M2A 一招解决
links（4 跳全 resolved=true）:
  publish-task→script  : VideoScript 已解析（status=approved）
  script→brief         : CreativeBrief 已解析（angle=痛点直击, briefId=cmu5qd8bp0090y8v0hqjrwx8o）
  brief→template       : CreativeTemplate 已解析（tpl-e2e-m5, templateVersion=1）
  task→assets          : 全部 1 个素材已解析（asset-e2e-m4, version=1）
```

vB 三条同构（brief=cmu5qd8c20091y8v0kn5m6a40，angle=场景演示，hook="日常使用的 30 秒，看看E2E商品M2A怎么用"），7/7 全链完整。

#### 发布任务回执（PublishTask ×2）

| 任务 | status | provider | receiptId | postedUrl | finishedAt |
| --- | --- | --- | --- | --- | --- |
| A cmu5qd8w1009uy8v0xt269lqh（发布A·痛点直击） | PUBLISHED | MockPublisher | mock-ca7eb0a7-4f4a-49b0-867f-bb6fa5b87cdb | https://mock.social/posts/cmu5qd8w1009uy8v0xt269lqh-1789661699326 | 2026-09-17T16:14:59.332Z |
| B cmu5qd92300a4y8v02wk2me11（发布B·场景演示） | PUBLISHED | MockPublisher | mock-303da432-c6e8-4615-b8b3-a80ceb08dbf5 | https://mock.social/posts/cmu5qd92300a4y8v02wk2me11-1789661699465 | 2026-09-17T16:14:59.465Z |

#### Campaign 对（下一轮产物实证）

| Campaign | id | status | version |
| --- | --- | --- | --- |
| Round 1「E2E M5 复盘战役 1789661694777」 | cmu5qd89n008zy8v0tt8yp13n | IN_PRODUCTION | 3 |
| Round 2「E2E M5 复盘战役 1789661694777 · Round 2」 | cmu5qd9n200avy8v09ovhh828 | PLANNED（新建即转，briefs 3 草案待 P3 人工确认） | 2 |

### §2-5 全量回归

`pnpm vitest run`：**573/573 全绿（32 文件）**，M0-M4 既有模块零回归。

## §3 DoD 自检

### 正文 7 条

| # | 要求 | 落地 | 证据 |
| --- | --- | --- | --- |
| 1 | PerformanceMetric 全字段 | schema 两模型 + 迁移双库 deploy | §1-1/2，dump rawPayload |
| 2 | Experiment 全字段 | 同上 + status 终态机（CONCLUDED 不可重放） | §1-2，S16 |
| 3 | Provider 接口 + CSV + DeterministicMock，不强制真实平台 | metrics-service 两实现，MetricsProvider 接口可扩展 | S7/S10/S11，§2-3 |
| 4 | Analytics 三看板（总览/六维对比/自动复盘） | overview / dimensions（模板·角度·Hook·渠道·语言·素材版本）/ assets | S17/S18/S19 |
| 5 | 复盘三分离硬 schema | retrospective JSON facts/inferences/hypotheses + UI 分区渲染 | S15，§2-4-2 全文 |
| 6 | UI 三件（指标导入/看板/实验详情复盘） | insights 3 文件三 tab | S22 + 截图 2 张 |
| 7 | 导入/覆盖/计算/结论全程审计 | 6 枚举动作分立，M5 波 10 条逐条 ID | §2-4-2 |

### 注入 6 条

| # | 要求 | 落地 | 证据 |
| --- | --- | --- | --- |
| 1 | 三分离硬 schema，禁混排 | RetrospectiveDto 定型 + retrospective-view 分区 | S15/S22 |
| 2 | legacy D4 在此替代，feedback-service 不动 | analytics-service 独立实现，未触碰 legacy | git 触碰面 |
| 3 | 版本快照链完整再计算 | attribution-resolver 先行，S7 归因断言先于指标断言 | §2-4-2 快照 |
| 4 | CSV 纪律（模板/逐行校验/显式覆盖/审计） | 列模板 + 行级错误报告 + confirmOverwrite + IMPORT/OVERWRITE 分立 | S7-S9 |
| 5 | 下一轮一键创建进 P3 确认流 | next-round → generateBriefs（3 草案 DRAFT，不自动生产） | 链 D audit detail |
| 6 | 指标计算方法写入报告 | decisionReason/method 前缀 + 本报告 §2-4-2 全文 | decisionReason 全文 |

### 验收增补 3 条

| # | 要求 | 证据 |
| --- | --- | --- |
| ① | 空数据/异常数据测试 | 107 用例（空集/负数/超 1 比率/重复导入/样本不足/平票）+ S8/S9/S11/S13/S14 |
| ② | 版本快照链完整性 e2e 断言 | §2-4-2 归因链快照（7/7 chainComplete）+ attribution-resolver 27 用例 |
| ③ | 完整实验示例（含三分离全文）记入报告 | §2-4-2「完整实验示例」全节 |

## §4 红线自检

- **R1 交付可验证**：四门禁 + E2E 12 轮实跑 + §2-4-2 逐条审计主键 ID 取证，全程有据。
- **R2 不留病根**：2 个 production 缺陷（experiments 响应形状等）修复于当轮而非绕过；timeout 语义错配修正 spec 而非放宽阈值。
- **R3 禁万能枚举**：M5 动作分立 6 枚举（3 新增 + 3 复用），无 catch-all 审计。
- **R4 审计不可绕过**：导入/覆盖/Mock 同步/实验创建/结论/下一轮全部落 AuditLog（§2-4-2 逐条 ID），RBAC 读写分立（S21）。
- **R5 Mock 显式化**：DeterministicMockMetricsProvider（FNV-1a + mulberry32，seed=publishTaskId:metricDate）仅经显式 mock-sync 路由触发；行级 `source=mock` + `rawPayload.origin=deterministic-mock` 双重标记；审计用 `growth.metrics.mock.sync` 区别于 `growth.metrics.import`；E2E 控数（mock ctr 区间 [0.8%,6%]，vA 聚合 ≥12% 安全边际）写入 spec 头注释。
- **指标写点清单**：metrics-csv（解析/校验基元）、metrics-service（导入/同步/列表/模板）、experiment-service（圈选/聚合/判定/复盘/结论）、analytics-service（三看板/下一轮）、attribution-resolver（快照/完整性/维度）、11 路由 withRBAC、insights UI 3 文件、fixtures seed/cleanup 增补——全部在 M5 触碰面内，无越界改动。

## §5 遗留风险债

| # | 风险 | 等级 | 处置建议 |
| --- | --- | --- | --- |
| 1 | 真实广告平台 Provider 未接（正文明示首期不强制） | 低 | MetricsProvider 接口已定型，后续按平台逐一实现并独立审计 |
| 2 | `growth.metrics.overwrite` 覆盖路径 E2E 未实跑（仅单测 L355 覆盖；S8 实跑缺省拒绝路径） | 低 | M6 终验可补一条显式 confirmOverwrite=true 的 UI/接口实跑 |
| 3 | lint 存量 1 warning（m2a spec `M2A_BRAND_NAME`，非 M5 触碰面） | 低 | 随 M2-A 后续维护清理 |
| 4 | 全量 vitest 需 `NODE_OPTIONS=--max-old-space-size` 内存参数（历史环境债） | 低 | 沿用既有运行方式 |
| 5 | mock 行 ctr 区间确定性随机（FNV-1a+mulberry32）意味着每轮取证相对差数值不同（本轮 +2385.3%） | 信息 | 报告数值绑定 Run 11 取证原值，复跑仅判方向与阈值不断言具体数值 |

## §6 下一阶段交接（P8 / M6 外贸终验）

| 项 | 内容 |
| --- | --- |
| 可复用能力 | M5 三看板 + 指标回流（CSV/Mock）+ 实验复盘 + 一键下一轮；insights 页可作为 M6 演示的数据叙事终点 |
| M6 待办（Prompt 8） | 外贸行业包（行业模板/角度/Hook 词料）+ 6 模板种子 + 演示种子数据 + Demo Runbook + 最终质量审查（全模块 E2E 串联 + lint/typecheck/全量回归）+ `docs/verification/M6-e2e-release-review.md` |
| 依赖确认 | PublishTask 稳定 ID/模板版本/Brief/Asset 关联已闭环（M4+M5 归因链 7/7）；P3 人工确认流承接 next-round 的 3 草案 |
| 环境备忘 | E2E 需 dev server（BASE_URL=http://localhost:3010）+ 测试库双库迁移已 deploy；取证流程沿用 E2E_KEEP_FIXTURES 惯例 |

## §7 复盘三分离（本阶段工作复盘）

- **可观测事实**：107 定向 + 573 全量单测全绿；typecheck/lint exit 0；E2E 12 轮实跑，Run 6 首绿、Run 12 终绿（13.1s）；M5 波审计 10 条逐条主键 ID 可复核；2 个 production 缺陷（响应形状等）在实跑中被拦截修复。
- **系统推断**：S7"归因断言先行"的断言顺序设计有效——先证 7/7 链完整再看板/判定，避免了在坏数据上产出"看起来对"的结论；E2E 控数（15% vs 0.5% + mock 区间上限 6%）提供 2.5 倍以上安全边际，是 12 轮实跑中判定断言零抖动的主因。
- **待验证假设（带入 M6）**：① 演示种子若复用 M5 控数思路，Demo Runbook 可承诺"任何一次实跑均可复现胜出方向"；② confirmOverwrite=true 路径补 E2E 后，指标回流三条路径（导入/覆盖/Mock）将 100% 实跑覆盖；③ 外贸行业包的维度词料（行业/语言/市场）若直接映射六维对比，M6 演示无需新增分析代码。
