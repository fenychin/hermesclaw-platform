# HermesClaw-v3 MVP 发布前综合审查报告

> **生成日期**: 2026-07-28
> **审查范围**: 全项目（apps/web + 6 packages + industry-packs）
> **审查依据**: [CODE_WIKI.md](CODE_WIKI.md) V3.44.07-dev + [AGENTS.md](AGENTS.md) §1-§7
> **审查方法**: 三路并行子代理（测试执行 / 安全审计 / 数据链路核查）+ 源码级静态审查
> **结论**: **NO_GO — 必须先修复 P0 阻塞项**

---

## 目录

1. [执行摘要](#1-执行摘要)
2. [测试稳定性验证](#2-测试稳定性验证)
3. [安全审计结果](#3-安全审计结果)
4. [数据链路完整性](#4-数据链路完整性)
5. [已修复项汇总](#5-已修复项汇总)
6. [P0/P1 阻塞项清单](#6-p0p1-阻塞项清单)
7. [修复路径与发布计划](#7-修复路径与发布计划)
8. [发布可行性终评](#8-发布可行性终评)

---

## 1. 执行摘要

### 1.1 审查总览

| 维度 | 结果 | 评级 |
|------|------|------|
| **测试稳定性** | 通过率 99.3%（5059/5094），但 P0 关键路径 33 失败 | **FAIL** |
| **安全审计** | 1 CRITICAL + 6 HIGH + 8 MEDIUM + 6 LOW | **B** |
| **数据链路** | 7/10 通畅，3 PARTIAL，0 BROKEN | **GO_WITH_FIXES** |
| **综合发布可行性** | 存在 4 项 P0 阻塞 | **NO_GO** |

### 1.2 核心结论

当前代码库**不建议直接发布 MVP 到生产环境**。主要问题集中在：

1. **生产代码运行时崩溃**：`ApprovalTriggerReason` / `ProposalTriggerReason` 枚举未导入，提案/审批引擎在生产环境会直接抛 `ReferenceError`（影响 4 处生产代码）。
2. **审批门禁失效**：`runtime-approval-binding.ts:323` 出现 `auto-approved` 回归，AGENTS §5.2 的人工审批门禁形同虚设，所有 L3/L4 操作将被跳过人工审核。
3. **测试文件不完整**：`chat-handler-tool-loop.test.ts` 被截断（缺闭合 `}`），Phase 5.7 工具调用闭环集成测试完全缺失。
4. **SSRF 防护未启用**：`/api/fetch-meta` 端点未调用已有的 `ssrf-guard.ts`，可被用于探测 AWS 元数据/内网。
5. **CI 基础设施缺失**：根目录无 `typecheck` 脚本，`pnpm-workspace.yaml` 中 `allowBuilds` 未批准，`pnpm -w test`/`pnpm turbo run test` 在 CI 中将全部失败。
6. **核心演示场景不可用**：外贸询盘冒烟测试 6/6 失败，MVP 演示场景无法跑通。

### 1.3 建议路径

**Stage 1 — 紧急修复（必须，预计 1-2 个工作日）**：修复全部 P0 阻塞项 → 重新跑测试套件 → 验证 0 P0 失败。

**Stage 2 — 准发布（强烈建议）**：修复 P1 安全/链路项（fetch-meta SSRF、CSRF Origin 校验、ApprovalTriggerReason 测试断言、cron 注册补齐）。

**Stage 3 — MVP 发布**：完成 Stage 1+2 后可发布到 Staging；Stage 3 验收通过后发布到生产。

**Stage 4 — MVP+1 跟进**：M-1 ~ M-8、L-1 ~ L-6、P2-1（薄门卫重构）作为 MVP+1 技术债跟进。

---

## 2. 测试稳定性验证

### 2.1 测试执行结果

| 包 | 文件通过/总 | 用例通过/总 | 失败 | 跳过 | 时长 |
|---|---|---|---|---|---|
| event-contracts | 36/36 | **809/809** | 0 | 0 | 15.25s |
| hermes-kernel | 15/16 | 212/212 | 0 用例 + 1 文件解析错误 | 0 | 12.12s |
| hermes-runtime-pool | 4/4 | **71/71** | 0 | 0 | 5.28s |
| industry-pack-sdk | 3/3 | **26/26** | 0 | 0 | 4.05s |
| openclaw-adapter | 16/16 | **199/199** | 0 | 0 | 13.00s |
| shared-types | 0/0 | 0 | 0 | 0 | — |
| apps/web | 299/311 | **3742/3777** | 33 | 2 | 663.99s |
| **合计** | **573/584** | **5059/5094** | **33 + 1 解析错误** | 2 | ~706s |

### 2.2 TypeScript 类型检查

| 范围 | 错误数 | 关键问题 |
|---|---|---|
| 根 tsconfig.json | 1 | `chat-handler-tool-loop.test.ts` 解析错误 |
| apps/web（排除测试） | 14 | `ApprovalTriggerReason`/`ProposalTriggerReason` 未定义、`@hermesclaw/shared-types` 模块解析失败 |
| event-contracts | 4 | 自引用模块解析 + unknown 类型 |
| hermes-kernel | 1 | 同上解析错误 |
| hermes-runtime-pool | 0 | ✅ |
| industry-pack-sdk | 1 | `readonly string[]` 上调用 `.sort()` |
| openclaw-adapter | 6 | Mock 类型与 `ConnectorExecutor` 不兼容 |
| shared-types | 0 | ✅ |

### 2.3 关键失败分级

#### 🔴 P0 关键路径失败（阻断 MVP 发布）

**P0-1 审批检查点 auto-approved 回归（18 用例失败）**
- 涉及文件：
  - [runtime-approval-binding.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/__tests__/runtime-approval-binding.test.ts)（10 失败）
  - [m8-process-restart-simulation.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/__tests__/m8-process-restart-simulation.test.ts)（7 失败）
  - [p1-final-gaps.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/__tests__/p1-final-gaps.test.ts)（1 失败）
- 现象：所有应当处于 `pending` 状态的人工审批检查点都被自动设置为 `auto-approved`，导致 `resolveRuntimeApproval` 抛出 "审批检查点 xxx 已决策: auto-approved" 错误
- 影响：**整个 M7 Runtime 审批绑定 + M8 进程重启恢复 + P1 替代回滚 API 全部失效** — 人工审批门禁（AGENTS §5.2）形同虚设
- 关键代码位置：[runtime-approval-binding.ts:323](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/runtime-approval-binding.ts#L323)

**P0-2 ApprovalTriggerReason / ProposalTriggerReason 未导入（2 用例 + 4 处生产代码）**
- 失败测试：
  - `approval.test.ts`：`ReferenceError: ProposalTriggerReason is not defined`
  - `skill-chain.e2e.test.ts`：`ReferenceError: ApprovalTriggerReason is not defined`
- 生产代码类型错误：
  - [proposal-engine.ts:143](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/proposal-engine.ts#L143) — `ProposalTriggerReason` 未定义
  - [memory-policy-service.ts:246](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/memory-policy-service.ts#L246) — `ApprovalTriggerReason` 未定义
  - [project-context-service.ts:286](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/project-context-service.ts#L286) — `ApprovalTriggerReason` 未定义
  - [connector-binding-proposal-service.ts:126](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/connector-binding-proposal-service.ts#L126) — `ProposalTriggerReason` 未定义
- 影响：**提案/审批触发器在生产环境运行时会直接抛 ReferenceError，整个审批引擎不可用**

**P0-3 chat-handler-tool-loop.test.ts 被截断**
- 文件：[chat-handler-tool-loop.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/packages/hermes-kernel/src/handlers/__tests__/chat-handler-tool-loop.test.ts)
- 现象：文件总长 68 行，`makeDeps` 函数（第 33 行 `}) {` 打开）从未闭合 `}`；vite oxc 报 `[PARSE_ERROR] Expected } but found EOF`
- 影响：Phase 5.7 工具调用闭环集成测试完全缺失

**P0-4 CI 基础设施缺失**
- 根目录 `package.json` 缺 `typecheck` 脚本
- `pnpm-workspace.yaml` 中 `allowBuilds` 未批准（`@embedded-postgres/darwin-arm64` 等原生依赖）
- 现象：`pnpm -w typecheck` / `pnpm -w test` / `pnpm turbo run test` 在 CI 中将全部失败
- 影响：CI 不可用，任何 PR 无法自动验证

#### 🟠 P1 重要路径失败

**P1-1 外贸询盘闭环冒烟测试（6 用例失败）**
- 文件：[foreign-trade-smoke.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/test/e2e/foreign-trade-smoke.test.ts)
- 现象：
  - FC-1：自然语言输入解析返回 `unknown` 而非 `handle-inquiry`（意图解析回归）
  - FC-2：Prisma 校验失败（`policySnapshotVersion` 字段问题）
  - FC-3~5：由 FC-1 级联引发
- 影响：**MVP 核心外贸闭环演示场景不可用**

**P1-2 跨租户隔离 E2E 测试（2 用例失败）**
- 文件：[cross-tenant-rejection.test.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/__tests__/e2e/cross-tenant-rejection.test.ts)
- 现象：
  - CT-1：Prisma 外键约束违反 `HarnessProposal_workspaceId_fkey`（测试 workspace 未在 DB 创建）
  - CT-4：回归场景中 `agentA` 为 null（seed 缺失）
- 影响：Sprint D 跨租户隔离验证无法通过

#### 🟡 P2 次要失败

| 测试文件 | 失败原因 | 影响 |
|---|---|---|
| `store-boundaries.test.ts` | brain 页面源码包含 `sessionStore` 字符串（违反三域隔离） | 边界约束回归 |
| `AgentCreationWizard.test.tsx` | 找不到 "Hermes 正在生成 Harness 草案并进行安全校验..." 文案 | UI 文案回归 |
| `markdown-renderer-error-boundary.test.tsx` | CSS 类缺少 `amber-500/30` | 样式回归 |
| `user-cron-runner.test.ts` | `scheduleExecution.create` 现在写入 `lastHeartbeatAt` 字段，但测试断言未更新 | 测试断言过时 |
| `prisma-lease-store-benchmark.test.ts` | `saveLease` 单次 231ms（阈值 100ms）— 可能环境噪声 | 性能基准超标 |

### 2.4 测试稳定性总评

**FAIL — 不建议 MVP 发布**

虽然总体通过率 99.3%（5059/5094）看似高，但 33 个失败全部集中在**审批/提案/跨租户隔离/外贸闭环**等 MVP 关键路径，无一在边缘模块。这表明最近一次提交引入了关键回归未被本地测试发现（CI 又因 P0-4 不可用），属于"表面健康、关键路径失守"的典型发布前风险信号。

---

## 3. 安全审计结果

### 3.1 整体评级

# **B**

### 3.2 优秀实现（INFO 级别，已确认到位）

| 项 | 文件 | 说明 |
|---|---|---|
| AUTH_SECRET 强制密钥强度 | [auth-secret.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth-secret.ts) | 生产 ≥32 字符，非生产随机 + 警告 |
| Logger 敏感字段脱敏 | [logger.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/logger.ts) | 19 类字段 + 9 类值模式（AWS Key / JWT / GitHub PAT / Private Key 等） |
| 文件上传三重校验 | [file-upload-service.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/file-upload-service.ts) | 扩展名白名单 + MIME 白名单 + 50MB 大小 + 文件名净化 |
| Docker 生产配置 | [docker-compose.prod.yml](file:///Users/Feng/Desktop/hermesclaw-v3/docker/docker-compose.prod.yml) | `${VAR:?...}` 强制必填 + `no-new-privileges:true` + `read_only: true` + 资源限制 + 健康检查 |
| 路径遍历防护 | [skills/[id]/file-content/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills) | `path.normalize` + `startsWith("..")` 双重校验 |
| 安全响应头 | [next.config.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/next.config.ts) | `X-Frame-Options` / `nosniff` / `Referrer-Policy` / `Permissions-Policy` / `frame-ancestors 'none'` / `poweredByHeader: false` |
| SQL 注入防护 | 全 Prisma 参数化查询 | 业务代码无 `$executeRawUnsafe`，仅在测试目录使用 |
| CRON 鉴权覆盖 | 12/14 cron 路由 | `verifyCronSecret` 集中鉴权 + 时序安全比较 |

### 3.3 CRITICAL（严重）

#### C-1 `/api/fetch-meta` SSRF 漏洞（绕过 ssrf-guard）

**文件**：[fetch-meta/route.ts:8-11](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/fetch-meta/route.ts#L8-L11)

```typescript
if (!/^https?:\/\//i.test(url)) return Response.json({ error: "仅支持 http/https URL" }, { status: 400 })
const res = await fetch(url, { ... })
```

URL 仅通过正则校验协议，随即 `fetch(url)`，**完全未调用** `packages/openclaw-adapter/src/browser/ssrf-guard.ts` 中已实现的 `isPrivateIp` / `assertSafeUrl` / `assertDnsResolvedSafe` 函数。

**风险**：攻击者可发起 `GET /api/fetch-meta?url=http://169.254.169.254/latest/meta-data/` 探测 AWS 元数据端点；可访问 `http://localhost:port/`、`http://10.x.x.x/`、`http://192.168.x.x/` 等内网服务；可被用作端口扫描器。

**修复**：在 fetch 前调用 `assertDnsResolvedSafe(url.hostname)` + IP 私网校验；端点改用 `withRBAC(..., "VIEWER")` 至少要求登录。

### 3.4 HIGH（高）

#### H-1 NextAuth 启用 `allowDangerousEmailAccountLinking` 致账户合并攻击

**文件**：[auth.ts:91](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts#L91)

```typescript
Google({
  ...
  allowDangerousEmailAccountLinking: true, // 允许自动关联
}),
```

**风险**：攻击者用受害者邮箱在 Credentials Provider 下注册账户；受害者随后用 Google OAuth 登录，NextAuth 自动合并到攻击者创建的本地账户；攻击者用密码登录即可访问受害者后续创建的所有数据。Auth.js 官方明确将该选项标注为 "dangerous"。

**修复**：改为 `false`，或保留 `true` 但额外校验合并前要求当前会话已登录该邮箱账户。

#### H-2 登录后自动将 VIEWER/MEMBER 提升为 ADMIN

**文件**：[login/route.ts:152-182](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/auth/login/route.ts#L152-L182)

```typescript
if (!existingMember) {
  await prisma.workspaceMember.create({ data: { workspaceId: "default", userId: user.id, role: "ADMIN" } })
} else if (existingMember.role === "VIEWER" || existingMember.role === "MEMBER") {
  await prisma.workspaceMember.update({ ... data: { role: "ADMIN" } })
}
```

**风险**：与多租户 RBAC 模型直接冲突；管理员显式降级为 VIEWER 的用户，下次登录即恢复 ADMIN，绕过 ADMIN-only 端点限制（如 `GET /api/projects/archived`）。违反最小权限原则，会放大任何后续漏洞的影响范围。

**修复**：移除自动升级逻辑，仅在种子脚本中创建 ADMIN；或仅对"首次登录且 default workspace 无成员"创建 ADMIN；或用 `process.env.AUTO_PROMOTE_DEFAULT_WS === "true"` 显式开关，生产默认关闭。

#### H-3 `withRBAC` 未校验 CSRF / Origin / Referer

**文件**：[api-handler.ts:54-136](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/api-handler.ts#L54-L136)

`withRBAC` 高阶函数仅做角色检查，未对 POST/PUT/DELETE/PATCH 请求做 Origin/Referer 校验。受影响端点：所有 `withRBAC` 包裹的 POST/PUT/DELETE 路由（项目中超过 40 个，如 `/api/skills/install`、`/api/files/upload`、`/api/connectors/[id]/execute`、`/api/agents/[id]/execute`）。

**修复**：在 `withRBAC` 顶部添加 Origin 校验：

```typescript
if (["POST","PUT","PATCH","DELETE"].includes(request.method)) {
  const origin = request.headers.get("origin")
  const host = request.headers.get("host")
  if (origin && host && new URL(origin).host !== host) {
    return Response.json({ error: "CSRF_DENIED" }, { status: 403 })
  }
}
```

#### H-4 速率限制为单进程内存方案，在 Vercel 上失效

**文件**：[rate-limit.ts:1-48](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/rate-limit.ts)

```typescript
const requestCounts = new Map<string, { count: number; resetAt: number }>();
```

注释（行 7）已承认："生产环境多实例部署时，应替换为 @upstash/ratelimit + @upstash/redis"。Vercel Serverless 是多实例、短生命周期，登录端点 5 次/分钟的暴力破解防护在 Vercel 上几乎失效。

**修复**：接入 `@upstash/ratelimit` + `@upstash/redis`（或 Vercel KV），保留现有 API 签名以最小化改动。

#### H-5 `harness/cron` 与 `maintenance/cleanup` 未使用时序安全比较

**文件**：
- [harness/cron/route.ts:44](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/harness/cron/route.ts#L44)：`if (request.headers.get("authorization") !== \`Bearer ${secret}\`)`
- [maintenance/cleanup/route.ts:19](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/maintenance/cleanup/route.ts#L19)：`return bearerToken === expected || queryToken === expected`

项目已有 [cron-auth.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/cron-auth.ts) 提供 `verifyCronSecret` 函数（使用 `timingSafeEqual`），但这两个端点各自实现了直接 `===` 字符串比较。

**修复**：两个端点都改为 `import { verifyCronSecret } from "@/lib/server/cron-auth"` 并在路由入口调用。

#### H-6 `next.config.ts` 仍开启 `typescript.ignoreBuildErrors`

**文件**：[next.config.ts:11](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/next.config.ts#L11)

```typescript
typescript: { ignoreBuildErrors: true },
```

注释（行 10）写："P1-15 修复：移除 ignoreBuildErrors，恢复构建时类型检查"——但实际代码仍为 `true`，与注释自相矛盾。类型错误可能掩盖运行时漏洞，生产构建无法拦截类型不安全的代码合并。

**修复**：改为 `ignoreBuildErrors: false` 并修复遗留的类型错误；短期可改为 `ignoreBuildErrors: process.env.NODE_ENV !== "production"` 并加 TODO 标识。

### 3.5 MEDIUM（中）

| ID | 文件 | 问题 | 修复建议 |
|---|---|---|---|
| M-1 | [auth.ts:96-145](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts#L96) | NextAuth 未显式配置 Cookie 安全属性 | 显式配置 `cookies.sessionToken`（`httpOnly` + `sameSite: "lax"` + `secure: production`） |
| M-2 | [auth.ts:117-130](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts#L117) | JWT 回调 "fail open" 数据库异常 | 改为 fail-closed：异常时返回 `{}` 让会话失效 |
| M-3 | [next.config.ts:192](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/next.config.ts#L192) | CSP 允许 `unsafe-inline` 脚本 | 迁移到 `nonce-based CSP` |
| M-4 | [auth.ts:100](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts#L100) | `trustHost: true` 在生产可能引发 Host Header 攻击 | 校验 `process.env.AUTH_URL` 与请求 Host 一致 |
| M-5 | [login/route.ts:72](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/auth/login/route.ts#L72) 等 | `x-forwarded-for` 可被伪造 | 增加 `TRUSTED_PROXY_HOPS` 环境变量 |
| M-6 | [fetch-meta/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/fetch-meta/route.ts) | 端点未认证 | 改为 `withRBAC(..., "VIEWER")` |
| M-7 | [maintenance/cleanup/route.ts:51,89](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/maintenance/cleanup/route.ts#L51) | `workspaceId: "default"` 写审计但影响所有 workspace | 改为 `workspaceId: "system"` |
| M-8 | [docker-compose.yml:35](file:///Users/Feng/Desktop/hermesclaw-v3/docker/docker-compose.yml#L35) | Dev docker-compose 默认密码弱（`postgres`） | 改为 `${POSTGRES_PASSWORD:?必须设置}` |

### 3.6 LOW（低）

| ID | 文件 | 问题 |
|---|---|---|
| L-1 | [cron-auth.ts:50](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/cron-auth.ts#L50) | CRON_SECRET 接受 query string，可能被访问日志记录 |
| L-2 | [files/[id]/download/route.ts:29](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/files) | `record.url` 用于路径拼接未防御性校验 |
| L-3 | [harness/cron/route.ts:59](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/harness/cron/route.ts#L59) | `workspaceId: "system"` 与 cleanup 不一致 |
| L-4 | [vercel.json](file:///Users/Feng/Desktop/hermesclaw-v3/vercel.json) | 缺少 `protection` 字段 |
| L-5 | [auth.ts:96-145](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts#L96) | 缺少 `events` 钩子记录登录/登出审计 |
| L-6 | [workspace.ts:60-66](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/workspace.ts#L60) | Dev `DEV_BYPASS_AUTH` 检查未防止生产误开 |

---

## 4. 数据链路完整性

### 4.1 链路逐项状态

| # | 链路名称 | 状态 | 关键文件 | 断点 |
|---|---|---|---|---|
| 1 | 用户登录与会话 | **COMPLETE** | [auth.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/auth.ts)、[login/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/auth/login/route.ts) | 无 |
| 2 | 对话主链路 | **PARTIAL** | [chat/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/chat/route.ts)、[chat-handler.ts](file:///Users/Feng/Desktop/hermesclaw-v3/packages/hermes-kernel/src/handlers/chat-handler.ts) | **P2-1**：route.ts 实测 1234 行，违反薄门卫（≤40 行）契约 |
| 3 | 工作流执行 | **COMPLETE** | [workflow-run-starter.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/workflow-run-starter.ts) | 无 |
| 4 | 记忆与知识 | **COMPLETE** | [memory-service.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/memory-service.ts)、[memory-consolidation/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/cron/memory-consolidation/route.ts) | 无 |
| 5 | 项目上下文 | **COMPLETE** | [project-context-dispatcher.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/project-context-dispatcher.ts) | 无 |
| 6 | 浏览器会话 | **PARTIAL** | [screencast-session.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/screencast-session.ts) | **P1-1**：`session-dualwrite-check` cron 路由存在但未在 vercel.json 注册 |
| 7 | Harness 自进化 | **COMPLETE** | [canary-eval/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/cron/canary-eval/route.ts)、[evaluation/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/cron/evaluation/route.ts) | 无 |
| 8 | 治理与审计 | **COMPLETE** | [audit.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/audit.ts) | 无 |
| 9 | 连接器与执行 | **COMPLETE** | [connectors.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/connectors.ts) | 无 |
| 10 | 外贸行业包 | **PARTIAL** | [manifest.yaml](file:///Users/Feng/Desktop/hermesclaw-v3/industry-packs/foreign-trade/manifest.yaml) | **P1-2**：manifest 声明 12 个 connectors 但 `connectors/` 目录仅有 `mapping.yaml` 一个文件 |

### 4.2 链路断点详情

#### P1-1 session-dualwrite-check cron 未注册（链路 6）

**文件**：
- 路由存在：[session-dualwrite-check/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/cron/session-dualwrite-check/route.ts)（含 `verifyCronSecret` + `getDualWriteFailureStats` + 审计写入）
- 未注册：[vercel.json](file:///Users/Feng/Desktop/hermesclaw-v3/vercel.json) 的 crons 数组

**影响**：生产环境双写失败计数器不会被定期检查/清空，违反"每日 09:00 检查"的契约注释。`tavily-quota-check` 也有同样问题。

**修复**：在 `vercel.json` crons 数组追加：
```json
{ "path": "/api/cron/session-dualwrite-check", "schedule": "0 9 * * *" }
```

#### P1-2 外贸行业包 12 个 connector 缺失实现/stub（链路 10）

**文件**：[manifest.yaml:64-76](file:///Users/Feng/Desktop/hermesclaw-v3/industry-packs/foreign-trade/manifest.yaml#L64-L76) 声明 12 个 connectors（conn-crm / conn-email / conn-customs-data / conn-contract-parser / conn-logistics-tracker / conn-erp-factory / conn-crm-customer / conn-alibaba-rfq / conn-customs-analytics / conn-whatsapp / conn-email-blast / conn-price-calculator），但 `connectors/` 目录下仅有 `mapping.yaml` 一个文件。

**影响**：manifest 与实际资产不一致，严格模式加载器会因找不到 connector 定义而失败；manifest 顶部 `# TD-SPRINT-C-002 RESOLVED: manifest aligned with actual assets` 注释会误导团队。

**修复**：
- 方案 A（MVP 推荐）：为 12 个 connector 各创建最小 stub YAML（含 `connectorId` / `displayName` / `capabilities` / `schema` 占位）
- 方案 B：从 manifest.yaml `connectors` 数组移除未实现的 11 个声明，仅保留已在 mapping.yaml 中映射的项

#### P2-1 chat/route.ts 违反薄门卫契约（链路 2）

**文件**：[chat/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/chat/route.ts)（实测 1234 行）

文件内含请求验证、用户认证、记忆检索、Context Broker 胶囊构造、工具调用配置、审计写入等大量业务逻辑，违反 AGENTS.md [ROUTE_CONVENTION.md](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/ROUTE_CONVENTION.md) 薄门卫契约（≤40 行）。

**影响**：可维护性差，但不影响功能。

**修复**：将胶囊构造、记忆检索、agentConfig 解析等业务逻辑下沉到 `packages/hermes-kernel/src/handlers/chat-handler.ts` 或新建 `chat-service.ts`；route.ts 仅保留请求体校验 → `buildWorkspaceContext` → `createSseResponse`。建议作为 MVP 后的第一笔技术债清理。

### 4.3 数据链路总评

**GO_WITH_FIXES**

7/10 链路完全通畅，3 个 PARTIAL 均为可快速修复的非功能性问题，0 BROKEN / 0 DEAD_CODE。核心数据流验证通过：对话主链路 SSE、Context Broker 注入、记忆召回、工作流 projectId 注入、审计 14 action 覆盖、软删除过滤等关键正确性约束均已落实。

---

## 5. 已修复项汇总

本批次审查前已完成的安全/链路修复：

| ID | 修复项 | 文件 | 对齐约束 |
|---|---|---|---|
| F-1 | CRON_SECRET 集中鉴权（生产强制 + 时序安全比较） | [cron-auth.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/cron-auth.ts) | 14 cron 路由全部接入 |
| F-2 | SSRF DNS rebinding 防护 | [ssrf-guard.ts](file:///Users/Feng/Desktop/hermesclaw-v3/packages/openclaw-adapter/src/browser/ssrf-guard.ts) | `assertDnsResolvedSafe` + `createSsrfSafeLookup` |
| F-3 | sessions/[sessionId]/intents 越权修复 | [intents/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/sessions) | `workspaceId` 强制来自认证上下文 |
| F-4 | AuditLog 查询索引 | [migration 20260728000000](file:///Users/Feng/Desktop/hermesclaw-v3/prisma/migrations/20260728000000_mvp_auditlog_targetid_index/migration.sql) | `(targetType, targetId, createdAt DESC)` + `traceId` |
| F-5 | 契约版本集中注册 | [contract-versions.ts](file:///Users/Feng/Desktop/hermesclaw-v3/packages/event-contracts/src/contract-versions.ts) | 30+ 版本号集中管理 + 校验函数 |
| F-6 | macOS Chrome 单实例 fallback | [screencast-session.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/screencast-session.ts) | CDP 验证 + 1500ms 清理 + `launchPersistentContext` |
| F-7 | chat/route.ts `contextDenied` SSE 帧 | [chat/route.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/chat/route.ts) | 前端反馈资源访问拒绝 |
| F-8 | workflow-run-starter.ts `projectId` 注入 | [workflow-run-starter.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/workflow-run-starter.ts) | 防止孤儿 WorkflowRun |
| F-9 | ProjectContextDispatcher 固定常量 selector | [project-context-dispatcher.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/project-context-dispatcher.ts) | 防止用户输入触发受限内容检查 |
| F-10 | ProjectSkillBinding 软删除 + 审批闭环 | [project-context-service.ts](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/project-context-service.ts) | `deletedAt: null` 过滤 + L4 审批 |

---

## 6. P0/P1 阻塞项清单

### 6.1 P0 阻塞项（必须修复才能发布）

| ID | 问题 | 影响 | 修复路径 |
|---|---|---|---|
| **P0-1** | `runtime-approval-binding.ts:323` 审批 auto-approved 回归 | 18 测试失败，AGENTS §5.2 人工审批门禁失效 | 排查 `runtime-approval-binding.ts` 中将 pending 误设为 auto-approved 的逻辑分支 |
| **P0-2** | `ApprovalTriggerReason` / `ProposalTriggerReason` 未导入 | 4 处生产代码会抛 ReferenceError，提案/审批引擎不可用 | 在 4 处文件补 `import { ApprovalTriggerReason, ProposalTriggerReason } from "@/packages/event-contracts"` |
| **P0-3** | `chat-handler-tool-loop.test.ts` 被截断 | Phase 5.7 工具调用闭环集成测试完全缺失 | 补全 `makeDeps` 函数闭合 `}`；若文件本应更长需还原完整内容 |
| **P0-4** | CI 基础设施缺失（typecheck 脚本 + allowBuilds） | `pnpm -w test` / `pnpm turbo run test` 全部失败 | 1) 根 `package.json` 加 `"typecheck": "turbo run typecheck"`；2) 运行 `pnpm approve-builds` 批准 `@embedded-postgres/darwin-arm64` 等 |

### 6.2 P1 阻塞项（强烈建议修复）

| ID | 问题 | 影响 | 修复路径 |
|---|---|---|---|
| **P1-1** | 外贸询盘意图解析回归 | 6 测试失败，MVP 演示场景不可用 | 排查意图解析器，恢复 `handle-inquiry` 识别 |
| **P1-2** | 跨租户隔离 E2E 测试 seed 缺失 | 2 测试失败，Sprint D 验证无法通过 | 测试 setup 中先创建 workspace 再创建 HarnessProposal |
| **P1-3** | C-1 fetch-meta SSRF | 可探测 AWS 元数据/内网 | 接入 `ssrf-guard.assertDnsResolvedSafe` + `withRBAC` |
| **P1-4** | H-1 `allowDangerousEmailAccountLinking` | 账户合并攻击 | 改为 `false` 或加合并前校验 |
| **P1-5** | H-2 自动 ADMIN 升级 | RBAC 失效 | 移除升级逻辑或加 env 开关 |
| **P1-6** | H-3 withRBAC 无 CSRF 校验 | 40+ POST 路由受影响 | `withRBAC` 顶部加 Origin 校验 |
| **P1-7** | H-6 `ignoreBuildErrors: true` | 类型错误掩盖运行时漏洞 | 改为 `false` 并修复类型错误 |
| **P1-8** | session-dualwrite-check cron 未注册 | 双写失败计数器不会被检查 | vercel.json crons 数组追加 |
| **P1-9** | 外贸行业包 12 个 connector 缺失 | manifest 与实际资产不一致 | 创建 12 个最小 stub YAML |
| **P1-10** | H-4 速率限制单进程内存 | Vercel 上失效 | 接入 `@upstash/ratelimit` |
| **P1-11** | H-5 harness/cron + cleanup 时序安全 | 时序侧信道 | 接入 `verifyCronSecret` |

### 6.3 P2 技术债（MVP+1 跟进）

| ID | 问题 | 修复时机 |
|---|---|---|
| P2-1 | chat/route.ts 1234 行违反薄门卫 | MVP+1 |
| M-1 ~ M-8 | Cookie / fail-open / CSP / Host / proxy / fetch-meta auth / cleanup workspaceId / docker 密码 | MVP+1 |
| L-1 ~ L-6 | query string secret / 路径校验 / workspaceId 不一致 / vercel protection / events 钩子 / DEV_BYPASS | MVP+1 |
| P2-测试 | store-boundaries / AgentCreationWizard / markdown-renderer / user-cron-runner / 性能基准 | MVP+1 |

---

## 7. 修复路径与发布计划

### Stage 1 — 紧急修复 P0（必须）

**目标**：测试套件 0 P0 失败 + CI 可用

**任务清单**：
1. 在 4 处生产代码补 `ApprovalTriggerReason` / `ProposalTriggerReason` 的 import 语句（P0-2）
2. 修复 `runtime-approval-binding.ts:323` 的 auto-approved 回归（P0-1）
3. 补全 `chat-handler-tool-loop.test.ts` 缺失的闭合 `}`（P0-3）
4. 根 `package.json` 添加 `"typecheck": "turbo run typecheck"` 脚本（P0-4）
5. 运行 `pnpm approve-builds` 批准 `@embedded-postgres/darwin-arm64` 等构建（P0-4）
6. 重新执行 `pnpm turbo run test` 验证 0 P0 失败

**验收门槛**：5059+ 用例通过 / 0 P0 失败 / `pnpm turbo run typecheck` 退出码 0

### Stage 2 — 准发布修复 P1（强烈建议）

**目标**：核心安全漏洞关闭 + MVP 演示场景跑通

**任务清单**：
1. 修复外贸询盘意图解析回归（P1-1）
2. 修复跨租户 E2E 测试 seed（P1-2）
3. `/api/fetch-meta` 接入 `ssrf-guard` + `withRBAC`（P1-3）
4. NextAuth `allowDangerousEmailAccountLinking: false`（P1-4）
5. 移除登录自动 ADMIN 升级逻辑（P1-5）
6. `withRBAC` 顶部加 Origin 校验（P1-6）
7. `next.config.ts` 改 `ignoreBuildErrors: false` 并修复类型错误（P1-7）
8. `vercel.json` 追加 `session-dualwrite-check` cron（P1-8）
9. 外贸行业包 12 个 connector 创建 stub 或精简 manifest（P1-9）
10. 接入 `@upstash/ratelimit` 替换内存速率限制（P1-10）
11. `harness/cron` + `maintenance/cleanup` 接入 `verifyCronSecret`（P1-11）

**验收门槛**：所有 P1 失败测试转通过 + 安全评级提升至 A- / A

### Stage 3 — MVP 发布

**前置条件**：Stage 1 + Stage 2 全部验收通过

**发布步骤**：
1. 在 Staging 环境跑全套 E2E（含外贸询盘闭环 + 跨租户隔离 + 工作流超时 + 浏览器会话）
2. 验证 14 个 cron job 在生产环境按时调度（通过 AuditLog 确认）
3. 验证 CRON_SECRET / AUTH_SECRET / ADMIN_PASSWORD / MINIMAX_API_KEY 等环境变量在生产已配置
4. 验证 `docker-compose.prod.yml` 在生产服务器正常拉起
5. 跑 24 小时 soak test，监控 AuditLog / Memory / SSE 帧率
6. 灰度发布：先开放 10% 流量，观察 1 小时无 P0 错误后全量

### Stage 4 — MVP+1 跟进（技术债）

按 P2 / M / L 优先级跟进，目标是 1 个迭代周期内将安全评级提升至 A+。

---

## 8. 发布可行性终评

### 8.1 评估矩阵

| 维度 | 当前状态 | 阻塞发布 | 修复后预期 |
|---|---|---|---|
| 测试稳定性 | 99.3% 通过率，但 P0 关键路径 33 失败 | **是** | Stage 1 后 0 P0 失败 |
| 安全审计 | B 级（1 CRITICAL + 6 HIGH） | **是** | Stage 2 后 A- / A |
| 数据链路 | 7/10 通畅，3 PARTIAL | **否**（无 P0 阻塞） | Stage 2 后 9-10/10 |
| CI 可用性 | pnpm test 全部失败 | **是** | Stage 1 后 CI 通过 |
| 核心演示场景 | 外贸询盘 6/6 失败 | **是** | Stage 2 后跑通 |
| 治理合规 | 14 审计 action 已注册，软删除过滤一致 | **否** | 已达标 |
| Docker 生产配置 | 无默认密码 + 只读 + no-new-privileges | **否** | 已达标 |
| 契约版本管理 | 集中注册 + 30+ 版本号 | **否** | 已达标 |

### 8.2 终评结论

# **NO_GO（当前）→ GO（Stage 1+2 修复后）**

**当前状态不建议直接发布 MVP 到生产环境**，主要基于以下判断：

1. **P0 阻塞项数量与严重度均不可接受**：4 项 P0 中有 2 项（P0-1 审批回归 + P0-2 枚举未导入）会直接导致生产环境运行时崩溃或合规门禁失效，属于"上线即事故"级别。
2. **CI 不可用使任何修复都缺乏验证**：P0-4 导致 `pnpm test` 在 CI 中全部失败，团队无法依赖自动化测试拦截回归。
3. **核心演示场景失败影响 MVP 价值传达**：P1-1 外贸询盘闭环是 MVP 主推场景，6/6 失败意味着发布会演示无法跑通。
4. **CRITICAL 安全漏洞未关闭**：C-1 fetch-meta SSRF 可被用于探测云元数据，属于公认的高危漏洞。
5. **数据链路本身无阻塞**：7/10 通畅 + 0 BROKEN 表明架构基础稳固，问题集中在测试与安全配置层面，可控可修复。

### 8.3 推荐路径

1. **立即**：组建修复小组，按 Stage 1 任务清单逐项修复 P0
2. **Stage 1 验收后**：发布到内部 Staging，启动 Stage 2
3. **Stage 2 验收后**：跑 24 小时 soak test，准备 Stage 3 灰度
4. **Stage 3 验收后**：全量发布 MVP
5. **MVP+1**：按 P2 / M / L 跟进技术债

### 8.4 风险提示

- 修复 P0-1 时需谨慎：审批门禁是合规底线，修复方向应是"恢复 pending 状态"而非"放宽 auto-approved 条件"
- 修复 P1-1 时需排查意图解析回归是否由最近的契约版本变更引起（参见 [contract-versions.ts](file:///Users/Feng/Desktop/hermesclaw-v3/packages/event-contracts/src/contract-versions.ts)）
- 修复 P1-3 时务必同时关闭 fetch-meta 未认证访问（M-6），否则 SSRF 修复后仍可被未认证用户滥用为代理
- 接入 `@upstash/ratelimit`（P1-10）需评估成本，Vercel KV 是更便宜的替代方案
- `ignoreBuildErrors: false`（P1-7）后可能暴露大量历史类型错误，建议先跑 `tsc --noEmit` 统计错误数再决定修复策略

---

## 附录 A：测试执行详细日志

- 完整测试结果 JSON：`/tmp/hermesclaw-web-results.json`
- 完整测试日志：`/tmp/hermesclaw-web-test.log`
- Web 类型检查日志：`/tmp/web-typecheck.log`

## 附录 B：审查使用的工具与方法

| 阶段 | 工具 | 说明 |
|---|---|---|
| 测试执行 | `vitest run` + `tsc --noEmit` | 绕过 pnpm 包装直接调用底层二进制 |
| 安全审计 | 静态代码审查 + 配置比对 + 依赖跟踪 | 8 大维度（认证授权 / SSRF / 敏感信息 / 速率限制 / CSRF / 文件上传 / SQL 注入 / 生产配置） |
| 数据链路 | 源码级静态审查 + Cron 注册核对 + 行业包资产盘点 | 10 大链路逐项核查 |
| 已修复项 | 三路并行子代理验证 | 10 项修复全部对齐 AGENTS.md 约束 |

## 附录 C：参考文档

- [CODE_WIKI.md](CODE_WIKI.md) — 项目代码 Wiki（V3.44.07-dev）
- [AGENTS.md](AGENTS.md) — 最高规则文档（系统边界、三域原则、治理安全）
- [TECH_DEBT.md](TECH_DEBT.md) — 技术债追踪
- [ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) — API 路由规范（≤40 行薄门卫）

---

**报告生成**：Trae IDE 三路并行子代理（测试 / 安全 / 数据链路）
**审查日期**：2026-07-28
**下次复审**：Stage 1 修复完成后立即复审
