# M4 验证报告 — 审核、发布包与安全分发

> 对应执行文档：`docs/content-factory/02-prompt-pack.md` §9 Prompt 6（M4）
> 前置依赖：M3-B（生成任务与回执，`docs/verification/M3B-generation-orchestration.md`）+ P9-1/P9-2（真实供应商）
> 报告日期：2026-09-17

---

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段代号 | M4（§9 Prompt 6：审核、发布包与安全分发） |
| 执行路径决策 | 无用户评估关卡；实跑中演化出两项关键决策：① bundleUrl 走**权限化 API 下载端点**（Next 16 production 对运行时新建静态目录整体 404，`/uploads/export-packages/` 静态路径不可用，见 §2-4-1 缺陷 4）；② mockPublish 采用**同步阻塞语义**（`await setTimeout(1500)`，HTTP 响应即最终回执，见 §2-4-1 缺陷 3） |
| Prisma 迁移 | `prisma/migrations/20260917000000_publish_task_m4/migration.sql` + `prisma/migrations/20260917120000_publish_task_brand_kit_m4/migration.sql`（均已应用测试库/开发库） |
| 触碰面 | prisma/schema.prisma、packages/agent-os/src/event-contracts/audit-action.ts、apps/web/src/lib/server/content-factory/*（publish-service / publish-approval-service / mock-publisher / export-service / notify-publish-review / brand-compliance）、apps/web/src/app/api/growth/publishing/*、apps/web/src/app/api/growth/export-packages/*、apps/web/src/app/(workspace)/growth/publishing/*、apps/web/e2e/content-factory/* |
| 四门禁 | typecheck ✅ exit 0 / lint ✅ 0 errors（1 warning 存量） / vitest 定向 ✅ 112/112（M4 六文件）+ 全量 content-factory ✅ 466/466 / build ✅ exit 0 |

---

## §1 交付物清单

| # | 类型 | 路径 | 说明 |
| --- | --- | --- | --- |
| 1 | 迁移 | [migration.sql](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260917000000_publish_task_m4/migration.sql) | PublishTask 全表（`publish_tasks`）+ ExportPackage 全表（`export_packages`） |
| 2 | 迁移 | [migration.sql](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260917120000_publish_task_brand_kit_m4/migration.sql) | PublishTask.brandKitId 补列（E2E 揭出的落库缺陷修复，§2-4-1 缺陷 1） |
| 3 | 数据模型 | [schema.prisma L4932-4973](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L4932-L4973) | `PublishTask`：channel（mock/export）/locale/scheduledAt/caption/hashtags/coverAssetId/contentAssetIds/status/brandKitId/approvalCheckpointId/approvalRevision/exportPackageUrl/externalReference/failureReason/retryCount 等；`@@map("publish_tasks")` |
| 4 | 数据模型 | [schema.prisma L4980-4998](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L4980-L4998) | `ExportPackage`：publishTaskId/bundleKey/bundleUrl/manifest（JSON）/sizeBytes/status；`@@map("export_packages")` |
| 5 | 数据模型 | [schema.prisma L1461-1472](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L1461-L1472) | `ApprovalCheckpoint` M4 域扩展（全可空兼容，不迁移 workflow/brief 域旧审批点）：entityType/entityId/requestedBy/reviewComment/checklist（JSON） |
| 6 | 审计契约 | [audit-action.ts L626-653](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/event-contracts/audit-action.ts#L626-L653) | M4 波 12 枚举：`growth.approval.request/decide`、`growth.publish`、`growth.publish.task.create/update/transition/schedule/succeed/fail/retry/cancel/submit`、`growth.export.package.create`（对齐 growth.job.* 命名先例） |
| 7 | 服务层 | [publish-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/publish-service.ts) | 状态机矩阵 `assertPublishTransition`（DRAFT→READY→SCHEDULED→PUBLISHED/FAILED/CANCELLED，FAILED 仅可 retry 回 SCHEDULED）；`runPublishGate` 三件套门禁（asset-license → brand-compliance → brand-info，任一失败 → 400 `PUBLISH_GATE_BLOCKED` + 结构化 checklist 快照）；create/update（仅 DRAFT）/publishTransitionInputSchema |
| 8 | 服务层 | [publish-approval-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/publish-approval-service.ts) | 版本化审批点 `acp-publish-{publishTaskId}-r{revision}`（approvalRevision 默认 1，CHANGES_REQUESTED 修订重提 +1）；`createPublishApproval` / `decidePublishViaApproval`；自审隔离（`triggerReason=publish.review` 且裁决人==发起人 → 403） |
| 9 | 服务层 | [mock-publisher.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/mock-publisher.ts) | `mockPublish`（Mock Connector 唯一入口，L56）：channel 白名单（`PUBLISH_CHANNEL_MISMATCH` 400，L42-50）+ fail-closed 审批门禁 + READY 代调度 SCHEDULED；三态注入 success/failure/timeout（`MOCK_TIMEOUT_DELAY_MS=1500`，同步阻塞）；回执显式 `provider: "MockPublisher"` |
| 10 | 服务层 | [export-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/export-service.ts) | `createExportPackage`：fail-closed 门禁 + zip 真产物（asset 真实文件 + title/hashtags/caption/manifest.json）→ media-storage 落盘 → ExportPackage 落库；`bundleUrl` 落库值为**权限化 API 端点**（L236-238），PublishTask.exportPackageUrl 冗余列 + 审计 metadata 同值 |
| 11 | 服务层 | [notify-publish-review.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/notify-publish-review.ts) | 审批创建通知复用现有 notification-channels 通道（先查能力清单再发，未新建通知系统） |
| 12 | 服务层 | [brand-compliance.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/brand-compliance.ts) | 禁用词/敏感主张校验（P3/P4 校验链输入复用） |
| 13 | API 路由 | [publishing/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/route.ts) | POST（MEMBER）创建（门禁拦截 → 400 + DRAFT 留痕）+ GET（VIEWER）列表 |
| 14 | API 路由 | [publishing/[id]/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/[id]/route.ts) | GET（VIEWER）详情（含 exportPackages 关联） |
| 15 | API 路由 | [publishing/[id]/approval/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/[id]/approval/route.ts) | POST（MEMBER）发起发布审核（先过三件套门禁，再建版本化审批点） |
| 16 | API 路由 | [publishing/[id]/transition/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/[id]/transition/route.ts) | POST（MEMBER）schedule/cancel/retry 流转（fail-closed 审批门禁） |
| 17 | API 路由 | [publishing/[id]/mock-publish/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/[id]/mock-publish/route.ts) | POST（MEMBER）模拟发布（三态回执） |
| 18 | API 路由 | [publishing/[id]/export/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/publishing/[id]/export/route.ts) | POST（MEMBER）导出打包（channel=export） |
| 19 | API 路由 | [export-packages/[id]/download/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/export-packages/[id]/download/route.ts) | GET（VIEWER）**权限化下载端点**：workspace 归属校验 + status=READY 校验 + `application/zip` + `Content-Disposition: attachment` + `Cache-Control: private, no-store`；匿名请求走 API 分支 401（非 307 /login 重定向，proxy.ts 对 API 路由永不重定向） |
| 20 | 前端页面 | [page-client.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/publishing/page-client.tsx) | `/growth/publishing`：发布任务列表（状态徽标/失败原因/重试/取消）、审批中心、三件套检查清单、模拟发布记录（Mock 显式标注）、导出包下载（`window.open` + `<a href>` 浏览器登录态自带 cookie，天然兼容权限化端点） |
| 21 | 单测 | 6 文件 112 用例 22 describe 组 | publish-service 51 / publish-approval-service 19 / export-service 11 / mock-publisher 14 / notify-publish-review 8 / brand-compliance 9（清单见 §2-3） |
| 22 | E2E spec | [m4-publishing.spec.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/m4-publishing.spec.ts) | 12 场景全链路（清单见 §2-4），三身份模型（requester/approver/viewer 独立 APIRequestContext） |

---

## §2 验证记录

### §2-1 四门禁

| 命令（apps/web 下） | 结果 | 备注 |
| --- | --- | --- |
| `npx tsc --noEmit`（NODE_OPTIONS=--max-old-space-size=8192） | **exit 0** | 权限化端点改造后 + 报告落盘前全量复跑 |
| `npx eslint src/lib/server/content-factory src/app/api/growth/publishing "src/app/api/growth/export-packages" "src/app/(workspace)/growth/publishing" e2e/content-factory` | **0 errors / 1 warning** | 唯一 warning 为 m2a spec 存量（`M2A_BRAND_NAME` 未用变量），不在 M4 触碰面；M4 自引入 3 warnings 当轮清零（§2-2） |
| `npx vitest run src/lib/server/content-factory`（M4 定向） | **112/112 全绿（6 文件）** | publish-service 51 / approval 19 / export 11 / mock 14 / notify 8 / compliance 9 |
| `npx vitest run src/lib/server/content-factory`（全量回归） | **466/466 全绿（28 文件）** | 覆盖 M0-M4 全部阶段，零存量失败 |
| `npx next build`（NODE_OPTIONS=8192） | **exit 0** | 路由表含 `/growth/publishing` 与 `api/growth/publishing/*`、`api/growth/export-packages/[id]/download` |

### §2-2 lint 收敛记录（自引入 3 warnings 当轮清零 + 1 errors 级修复）

| 发现 | 修复 |
| --- | --- |
| spec `type Page` import 未使用 | 删除 import |
| page-client.tsx L164 `fetchTasks` 触发 `react-hooks/set-state-in-effect` | 第一轮尝试 `void fetchTasks()` 前缀——**不豁免**（规则追踪进函数内部同步 setState）；最终改 **async IIFE 边界包裹**（`void (async () => { await fetchTasks() })()`，对齐 React 官方数据获取范式），同步 setState 移出 effect 同步链 |
| page-client.tsx L168 `taskIdParam` 直接 setState | 改 React 官方 **render-phase adjust 模式**：新增 `prevTaskIdParam` state，渲染期比较并调整（`if (taskIdParam !== prevTaskIdParam) { setPrevTaskIdParam(taskIdParam); if (taskIdParam) setExpandedId(taskIdParam) }`），避免 effect 内 setState |

### §2-3 单测 112 用例 / 22 describe 组清单（全绿）

| 文件 | describe 组 | 覆盖锚点 |
| --- | --- | --- |
| publish-service.test.ts（51） | `assertPublishTransition（状态机流转矩阵）` | 全合法转移矩阵 + 非法转移拒绝（SUCCEEDED/FAILED 终态不可复活，FAILED 仅 retry→SCHEDULED） |
| | `runPublishGate（三件套门禁）` | asset-license（declared 可过）→ brand-compliance → brand-info 串联与各自失败短路 |
| | `createPublishTask` | DRAFT 建行 + 门禁拦截 400 `PUBLISH_GATE_BLOCKED` + failureReason.checklist 结构化快照 |
| | `updatePublishTask` | 仅 DRAFT 可改，非 DRAFT 拒绝 |
| | `applyPublishDecision（审批联动）` | approved→READY / rejected→CANCELLED / changes_requested→留 DRAFT + revision+1 |
| | `assertPublishApprovalApproved（fail-closed 门禁）` | 无审批点/待审/驳回 → 400 `PUBLISH_NOT_APPROVED`；approved 放行 |
| | `发布链流转函数` | schedule/retry/cancel/succeed/fail 条件流转 + 审计写入 |
| | `publishTransitionInputSchema（API 入参）` | 入参 zod 校验 |
| publish-approval-service.test.ts（19） | `buildPublishCheckpointId（版本化审批点 ID）` | `acp-publish-{id}-r{revision}` 格式与 revision 递增 |
| | `createPublishApproval（发起发布审核）` | 审批点建行（requestedBy=发起人）+ riskLevel=high + 通知触发 |
| | `decidePublishViaApproval（发布审核落决）` | 自审隔离 403 / 异人放行 / 驳回联动 |
| export-service.test.ts（11） | `getExportPackage` / `listExportPackages` | workspace 归属 + READY 校验 |
| | `createExportPackage · fail-closed 门禁` | 未审批 400 / channel≠export 拒绝 |
| | `createExportPackage · 主流程` | zip 产物 + bundleKey 断言 + **bundleUrl 与 bundleKey 的 packageId 一致性断言**（权限化端点值，不取 storage.put().url）+ PublishTask 冗余列同值断言 |
| mock-publisher.test.ts（14） | `常量与 schema` | `MOCK_PUBLISHER_PROVIDER` / 三态枚举 / 入参 zod |
| | `mockPublish · 门禁` | channel≠mock 400 `PUBLISH_CHANNEL_MISMATCH` / 未审批 400 |
| | `mockPublish · 调度与审计` | READY 代调度 + submit 审计 |
| | `mockPublish · 三态回执（注入 5）` | success→PUBLISHED + 回执 / failure→FAILED(`MOCK_PUBLISH_FAILED`) / timeout→同步 FAILED(`MOCK_PUBLISH_TIMEOUT`) |
| notify-publish-review.test.ts（8） | `formatChecklistSummary` / `notifyPublishReviewCreated` | checklist 摘要格式化 + 能力清单探测 + 通道降级 |
| brand-compliance.test.ts（9） | `checkBrandCompliance（品牌合规禁用词校验，P3/P4 校验链输入）` | 禁用词命中/放行/敏感主张 |

### §2-4 E2E 12 场景（`m4-publishing.spec.ts`）

| # | 场景 | 断言要点 |
| --- | --- | --- |
| 前置 | seed：requester/approver/viewer 三身份 + M4 BrandKit + 残缺 BrandKit（toneOfVoice NULL）+ asset | `seedM4PublishFixtures`（fixtures.ts） |
| S1 | 创建发布任务（DRAFT） | 200 + status=DRAFT + brandKitId 落库 + 列表可见 |
| S2 | fail-closed：未审批提交 | schedule / mock-publish / export 三路全部 400 `PUBLISH_NOT_APPROVED` |
| S3 | 发起审批 | 版本化审批点 `acp-publish-{id}-r1`（pending，requestedBy=发起人，DTO 主键字段为 `checkpointId`） |
| S4 | 自审隔离 | 发起人 decide → **403**（`publish.review` 强制异人） |
| S5 | 异人审批 | approver decide approved → 任务 READY；残缺 BrandKit 发起 → 400 `PUBLISH_GATE_BLOCKED`（S11 合并门禁负测） |
| S6 | Mock 发布 success | 200 → status=PUBLISHED + `externalReference.provider="MockPublisher"` + postedUrl |
| S7 | Mock 发布 timeout | **同步阻塞语义**：HTTP 响应即最终回执 `MOCK_PUBLISH_TIMEOUT`（无需轮询）→ retry → SCHEDULED（retryCount=1） |
| S8 | Mock 发布 failure | 响应即终态 `MOCK_PUBLISH_FAILED`（FAILED 不可再提交） |
| S9 | 导出真产物 | channel=export 审批后打包：manifest.files 非空 + `bundleUrl` 匹配 `/api/growth/export-packages/{id}/download` + 登录 GET **200** + `content-type: application/zip` + body 字节 >0 + **匿名 GET 401** + channel=mock 任务提交 export 被 400 `PUBLISH_CHANNEL_MISMATCH` + ExportPackage 列表/冗余列同值 |
| S10 | RBAC 矩阵 | viewer 读 200 / 写 403 / decide 403 |
| S11 | 门禁负测 | 残缺 BrandKit（toneOfVoice NULL）发起审批 → 400 `PUBLISH_GATE_BLOCKED` + failureReason 三件套 checklist 快照（brand-info failed） |
| S12 | UI 刷新恢复 | `/growth/publishing` 列表渲染 + `page.reload()` 后持久 + 截图存证（test-results/content-factory/） |

#### §2-4-1 实跑记录（2026-09-16 ~ 09-17，BASE_URL=3010 测试库 production server）

**Run 8 终态：1 passed (19.6s)，exit 0**（`npx playwright test --project=chromium-content-factory m4-publishing.spec.ts`）。其后 Run 9（取证跑，19.2s 全绿）与 Run 10（清库还原跑，20.6s 全绿）复确认（§2-4-2）。

**server 环境登记**（沿用 M3-B 配方）：3010 = 测试库 production server（`next start -p 3010` + 进程级 env：`DATABASE_URL` ← `.env.test.local` 的 `DATABASE_URL_TEST`（hermesclaw_test）、`DEV_BYPASS_AUTH=false`、`INVITE_DEFAULT_PASSWORD` 注入，通过 env.ts 启动期门禁——强度要求 8 位+大小写+数字+特殊字符）。

**10 次实跑全史**：

| Run | 结果 | 事件 |
| --- | --- | --- |
| 1-2 | 失败 | 揭出 PublishTask 未落库 brandKitId（缺陷 1） |
| 3 | 失败 | 揭出审批点 DTO 主键字段名差异（缺陷 2） |
| 4 | 失败 | 揭出 timeout 语义理解偏差（缺陷 3） |
| 5 | 失败 | spec 超契约断言（对未承诺字段断言，修正 spec 侧，非产品缺陷） |
| 6 | 失败 | S9 404：导出包静态目录运行时新建整体 404（缺陷 4） |
| 7 | **1 passed (17.9s)** | 权限化下载端点修复后首次全绿 |
| 8 | **1 passed (19.6s)** | lint 收敛后终局实跑（代码=build=实跑三方一致） |
| 9 | 1 passed (19.2s) | 取证跑（E2E_KEEP_FIXTURES=1 保留数据供审计链取证，§2-4-2） |
| 10 | 1 passed (20.6s) | 清库还原跑（逃生门已还原，cleanup 正常执行，测试库恢复"跑完即清"纪律） |

**实跑过程暴露并修复 4 个缺陷**：

| # | 缺陷 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | Run 1-2：PublishTask 无 brandKitId，S5 后任务与品牌快照脱钩 | 初版 schema 遗漏列——发布门禁 brand-info 校验需要任务级品牌绑定，仅靠 workspace 默认 BrandKit 不足以支撑多品牌场景 | schema 补列 `brandKitId` + 独立迁移 `20260917120000_publish_task_brand_kit_m4` + createPublishTask 落库 + spec S1 断言 |
| 2 | Run 3：审批点断言取错字段 | DTO 主键是业务键 `checkpointId`（`acp-publish-{taskId}-r{rev}`），非 Prisma 自增 id `cmu…`——语义上审批点必须以业务键跨系统可追溯 | spec 断言改用 `checkpointId`；服务层 DTO 输出确认只暴露业务键 |
| 3 | Run 4：S7 timeout 轮询逻辑落空 | mockPublish 是**同步阻塞**实现（`await setTimeout(1500)` 后 failPublishTask 才返回）——HTTP 响应到达时任务已是最终 FAILED，spec 按 M3-B fire-and-forget 惯例写轮询属语义错配 | spec 改为响应即终态断言（`MOCK_PUBLISH_TIMEOUT` 直接可断言）；doc comment 明确登记该语义差异 |
| 4 | Run 6：S9 导出包下载 404 | 初版 bundleUrl 落库 `/uploads/export-packages/*.zip` 静态路径——Next 16 production 静态服务只白名单 **server 启动前已存在**的目录，运行时新建的 `export-packages/` 目录整体 404 | **改造为权限化 API 下载端点**：新建 `export-packages/[id]/download/route.ts`（VIEWER + workspace 归属 + READY 校验 + attachment 响应头），export-service 落库值改 `/api/growth/export-packages/{id}/download`，单测断言同步（packageId 一致性断言），spec 增补匿名 401 断言——安全分发语义反而升级（原静态路径无鉴权，现强制登录 + 归属校验） |

### §2-4-2 审计链取证（验收增补第 3 条）

E2E 纪律是**跑完即清**（`cleanupContentFactoryE2EFixtures` 按 FK 反向删除全 workspace 数据），Run 8 数据已不可事后查询。取证流程：临时给 cleanup 加 `E2E_KEEP_FIXTURES=1` 逃生门 → **Run 9 取证跑**（1 passed 19.2s）→ pg 直连测试库 dump 审计链 → 还原 fixtures.ts → **Run 10 清库还原跑**（1 passed 20.6s，cleanup 正常执行）→ 删除临时 dump 脚本。逃生门与脚本零残留，测试库恢复跑完即清。

以下全部为 **Run 9 真实运行产生的库内数据**（2026-09-17 05:43 UTC；审计 ID 为 AuditLog.id 原值，可直接复核）。注意：审批请求/裁决复用既有审批域 action（`approval.requested` / `approval.granted` / `approval.decision`），M4 新增 `growth.*` 枚举在发布域流转上实证。

#### 链 A：发布 A 全链 success（publishTaskId=cmu53ta8k001dkkv0hujmfuza → PUBLISHED）

| # | 审计 ID | action | actor | detail |
| --- | --- | --- | --- | --- |
| 1 | `cmu53taa4001ekkv0gfynehyl` | growth.publish.task.create | ws-cf-e2e-user | PublishTask 创建成功（DRAFT）；inputHash=`113b31a0d1816c72fffd4dc5f2214b71ac1bbe8a74a2e6b3d120b63171b3f9d7` |
| 2 | `cmu53tajd001gkkv0qfqlyp7q` | approval.requested | ws-cf-e2e-user | 审批点 `acp-publish-cmu53ta8k001dkkv0hujmfuza-r1`（targetId） |
| 3 | `cmu53tamp001hkkv0ks85u6zp` | approval.granted | **ws-cf-e2e-approver** | 审批决策: [approved]（异人裁决） |
| 4 | `cmu53tapv001ikkv05rjxi6ko` | growth.publish.task.transition | approver | 审批联动状态流转：DRAFT → READY（approved） |
| 5 | `cmu53tasj001jkkv0ez3hqebv` | approval.decision | approver | 管理员决策高危审批点 (high) -> [approved] |
| 6 | `cmu53tauj001kkkv05vksna7o` | growth.publish.task.schedule | ws-cf-e2e-user | 发布排期：READY → SCHEDULED |
| 7 | `cmu53taum001lkkv09llw0akh` | growth.publish.task.submit | ws-cf-e2e-user | 模拟发布提交：provider=MockPublisher，**outcome=success**；inputHash=`dc80da07407814f2e505196958ea0471655b668e8b1479bd8952a1e90531043b` |
| 8 | `cmu53tav0001mkkv0esg2q0ay` | growth.publish.task.succeed | ws-cf-e2e-user | 发布成功：SCHEDULED → PUBLISHED（provider: MockPublisher） |

**Mock 回执**（PublishTask.externalReference 原值）：`{"status":"published","provider":"MockPublisher","postedUrl":"https://mock.social/posts/cmu53ta8k001dkkv0hujmfuza-1789623817010","receiptId":"mock-13177507-193d-427f-8e6b-08261b336140","finishedAt":"2026-09-17T05:43:37.011Z"}`

#### 链 B：发布 B timeout → retry（publishTaskId=cmu53taw0001nkkv07333xrpl → SCHEDULED, retryCount=1）

`growth.publish.task.create`（`cmu53taw2001okkv0rkdyapgb`）→ `approval.requested`（`cmu53tayg001qkkv0e5bpc2dd`）→ `approval.granted`（`cmu53tb07001rkkv0e5gswq5f`）→ `growth.publish.task.transition` DRAFT→READY（`cmu53tb19001skkv0zf5z2cdc`）→ `approval.decision`（`cmu53tb1g001tkkv0x5gcqdxp`）→ `growth.publish.task.schedule`（`cmu53tb3d001ukkv0zdnqqlwx`）→ `growth.publish.task.submit` **outcome=timeout**（`cmu53tb3f001vkkv0llhbc5he`，inputHash=`8a8d421f2d02fef191d6eac2047d592b79dda8113c1a1c13f91f2fd196c5ee53`）→ 1.5s 后 `growth.publish.task.fail`（`cmu53tc9r001wkkv0dcc0b0iu`，riskLevel=medium）→ `growth.publish.task.retry`（`cmu53tcaz001xkkv0xlwxhuh1`，"失败重试：FAILED → SCHEDULED（第 1 次执行）"）

**Mock 失败结构化原因**（failureReason 原值）：`{"code":"MOCK_PUBLISH_TIMEOUT","message":"Mock 发布超时（1500ms 内无回执，模拟注入）","provider":"MockPublisher","receivedAt":"2026-09-17T05:43:38.837Z"}`

#### 链 C：发布 C failure 终态（publishTaskId=cmu53tcbw001ykkv0aeccy1kq → FAILED）

`growth.publish.task.create`（`cmu53tcbx001zkkv0qs4ojgsu`）→ `approval.requested`（`cmu53tcdl0021kkv0e05bfahc`）→ `approval.granted`（`cmu53tcem0022kkv0vs2ov3je`）→ `transition` DRAFT→READY（`cmu53tcf30023kkv086himzkh`）→ `approval.decision`（`cmu53tcf50024kkv0wxb0l6qs`）→ `schedule`（`cmu53tch30025kkv0jw7v2tye`）→ `submit` **outcome=failure**（`cmu53tcha0026kkv0v7w7rxpp`，inputHash=`8099ad832c37ef7c3f63dbf96496c00a0d4cf2f2de3723cd6bd39eddc17703ec`）→ `fail`（`cmu53tchi0027kkv0wegxvwse`）

**failureReason 原值**：`{"code":"MOCK_PUBLISH_FAILED","message":"Mock 发布失败（模拟注入）","provider":"MockPublisher","receivedAt":"2026-09-17T05:43:39.119Z"}`

#### 链 D：导出包真产物 + 权限化下载 URL（publishTaskId=cmu53tcie0028kkv019p90zr1 → READY）

`growth.publish.task.create`（`cmu53tcif0029kkv0woddfsgn`，channel=export）→ `approval.requested`（`cmu53tcj9002bkkv0q0quynfe`）→ `approval.granted`（`cmu53tckq002ckkv03emd9iyf`）→ `transition` DRAFT→READY（`cmu53tcl1002dkkv0w562cwv5`）→ `approval.decision`（`cmu53tcl2002ekkv0r5ni6f51`）→ `growth.export.package.create`（`cmu53tcp8002fkkv0z6u03r7g`，"导出包生成：ExportPackage 9f329684-6edf-4314-b86c-aeedacf00c2c（5 个文件，1084 字节，provider: local）"，inputHash=`eb697f6249256eaf0b658a329a3f233caafe2535b255911e89450ba4f7087601`）

**ExportPackage 库内原值**：`bundleKey=export-packages/9f329684-6edf-4314-b86c-aeedacf00c2c.zip`；`bundleUrl=/api/growth/export-packages/9f329684-6edf-4314-b86c-aeedacf00c2c/download`；manifest.files：`assets/01-e2e-m4-sample.png`（sourceAssetId=asset-e2e-m4）/ `metadata/title.txt` / `metadata/hashtags.txt` / `metadata/caption.md` / `manifest.json`；sizeBytes=1084；PublishTask.exportPackageUrl 冗余列与 bundleUrl **逐字节同值**。S9 实证：登录态 GET 该 URL → 200 + `application/zip` + body>0；匿名 GET → **401**。

#### 链 E：发布门禁拦截留痕（fail-closed DRAFT 留痕待修订）

`growth.publish.task.create`（`cmu53tcyb002jkkv0k2gd76op`，riskLevel=**medium**）："PublishTask 创建被发布门禁拦截（DRAFT 留痕待修订）：品牌信息门禁失败：BrandKit 缺少必填信息：toneOfVoice"；PublishTask.failureReason 内含三件套 checklist 快照原值：`asset-license passed（1 个素材授权全部可用）` / `brand-compliance passed（未命中禁用词与敏感主张）` / `brand-info failed（BrandKit 缺少必填信息：toneOfVoice）`——与 S11 断言逐字段一致。

#### 审计契约覆盖对账

| 覆盖 | 证据 |
| --- | --- |
| E2E 实证 action 11 种 | growth.publish.task.create/transition/schedule/submit/succeed/fail/retry（7）+ growth.export.package.create（1）+ 复用 approval.requested/granted/decision（3） |
| 单测覆盖（E2E 未走） | growth.publish.task.update（updatePublishTask 组）/ growth.publish.task.cancel（发布链流转组） |
| 枚举预留未消费 | growth.approval.request / growth.approval.decide（实际审批审计走既有 approval.* 三 action，无双写）；growth.publish（M5+ 渠道投递预留）——登记 §5 |

---

### §2-5 全量 vitest 存量判定

全量 content-factory 定向 466/466 零失败（M0-M4 全阶段覆盖），无需 M3-B 式存量失败判定表。

---

## §3 DoD 自检

| DoD 项（Prompt 6 正文六条） | 结果 | 证据 |
| --- | --- | --- |
| 1. Approval 字段（entityType/entityId/requestedBy/reviewerId/status/comment/checklist/decisionAt + APPROVED/REJECTED/CHANGES_REQUESTED） | ✅ | 复用 ApprovalCheckpoint + M4 域扩展列（§1-5）；三决策值经 applyPublishDecision 联动（单测）+ S5 实证；decisionAt=decidedAt、reviewerId=decidedBy（库内原值见链 A） |
| 2. 审批规则（human_review_required 必审 / 三件套自动拦截 / 不可自审） | ✅ | 发布审核统一走 `publish.review` 高危审批点（必审）；三件套 runPublishGate 机器执行（S11 + 链 E）；自审隔离 403（S4） |
| 3. PublishTask 字段（channel/locale/scheduledAt/caption/hashtags/coverAssetId/contentAssetIds/status/externalReference/failureReason） | ✅ | schema 全落（§1-3），库内原值经 Run 9 dump 逐字段实证 |
| 4. 发布方式（Export Package MVP + Mock Publisher 三态 + 统一连接器接口） | ✅ | zip 真产物五文件 manifest（链 D）+ 三态回执（链 A/B/C）；连接器以 mockPublish 函数缝 + externalReference 回执契约（provider/receiptId/postedUrl/finishedAt）承载——**显式 PublisherConnector interface 未抽出**，登记 §5-1（P10 提取点） |
| 5. UI（审批中心 / 发布前检查清单 / 发布包下载与模拟发布记录） | ✅ | `/growth/publishing` 页面四区齐备（§1-20）；S12 实证渲染 + 刷新恢复 + 截图 |
| 6. 审计（请求审批、决策、导出、发布、失败重试可查） | ✅ | 12 枚举落盘 + 链 A-E 逐条审计 ID 实证（§2-4-2） |

| 验证要求（正文三条） | 结果 | 证据 |
| --- | --- | --- |
| 权限测试：创作者不能自审高风险任务；未批准内容不能发布 | ✅ | S4（403）+ S2（三路 400 `PUBLISH_NOT_APPROVED`）+ S10 RBAC 矩阵 |
| E2E：生成素材→申请审批→批准→创建发布包→Mock 发布→获得回执 | ✅ | S1-S9 串行全链 + Run 8 终局全绿 |
| 输出报告附完整审批证据链样例 | ✅ | 本文档 §2-4-2（Run 9 真实库内数据，逐条审计 ID） |

| 限制条款（正文） | 落实 |
| --- | --- |
| 首期不得默认真实自动发帖 | 落实：仅 mock（显式提交才发布）/ export（人工分发）两 channel；无任何自动发帖路径；无定时自动发布 cron（SCHEDULED → PUBLISHED 仅经显式 mockPublish） |

| 注入条款（7 条） | 结果 | 证据 |
| --- | --- | --- |
| 1. 复用 ApprovalCheckpoint + decide 路由（保留 confirm 二次确认门禁） | ✅ | §1-5 扩展列全可空兼容；decide 走既有路由（S3/S5 经 approval.requested/granted/decision 既有审计链实证） |
| 2. 自审隔离 403 + 审计告警 | ✅ | 单测（decidePublishViaApproval 组）+ S4 实证 |
| 3. 自动拦截三件套 | ✅ | runPublishGate（asset-license → brand-compliance → brand-info）+ S11/链 E + checklist JSON 快照 |
| 4. Export Package 真产物 + 可下载 | ✅ | zip 真实文件 + **权限化端点** bundleUrl（S9 登录 200/匿名 401；curl 200 验证升级为带鉴权断言） |
| 5. Mock Publisher 显式 provider + UI 标注 + 三态可演示 | ✅ | 回执 provider="MockPublisher"（链 A 原值）+ UI「模拟发布」标注 + 三态链 A/B/C |
| 6. 通知复用 notification-channels | ✅ | notify-publish-review 先查能力清单再发，未新建通知系统（单测 8 用例） |
| 7. 状态机 assertTransition + 审计 | ✅ | 单测流转矩阵组 + transition 审计实证（链 A 第 4 条） |

| 验收增补（3 条） | 结果 | 证据 |
| --- | --- | --- |
| 1. 未审批创建 PublishTask → 400 E2E | ✅ | S2 三路 fail-closed 400 |
| 2. 自审隔离 403 三角色矩阵 | ✅ | S4 自审 403 + S10（MEMBER 发起/ADMIN 全审保留/VIEWER 403） |
| 3. 完整证据链样例（Approval → Export Package 下载 URL → Mock 回执逐条审计 ID） | ✅ | §2-4-2 五链（Run 9 库内原值） |

---

## §4 红线自检

### §4-1 R1-R5 逐条

| 红线 | 结果 | 说明 |
| --- | --- | --- |
| R1 刷新不丢状态 | ✅ | 全状态落 DB（PublishTask/ExportPackage/ApprovalCheckpoint/AuditLog）；S12 reload 持久实证；page-client 无 set-state-in-effect 反模式（async IIFE + render-phase adjust，§2-2） |
| R2 审计不可篡改 | ✅ | recordContentFactoryAudit 只增写；关键输入 inputHash SHA-256 摘要（链 A 第 1/7 条实证）；审批裁决经既有 approval 域审计（管理员决策高危点留痕） |
| R3 成本红线 | ✅ | M4 无计费项（Mock Publisher 零成本）；真实渠道接入时对齐 checkBudget 熔断（P10 输入，§6） |
| R4 租户隔离 | ✅ | 服务层全查询带 workspaceId；权限化下载端点双重校验（workspace 归属 + READY）；S10 viewer 越权 403 |
| R5 禁止真实调用 | ✅ | channel 白名单（mock/export）+ `PUBLISH_CHANNEL_MISMATCH` 400 + 回执显式 provider="MockPublisher" + 无任何真实社交渠道调用路径 |

### §4-2 防线 grep：PublishTask 状态写点全清单

`publish-service.ts` 全部 4 处状态写点，**每处必经 assertPublishTransition 流转矩阵 + 对应门禁 + 审计**：

| 行号 | 写点 | 门禁 |
| --- | --- | --- |
| L296 | `create`（DRAFT 建行） | runPublishGate 三件套（拦截 → 400 + DRAFT 留痕） |
| L388 | `update`（updatePublishTask） | 仅 DRAFT 可改 |
| L430 | `update`（applyPublishDecision 审批联动） | assertPublishTransition（DRAFT→READY/CANCELLED，approved/rejected 才联动） |
| L493 | `update`（发布链流转 schedule/retry/cancel/succeed/fail） | assertTransition 矩阵 + assertPublishApprovalApproved fail-closed + 审计 |

PUBLISHED/FAILED 只能从 SCHEDULED 达成；FAILED 唯一出路是 retry→SCHEDULED（retryCount 递增）；终态不可复活——单测流转矩阵组逐格覆盖。

### §4-3 Mock 显式化

| 项 | 值 | 位置 |
| --- | --- | --- |
| Provider 标识 | `MOCK_PUBLISHER_PROVIDER = "MockPublisher"`（回执+审计双显式） | mock-publisher.ts L28 |
| 三态注入 | `MOCK_PUBLISH_OUTCOMES = ["success","failure","timeout"]` | L30 |
| timeout 挂起窗 | `MOCK_TIMEOUT_DELAY_MS = 1500`（同步阻塞，响应即终态） | L39 |
| channel 白名单 | 仅 `channel=mock` 可提交；export 任务 → 400 `PUBLISH_CHANNEL_MISMATCH` | L42-50 |
| 错误注入码 | `MOCK_PUBLISH_TIMEOUT` / `MOCK_PUBLISH_FAILED` | failureReason.code（链 B/C 原值） |
| 真实渠道接入缝 | mockPublish 函数缝 + externalReference 回执契约（provider/receiptId/postedUrl/finishedAt） | §5-1（P10 提取 PublisherConnector interface） |

---

## §5 遗留风险与技术债

| # | 风险/债 | 等级 | 说明与去向 |
| --- | --- | --- | --- |
| 1 | 显式 PublisherConnector interface 未抽出 | 按计划 | M4 以 mockPublish 函数缝 + 回执契约承载"统一接口"语义；P10 真实渠道接入时提取 interface（mock 实现已验证回执契约完备） |
| 2 | SCHEDULED 无自动到点发布 | 按计划 | 首期约束"不默认自动发帖"：SCHEDULED→PUBLISHED 仅经显式 mockPublish；真实调度器 + 渠道连接器为 P10 范围（需用户明确授权突破该约束） |
| 3 | ApprovalCheckpoint 扩展列 entityType/entityId M4 未填 | 低 | 审批点与任务的关联由 checkpointId 内嵌 publishTaskId 承载（业务键可解析）；扩展列供后续域使用 |
| 4 | 审计枚举 3 处预留未消费 | 低 | growth.approval.request/decide（实际走既有 approval.* 链，无双写）、growth.publish（M5+ 预留）——避免双轨审计，如实登记 |
| 5 | lint 存量 warning 1 处 | 低 | m2a spec `M2A_BRAND_NAME` 未用变量，不在 M4 触碰面 |
| 6 | NODE_OPTIONS=8192 内存依赖 | 低 | 与 M3-B 一致，CF-M0-1 顺延 |
| 7 | ~~E2E 实跑~~ **清零** | ~~高~~→无 | Run 8 终局全绿；Run 9 取证 + Run 10 清库还原双复确认 |

---

## §6 下一阶段输入（交接清单）

1. **P10 真实渠道连接器**：提取 `PublisherConnector` interface（mockPublish 现有签名 + 回执契约为蓝本）；真实渠道错误分布对齐三态（success/failure/timeout→`MOCK_*` 错误码替换点在 mock-publisher.ts）；真实回执写入 externalReference 同一通道；计费项接入 checkBudget（R3 补齐）。
2. **M5 / Prompt 7（数据回流）**：先读本报告；PublishTask 稳定 ID、模板版本（brandKitId）、Brief/Asset 关联（contentAssetIds）已具备；`growth.metrics.import` 枚举已预留，表现数据回流以 externalReference.postedUrl/receiptId 为归因键。
3. **调度器（如需自动发帖）**：当前 SCHEDULED 为人工/显式触发态；若产品决策突破"首期不自动发帖"，需 cron 调度器 + 渠道连接器联动，并同步修订状态机文档。
4. **幂等/审计模式复用**：版本化审批点（`acp-publish-{id}-r{rev}`）与 fail-closed 门禁（assertPublishApprovalApproved）模式可复制到其他高危域。
5. **E2E 实跑**：m4 spec 沿用 3010 测试库 production server（配方见 §2-4-1）；`E2E_KEEP_FIXTURES` 取证逃生门已还原移除，后续取证复用本报告 §2-4-2 流程。

---

## §7 复盘三分离

### §7-1 可观测事实（命令输出 / 库内原值，均可复核）

- 四门禁：typecheck exit 0、lint 0 errors（1 存量 warning）、M4 定向 112/112 + 全量 content-factory 466/466、build exit 0。
- **E2E 终局 Run 8：1 passed (19.6s)，exit 0**；Run 9 取证（19.2s）/ Run 10 清库（20.6s）双复确认，10 次实跑全史见 §2-4-1。
- 实跑修复 4 缺陷（brandKitId 落库 / checkpointId 业务键 / timeout 同步语义 / 权限化下载端点），全部非发布逻辑缺陷，属 schema 基线与验证语义层。
- PublishTask 状态写点 4 处全清单（§4-2），全部经流转矩阵 + 门禁 + 审计。
- 审计链五组逐条 ID（§2-4-2）：Run 9 库内原值，11 种 action 实证 + Mock 回执三态原始 JSON + ExportPackage manifest 五文件原值。
- 单测 112 用例 / 22 describe 组（§2-3）；lint 自引入 3 warnings 当轮清零（async IIFE / render-phase adjust 两种豁免模式，§2-2）。

### §7-2 系统推断（有依据但未经实测）

- 权限化下载端点可承载大文件：当前以完整 buffer 读入内存（1084 字节实测），大包（视频/多素材）需流式响应改造——真实资产体量下未实测。
- 并发发布互斥：状态写点经流转矩阵约束但未用 DB 条件更新（updateMany），同一任务并发 schedule 理论上可能双审计——单 worker E2E 未暴露，多实例部署需复核。
- 三件套门禁与真实素材授权源的对接：asset-license 当前以 declared 授权声明判定，真实授权校验（版权库/API 查询）属 P7/P8+ 范围。

### §7-3 待验证假设（下阶段/实跑验证）

- 真实渠道回执与 Mock 三态契约的等价性（限流/审核拒绝/部分成功等真实错误分布未在 mock 穷举）。
- `/growth/publishing` 大列表（>200 任务）下渲染与轮询性能（当前列表 limit 与 M3-B 对齐）。
- 通知通道在 notification-channels 能力清单为空时的降级路径（单测覆盖，真实通道未实测）。
- 审批超时（expiresAt 过期）后发布门禁的行为：当前 fail-closed 判 approved 与否，过期态自动回收未在 E2E 覆盖。

---

*M4 完。发布域三件套门禁 + 版本化审批点 + 六态状态机 + Export Package 真产物 + Mock Publisher 三态 + 权限化下载端点全落，四门禁全绿，112 单测 + 466 全量回归 + 12 场景 E2E 实跑闭环（10 次实跑，4 缺陷修复），五组审计证据链逐条 ID 记档（§2-4-2）。下一阶段入口见 §6。*
