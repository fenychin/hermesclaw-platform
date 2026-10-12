# 内容工厂 Demo Runbook —— 外贸行业包（foreign-trade-growth）

> M6 交付物（Prompt 8 正文第 4 条）。面向演示者 / 验收人：从零环境开始，15 分钟 UI 走查 + 15 分钟 API 全链路，覆盖 BrandKit → Campaign → Brief → Script → Checkpoint → Job → Publish → Metric 八环。
>
> 配套文档：[M6 外贸终验报告](../verification/M6-e2e-release-review.md) · [02-prompt-pack.md](./02-prompt-pack.md) §11 Prompt 8

---

## 0. 前置条件（从零准备）

### 0.1 环境要求

| 项 | 要求 |
|---|---|
| 数据库 | PostgreSQL `localhost:5432/hermesclaw`（连接串见 `apps/web/.env` 的 `DATABASE_URL`） |
| Node | ≥ 22，pnpm workspace 已 `pnpm install` |
| Prisma 迁移 | `pnpm -F @hermesclaw/web exec prisma migrate deploy --schema=../../prisma/schema.prisma`（含 `20260917200000_brandkit_multilanguage_rules`） |

### 0.2 写入种子（幂等，可重复执行）

```powershell
pnpm -F @hermesclaw/web exec prisma db seed --schema=../../prisma/schema.prisma
```

**预期输出**（末尾段落）：

```
→ 写入内容工厂 M6 外贸演示链种子（BrandKit/Product/Campaign/Brief/Script/Job/Publish/Metric）...
   ✓ M6 外贸演示链写入完成（1 BrandKit + 2 Product + 1 Campaign + 3 Brief + 完成链 5 件套）
   - 内容工厂 M6 外贸演示链：cf-ft-demo-*（1 BrandKit + 2 Product + 1 Campaign en-US + 3 Brief + 完成链 5 件套）
```

若该行变为 `⚠ M6 外贸演示链写入失败`，见 §5.1 失败恢复。

### 0.3 启动 dev server

```powershell
pnpm dev
```

Next.js 默认 `http://localhost:3000`。以下所有 URL 以此为 BASE。

### 0.4 登录

- 浏览器：访问 `/login`，账号 `admin@hermesclaw.ai` / `admin123456`（密码来自 `apps/web/.env` 的 `ADMIN_PASSWORD`；如被改动或账户锁定，用 `apps/web/scripts/fix-admin.ts` 重置）。
- API（curl 演示用）：见 §3.1，走 NextAuth csrf → credentials 回调拿 session cookie。

> growth 全部页面有全局管理员守卫：非 admin 角色会看到"正在优化中"锁定屏。演示请务必用 admin 账号。

---

## 1. 演示资产清单（cf-ft-demo-* ID 速查）

种子源文件：[prisma/seed-content-factory-demo.ts](../../prisma/seed-content-factory-demo.ts)。全部落在 workspace `ws-admin`，固定 ID + 固定时间戳，upsert 幂等（`update: {}` 保留 UI 侧编辑）。

| 环节 | ID | 关键内容 |
|---|---|---|
| BrandKit | `brandkit-cf-ft-demo-1` | Acme Flow Control；`multiLanguageRules` = en-US ×2 + zh-CN ×1；`defaultLocale=en-US`；complianceNotes 写五禁基线 |
| Product 1 | `product-cf-ft-demo-1` | PN16 气动蝶阀 AV-330（0.2s 切断 / 50 万次台架实测） |
| Product 2 | `product-cf-ft-demo-2` | 电动执行器 EB-500（IP67 / Modbus） |
| Campaign | `campaign-cf-ft-demo-1` | locale=`en-US`，goal=`lead_generation`，status=`IN_PRODUCTION`，channels=website+linkedin，挂 foreign-trade 行业包 |
| Brief 1 | `brief-cf-ft-demo-1` | hero 钩子（模板 ft-product-hero-01），approved —— **已配静态完成链** |
| Brief 2 | `brief-cf-ft-demo-2` | 场景镜头（ft-product-scene-02），approved —— **留给 API 现场演示** |
| Brief 3 | `brief-cf-ft-demo-3` | 询盘钩子（ft-inquiry-hook-05），approved —— **留给 API 现场演示** |
| Script | `script-cf-ft-demo-1` | approved，en-US，3 镜 4/22/4 = 30s |
| Checkpoint | `acp-script-script-cf-ft-demo-1` | approved，triggerReason=`brief.decision.review`，policySnapshotVersion=`growth-content-factory-v1` |
| GenerationJob | `job-cf-ft-demo-1` | SUCCEEDED，video，deterministic-mock 零成本 |
| PublishTask | `publish-cf-ft-demo-1` | PUBLISHED，channel=`mock`，externalReference 含 postedUrl 回执 |
| Metric | `metric-cf-ft-demo-1` | 2026-09-16，impressions=12400 / clicks=322，attribution `chainComplete=true` |

外贸模板 6 条（code 前缀 `ft-`）：`ft-product-hero-01` / `ft-product-scene-02` / `ft-product-detail-03` / `ft-product-video-04` / `ft-inquiry-hook-05` / `ft-inquiry-cta-06`。YAML 事实源在 `industry-packs/foreign-trade/templates/*.yaml`，由 seed 幂等同步进 `CreativeTemplate` 表。

---

## 2. 演示路径 A：UI 走查（静态完成链，约 15 分钟）

按内容工厂信息流顺序走 `/growth` 下的页面，每步给出"看什么"：

| # | 页面 | 演示点 |
|---|---|---|
| A1 | `/growth/brand` | 打开演示 BrandKit：目标市场 US/DE/MX、语气 professional、合规备注为五禁基线，禁用词与敏感声明 badges 可见（multiLanguageRules 不在 UI 渲染，验证走 3.2 的 `language_rule:` 行） |
| A2 | `/growth/products` | AV-330 与 EB-500 两个产品卡：卖点含实测口径（台架 50 万次）——注意措辞均为"实测/台架"，非检测认证数据（五禁红线） |
| A3 | `/growth/campaigns` | 演示 Campaign：locale=en-US、目标 lead_generation、状态 IN_PRODUCTION；下方 3 条 Brief 全 approved |
| A4 | `/growth/scripts` | `script-cf-ft-demo-1`：approved、en-US；点开 storyboard 三镜时长 4/22/4，镜头 prompt 含 `brand:` / `language_rule:` 行 |
| A5 | `/growth/generation-jobs` | `job-cf-ft-demo-1`：SUCCEEDED、provider=deterministic-mock、成本 0 |
| A6 | `/growth/publishing` | `publish-cf-ft-demo-1`：PUBLISHED、mock 渠道回执、postedUrl 可点 |
| A7 | `/growth/insights` | 2026-09-16 指标：impressions 12400 / clicks 322 / CTR ≈ 2.60%；归因链 brief→template 环完整（chainComplete） |
| A8 | `/growth/templates` | 过滤 foreign-trade 包：6 条 ft-* 模板全部 published，打开任一条查看 policy.compliance 的五禁 prohibitedFabrications |

---

## 3. 演示路径 B：现场 API 全链路（Brief 2/3，约 15 分钟）

> 目的：证明 M6 的两个关键贯通——**multiLanguageRules 按 campaign.locale 注入 generationPrompt**（注入②）与 **生成 → 审批 → 发布 → 指标全链路可现场走通**。
> Windows PowerShell 下用 `curl.exe`（系统自带），cookie 存 `cookies.txt`。

### 3.1 API 登录（NextAuth credentials）

```powershell
cd $env:TEMP
$BASE = 'http://localhost:3000'

# 1) 取 csrf token（cookie jar 记录 csrf-token cookie）
curl.exe -s -c cookies.txt "$BASE/api/auth/csrf"
# → {"csrfToken":"..."}

# 2) credentials 登录（form 表单；成功返回 302）
curl.exe -s -b cookies.txt -c cookies.txt -X POST "$BASE/api/auth/callback/credentials" `
  -d 'csrfToken=<上一步的csrfToken>' -d 'email=admin@hermesclaw.ai' -d 'password=admin123456'
# → HTTP 302（curl -s 不显示状态码，无输出即正常）；session cookie 已写入 cookies.txt
```

**预期**：步骤 2 无报错输出。可用 `curl.exe -s -b cookies.txt "$BASE/api/growth/scripts?campaignId=campaign-cf-ft-demo-1"` 验证已登录（返回 `{"success":true,...}` 而非 401）。

### 3.2 现场生成脚本（Brief 2：场景镜头）

```powershell
curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/scripts" `
  -H 'Content-Type: application/json' `
  -d '{"briefId":"brief-cf-ft-demo-2"}'
```

**预期**（`data.result`）：

- `status = "generated"`；`script.status = "draft"`；`script.language = "en-US"`（继承 campaign.locale）
- `script.storyboard` 有 3 镜；**每镜 `generationPrompt` 同时包含**：
  - `brand: Acme Flow Control`（BrandKit 注入）
  - `slot product_benefit: ...`（模板槽位）
  - **`language_rule: ...`（en-US 两条规则——M6 注入② 的直接证据）**

> 记下响应中 `script.id`（形如 `script-<uuid>`），后续步骤用 `<SCRIPT_ID>` 指代。

**反向验证（可选，30 秒）**：在 `/growth/brand` 把演示 BrandKit 的 en-US 规则临时删空保存，重跑 3.2 —— `language_rule` 行消失；恢复后重跑恢复。这是"locale 贯通"最直观的现场证据。

### 3.3 审批链（创建审批点 → 通过）

```powershell
# 创建脚本裁决审批点（无 body）
curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/scripts/<SCRIPT_ID>/approval"
# → 201 {"success":true,"data":{"checkpoint":{...}}}

# 通过（decision 必填 approved/rejected）
curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/scripts/<SCRIPT_ID>/decision" `
  -H 'Content-Type: application/json' `
  -d '{"decision":"approved","reason":"M6 演示：五禁自查通过"}'
```

**预期**：checkpoint.status → `approved`；script.status → `approved`。

### 3.4 发布链（创建任务 → mock 渠道发布）

```powershell
curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/publishing" `
  -H 'Content-Type: application/json' `
  -d '{"title":"Acme Flow Control | aeration branch valve daily duty","scriptId":"<SCRIPT_ID>","campaignId":"campaign-cf-ft-demo-1","brandKitId":"brandkit-cf-ft-demo-1","caption":"Daily-duty valves fail quietly. Ours logged 500k cycles.","hashtags":["#flowcontrol","#valve"],"locale":"en-US","channel":"mock"}'
# 记下 data.task.id → <TASK_ID>

curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/publishing/<TASK_ID>/mock-publish" `
  -H 'Content-Type: application/json' -d '{"outcome":"success"}'
```

**预期**：task.status → `PUBLISHED`；`externalReference` 追加 MockPublisher 回执（provider/receiptId/postedUrl/finishedAt）。

### 3.5 指标导入（CSV → 归因链）

```powershell
curl.exe -s -b cookies.txt -X POST "$BASE/api/growth/factory/analytics/metrics/import" `
  -H 'Content-Type: application/json' `
  -d '{"csvText":"publishTaskId,metricDate,impressions,clicks,ctr\n<TASK_ID>,2026-09-17,5400,162,0.03","source":"demo-runbook"}'
```

**预期**：导入成功计数 1；随后 `GET /api/growth/factory/analytics/metrics?publishTaskId=<TASK_ID>` 可见该行，且 `attribution.chainComplete=true`（script→brief→template 链在本 Task 上完整——Brief 2 已回填 templateId）。

> CSV 必需列：`publishTaskId` / `metricDate` / `impressions`；`source` 不能用保留字 `mock`。

### 3.6 演示收尾

- 路径 B 产生的数据（draft→approved script、新 PublishTask、demo-runbook 指标）**不影响**静态链（cf-ft-demo-* 固定 ID 不动）。
- 想完全复位：重跑 §0.2 seed —— 演示资产 upsert 回快照；路径 B 产生的新 script/task/metric 属正常业务数据，不参与幂等清理（可在 UI 归档）。

---

## 4. 验收问题清单（10 问，演示结束自检）

1. seed 末尾是否输出 `✓ M6 外贸演示链写入完成`，且重复执行不报错、不重复建行？
2. `/growth/brand` 演示 BrandKit 详情是否展示目标市场/语气/合规备注/禁用词与敏感声明？（多语言规则经 3.2 `language_rule:` 行验证）
3. `/growth/templates` 是否能过滤出 6 条 foreign-trade 模板，且任一模板 policy 可见五禁 prohibitedFabrications？
4. 3.2 生成的脚本每镜 generationPrompt 是否含 `language_rule:` 行（注入②）？
5. 3.3 审批通过后 script 状态是否从 draft → approved，Checkpoint 是否留痕 `brief.decision.review`？
6. 3.4 mock 发布后 PublishTask 是否 PUBLISHED 且 externalReference 含 postedUrl？
7. 3.5 指标导入后 `chainComplete` 是否为 true？
8. 静态链五件套（Script/Checkpoint/Job/Publish/Metric）在对应页面是否全部可见且状态正确？
9. 非 admin 账号访问 `/growth/*` 是否被锁定屏拦截（权限边界）？
10. 五禁自查：全部演示文案（hook/cta/caption）是否无认证资质、客户背书、产能数据、物流时效承诺、产品功效检测类虚构表述？

---

## 5. 失败恢复手册

### 5.1 seed 报 `⚠ M6 外贸演示链写入失败（不阻断 seed）`

| 现象 | 原因 | 处置 |
|---|---|---|
| `CreativeTemplate code='ft-...' 不存在` | 模板种子未跑（外层 seed 顺序保证正常不会发生；单独手跑演示脚本会触发） | 先跑完整 `prisma db seed`，不要单独执行演示种子 |
| `Invalid prisma.*.upsert()` + `Argument xxx is missing` | 种子文件与 schema 版本漂移 | `git status` 确认种子文件未被本地改动；重跑迁移后再试 |
| 连接失败 ECONNREFUSED | DB 未启动 | 启动本地 PostgreSQL 后重试 |

### 5.2 登录失败

| 现象 | 原因 | 处置 |
|---|---|---|
| `邮箱或密码错误` | 密码被改（`ADMIN_PASSWORD` 与库内 hash 不一致） | 跑 `pnpm -F @hermesclaw/web exec tsx scripts/fix-admin.ts` 重置为 `admin123456` |
| `账户已被临时锁定` | 15 分钟内 5 次失败 | 等 15 分钟，或 fix-admin.ts（会清 LoginAttempt 锁定记录） |
| `人机验证失败` | `DISABLE_TURNSTILE` 未开 | 确认 `apps/web/.env.local` 有 `DISABLE_TURNSTILE=true`（仅开发环境生效） |

### 5.3 API 401 / 403 / 404

| 现象 | 原因 | 处置 |
|---|---|---|
| 401 | cookie 未带 / session 过期 | 重跑 §3.1；确认 `-b cookies.txt` 在每个请求上 |
| 403 | 非 admin 账号（growth 守卫）或 mustChangePassword 未解除 | 换 admin 账号；按提示完成改密 |
| 404 `briefId` / `campaignId` | 种子未跑或库被清 | 重跑 §0.2 |
| 400 `SCRIPT_GENERATE_INPUT_INVALID` | body 缺 briefId | 对照 §3.2 请求体 |

### 5.4 数据被演示改坏

- 演示资产（cf-ft-demo-*）：重跑 §0.2 seed 即恢复快照（upsert `update: {}` 不覆盖 UI 编辑项——如需强制回快照，手动删行后重跑 seed）。
- 路径 B 产生的业务数据：UI 归档即可，无需清理脚本。

---

## 6. 边界与不可演示项（诚实清单）

| 项 | 现状 | 说明 |
|---|---|---|
| 真实视频/图像供应商 | 未配 key 时走 deterministic-mock | Provider 体系已接入真实通道（P9-1/P9-2），配 key 后同链路切换；演示环境默认 mock 保证零成本可重复 |
| 真实平台发布 | 仅 mock 渠道 | PUBLISH_TASK_CHANNELS 现为 `export` / `mock`；真实渠道发布需渠道 API 授权，不在 M6 范围 |
| 指标回流 | CSV 导入 + mock 同步 | 无平台 API 实时拉取；归因链逻辑已全量实现 |
| 多语言演示深度 | en-US 主链 + zh-CN 规则展示 | locale 贯通机制 locale 无关；切 zh-CN campaign 可复演同机制 |
| Compliance 五禁 | 静态声明 + 生成链拦截 | 无外部审核 API；prohibitedFabrications 在模板 policy 层声明，checkProhibitedClaims 在生成链执行 |
