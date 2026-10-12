# P10 验证报告 — 门面切换、旧链路退役与发布准备（Prompt 10）

> 对应交接清单：`docs/verification/M6-e2e-release-review.md` §10（P10 门面、旧链路退役与蓝绿上线）
> 执行依据：`docs/content-factory/02-prompt-pack.md` §13 Prompt 10 条目 10-1 / 10-2；部署 Runbook：`docs/content-factory/p10-34-bluegreen-runbook.md`
> 报告日期：2026-09-18

---

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段 | Prompt 10 / 门面切换、旧链路退役与蓝绿上线准备（10-1 + 10-2 + 验证收官；10-3/10-4 待批准执行） |
| 子阶段划分 | **P10-1** 新首页 Command Bar（flag 分流新旧首页）→ **P10-2** legacy 退役 PR（计划先行 + 用户批准 + 执行）→ **p10-verify** 五门禁收官 + 两处根因修复 → **p10-report**（本报告） |
| P10-1 触碰面 | `factory-home-client.tsx`（新首页本体：任务式标题 + 六任务 chips + Command Bar）+ `factory-facade.ts`（`NEXT_PUBLIC_FACTORY_V2` env + `?facade=` query 分流，后随退役删除）+ `p10-facade.spec.ts`（2 用例 30.3s 全绿） |
| P10-2 触碰面 | **删 49 文件**（12 前端 + 3 lib/hooks + 6 单测 + 28 API 路由）+ `page.tsx` 恒渲染简化 + `growth-constants.ts` 部分清理 + spec 场景 1 改写；两文档先行（`p10-2-legacy-retirement-plan.md` / `p10-34-bluegreen-runbook.md`），执行经用户显式批准 |
| p10-verify 触碰面 | `app/layout.tsx`（geist 字体本地化）+ `export-service.ts`（`resolveStorageKey` 加 export）+ **新建** `api/content-factory/assets/[id]/file/route.ts` 及其 5 用例单测 + `p10-facade.spec.ts` 第 8 步改走权限化端点 |
| PR 形态 | 截至本报告落盘，P10 全程改动与 P0-P9 累积变更同在工作区（`git status` 171 文件），未单独成 PR——仓库纪律：未经用户批准不 commit。退役回滚语义：应用层 `git revert`（提交后）+ 部署层蓝绿 promote 回切（10-3），不依赖应用内 flag（C-2 决策） |
| 五门禁终态 | typecheck **exit 0**（8192 堆）✅ / lint **触碰面 0 warnings** ✅ / 单测 **464 文件 5636 用例全绿**（506.14s）✅ / E2E prod **11 passed (1.6m)** ✅ / build **exit 0**（~3min，8192 堆）✅ |
| 根因修复 | **2 处**（§3：geist 字体构建期网络依赖；产物下载 prod 静态服务固化）——均为执行中暴露的真实缺陷，非测试妥协 |
| 下一步 | 10-3 蓝绿部署 + 10-4 放量纪律（Runbook 已备，需管理员批准后服务器侧执行） |

---

## §1 交付物清单

| # | 子阶段 | 交付物 | 位置 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | P10-1 | 新首页 Command Bar | `apps/web/src/app/(workspace)/growth/factory-home-client.tsx` | 任务式标题 + 六任务 chips + 意图输入 + Campaign/Product/比例/locale pills（R1 无前端编排，直达 v2 API 面） |
| 2 | P10-1 | facade flag 分流 | `factory-facade.ts`（已随 P10-2 删除） | `resolveFactoryFacadeVariant`：env + query 双通道分流新旧首页；退役后无分流对象，整文件删除（C-2） |
| 3 | P10-1 | facade E2E | `e2e/content-factory/p10-facade.spec.ts` | 场景 1 flag 分流 + 场景 2 发起任务→Job 推进→队列可见→产物下载全链路（11 用例全量的一部分） |
| 4 | P10-2 | 退役计划文档 | `docs/content-factory/p10-2-legacy-retirement-plan.md` | A 类删 49 文件逐路径 / B 类留 14 路由附活跃消费方证据 / C 类 4 决策 / §6 执行序 / §7 回归方案 / §8 风险回滚；批准栏用户显式勾选 |
| 5 | P10-2 | 蓝绿部署 Runbook | `docs/content-factory/p10-34-bluegreen-runbook.md` | §13.5 检查单 11 条 / §13.3 串行构建 / §13.8 preview 双头验证 / §13.7 promote 门禁 / 放量纪律 / 事故红线速查 / 记录栏 |
| 6 | P10-2 | 退役执行 | 49 文件删除（清单见 §4-2） | legacy 4-Agent 工作台全部：前端本体（page-client.tsx 1148 行）+ 8 组件 + 前端编排 hook（use-content-factory.ts 806 行）+ 专属 28 API 路由 + 6 单测 |
| 7 | P10-2 | page.tsx 恒渲染 | `app/(workspace)/growth/page.tsx` | 分流壳简化为恒渲染 `FactoryHomeClient`（3 行）；`growth-constants.ts` 删 `FACTORY_MODE_KEY`/`FactoryMode`，留 `REPLICA_PREFILL_KEY`（C-3 已知行为降级） |
| 8 | verify | geist 字体本地化 | [layout.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/layout.tsx#L2-L3) | `next/font/google` → `geist` 官方包（§3-1 根因修复①） |
| 9 | verify | 产物下载权限化端点 | [route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/content-factory/assets/[id]/file/route.ts) | `GET /api/content-factory/assets/[id]/file`（§3-2 根因修复②）：withRBAC VIEWER + getAsset 租户隔离 + `resolveStorageKey` 复用 + `getMediaStorage().get()` + `inline` Content-Disposition（RFC 5987 UTF-8 编码文件名）+ `Cache-Control: private, no-store` |
| 10 | verify | 新端点单测 | `assets/[id]/file/__tests__/route.test.ts` | 5 用例：200 全链路（headers + storage key 断言）/ fileUrl 缺失 404 `ASSET_FILE_MISSING` / 读取失败 404 `ASSET_FILE_UNREADABLE` / 跨租户 404 `ASSET_NOT_FOUND` / RBAC 403 |
| 11 | verify | resolveStorageKey 复用 | [export-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/export-service.ts) | 既有模块私有函数加 `export`（local `/uploads/<key>` → key / OSS URL → pathname / 兜底去前导斜杠），零逻辑改动零重复实现 |
| 12 | verify | spec 第 8 步改写 | `p10-facade.spec.ts` | 产物下载从 `/uploads/` 静态路径改为权限化端点；fileUrl 仍作溯源断言（`toBeTruthy`） |

---

## §2 五门禁证据链（报告落盘前终态）

| 门禁 | 命令 | 结果 | 备注 |
| --- | --- | --- | --- |
| typecheck | `pnpm typecheck`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0** | 首跑默认堆 exit 134（V8 OOM crash 栈）→ 加 8192 堆重跑通过；与 build 同款内存纪律（M5 报告 §5-4 已登记的环境债） |
| lint | `npx eslint`（触碰面文件） | **触碰面 0 warnings** | 新建 route.ts + 单测 + layout.tsx + export-service.ts + spec 全零；另观测 11 条存量 warnings 全部位于既有 brand-kits/products/templates 路由（非本阶段触碰面，不动——M5 起的"触碰面零、存量不越界"纪律） |
| 单测 | `npx vitest run`（全量） | **464 文件 / 5636 用例全绿（506.14s）** | 首跑 5635/5636（1 例 @testing-library waitFor 超时）→ §2-2 flake 定性；重跑输出落盘 `%TEMP%\vitest-full-rerun.log` 全绿确证 |
| E2E | prod server + `BASE_URL=http://localhost:3010 npx playwright test --project=chromium-content-factory` | **11 passed (1.6m，exit 0)** | M1-M6 九 spec 零回归 + p10-facade 2 用例（含修复后场景 2 全链路）；环境纪律见 §2-3 |
| build | `pnpm build`（`NODE_OPTIONS=--max-old-space-size=8192`） | **exit 0（~3min）** | geist 本地化后 build 无任何网络依赖（§3-1）；产物含全部新路由 |

### §2-1 验证时序（修复闭环链）

1. 门 4 首跑唯一失败：`p10-facade.spec.ts` 场景 2 第 8 步产物下载 404 → 根因实证（§3-2 对比实验）
2. 修复三件套落盘（新端点 + resolveStorageKey export + spec 改写）→ 新端点单测 **5/5 全绿（19.66s）**
3. lint 触碰面复跑零 warning → typecheck 复跑 exit 0
4. 停旧 prod server → rebuild exit 0 → 重启 prod（Ready 1189ms）
5. E2E 预检双绿：登录 200 / 匿名 GET 新端点 **401**（RBAC 语义升级实证）
6. E2E 全量 **11/11 passed**
7. export-service.ts 被触碰 → 全量单测复跑义务：首跑 5635/5636 → §2-2 定性 → 重跑全绿

### §2-2 全量单测首跑失败定性记录（负载 flake，非代码回归）

| 证据 | 内容 |
| --- | --- |
| 现象 | 首跑 5635/5636，失败 1 例为 `@testing-library/dom` waitFor 超时；输出缓冲耗尽无法回捞失败文件名 |
| 处置 | 不以"疑似 flaky"结案：停 prod server（E2E 证据已在案）降负载 → 重跑输出落盘文件 → **exit 0，5636/5636 全绿** |
| 结论 | waitFor 超时类失败在 M6 阶段已有同型先例（conversation-area-routing-v2，M6 报告 §8-1），两次均"停负载重跑未复现"定性为高负载偶发，非代码缺陷。**纪律沉淀：长命令输出一律落盘再检索，避免缓冲耗尽丢失证据** |

### §2-3 E2E 环境纪律（与 M3-A/M4/M5/M6 同）

完整 env 覆盖启动 prod server：`DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermesclaw_test DEV_BYPASS_AUTH=false INVITE_DEFAULT_PASSWORD=E2e#Test2026 AUTH_COOKIE_SECURE=false AUTH_TRUST_HOST=true PORT=3010 next start`。E2E fixtures 的 afterAll cleanup 按 workspaceId 全量清 DB（**不删磁盘**，`public/uploads/` 留有运行期产物——正是 §3-2 根因的磁盘证据来源）。

---

## §3 两处根因修复记录（本阶段最重要交付）

### §3-1 根因修复①：geist 字体本地化（构建期网络依赖消除）

| 项 | 内容 |
| --- | --- |
| 现象 | build 在字体阶段失败（exit 非 0） |
| 根因 | `layout.tsx` 原用 `next/font/google` 的 `Geist`/`Geist_Mono`——该方案在 build 期需向 Google Fonts 下载字体文件；本机 `HTTP_PROXY`/`HTTPS_PROXY` 指向 `127.0.0.1:10808`（代理进程不在线时即"死代理"），fetch 走死代理必败。构建产物对运行环境外部网络存在隐式依赖 |
| 修复 | 换 Vercel 官方 `geist` 包：`GeistSans`（`geist/font/sans`）+ `GeistMono`（`geist/font/mono`）——字体文件随 npm 包打包，build **完全离线**；CSS 变量名 `--font-geist-sans`/`--font-geist-mono` 不变，视觉零影响；同时删除原组件级字体配置块（`Geist({variable...})` 两段） |
| diff 要点 | `import { Geist, Geist_Mono } from "next/font/google"` → `import { GeistSans } from "geist/font/sans"` + `import { GeistMono } from "geist/font/mono"`；`className={`${GeistSans.variable} ${GeistMono.variable} ...`}` |
| 回归 | rebuild exit 0（~3min）+ E2E 11/11（页面渲染含字体类名的全量走查） |

### §3-2 根因修复②：产物下载权限化端点（prod 静态服务固化规避）

**现象**：E2E 场景 2 第 8 步「asset 详情 → fileUrl → 文件 GET」在 prod server 上稳定 404；同一路径 dev server 从未失败。

**根因实证（对比实验，100% 确诊）**：

| 实验 | 文件状态 | GET `/uploads/<key>` 结果 |
| --- | --- | --- |
| E2E cleanup 后磁盘残留产物（build 之后落盘） | 运行期新增 | **404** |
| `e2e-m4-sample.png`（build 前已存在） | build 时已在 | **200** |

结论：**`next start` 的静态服务只 serve build 时已存在于 `public/` 的文件，运行期新增不生效**（dev 模式实时读磁盘故无感）。产物 SVG 由 generation/assets 链路在运行期写入 `public/uploads/generation/...`，prod 静态路径不可达。

**项目内三处同病根先例对照**（本修复是第三处根治，前两处先例直接提供实现蓝本）：

| # | 先例 | 记载位置 |
| --- | --- | --- |
| 1 | `/api/growth/export-packages/[id]/download`（M4） | route.ts L10-12 注释原文记载同一病根（"production 静态服务不识别 server 启动后新建的目录"） |
| 2 | `/api/files/[id]/download` | 含路径穿越防御 + RFC 5987 filename 编码模式 |
| 3 | **本修复** `/api/content-factory/assets/[id]/file` | 对齐 ①② 模式：withRBAC + 租户隔离 + storage.get + 权限化响应头 |

**修复实施**：

1. [route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/content-factory/assets/[id]/file/route.ts) 新建：`withRBAC(..., "VIEWER")` → `getAsset(workspaceId, id)`（findFirst id+workspaceId 双隔离）→ `fileUrl` null 则 `ASSET_FILE_MISSING` 404 → `getMediaStorage().get(resolveStorageKey(fileUrl))`（失败 `ASSET_FILE_UNREADABLE` 404 含原始路径与错误摘要）→ 200 响应（`Content-Type` 取 asset.fileType 兜底 octet-stream / `Content-Length` / `Content-Disposition: inline; filename*=UTF-8''<encodeURIComponent>` / `Cache-Control: private, no-store`）
2. `export-service.ts` 的 `resolveStorageKey` 加 `export`（复用既有解析逻辑，不重写不漂移）
3. spec 第 8 步：`GET ${BASE_URL}${asset.fileUrl}` → `GET ${BASE_URL}/api/content-factory/assets/${id}/file`（fileUrl 保留作溯源断言）

**安全语义同步升级**：产物原走 `/uploads/` 匿名静态路径（知道 URL 即可下载）；现走权限化端点——匿名 **401**（预检实证）、跨租户 **404**（`ASSET_NOT_FOUND`）、低角色 **403**（`RBAC_DENIED`）。该升级同时消除了「prod 静态服务固化」与「内容资产匿名可达」两个独立缺陷。

**回归**：新端点单测 5/5；E2E 场景 2 全链路绿；全量 11/11。

---

## §4 退役执行记录（P10-2）

### §4-1 执行序对账（计划 §6 六步，照单执行）

| 步骤 | 计划要求 | 执行结果 |
| --- | --- | --- |
| 1 | 终验 grep 前置（6 组模式，命中非 A 类即中止） | ✅ 命中全部落在预期 A 类文件清单内 |
| 2 | 删 49 文件（含空目录） | ✅ 12 前端 + 3 lib/hooks + 6 单测 + 28 API 路由 |
| 3 | 删 `factory-facade.ts` + `page.tsx` 恒渲染 | ✅ 3 行简化形态 |
| 4 | `growth-constants.ts` 清理 | ✅ 删 `FACTORY_MODE_KEY`/`FactoryMode`，留 `REPLICA_PREFILL_KEY`/`ReplicaPrefillPayload` |
| 5 | spec 场景 1 改写 | ✅ 删 flag 覆盖断言与 legacy 缺省断言，改单一断言「`/growth` 缺省渲染新首页 Command Bar」；场景 2 原样保留 |
| 6 | 五门禁 + E2E 全量回归 | ✅ 本阶段 spec **2 passed (57.6s)**；后续 p10-verify 五门禁终态全绿（§2） |

### §4-2 删除清单（49 文件）

| 类别 | 数量 | 代表文件 |
| --- | --- | --- |
| 前端本体与组件 | 12 | `page-client.tsx`（1148 行旧 4-Agent 工作台）、pipeline-stepper / pipeline-stage-workbench / video-approval-card / cost-meter / compliance-trust / shot-candidate-grid / chat-creator-dialog / factory-steps / hot-reference-grid / growth-nav（死代码） |
| hooks / lib | 3 | `use-content-factory.ts`（806 行前端编排核心，退役主目标）、factory-budget.ts、factory-const-info.ts |
| 单测 | 6 | 随被删组件/hooks/lib/路由连带删除 |
| API 路由 | 28 | `/api/growth/factory/` 下 approvals/context、analytics/fetch、personas、reference/ingest、reference/deconstruct、scripts 族、product/parse、images 族、avatar 族、shots 族、voice/synthesize、compose、publish 族、feedback 族、config、cover 族（C-1 零调用方） |

完整逐路径清单见 `p10-2-legacy-retirement-plan.md` §2（B 类 14 条保留路由的活跃消费方证据见其 §3）。

### §4-3 C 类决策落地对账

| # | 决策 | 落地 |
| --- | --- | --- |
| C-1 | cover/generate、cover/select 零调用路由 → 删 | ✅ 已删（终验 grep 兜底） |
| C-2 | factory-facade.ts → 删（修正勘察期"保留"倾向） | ✅ 整文件删除；`NEXT_PUBLIC_FACTORY_V2` env 与 `?facade=` query 随之失效属预期；蓝绿回滚不依赖应用内 flag |
| C-3 | growth-constants 疑似孤儿 → 删 FACTORY_MODE 留 REPLICA_PREFILL | ✅ 按决策执行；"去复刻"跳转新首页但不预填为**已知行为降级**（非阻断），v2 后续迭代可将 REPLICA_PREFILL_KEY 接入 Command Bar 恢复 |
| C-4 | scripts/[id] 非 storyboard 路径 → 删（执行前终验） | ✅ grep 复核后随 scripts 族删除 |

---

## §5 部署检查单核对（10-3 前置，Runbook §1）

> 本阶段为**核对与预备**而非执行：11 条均为服务器侧动作，需管理员批准后进入 10-3。

| # | 检查项 | 状态 |
| --- | --- | --- |
| 1 | 通读 AGENTS.md 第十三章与 blue-green-deploy-design | ⬜ 待执行时核对 |
| 2 | 不用 CI 构建镜像（服务器本地 worktree 构建，停 sidecar 释放内存） | ⬜ 待执行 |
| 3 | 活跃色与 Nginx upstream 一致 | ⬜ 待执行 |
| 4 | 容器只绑 loopback + 三切流点指向目标色 | ⬜ 待执行 |
| 5 | 目标色 `/api/health` = healthy | ⬜ 待执行 |
| 6 | 本机双端口返回目标 SHA | ⬜ 待执行 |
| 7 | 公网 `/api/version` 返回目标 SHA | ⬜ 待执行 |
| 8 | sidecar recreate + ACTIVE_APP_HOST | ⬜ 待执行 |
| 9 | 旧色保留回滚安全网 | ⬜ 待执行 |
| 10 | **迁移 additive only（只加不删）** | ✅ **已核**：M0-M6 全部 12 个迁移均 additive（M6 报告 §7-10 继承） |
| 11 | 本地与服务器 compose 无版本漂移 | ⬜ 待执行 |

**部署面增补记录**：退役后 `NEXT_PUBLIC_FACTORY_V2` env 无消费方——服务器部署配置中如存在该 env 应同步移除（计划 §8-4）；`?facade=legacy` 分流不再生效属预期（Runbook §3 验收清单已含此项核对）。

## §6 放量纪律（10-4，Runbook §4/§5 要点引用）

1. promote 门禁 = 放量门禁：候选色健康 → 管理员候选色完整验收（§3 清单含内容工厂特化 6 项）→ **显式批准** → 才允许 promote；promote 前普通用户天然隔离在活跃色。
2. 验收完 **删除/停用** ModHeader 预览头条目（禁止"改回某色"），并核对 `router3000_access.log` 无 `preview=` 残留。
3. 放量后观察 `/api/version`、关键页人工抽查、错误日志；异常即走部署层回滚（三切流点切回旧色 + nginx reload）。

## §7 遗留风险与修复建议

| # | 风险 | 等级 | 说明与建议 |
| --- | --- | --- | --- |
| 1 | prod 静态服务固化（public 运行期写入面） | 低（产物面已根治） | 产物下载已全部收口权限化端点（三处同病根：M4 export / files / assets）。**建议**：后续任何新功能不得直接引用 `/uploads/` 静态路径作为 prod 可达 URL；media-storage 新增写盘点一律配套权限化下载端点（可在 code review checklist 固化） |
| 2 | 全量单测 waitFor 超时负载 flake | 低 | M6 conv-area 与本阶段各 1 例，两次均"停负载重跑未复现"定性。**建议**：全量单测期间避免并行跑 E2E prod server；长输出落盘再检索 |
| 3 | build/typecheck OOM 环境债 | 中 | 必须 `NODE_OPTIONS=--max-old-space-size=8192`（typecheck 与 build 同款）。**建议**：10-3 部署脚本固化该参数（Runbook §2 服务器侧为 2048 内置 + 串行构建，勿混淆本地/服务器两套参数） |
| 4 | lint 存量 warnings | 低 | 触碰面零纪律保持；存量不阻塞。**建议**：独立技术债窗口分批收敛 |
| 5 | REPLICA_PREFILL_KEY 预填行为降级（C-3） | 低 | 爆款库"去复刻"跳转新首页不预填（写入无害、会话级自清）。**建议**：v2 首页后续迭代接入 Command Bar 恢复预填 |
| 6 | E2E cleanup 不删磁盘 | 低 | `public/uploads/` 随 E2E 轮次堆积（本阶段磁盘证据即来源于此）。**建议**：cleanup 增加产物目录清扫或定期脚本 |
| 7 | 死代理 env（HTTP_PROXY=127.0.0.1:10808） | 低（已规避） | 字体本地化后 build 无网络依赖，该 env 不再构成构建风险；但任何新增"build 期外部 fetch"都会重蹈覆辙。**建议**：构建期网络依赖保持为零（已在 §3-1 根治） |

## §8 结论

- **P10-1 / P10-2 / p10-verify / p10-report 四环节全部收官**：新首页 Command Bar 上线（flag 分流→退役后恒渲染）、legacy 4-Agent 工作台 49 文件整体退役（计划先行 + 终验 grep + 用户批准 + 全绿回归）、五门禁终态全绿、两处真实根因修复并归档。
- **代码库状态**：legacy 死代码清零；`/growth` 单一入口恒渲染新首页；产物下载全链权限化；构建零网络依赖。
- **安全与治理**：租户隔离（getAsset 双隔离）/ RBAC（VIEWER 起）/ 审计（AuditEvent 链延续）/ 产物匿名不可达（401/404/403 矩阵）——安全面较退役前**净增强**。
- **待决**：10-3 蓝绿部署与 10-4 放量为服务器侧动作，Runbook 已备（`p10-34-bluegreen-runbook.md` §7 记录栏待填），需管理员显式批准后进入。

## §9 复盘三分离

- **事实**：退役 49 文件零误删（终验 grep + B 类消费方证据逐条比对）；E2E 11/11、单测 5636/5636、五门禁全绿；两处根因修复（geist / 产物端点）均有 diff、单测与 E2E 回归锚定；全量单测首跑 1 例 waitFor 超时经停负载重跑定性为负载 flake。
- **推断**：E2E 门 4 首跑失败的价值远超其成本——它暴露的不是测试问题而是产品缺陷（prod 产物不可达 + 匿名可达），且与 M4 已知病根同型；"三处同病根"说明该缺陷模式已在架构层沉淀为纪律的必要性（§7-1）。
- **待验证假设**：①服务器侧 10-3 蓝绿全流程（串行构建内存余量 / 三切流点 / preview 双头）按 Runbook 执行一次通过率；②`/uploads/` 磁盘堆积在服务器生产环境的增长速率与清扫策略；③REPLICA_PREFILL 接入 Command Bar 的产品优先级。
