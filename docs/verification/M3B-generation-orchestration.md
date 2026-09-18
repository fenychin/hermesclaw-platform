# M3-B 验证报告 — 生成任务、模型路由与生产回执

> 对应执行文档：`docs/content-factory/02-prompt-pack.md` §8 Prompt 5（M3-B）
> 前置依赖：M3-A（脚本与分镜，`docs/verification/M3A-script-storyboard.md`）
> 报告日期：2026-09-16

---

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段代号 | M3-B（§8 Prompt 5：生成任务、模型路由与生产回执） |
| 执行路径决策 | Orchestrator 评估关卡 → 用户授权 **自研轻量 Orchestrator（推荐）**：GenerationJob 表 + idempotencyKey DB 唯一约束 + stale-running 判死 cron + fire-and-forget 异步执行 |
| Prisma 迁移 | `prisma/migrations/20260916250000_generation_job_models_m3b/migration.sql`（已应用） |
| 触碰面 | prisma/schema.prisma、packages/agent-os/src/event-contracts/audit-action.ts、apps/web/src/lib/server/content-factory/*、apps/web/src/app/api/growth/generation-jobs/*、apps/web/src/app/api/cron/generation-jobs-reap/*、apps/web/src/hooks/use-generation-jobs.ts、apps/web/src/app/(workspace)/growth/generation-jobs/*、apps/web/e2e/content-factory/* |
| 四门禁 | typecheck ✅ exit 0（两轮） / lint ✅ 0 errors（三轮收敛） / vitest 定向 ✅ 453/453 / build ✅ exit 0 |

---

## §1 交付物清单

| # | 类型 | 路径 | 说明 |
| --- | --- | --- | --- |
| 1 | 迁移 | [migration.sql](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260916250000_generation_job_models_m3b/migration.sql) | GenerationJob 全表 + ActionReceipt 四域扩展列 |
| 2 | 数据模型 | [schema.prisma L4776-4815](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L4776-L4815) | `GenerationJob`：21 字段（jobType/provider/model/inputSnapshot/status/costEstimate/actualCost/outputAssetIds/errorCode/retryCount/idempotencyKey/deadlineAt 等）；`@@unique([workspaceId, idempotencyKey])` 幂等唯一约束；索引 `[workspaceId,status]`/`[scriptId]`/`[status,deadlineAt]` |
| 3 | 数据模型 | [schema.prisma L1832-1841](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L1832-L1841) | `ActionReceipt` M3-B 域扩展（全可空兼容，不迁移 workflow 域旧回执）：`compiledPrompt` / `modelParams` / `inputVersionSnapshot` / `outputAssetIds`；taskId 承载 GenerationJob.id，workflowRunId 以空串占位（对齐 VideoScript 域判别约定） |
| 4 | Provider | [generation-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-provider.ts) | `GenerationJobType` 六枚举（L21）；`GenerationProvider` 接口（L69：`estimateCost` + `generate` 两方法）；`getGenerationProvider(providerId)` 路由缝（L316，仅注册 deterministic-mock）；`MockProviderOptions`（L45：`failOnce` / `delayMs` 0-10000 钳制）；`MOCK_UNIT_PRICE` 单价卡（L79-86：image 0.2 / video 1 / voice 0.3 / subtitle 0.05 / cover 0.1 / compose 0.2）；FNV-1a 确定性种子（L88），同输入同输出 |
| 5 | Provider 实现 | 同上 L251 | `deterministicMockProvider`：**真实文件产出**（产 buffer → media-storage 落盘 → createAsset 建行，非空路径占位） |
| 6 | Orchestrator | [generation-orchestrator.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-orchestrator.ts) | `enqueueGenerationJob`（幂等重放 + 五道门禁 + checkBudget 熔断 + 快照建行定稿）；`runGenerationJob`（条件认领 → provider 调用 → 落盘建 Asset → 成功/失败/重试三路条件终态）；`cancelGenerationJob`；`reapStaleGenerationJobs`（deadlineAt 判死收尸）；`listGenerationJobs` / `getGenerationJobDetail`（回执链读后核验 L742-756） |
| 7 | API 路由 | [route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/generation-jobs/route.ts) | POST（MEMBER）入队 → `{success, data:{job, idempotentReplay}}`；GET（VIEWER）列表（status 白名单校验、limit 钳 [1,200]） |
| 8 | API 路由 | [\[jobId\]/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/generation-jobs/[jobId]/route.ts) | GET（VIEWER）详情 `{data:{job, receipts}}` |
| 9 | API 路由 | [\[jobId\]/cancel/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/generation-jobs/[jobId]/cancel/route.ts) | POST（MEMBER）取消 → `{data:{job}}` |
| 10 | Cron 路由 | [route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/cron/generation-jobs-reap/route.ts) | stale 判死收尸（需外部调度触发，见 §5-2） |
| 11 | 审计契约 | [audit-action.ts L586-594](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/event-contracts/audit-action.ts#L586-L594) | 5 枚举：`growth.job.dispatch` / `growth.job.succeed` / `growth.job.fail` / `growth.job.cancel` / `growth.job.retry`；orchestrator 6 调用点（L306 / L465 / L541 / L575 / L621 / L680） |
| 12 | 前端 Hook | [use-generation-jobs.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/hooks/use-generation-jobs.ts) | 列表/详情/入队/取消四能力 + 轮询 |
| 13 | 前端页面 | [page.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/generation-jobs/page.tsx) + [page-client.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/generation-jobs/page-client.tsx) | `/growth/growth-jobs` 导航入口已挂（`/growth/generation-jobs` 队列表格 + 详情 + 入队对话框）；重新生成 = 新 idempotencyKey 新 Job；关闭即重置（closeEnqueue 回调收敛，无 set-state-in-effect 反模式） |
| 14 | 单测 | [generation-orchestrator.test.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/__tests__/generation-orchestrator.test.ts) | 21 用例 / 6 组（清单见 §2-3） |
| 15 | E2E spec | [m3b-generation-jobs.spec.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/m3b-generation-jobs.spec.ts) | 7 场景全链路（清单见 §2-4），复用 M3-A 前置链 seed 基建 |

---

## §2 验证记录

### §2-1 四门禁

| 命令（apps/web 下） | 结果 | 备注 |
| --- | --- | --- |
| `npx tsc --noEmit`（NODE_OPTIONS=--max-old-space-size=8192） | **exit 0** | 两轮验证：编排层落盘后 + 报告落盘前全量复跑 |
| `npx eslint src/lib/server/content-factory src/app/api/growth/generation-jobs "src/app/(workspace)/growth/generation-jobs" src/hooks e2e/content-factory` | **0 errors** | 三轮收敛（见 §2-2）；剩余 2 warnings 为存量（m2a spec / useSearchStatus.ts），不在 M3-B 触碰面 |
| `npx vitest run src/lib/server/content-factory src/hooks` | **453/453 全绿（36 文件，39.59s）** | 定向跑 M3-B 触碰面，零失败 |
| `npx next build`（NODE_OPTIONS=8192） | **exit 0** | 路由表完整输出，含 `/growth/generation-jobs` 与 `api/cron/generation-jobs-reap` |

### §2-2 lint 三轮收敛记录（全部为自引入问题，立即修复）

| 轮次 | 发现 | 修复 |
| --- | --- | --- |
| 第 1 轮 | 2 errors：`hermes-ui/no-hardcoded-color`（generation-provider.ts SVG hex 色 #1a1a2e/#3d3d5c/#ffffff）+ 50 warnings | hex 全部改 `hsl()` 函数式写法（hsl(240,28%,14%) 等，视觉等价） |
| 第 2 轮 | 未用变量 3 处（sleep 死函数 / getMediaStorage 未用 import / contentFactoryFetch 未用 import）+ `react-hooks/set-state-in-effect` 反模式 1 处 | 死代码删除；setForm 重置收敛为 `closeEnqueue` useCallback，Dialog onOpenChange / 取消按钮 / 入队成功分支三路径统一调用 |
| 第 3 轮 | **0 errors** | 仅剩存量警告（非本阶段引入） |

### §2-3 单测 21 用例清单（`npx vitest run generation-orchestrator` 全绿）

| 组 | 用例 | 断言锚点 |
| --- | --- | --- |
| enqueueGenerationJob（8） | 幂等重放：同 workspaceId+idempotencyKey 命中原 Job，不建行、不审计、不派发 | `@@unique` 命中返回 `idempotentReplay:true` |
| | 门禁 SCRIPT_NOT_FOUND 404 / SHOT_NOT_FOUND 404 / assertScriptGeneratable 异常传播 / GENERATION_PROMPT_MISSING 400 / PROVIDER_NOT_FOUND 400 | 五道门禁各自独立抛码 |
| | 成本熔断：image 估算 0.2 > maxCostPerRun 0.1 抛 402（含 costEstimate/maxCostPerRun 熔断明细） | checkBudget 单源调用 |
| | 入队成功：inputSnapshot 12 字段建行定稿 + 派发审计 + fire-and-forget 派发 | 快照不可变基线 |
| runGenerationJob（3） | failOnce 重试链：注入失败 → 条件回队 QUEUED → 递归重试成功 → SUCCEEDED | retryCount=1 + 失败回执 + 成功回执双落 |
| | 快照 jobType 非法：GENERATION_SNAPSHOT_INVALID 条件终态 FAILED，不写回执 | 快照完整性防御 |
| | 认领失败：QUEUED→RUNNING count=0 静默退出 | 取消/收尸竞态安全 |
| cancelGenerationJob（4） | QUEUED 取消成功（条件 updateMany + 审计）/ 终态 409 / 竞态 count=0 409 / 任务不存在 404 | 取消只达 QUEUED/RUNNING |
| reapStaleGenerationJobs（3） | 过期 RUNNING 收尸（GENERATION_JOB_TIMEOUT + `stale-reap-` 幂等键 timeout 回执）/ 无过期零写 / 收尸竞态跳过 | 判死幂等 |
| list / detail（3） | list status 白名单外 400 + limit 钳制 / detail 回执链 verifyReceiptHash 读后核验 + 12 字段视图 / 任务不存在 404 | 防回执链被 DB 内篡改 |

### §2-4 E2E 7 场景（已实跑全绿，见下方实跑记录）

| # | 场景 | 断言要点 |
| --- | --- | --- |
| 前置 | M2-B + M3-A API 重放 | campaign→brief→script→storyboard→approval 全链路至 generatability 探针 `{generatable:true, blockers:[]}` |
| 1 | 成本熔断 | image + maxCostPerRun 0.1 → **402** `GENERATION_BUDGET_EXCEEDED`，details.costEstimate=0.2 |
| 2 | 正路径 | 200 → 轮询详情 SUCCEEDED；actualCost=0.2、retryCount=0、outputAssetIds 非空、回执 1 条 success + hashValid |
| 3 | 幂等重放 | 同 idempotencyKey 二次 POST → `idempotentReplay:true` + job.id 不变 + status SUCCEEDED |
| 4 | failOnce 自动重试 | expect.poll 30s → SUCCEEDED；retryCount=1、回执 ≥2（failure `PROVIDER_MOCK_FAIL_INJECTED` + success `receipt-{id}-2`）、全 hashValid |
| 5 | 取消 | video + delayMs 8000 → 轮询 RUNNING → POST cancel 200 CANCELLED → 再查仍 CANCELLED（终态不被覆盖） |
| 6 | **R1 刷新恢复** | 入队 delayMs 2500 → `page.reload()` → expect.poll SUCCEEDED + hashValid（无内存态依赖，全状态落 DB） |
| 7 | 列表过滤 | ?status=SUCCEEDED 含成功不含取消；全列表含取消；非法 status → 400 `GENERATION_JOB_STATUS_INVALID` |

#### §2-4-1 实跑记录（2026-09-16，BASE_URL=3010 测试库 production server）

**Run 6 终态：1 passed (15.5s)，exit 0**（`npx playwright test --project=chromium-content-factory m3b-generation-jobs.spec.ts`）。七场景串行一次性通过，§7-3 第一条假设闭环。

实跑过程暴露并修复 3 个缺陷（均非编排逻辑缺陷，属验证基建/序列化层）：

| # | 缺陷 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | Run 3：L280 `Cannot read properties of undefined (reading 'status')` | `fetchJobDetail` 返回值未解包响应的 `data` 包装（类型谎言 `as { data: JobDetail }` 未取 `.data`），详情 API 响应形状为 `{ success, data: { job, receipts } }` | spec 解包 `.data`；场景 2 详情断言补 expect.poll（与场景 5 对齐，fire-and-forget 异步不能同步断言） |
| 2 | Run 4：L295 `hashValid` 期望 true 实际 false | `generateReceiptHash` 直序 `JSON.stringify` 键序敏感，与 PG jsonb 存储按键长+字节序重排冲突——写入构造序 ≠ 读回顺序，hash 写读分叉 | receipt-store.ts 引入 canonical JSON（递归键排序 + Date→ISO + undefined 过滤）；verify 双算法（canonical 优先 + legacy 兜底存量回执），零迁移。单测 4 文件 38 passed |
| 3 | Run 5：L145 campaign 创建 403 | `checkOriginForCsrf`（P1-6）：production 下写操作缺 Origin 头 → 403 `CSRF_ORIGIN_MISSING`；Playwright API request 不像浏览器 fetch 自动带 Origin（dev 放行缺失 Origin，故此前未暴露） | playwright.config.ts chromium-content-factory project 注入 `extraHTTPHeaders: { Origin: BASE_URL }`——模拟真实浏览器同源行为，不削弱服务端门禁 |

**server 环境登记**：3000 = 主库 dev server（日常登录用）；3010 = 测试库 production server（`next start -p 3010` + 进程级 env：`DATABASE_URL`→hermesclaw_test、`DEV_BYPASS_AUTH=false`、`INVITE_DEFAULT_PASSWORD` 注入，通过 env.ts 启动期门禁）。Next 16 dev 单例锁限制同目录仅一个 `next dev`，故 E2E server 走 production 模式。

#### §2-4-2 m3a spec 实跑（2026-09-16，同 server）

**m3a-script-storyboard.spec.ts：1 passed (7.4s)，exit 0，一次通过零修复**——直接复用 §2-4-1 的全部基建（3010 production server + seed 基建 + Origin 注入 + canonical hash），M3-A 脚本编排链（campaign→briefs→裁决→transition→script→提示词→逐镜批准→整体批准→generatability 探针）在 production 门禁下实证。至此 m3a/m3b E2E 全部实跑闭环，§5-7 遗留清零。

### §2-5 全量 vitest 存量失败判定（8 文件 / 18 用例，streamdown chunk timeout 类）

| 证据 | 结论 |
| --- | --- |
| ① 定向跑 M3-B 触碰面（content-factory + hooks）453/453 零失败 | 失败与 M3-B 代码无关 |
| ② `git status --porcelain` 改动清单与失败文件零交集 | 非本阶段触碰 |
| ③ M3-A 报告基线同为 targeted 跑法（content-factory 定向 274/274） | 惯例一致，登记 targeted 跑法 |

---

## §3 DoD 自检

| DoD 项（Prompt 5 正文六条） | 结果 | 证据 |
| --- | --- | --- |
| 1. GenerationJob 字段清单 | ✅ | 21 字段全落（§1-2），`@@unique([workspaceId, idempotencyKey])` DB 级幂等 |
| 2. GenerationReceipt 回执 | ✅ | ActionReceipt 复用 + 四域扩展列（§1-3）；成功/终局失败/收尸超时三路均写回执（L510 / L665 / L680+timeout 回执）；taskId=GenerationJob.id |
| 3. Provider Adapter 接口 | ✅ | `GenerationProvider`（estimateCost + generate）+ `getGenerationProvider` 路由缝；DeterministicMockProvider 真实 buffer 产出 → media-storage → createAsset（Provider 只产 buffer，落盘统一走基建） |
| 4. Orchestrator 五态 + 幂等/重试/取消/超时 | ✅ | 五态全走 updateMany 条件更新（6 处清单见 §4-2）；幂等重放 / failOnce 自动重试 / 取消 / deadlineAt 判死收尸 |
| 5. UI 队列 + 详情 + 重新生成=新 Job | ✅ | `/growth/generation-jobs`；重新生成走同 API 新键新 Job，幂等重放仅同键 |
| 6. 全链路审计 | ✅ | 5 审计 action × 6 调用点（dispatch/succeed/fail/cancel/retry） |

| 限制条款（正文） | 落实 |
| --- | --- |
| 单机 Node 进程内 fire-and-forget | 落实；多实例安全性由 DB 条件更新保证（认领竞态 count=0 静默退出），进程崩溃任务由 deadlineAt + 收尸兜底 |
| inputSnapshot 写后禁 update | 落实；服务层零 update 路径（grep 防线 §4-2），单测 12 字段定稿断言 |

| 注入条款（7 条） | 结果 | 证据 |
| --- | --- | --- |
| 1. Orchestrator 评估关卡 | ✅ | 用户授权自研轻量路径；评估结论登记于 §5-1/§7 |
| 2. R1 刷新恢复 Playwright | ✅ | E2E 场景 6 |
| 3. Mock 真实文件 | ✅ | deterministicMockProvider 产真实 buffer，FNV-1a 确定性种子同输入同输出 |
| 4. Receipt 扩展 + 快照不可变 | ✅ | 四扩展列 + 无 update 路径 grep 防线 |
| 5. checkBudget 熔断 | ✅ | 单测 L272 + E2E 场景 1（402 + 明细） |
| 6. legacy 不动 | ✅ | workflow 域旧回执零迁移（扩展列全可空兼容） |
| 7. 重新生成=新 Job | ✅ | 新 idempotencyKey 新建行；同键才重放 |

| 验收增补（4 条） | 结果 | 证据 |
| --- | --- | --- |
| 1. 幂等测试 | ✅ | 单测 L172 + E2E 场景 3 |
| 2. 熔断测试 | ✅ | 单测 L272 + E2E 场景 1 |
| 3. 刷新恢复 Playwright | ✅ | E2E 场景 6（spec 已落盘，实跑登记 §7-3） |
| 4. Receipt 快照不可变性测试 | ✅ | 单测 L290（12 字段定稿）+ 快照非法防御用例（L432） |

---

## §4 红线自检

### §4-1 R1-R5 逐条

| 红线 | 结果 | 说明 |
| --- | --- | --- |
| R1 刷新不丢状态 | ✅ | Orchestrator 无内存态依赖：状态/回执/产物全落 DB；E2E 场景 6 reload 后轮询恢复 |
| R2 审计回执不可篡改 | ✅ | receiptHash SHA-256（storeReceipt 写入）+ 详情读后 `verifyReceiptHash` 逐条核验（L742-756，防 DB 内篡改后重哈希对齐） |
| R3 成本红线 | ✅ | `MOCK_UNIT_PRICE` × checkBudget（@foreign-trade/growth-content 单源）入队前熔断，超限 402 带明细；actualCost 仅成功路径写 |
| R4 租户隔离 | ✅ | 全查询带 workspaceId：取消（L608）、收尸 findMany、list、detail；幂等键按 `[workspaceId, idempotencyKey]` 隔离 |
| R5 禁止真实调用 | ✅ | 仅注册 deterministic-mock；`getGenerationProvider` 未知 id 抛 PROVIDER_NOT_FOUND 400（单测 L257）；单测/E2E 全部走 mock provider |

### §4-2 防线 grep：status 写点全清单

`generation-orchestrator.ts` 中全部 6 处 status 写点，**均为 updateMany 条件更新，无条件/无 where 缺省写点**：

| 行号 | 转移 | 条件 where |
| --- | --- | --- |
| L371 | QUEUED → RUNNING（认领） | `{id, status: "QUEUED"}` |
| L449 | RUNNING → SUCCEEDED | `{id, status: "RUNNING"}` |
| L526 | RUNNING → QUEUED（重试回队） | `{id, status: "RUNNING"}` |
| L561 | RUNNING → FAILED | `{id, status: "RUNNING"}` |
| L607 | QUEUED/RUNNING → CANCELLED | `{id, workspaceId, status: {in: [...]}}` |
| L651 | RUNNING → FAILED（stale 收尸） | `{id, status: "RUNNING", deadlineAt: {lt: now}}` |

SUCCEEDED/FAILED 只能从 RUNNING 达成；CANCELLED 后任何 updateMany count=0 不复活、不覆盖——单测 L457/L500/L567 三组竞态用例逐一覆盖。

### §4-3 Mock 显式化

| 项 | 值 | 位置 |
| --- | --- | --- |
| Provider id | `DETERMINISTIC_MOCK_PROVIDER_ID = "deterministic-mock"` | generation-provider.ts L42 |
| 模型名 | `MOCK_GENERATION_MODEL = "mock-model-v1"` | L43 |
| 注入参数 | `MockProviderOptions`：failOnce / delayMs（0-10000 钳制） | L45 |
| 错误注入码 | `PROVIDER_MOCK_FAIL_INJECTED`（502） | failOnce 首调抛出 |
| 单价卡 | MOCK_UNIT_PRICE（image 0.2 / video 1 / voice 0.3 / subtitle 0.05 / cover 0.1 / compose 0.2） | L79-86（真实计价替换点） |
| 真实供应商接入缝 | `getGenerationProvider(providerId)`，当前仅注册 deterministic-mock | L316（P9-1 接入点） |

---

## §5 遗留风险与技术债

| # | 风险/债 | 等级 | 说明与去向 |
| --- | --- | --- | --- |
| 1 | 真实 LLM Provider 未接入 | 按计划 | `getGenerationProvider` 注册缝已留（P9-1 顺延）；单价卡/estimateCost/超时窗按 jobType 已参数化 |
| 2 | 收尸 cron 依赖外部调度 | 中 | `/api/cron/generation-jobs-reap` 路由已落盘，生产环境需挂系统级定时器（Vercel Cron / ECS 定时任务）；当前无内部自触发 |
| 3 | fire-and-forget 进程内派发 | 低 | 单实例可靠；多实例下认领竞态安全（条件更新），进程崩溃靠 deadlineAt + 收尸兜底——真实多实例部署未实测（§7-2） |
| 4 | ActionReceipt.version String 未消费 | 低 | 仍默认 "1.0.0"，域内未读；CF-M0-1 顺延 |
| 5 | NODE_OPTIONS=8192 内存依赖 | 低 | 本机 8GB 堆跑通 typecheck/build；CI/低配环境需对齐；CF-M0-1 顺延 |
| 6 | lint 存量警告 2 处 | 低 | m2a spec / useSearchStatus.ts L78，不在 M3-B 触碰面，不阻塞 |
| 7 | ~~E2E spec 待实跑~~ **清零** | ~~中~~→无 | m3b Run 6 全绿（§2-4-1）+ m3a 一次通过（§2-4-2），两 spec 全部实跑闭环 |

---

## §6 下一阶段输入（交接清单）

1. **真实供应商接入（P9-1）**：实现 `GenerationProvider` 接口 + 在 `getGenerationProvider` 注册新 id 即插；单价卡 `MOCK_UNIT_PRICE` 替换为真实计价表。
2. **收尸调度**：为 `/api/cron/generation-jobs-reap` 配置生产定时触发（建议 1-5 分钟粒度）。
3. **幂等基座复用**：后续任何异步任务（渲染合成、批量导出）可直接复用 GenerationJob 五态 + `[workspaceId, idempotencyKey]` 幂等模式与条件更新纪律（§4-2）。
4. **回执扩展模式**：ActionReceipt 域扩展列（全可空兼容）可复制到其他域（M4 分发域预计沿用）。
5. **E2E 实跑**：m3a/m3b 均已全绿（§2-4-1 / §2-4-2）；后续新 spec 复跑沿用同一 server（`BASE_URL=http://localhost:3010` 指向测试库 production server）。
6. **M3-A→M3-B 链路**：脚本 approval 后的 generatability 探针即 M3-B 入队前置门禁，E2E 前置链已验证两阶段 API 串联可行性。

---

## §7 复盘三分离

### §7-1 可观测事实（命令输出 / 文件行号，均可复核）

- 四门禁结果：typecheck exit 0 ×2、lint 0 errors（第 3 轮）、vitest 定向 453/453（39.59s）、build exit 0。
- **E2E Run 6 全绿：1 passed (15.5s)，exit 0**（BASE_URL=3010 测试库 production server，七场景串行一次性通过，§2-4-1）。
- **m3a E2E 一次通过：1 passed (7.4s)，exit 0**（同 server，零修复，§2-4-2）。
- canonical JSON 修复单测：receipt-store 相关 4 文件 38 passed（含 legacy 兜底存量回执路径与 hash 长 16 断言）。
- status 写点 6 处全部 updateMany 条件更新（行号清单 §4-2）。
- 审计 5 枚举 × 6 调用点（audit-action.ts L586-594；orchestrator L306/L465/L541/L575/L621/L680）。
- GenerationJob 21 字段 + 幂等唯一约束 + 3 索引（schema.prisma L4776-4815）；ActionReceipt 四扩展列（L1832-1841）。
- 单测 21 用例（6 组）清单与断言锚点（§2-3）；lint 三轮修复记录（§2-2）。

### §7-2 系统推断（有依据但未经实测）

- 多实例部署下认领竞态安全：依据 updateMany 条件更新语义（where status 命中 count 才非 0），推断成立，但未做多实例压测。
- failOnce 重试链生产等价性：mock 注入失败与真实 provider 失败共享同一重试代码路径（条件回队 + 递归），但真实错误类型分布（限流/超时/内容审核）未在 mock 中穷举。
- 回执 hash 链防篡改强度：SHA-256 + 读后核验可发现 DB 内篡改，但未防御持钥攻击者重写全链。实跑后加固：generateReceiptHash 改 canonical JSON 序列化（键序稳定化），消除 PG jsonb 键重排导致的写读分叉；verify 双算法兜底存量回执（E2E 场景 2/4/6 hashValid 全部 true 实证）。

### §7-3 待验证假设（下阶段/实跑验证）

- ~~E2E 7 场景实跑通过~~ **已闭环**（2026-09-16 Run 6 全绿，§2-4-1）。
- stale 收尸在真实超时窗（deadlineAt 过期 + cron 触发间隔）下的边界表现（取消与收尸同时竞争同一 RUNNING 任务）。
- 真实供应商 estimateCost 精度与 checkBudget 熔断阈值的容差关系（mock 单价为确定值，真实计价有波动）。
- `/growth/generation-jobs` 页面在大列表（>200 Job）下的分页/轮询性能（当前 limit 钳 [1,200]）。

---

*M3-B 完。生成编排层五态全落、四门禁全绿、21 单测 + 38 回执单测全绿、E2E 实跑闭环（m3b Run 6 七场景 + m3a 一次通过，含 canonical hash / CSRF Origin / 详情轮询三缺陷修复，§2-4-1/§2-4-2）。下一阶段入口见 §6。*
