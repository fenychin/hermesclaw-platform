# V3.00.18.09-MVP 固化前全面审查报告

> **版本**：V3.00.18.09-MVP
> **审查日期**：2026-08-12
> **审查类型**：安全性 / 稳定性 / 鲁棒性 全量排查（只读，未修改任何代码）
> **审查方式**：三个并行深度审查 Agent（安全/稳定性/鲁棒性）+ 人工实测验证（typecheck、boundary 测试、密钥扫描、docker 配置核查、P0 发现逐条复核）
> **审查人**：Claude Code（Haiku 4.5）
> **状态**：⛔ **存在必须修复的 P0 项，当前不建议固化**

---

## 一、总体结论

| 维度 | 评级 | 一句话结论 |
|------|------|-----------|
| 安全性 | **C（存在可利用高危）** | 认证/RBAC/密钥管理/审计防线工程化程度高、历史漏洞已修复；但 **connector 层存在远程代码执行（RCE）**，必须在上线前关闭 |
| 稳定性 | **B-（存在线上故障路径）** | 生产 Agent 执行链（cron 全量触发）与 LLM 调用无超时叠加，慢模型场景会退化为运行风暴 |
| 鲁棒性 | **B（3.5/5）** | 租约/心跳/审批主链路设计完善；但高频路径存在 2 个确定性资源泄漏 + 1 个并发重复触发 |

**核心结论**：主架构（三域分离、契约优先、事件驱动）与安全基线（auth-secret fail-fast、RBAC、多租户隔离、审计覆盖）健康，历史 P0 均已修复。但本次审查发现 **2 个 release-blocker 级安全漏洞（P0 RCE + P1 SSRF 元数据绕过）**，以及 **1 条生产稳定性死循环路径（cron 全量触发）**。在关闭这些项之前固化并放量，第一批邀约用户将暴露在可被横向突破的风险中。

**推荐动作**：先修复 [§八](#八固化前必须修复清单release-blockers) 的 P0/P1 项 → 复验测试（DB 恢复后）→ 打固化 tag → 建立分支保护与回滚方案。

---

## 二、审查范围与方法

### 2.1 覆盖范围

- **代码域**：`apps/web/src/`（视图 + 集成层 415 服务端文件）、`packages/hermes-kernel`、`packages/openclaw-adapter`、`packages/hermes-runtime-pool`、`packages/event-contracts`、`packages/industry-pack-sdk`
- **运行时**：Docker compose（生产）、沙盒进程、cron 任务、SSE 流
- **数据层**：Prisma schema / 迁移、多租户隔离
- **配置**：环境变量、密钥管理、依赖锁定

### 2.2 实测验证项

| 验证项 | 结果 | 说明 |
|--------|------|------|
| 全量类型检查 `pnpm typecheck` | ✅ 13/13 通过 | 3m35s，类型健康 |
| `.env` / 密钥泄漏扫描 | ✅ 无泄漏 | `.env*` 被 gitignore 排除，仅 `.example` 入库；git 历史无密钥文件；源码无高置信度硬编码密钥 |
| 依赖锁文件 | ✅ 已锁定 | `pnpm-lock.yaml` 已提交，`packageManager: pnpm@11.5.2` 固定 |
| 在线依赖审计 `pnpm audit` | ⚠️ 无法执行 | npm registry 连接超时，需网络恢复后补跑 |
| 多租户边界测试 `pnpm test:boundary` | ⚠️ 2 文件失败 | 根因为 `ECONNREFUSED`（本地 PostgreSQL 不可达，服务器部署中）；**非代码缺陷**，详见 §4.2 |
| 生产 Docker 配置核查 | ✅ 关键项正确 | `NODE_ENV=production`、`DEV_BYPASS_AUTH=false`、`DISABLE_TURNSTILE=false`、密钥全部 `:?` 必填 fail-fast |
| 历史安全问题复验 | ✅ 均已修复 | 详见 §六 |

---

## 三、安全审查发现（按严重性）

### 🔴 S1 — 远程代码执行（RCE）：用户 URL 拼入 curl shell 命令【已人工复核确认】

- **位置**：[github-connector.ts:403](apps/web/src/lib/server/connectors/github-connector.ts#L403)（命令构造）→ [:348](apps/web/src/lib/server/connectors/github-connector.ts#L348)（`execAsync` 执行）
- **细节**：`const command = \`${curlCmd} ... -A "${ua}" "${url}"\`` 直接交给 `execAsync`（shell 执行）。URL 虽经 zod `.url()` 校验，但 `$()`、反引号在**双引号内仍会被 shell 命令替换执行**，例如 `http://x.com/$(reboot)`。
- **可达路径（已确认）**：
  - `chat-connector-service.ts:121/173` — 用户**聊天消息**中的 URL 被提取，仅 `cleanUrlSuffix()` 清理尾部标点（非安全消毒）
  - `connector-data-source.ts:34` — 搜索 topic 解析任意 URL
  - `openclaw-chat-executor.ts` — 聊天执行器
- **影响**：任意 MEMBER 发一条含 `http://x.com/$(cmd)` 的消息即可在 Web 服务器执行任意命令。
- **修复**：禁止将 URL 拼入 shell。改用 `execFile`/`spawn` 参数数组（`["-x", proxy, url]`）或 Node `fetch`；并对 URL 拒绝 `$` / 反引号 / `;` / `&` 字符。

### 🟠 H1 — SSRF 内网黑名单遗漏云元数据地址【已人工复核确认】

- **位置**：[github-connector.ts:246](apps/web/src/lib/server/connectors/github-connector.ts#L246) 与 [:555](apps/web/src/lib/server/connectors/github-connector.ts#L555)
- **细节**：`isInternal` 正则只拦 `localhost|127.|10.|172.16-31.|192.168.`。**遗漏**：`169.254.169.254`（阿里云 ECS 元数据，注释表明部署于阿里云，可窃取 RAM 角色临时凭据横向取云账号）、`0.0.0.0`、IPv6 `::1`/`fd00::`、CGNAT `100.64/10`；且仅查 hostname 字符串不解析 DNS，存在 DNS rebinding 绕过。
- **对比**：`fetch-meta/route.ts` 已用 `checkSsrf` + `assertDnsResolvedSafe` 三层防护，connector 路径未复用。
- **修复**：统一复用 `openclaw-adapter` 的 `checkSsrf`/`assertDnsResolvedSafe`。

### 🟠 H2 — skills/install ZIP 命令注入 + zip-slip 任意文件写

- **位置**：[skills/install/route.ts:110/115](apps/web/src/app/api/skills/install/route.ts#L110)（`execSync('unzip -o -q ${zipPath}...')`）、[:166](apps/web/src/app/api/skills/install/route.ts#L166)（`targetDir` 用 skillName 拼接）
- **细节**：zipPath 含用户上传文件名，构造 `x.zip'; touch /tmp/pwned; '.zip` 可注入；skillName 取自 SKILL.md frontmatter 可含 `../` 路径穿越；unzip 无 zip-slip 过滤。
- **影响**：任意 MEMBER 上传恶意 zip → 命令注入 + 任意文件写。
- **修复**：文件名白名单化、参数数组、frontmatter name 校验、解压后校验落点。

### 🟡 M1 — browser-vnc 独立 compose 硬编码 VNC 密码 + CDP 暴露公网

- **位置**：[docker/browser-vnc/docker-compose.yml:37](docker/browser-vnc/docker-compose.yml#L37)（`VNC_PASSWORD=hermesclaw`）、`9222:9222`、`6080:6080` 映射 0.0.0.0
- **细节**：CDP 端口（9222）无任何认证，任何人可达即可完全控制共享 Chromium（读 cookie / 执行 JS）。注意 **生产 compose（docker-compose.prod.yml）已正确绑定 `127.0.0.1:6080` 且 `VNC_PASSWORD:?` 必填**，仅独立部署文件存在风险。
- **修复**：独立文件改 `127.0.0.1` 绑定 + 密码改 `:?` 必填。

### 🟡 M2 — clear-cookies 服务实际绑定 0.0.0.0（与注释矛盾）

- **位置**：[browser-vnc/clear-cookies.py:98](docker/browser-vnc/clear-cookies.py#L98)（`HTTPServer(("0.0.0.0", 8081))`，注释称"仅监听 127.0.0.1"）
- **细节**：`POST /clear` 无认证即杀 Chromium + 删 cookie。commit 27f26b9 将该容器接入 `hermesclaw_prod` 共享网络，同网络其他容器均可触发 → 跨用户会话破坏（DoS）。
- **修复**：绑定 `127.0.0.1` 或加 token。

### 🟡 M3 — code-executor-connector 无沙箱

- **位置**：[code-executor-connector.ts:1-25](apps/web/src/lib/server/connectors/code-executor-connector.ts#L1)
- **细节**：文件自述"当前实现无沙箱隔离"，`spawnSync` 执行任意 python/node/bash。若经 workflow/agent 对 MEMBER 暴露即等价 RCE。
- **修复**：容器/gVisor 沙箱，或仅限 OWNER 调用。

### 🟢 低

- **L1** VNC 全局共享密码对任意 MEMBER 下发（`browser/vnc/credentials/route.ts:49-99`），跨用户观察在线的残余风险；建议按用户隔离浏览器实例。
- **L2** `/api/openclaw/checkin` 匿名可写（仅写日志，低危）。

---

## 四、稳定性审查发现

### 🔴 S1 — 非流式 LLM 调用全部无超时，调用方基本不传 signal【已确认调用链】

- **位置**：[llm-provider.ts:387/442/507/326/629](apps/web/src/lib/server/llm-provider.ts#L326)；调用方 `agent-execute-service.ts:63`、`user-cron-runner.ts:698/719`、`feedback-service.ts:89`、`intent-service.ts:496` 均未传 signal
- **影响**：上游 LLM 半挂起时请求永不返回；user-cron 每分钟重进请求会堆积。
- **修复**：`callLlmText` 内默认 `AbortSignal.timeout(60s)`，Anthropic 路径同样加默认超时。

### 🔴 S2 — 生产 Agent 由 cron 每 1 分钟强制全量执行，无间隔过滤【已人工复核确认】

- **位置**：[intel-heartbeat/route.ts](apps/web/src/app/api/cron/intel-heartbeat/route.ts)（cron `* * * * *`）+ [heartbeat-scheduler.ts:282-314](apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts#L282)（`dispatchHeartbeat` 不做 elapsed 过滤）
- **细节**：生产 Docker 镜像**从不启动沙盒**（Dockerfile CMD 只起 `next server.js` + gateway），SSE 代理仅在 `NODE_ENV !== "production"` 才起内联调度器 → 生产实际驱动者就是每分钟 cron。`dispatchHeartbeat` 返回全部 interval>0 的 Agent，**无视配置的 heartbeatIntervalSec** → A1/A3/A5 每分钟各跑一次；A2 在窗口内以 3s 间隔循环 20 次 tick。
- **影响**：每次 cron 生成 4+ 条 WorkflowRun + artifact + AgentLog；若单次执行 >60s（LLM 60s 上限），下一分钟 cron 重叠 → 双写 + 双 LLM 调用堆积，即 CLAUDE.md §14 死亡螺旋的复现路径。
- **修复**：cron 路径按 `lastRunAt + interval` 过滤，或改由唯一进程内调度器驱动；加并发锁防重叠。

### 🟠 H1 — heartbeat-scheduler 无 in-flight 去重，慢/失败即每 10s 重派【已人工复核确认】

- **位置**：[heartbeat-scheduler.ts:125-150](apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts#L125)
- **细节**：`lastRunAt` 在 `runAgent` 完成后才更新；`runAgent` 抛错时 catch 但不更新 → elapsed 恒≥interval → 每 10s 再派，LLM 持续失败即失控循环。
- **修复**：加 `running` 标志位，in-flight 时跳过 dispatch。

### 🟠 H2 — `runAgent` 顶层无 try/catch，WorkflowRun 永久 running

- **位置**：[agent-runner.ts:103-410](apps/web/src/lib/server/agent-runtime/agent-runner.ts#L103)
- **细节**：`runDag` 抛错时（skill 内异常）不更新 WorkflowRun 状态，记录停留 "running"，靠 `/api/cron/workflow-timeout`（5min）兜底，期间数据口径失真。
- **修复**：整体包 try/catch，失败置 failed 并持久化 outputContext。

### 🟠 H3 — 生产容器内 OpenClaw Gateway 失败被吞且无监督

- **位置**：[Dockerfile:312](docker/Dockerfile#L312)（`(openclaw gateway run ... || true) &`）
- **细节**：`|| true` 吞掉启动失败；gateway 中途崩溃无 supervisor 重启（容器 `restart: unless-stopped` 仅整容器退出时生效）。
- **影响**：浏览器/连接器功能静默失效。
- **修复**：去掉 `|| true`，用 supervisor 守护，健康检查纳入 app health。

### 🟡 中

- **M1** 沙盒降级链路在生产断流是静默的：`industry-intel/route.ts:84-99` 流中断即 close 无重连；内联降级不写 `X-Intel-Data-Mode` 头；`docker/crontab` 每行 `|| true` 使所有 cron 失败零告警。
- **M2** 吞错掩盖真实故障：`project-service.ts:167`（memory 初始化失败静默丢失）、`skill-binding-service.ts:239/383/693`（读 currentBoundIds 失败被吞 → 可能重复绑定）、`approval.ts:177`。建议至少加 warn 日志。

### 🟢 低

- **L1** 版本锁定：根 `package.json` 有 `turbo: "latest"`、`docker-compose.prod.yml:283` 有 `alpine:latest`（不受控）。`pnpm-lock.yaml` 已提交良好。
- **L2** 沙盒 `server.ts:204-224`：`$connect` 未 resolve 前已启动调度器，DB 挂时先报错再 exit(1)，竞态但可接受。
- **L3** 死代码 `governance-timers.ts` / `runtime-incident-scheduler.ts` 无调用方，不影响运行。

---

## 五、鲁棒性审查发现

### 🔴 R1 — SSE 代理 `cancel()` 不释放沙盒连接【已人工复核确认】

- **位置**：[industry-intel/route.ts:81-83](apps/web/src/app/api/v1/stream/industry-intel/route.ts#L81)（`cancel()` 为空）+ [:68-72](apps/web/src/app/api/v1/stream/industry-intel/route.ts#L68)（`while(true)` 读取循环）
- **细节**：客户端断开时，读取循环继续 `reader.read()` 沙盒流，`controller.enqueue` 在已取消流上抛错被吞；`reader` 从不释放，沙盒 fetch 无 AbortController → 沙盒侧看不到断开，订阅者 + 30s 心跳定时器永不清除。
- **触发**：任意用户刷新/离开情报中心（高频）。
- **修复**：为沙盒 fetch 加 AbortController，在 `cancel()` 中 `abort()` + `reader.cancel()`。

### 🔴 R2 — heartbeat-scheduler 并发重复触发同一 Agent（与稳定性 H1 同根，双来源互证）

- **位置**：[heartbeat-scheduler.ts:139-143](apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts#L139)
- **影响**：Agent 执行耗时超过自身间隔时，下一 tick 再次派发 → 重复 WorkflowRun、重复 DB 写、重复 SSE tick。
- **修复**：AgentState 加 `running` 标志。

### 🟠 R3 — 沙盒/内联双调度器并存 → 双写 DB + workflow 建表竞态

- **位置**：[industry-intel/route.ts:107-110,150-153](apps/web/src/app/api/v1/stream/industry-intel/route.ts#L107)；[agent-runner.ts:128-145](apps/web/src/lib/server/agent-runtime/agent-runner.ts#L128)
- **细节**：内联调度器只在**下一次** SSE 连接检测到沙盒时才停止；沙盒先于下次连接上线则两进程同跑，执行相同 Agent。`workflow.findFirst` + `create`（确定性 id）非原子 → 一个进程 create 撞唯一约束抛错。
- **修复**：沙盒健康时主动停内联调度器；workflow 改用 `upsert`。

### 🟠 R4 — runAgent 异常中断 → WorkflowRun 永久卡 "running"（与稳定性 H2 同根）

- **位置**：[agent-runner.ts:148-160,262](apps/web/src/lib/server/agent-runtime/agent-runner.ts#L148)；[dag-engine.ts:135,144,170](apps/web/src/lib/server/agent-runtime/dag-engine.ts#L135)
- **修复**：主流程包 try/catch 落 failed；加 stuck-run 对账任务。

### 🟠 R5 — 审批通过操作存在重复执行竞态

- **位置**：[runtime-pool-manager.ts:1293-1314](apps/web/src/lib/server/runtime-pool-manager.ts#L1293)
- **细节**：executor 在 finally 才删除；两个并发 `executeGrantedAction(checkpointId)` 都可在删除前读到 executor → 高风险操作（跨租户授权/抢占）执行两次。
- **修复**：执行前将 checkpointId 从 Map 移出（取走即独占）。

### 🟠 R6 — 客户端 SSE 无自动重连

- **细节**：`subscribeIntelSSE` done/error 后仅 onDisconnect 退出；`intel-stream-context.tsx` 仅手动 `reconnect()`。沙盒重启/断流后流永久死。
- **修复**：内置指数退避自动重连。

### 🟡 中

- **R7** `reclaimLease` 竞态：[runtime-pool-manager.ts:663-702](apps/web/src/lib/server/runtime-pool-manager.ts#L663) 无锁，心跳超时与抢占并发 reclaim 可双双通过幂等检查 → `terminate` 被调两次（process-provisioner 有防护，仅告警+双审计）。
- **R8** 占位 timer 泄漏：[heartbeat-scheduler.ts:202](apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts#L202) 每 Agent 一个 `setInterval(() => {}, 0)`，start/stop 循环中永不清除。
- **R9** 沙盒 enqueue 无背压：[sandbox/server.ts:150-171](apps/web/src/lib/server/sandbox/server.ts#L150) `desiredSize` 恒 1，`res.write` 返回值被忽略，慢客户端可致缓冲无限增长（低频率，影响小）。
- **R10** sticky 租约复用不校验 draining/心跳死亡：[runtime-pool-manager.ts:393-423](apps/web/src/lib/server/runtime-pool-manager.ts#L393)。
- **R11** 输入校验：`intel-sse-events.ts` 字符串仅 `.min(1)` 无 `.max()`；`emitIntelEvent` 用 `.parse`（抛错）而非 `safeParse`，脏事件中断 emit。

### 🟢 低

- `incidents` 数组与 `idempotencyCache`（>1000 才清理）无界增长；`reportHeartbeat` 的 `void saveHeartbeat` 未捕获 rejection（[runtime-pool-manager.ts:639](apps/web/src/lib/server/runtime-pool-manager.ts#L639)）。

---

## 六、历史安全问题复验结果（全部已修复 ✅）

| 历史问题 | 复验结果 |
|----------|----------|
| ISSUE-004 seed 硬编码泄漏凭据 `hermesclaw2026` | ✅ 已修复：`prisma/seed.ts:102` 从 `ADMIN_PASSWORD` 环境变量读取，缺失即 fail-fast，不再明文打印 |
| ISSUE-005 AUTH_SECRET 空串签名 JWT | ✅ 已修复：`auth-secret.ts` 移除硬编码 fallback，生产强制 ≥32 字符且缺失抛错；构建阶段返回占位符，运行时重新解析 |
| DEV_BYPASS_AUTH 误开绕过认证 | ✅ 已加固：`workspace.ts:67-90` 增加 VERCEL_ENV + NODE_ENV=production 双重拒绝；生产 compose 硬编码 `DEV_BYPASS_AUTH: "false"` |
| VNC cookie 跨用户泄漏（e4e2fd0） | ⚠️ 主路径已修复（物理删文件+重启 Chromium），但残留风险见安全 L1（全局共享密码）与 M2（clear-cookies 0.0.0.0） |
| 审计覆盖（CLAUDE.md §8.1 八类行为） | ✅ `workflow.generate` / `task.dispatch` / `task.cancel` / `model.route` / `connector.execute` / `proposal.create` / `automation.level.change` 均有 AuditLog 调用 |

---

## 七、测试与 CI 实测

### 7.1 typecheck ✅ 13/13 通过

全量类型检查通过（3m35s）。代码类型层健康。

### 7.2 kernel 单测 ⚠️ 1 个失败（测试断言过时，非代码 bug）

`pnpm test:kernel`：**215/216 通过**，唯一失败为 `search-routing.test.ts:142`（"公司发现生成 L1→L2 执行序列（无 L0）"）。

**根因**：commit `8ce7de9`（当前 V3.00.18.09-MVP 分支）**有意**将 `search-policy.ts` 的 `INTENT_BROWSER_MAP` 中 `company_discovery` / `official_website_validation` / `industry_research` 的 `requiresBrowser` 从 `true` 改为 `false`（注释：阿里云国内环境 Google 不可直连，改为先跑 L0 静态 HTTP 抓取，失败再降级 L1/L2，避免默认强制浏览器导致 30s 超时）。代码行为已变为"公司发现 → 先 L0"，但测试断言仍是旧的"L0 开头 + requiresBrowser=true"。

**结论**：这是**当前迭代引入的行为变更 + 测试未同步**，非运行时 bug。固化前必须同步更新该测试断言（否则 CI test 门禁红）。**建议改为断言 `tiers[0] === "L0"` + `requiresBrowser === false` + `tiers` 含 L1/L2**，与 8ce7de9 的新设计一致。

### 7.3 boundary 测试 ✅ 复验通过（首次失败根因为本地 PG 未启动）

- **首次运行**（PG 未启动）：`2 failed | 5 passed | 305 skipped`，失败文件：
  1. `src/test/e2e/foreign-trade-smoke.test.ts`（外贸询盘闭环冒烟）
  2. `src/lib/server/__tests__/e2e/cross-tenant-rejection.test.ts`（跨租户越权隔离）
- **根因**：错误码 `ECONNREFUSED` — 测试依赖的 PostgreSQL（`DATABASE_URL_TEST` 指向 `localhost:5432/hermesclaw_dev`）未运行，**非代码缺陷**。
- **复验结果（PG 启动后）**：**7 passed | 305 skipped (312)，Tests 34 passed | 3745 skipped — 全部转绿 ✅**

**复验状态（2026-08-12，已定位根因）**：初次失败时 5432 ECONNREFUSED，经排查确认**本地确有数据库，但 PostgreSQL 服务未启动**：
- 数据库来源：**embedded-postgres**（npm 包 `@embedded-postgres+darwin-x64`，PG 18.4），数据目录 `~/.local/share/pgdata-v3/`（含 `hermesclaw_dev` / `hermesclaw_shadow` 库，业务数据完好）；
- 启动方式：`node_modules/.pnpm/@embedded-postgres+darwin-x64@18.4.0-beta.17/.../native/bin/pg_ctl -D ~/.local/share/pgdata-v3 start`；
- 本机结构说明：**hermesclaw 从未使用本地 Docker**（Docker 中的 `orrix-*` 容器/卷全部属于独立的 ORRIX Runtime 项目，与 hermesclaw 无关）；本地 PG 是 embedded-postgres 嵌入实例，非独立安装、非 Docker；
- 初始失败原因是 **PG 未运行**，启动后 `hermesclaw_dev` 连接正常。`pnpm test:boundary` 已可在本机复验（结果见本节上方）。

**暴露的测试基础设施隐患**（值得记录）：
- 测试直接使用**开发库** `hermesclaw_dev`（`.env.test.local` 的 `DATABASE_URL_TEST` 指向开发库），无独立隔离测试库 → 测试与开发数据混用，存在污染风险；
- `cleanWorkspace`（`e2e-helper.ts:38-42`）**吞错不 rethrow**：DB 异常时静默继续，使后续错误不可诊断，也掩盖了本次失败的真实根因。

### 7.4 CI 流水线

`.github/workflows/ci.yml` 覆盖 domain-boundary / typecheck / lint / build / test，使用 `--frozen-lockfile`（锁文件可复现）。✅ 结构完整。

---

## 八、固化前必须修复清单（Release Blockers）

> 以下为本次审查判定的阻断项。**建议顺序：先 P0/P1 安全 → 再生产调度死循环 → 再资源泄漏**。每项修复后需回归验证。

### P0（必须修复，否则不放量）

| # | 类别 | 问题 | 位置 |
|---|------|------|------|
| P0-1 | 安全 | **命令注入 RCE**：用户 URL 拼入 curl shell | `github-connector.ts:403`（修：参数数组 / fetch / 字符拒绝） |
| P0-2 | 稳定性 | **cron 每分钟全量执行 Agent**（无间隔过滤 + A2×20 tick） | `intel-heartbeat/route.ts` + `dispatchHeartbeat`（修：elapsed 过滤 / 唯一调度器 / 并发锁） |
| P0-3 | 稳定性 | **LLM 非流式调用无超时**（调用方均不传 signal） | `llm-provider.ts`（修：默认 60s AbortSignal.timeout） |

### P1（放量前建议修复）

| # | 类别 | 问题 | 位置 |
|---|------|------|------|
| P1-1 | 安全 | SSRF 黑名单遗漏阿里云元数据 `169.254.169.254` / IPv6 / DNS rebinding | `github-connector.ts:246/555`（修：复用 `checkSsrf`） |
| P1-2 | 安全 | skills/install ZIP 命令注入 + zip-slip 任意文件写 | `skills/install/route.ts:110/166` |
| P1-3 | 稳定性/鲁棒性 | **调度器无 in-flight 去重**（10s 重复派发 + cron 重叠），同根问题双来源确认 | `heartbeat-scheduler.ts`（修：running 标志） |
| P1-4 | 鲁棒性 | **SSE 代理 cancel 不释放沙盒连接**（高频确定性泄漏） | `industry-intel/route.ts:81`（修：AbortController） |
| P1-5 | 鲁棒性 | **runAgent 异常 → WorkflowRun 永久 running**（无补偿） | `agent-runner.ts`（修：try/catch 落 failed + 对账） |

### P2（排期修复）

| # | 类别 | 问题 | 位置 |
|---|------|------|------|
| P2-1 | 安全 | browser-vnc 独立 compose 硬编码密码 + CDP 公网 | `docker/browser-vnc/docker-compose.yml` |
| P2-2 | 安全 | clear-cookies 绑定 0.0.0.0 | `clear-cookies.py:98` |
| P2-3 | 安全 | code-executor-connector 无沙箱 | `code-executor-connector.ts` |
| P2-4 | 鲁棒性 | 审批通过双执行竞态 | `runtime-pool-manager.ts:1293` |
| P2-5 | 鲁棒性 | 双调度器双写 + workflow 建表竞态 | `route.ts` + `agent-runner.ts` |
| P2-6 | 稳定性 | Gateway `|| true` 吞错无监督 | `Dockerfile:312` |
| P2-7 | 鲁棒性 | 客户端 SSE 无自动重连 | `intel-stream-context.tsx` |
| P2-8 | 测试 | 测试库与开发库混用 + cleanWorkspace 吞错 | `.env.test.local` + `e2e-helper.ts` |
| P2-9 | 版本 | `turbo: latest` / `alpine: latest` 锁定 | 根 `package.json` + `docker-compose.prod.yml` |
| P2-10 | 稳定性 | 沙盒降级断流静默 + crontab `|| true` 无告警 | `route.ts` + `docker/crontab` |

---

## 九、固化（Freeze）操作建议

固化目标：**后续版本迭代不影响第一批邀约用户，且可随时回滚到当前稳定版本**。建议按以下步骤执行：

### 9.1 固化的前置条件

1. 修复 §八 P0 全部 3 项 + P1-1/P1-3/P1-4（放量前安全与高频路径稳定）
2. DB 恢复后重跑 `pnpm test:boundary`，确认 2 个失败文件转绿（或确认根因确为环境）
3. 补跑 `pnpm audit`（网络恢复后）
4. 各修复 commit 附带性能/回归数据（遵循 CLAUDE.md §11.6）

### 9.2 固化操作（在用户确认后执行）

| 步骤 | 操作 | 说明 |
|------|------|------|
| 1 | 打固化 tag | `git tag -a v3.00.18.09-mvp-freeze -m "..."` 并推送 |
| 2 | 建立 release 分支 | `release/mvp-v3.00.18`（已存在）确认为固化基线，后续仅接收 P0 安全/稳定性 hotfix |
| 3 | 分支保护 | 对 `V3.00.18.09-MVP` / `release/mvp-v3.00.18` 启用 PR 审查 + 禁止直接 push + 禁止新功能合并 |
| 4 | 回滚预案 | 记录：容器镜像 tag、`DATABASE_URL` 备份策略、seed 版本；写 `docs/rollback-mvp-v3.00.18.09.md` |
| 5 | 独立部署 | 若可行，固化版本部署到独立环境/端口，与迭代版本隔离；后续迭代部署到新 tag，出现问题时 `docker-compose` 切回固化镜像 |
| 6 | 迭代分支 | 后续新功能基于 `main` 或新分支开发，**不再向固化分支合入功能** |

### 9.3 固化期间的运维红线

- 生产镜像保持 `NODE_ENV=production` + `DEV_BYPASS_AUTH=false` + `DISABLE_TURNSTILE=false`（compose 已硬编码，勿手工覆盖）
- 生产 `AUTH_SECRET` 长度 ≥32，缺失时应用拒绝启动（已由 `auth-secret.ts` 保证）
- 定期执行 `pnpm audit` 并人工 review 高危依赖

---

## 十、审查结论

**V3.00.18.09-MVP 架构与工程基线整体健康**：三域分离、契约优先、审计覆盖、密钥管理、多租户隔离等核心机制到位，历史 P0 全部修复，类型与依赖锁定良好。

**但存在 3 个 P0 阻断项**（RCE、cron 全量触发、LLM 无超时）与多个 P1 高频路径缺陷（SSE 泄漏、调度器重复、SSRF 元数据）。在这些关闭之前，**不建议直接固化放量**——RCE 可被任意普通用户利用，cron 全量触发在慢模型场景会复现 CLAUDE.md §14 死亡螺旋。

**建议路径**：P0 三项 → P1 安全+高频路径四项 → 复验测试 → 打 tag 固化 → 建分支保护与回滚预案。每项修复遵循 §9.0 开发顺序（先契约后实现），并附 UIRR 决策表。

---

*报告生成：2026-08-12 · Claude Code（Haiku 4.5）· 只读审查，未修改任何文件*
*审查数据来源：3 个并行深度审查 Agent（安全/稳定性/鲁棒性）+ 人工复核 P0 发现 + 实测（typecheck/boundary/密钥扫描/docker 核查）*
