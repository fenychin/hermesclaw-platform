# HermesClaw-v3 正式部署前全量体检报告

> 体检日期：2026-09-04
> 体检口径：**HEAD + 工作区全量**（457 个已跟踪改动 + 40 个未跟踪文件，含 2 个新 Prisma migration）
> 基线：`V3.00.22.02-Beta @ c0f74202`（2026-09-03 22:40）
> 执行方式：CI 对齐门禁（typecheck/lint/边界/行业无关/底座自包含/validate）+ 依赖审计 + 凭据扫描 + 专项安全/性能深度审查 + 用户确认的 P0/P1 修复
> 状态：**修复完成，待最终门禁复核（typecheck/构建/适配器测试）**

***

## 一、门禁执行结果

| 门禁                                                                          | 结果                                                                             | 说明                                                                                                                                                                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`（turbo 5 任务）                                                | ✅ 通过                                                                           | 0 error                                                                                                                                                                                                   |
| `lint-baseline-check.mjs`                                                   | ✅ 通过                                                                           | 无新增 lint 违规                                                                                                                                                                                               |
| `check:boundaries` / `industry-agnostic` / `base-standalone` / agent-os 自包含 | ✅ 全部通过                                                                         | 边界 15 条 unused-disable 为存量 warning                                                                                                                                                                        |
| `prisma validate`                                                           | ✅ 通过                                                                           | schema 合法                                                                                                                                                                                                 |
| `prisma migrate status`                                                     | ✅ up-to-date                                                                   | 71 migrations；**注意**：dev 库存在历史漂移（3 个已应用迁移文件被改动 + 2 个已应用迁移缺失于目录），`migrate dev` 要求 reset —— 已绕过（见 §五）                                                                                                       |
| 凭据扫描（正则全仓）                                                                  | ✅ 无真实凭据                                                                        | 命中项均为测试夹具示例值（logger-redact / output-guard-dlp / red-team-suite 等）                                                                                                                                         |
| `pnpm audit`                                                                | ⚠️→✅ 全量 3（1 moderate / 2 low）/ `--prod` 2（1 moderate uuid / 1 low body-parser） | 初值 73（32 high）/ prod 59（27 high）。经 `pnpm-workspace.yaml overrides` 补丁批次收敛，**prod 0 high**。剩余 uuid（exceljs 仅用 v4 无 buf，补丁需 v8→v11 主版本跳）、body-parser（shadcn CLI express 链，v1→v2 主版本跳）与 dev 链 esbuild，见 §四-C |
| `next build`                                                                | ✅ 通过（exit 0）                                                                   | 2.2min 编译成功，全部路由产物生成                                                                                                                                                                                      |
| 适配器单测（feishu/wecom 严格验签）                                                    | ✅ 通过（详见 §六复核）                                                                  | —                                                                                                                                                                                                         |

## 二、安全审查与修复（本次已实施）

### P0-1 IM Webhook 验签形同虚设 → **fail-closed 强校验（已修）**

- 问题：`feishu/wecom` 适配器对普通事件仅校验"请求头存在性"，`telegram` 无 secretToken 时仅做结构校验 → 攻击者可伪造 body + senderId 冒充已绑定用户执行 `/bind`、`/approve`、`/task`。入口：\[channel]/route.ts 调用各适配器 `verifyWebhook`。

- 修复：

  - [feishu.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/adapter/channel/feishu.ts)：普通事件必须 `encryptKey` 派生 `base64(HMAC-SHA256(encryptKey, ts+nonce+rawBody))` == `X-Lark-Signature` 且时间窗 ±5 分钟；无 encryptKey/明文普通事件 → 401。url\_verification token 比对保留；encrypt 载荷（AES 未实现）→ 拒绝。

  - [wecom.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/adapter/channel/wecom.ts)：echostr 与普通事件均校验 `SHA1(sort([token, ts, nonce, msg]))`（普通事件 msg=rawBody）；无 token / 无签名 / Encrypt 载荷 → 拒绝。

  - [telegram.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/adapter/channel/telegram.ts)：未配置 `secretToken` → 拒绝（fail-closed）。

  - 路由 `FeishuCredsSchema` 增加可选 `encryptKey`。

- 权衡：**明文模式入站实时消息将不再被处理**（飞书需配加密订阅 + 后续补 AES 解密，企微官方本就加密 XML）。URL 保存握手（url\_verification/echostr）不受影响。此为用户确认选择。

- 单测同步更新（feishu/wecom 已知答案签名夹具）。

### P1 系列（已修）

- **login 开放重定向**：[login/page.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/\(auth\)/login/page.tsx) callbackUrl 仅允许站内相对路径（拒 `//`、`/\`）。

- **OAuth 回调页 HTML 注入**：[callback/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/notification-channels/\[type]/callback/route.ts) 全部动态字段（昵称/displayName/错误消息）出库前 HTML 转义。

- **微信 mock 通道生产门禁**：[wechat.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/wechat.ts) `NODE_ENV=production` 一律 `isWechatMock()=false`，堵住 `WECHAT_PROVIDER=mock` 误配 + mock-confirm 无认证推进扫码态的后门。

- **SMS provider 生产 fail-closed**：[sms.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/sms.ts) 生产环境非 `aliyun` 直接抛错，禁止 mock 落验证码明文日志；与登录页"短信/微信入口已关闭"一致。

### 待人工确认（无法仅凭代码定论，须在上线前核验）

1. **Google OAuth 邀约制时序**：[auth.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/auth.ts#L214-L233) `signIn` 回调查库兜底。若 Auth.js v5 数据库 adapter 在 `signIn` 前已 `createUser`，则新用户"必命中"→ 邀约隔离失效。**需用真实 Google 账号做上线前 E2E**；若确认绕过，改白名单校验或拦截 `createUser`。
2. **生产 Upstash**：`rateLimitDistributed` 未配 Upstash 时静默降级单机内存限流 → 多实例可绕过。上线前确认生产 env。
3. **生产 env 无** **`WECHAT_PROVIDER=mock`、未把 SMS 当可用登录**（本报告已做代码级门禁，双保险）。
4. CSRF `x-forwarded-host` 采信（纵深缺口，单实例 Nginx 由平台覆写时风险低）。
5. `uploads` 静态直出与绑定码 6 位低熵/无尝试锁定：被 P0-1 修复后网络面收敛，建议后续迭代补私有目录 + 高熵码 + attempt lock。

## 三、性能审查与修复（本次已实施）

### P1 心跳写放大（已修）

- **A2 20-tick 硬循环**：[intel-heartbeat/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/cron/intel-heartbeat/route.ts) 原固定 3s×20 次无视 30s 心跳间隔（每分钟每工作区可跑 20 次 runAgent，每次 \~8+ 节点 DB 写）。现改为**间隔感知**：每拍前按 `(agent, workspace)` 复查 elapsed、到期才执行；按最小间隔推进下一拍；55s 窗口预算封顶。预期 A2 写量降 \~10×。

- **WorkflowRun 复合索引**：[schema.prisma](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma#L1233-L1239) 新增 `@@index([workspaceId, agentId, status, startedAt(sort:Desc)])`；migration 文件 [20260905000000\_workflow\_run\_agent\_status\_started\_idx/migration.sql](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260905000000_workflow_run_agent_status_started_idx/migration.sql)（additive only）；本地 dev 库已应用（`CREATE INDEX IF NOT EXISTS` 验证存在）。

### 前端渲染（已实施 ① ②）

- ① [conversation-area.tsx](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/components/pages/new/conversation-area.tsx)：消息行抽 `LegacyMessageRow`（React.memo + 字段级比较）+ 重型解析 useMemo 缓存 + 回调 useCallback 稳定 + `latestUserContent` 降维传参。流式期间历史行不再逐帧重跑解析。

- ② [session-store.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/stores/session-store.ts)：execution 事件有界环形缓冲（≤300）+ Set O(1) 去重，`reset()` 同步清 Set。

- 验证：相关 5 个测试文件 32/33 通过；唯一失败经 stash 对照实验判定为工作区既有 UI 改动（`rounded-2xl` 已从全 src 移除）导致的既有断言失效，与本改动无关。

### 性能遗留（本轮不改，见 §四-C 建议批次）

- heartbeat-scheduler 多租户并发无上限/串行扇出（建议 p-limit 2\~4 受控并发 + DB 行级锁防双驱动）

- runAgent 产物/审计批量写与 Artifact 保留策略

- deep-research 子问题/多源串行 → 并发化

- workspace 上下文进程内 Map 无界 → LRU/上限

- 列表页轮询退避/可见性暂停、projection 逐条加载、超长 markdown 流式降级

## 四、依赖与供应链（未做热修，给整改批次）

### A. audit 摘要

全量 73 / prod 59。涉事包（high 为主）：undici(jsdom)、brace-expansion、js-yaml、shell-quote、hono/fast-uri/valibot/@hono/node-server（以上均为 **eslint/vitest/prisma CLI/concurrently 开发工具链**，不进运行时镜像）、sharp、postcss（经 next，构建/镜像内 image-optimizer 使用）、nodemailer（运行时，出站邮件）、ali-oss→os-name→semver（运行时，OSS 上传，ReDoS 触发面极窄）、mermaid/dompurify（渲染链路，按组件使用面）、qs、nanoid、mysql2、ip-address、browserslist、deepmerge-ts、@xmldom/xmldom、fast-csv、esbuild、body-parser、uuid 等。

### B. 处置（已完成 2026-09-05 overrides 补丁批次）

- 在 [pnpm-workspace.yaml](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/pnpm-workspace.yaml) 声明 24 组 `overrides`（semver/js-yaml/fast-uri/sharp/ip-address/nanoid/deepmerge-ts/browserslist/mysql2/nodemailer/hono/@hono/node-server/valibot/dompurify/qs/@xmldom/xmldom/fast-csv×2/postcss/shell-quote/undici/mermaid/brace-expansion×4），重生成锁文件（+\~46/-\~58）。

- 结果：全量 73→**3**（1 moderate uuid / 2 low），prod 59→**2**（1 moderate uuid / 1 low body-parser），**生产链 0 high**。

- 回归：`pnpm typecheck`（5/5, 0 error）与 `next build`（exit 0, 331 页）在补丁后重跑通过。

- 剩余 3 项（记录待后续，均不构成生产运行时可达）：

  1. uuid moderate — exceljs 依赖 ^8，补丁需 v8→v11 主版本跳；exceljs 仅调用 uuid.v4 且不传 buf，advisory（v3/v5/v6 + buf）不可达；
  2. body-parser low — shadcn CLI→express v4 链，补丁 v1→v2 主版本跳，仅开发/CLI 使用；
  3. esbuild low — vitest/vite 开发链。

- 备注：pnpm 11 中 overrides/fetch 配置在 pnpm-workspace.yaml（package.json `pnpm` 字段已弃用）；本地 dev 需网络稳定后执行 `pnpm install` 同步锁文件（本批次已含多次镜像限速重试配置）。

## 五、数据库 / 迁移注意（P1，部署前必办）

- 本版本含 **2 个未跟踪新 migration**（`20260904000000_sms_wechat_login`、`20260904000000_retire_default_workspace`）+ 本次新增 `20260905000000_workflow_run_agent_status_started_idx`，**必须纳入提交**，否则 CI/服务器看不到。

- 本地 dev 库（hermesclaw\@localhost:5432）**存在历史漂移**：3 个已应用迁移文件 checksum 变动 + 2 个已应用迁移（20260717120000\_user\_schedule\_real\_loop、20260717130000\_user\_schedule\_workflow\_id\_rename）缺失于本地目录 → 本地 `migrate dev` 将要求 reset。**本次已绕过**（迁移文件 + 直接建索引），未动库数据。

- 服务器生产库 `migrate deploy` 前，**必须核对服务器 repo migrations 目录与 DB** **`_prisma_migrations`** **一致**（服务器在同步 repo 状态下通常一致）；若也有 checksum/missing 漂移，先修复再 deploy。迁移策略 additive only，禁止 migrate down（AGENTS.md §13.5）。

## 六、收尾复核（进行中/待办）

- [x] typecheck（首轮）通过

- [x] typecheck（修复后全量）复核通过（5/5，0 error）

- [x] feishu/wecom 适配器单测复核通过（30/30）

- [x] `next build` 生产构建门禁通过（exit 0）

- [ ] 提交纪律核对：无 stash ✅、当前分支与远端同步 ✅、475 已跟踪 + 34 未跟踪文件统一纳入一次提交并推送（**部署前必须**，避免半提交）

- [ ] 服务器 `/opt/hermesclaw/repo` compose/迁移同步核对（§13.6）

## 七、部署红线核对（§13.5，本地可核项）

- 镜像**不依赖 CI**，服务器本地 worktree + 停 sidecar 构建；内存 8G 约束下先停非核心 sidecar。

- 目标色只绑 loopback（green=3001/blue=3002），`router-3000.conf` 三切流点（app\_pool primary + `/api/schedules` + `/api/notification-channels`）同步切。

- 候选色 `/api/version`=目标 SHA、`/api/health` healthy；管理员在候选色验收后再 promote（§13.7 门禁）；双色 SHA 不同。

- 数据库 additive migration 先于切流；迁移前核对服务器 repo migrations 一致性。

- 旧色保留回滚安全网，公网验证通过后再停。

> 完整门禁命令与证据可追溯（typecheck/lint/arch/prisma/audit/适配器测试均在本次会话执行）。

