# V3.00.18.09-MVP 固化前最终修复计划

> **基于**：[审查报告](mvp-v3.00.18.09-freeze-review-report.md)
> **复核日期**：2026-08-12
> **复核方式**：逐文件阅读关键代码（github-connector.ts、llm-provider.ts、intel-heartbeat/route.ts、heartbeat-scheduler.ts、agent-runner.ts、skills/install/route.ts、fetch-meta/route.ts），交叉核实调用链与信号传递
> **状态**：待执行

---

## 一、复核结论：关键发现逐条验证

| 发现 | 报告评级 | 复核结论 | 修正 |
|------|---------|---------|------|
| RCE 命令注入 | P0 | ✅ **确认**。`execAsync`（shell）执行用户 URL，双引号内 `$()` 可替换执行 | 无 |
| cron 全量执行 | P0 | ✅ **确认**。`dispatchHeartbeat` 不做 elapsed 过滤，返回全部 interval>0 的 Agent；生产环境该 cron 是唯一驱动 | 无 |
| LLM 无超时 | P0 | ✅ **确认但分梯度**：Anthropic SDK 有内置超时（~10min），DeepSeek/MiniMax/Zhipu/Moonshot 文本路径 `fetch` 无 signal 挂起无限长 | 严重程度：DeepSeek/MiniMax 文本路径最紧急，Anthropic 路径低风险 |
| SSRF 黑名单 | P1 | ✅ **确认**。遗漏 `169.254.169.254`、IPv6、CGNAT，且 `fetch-meta` 已有 `checkSsrf`+`assertDnsResolvedSafe` 可复用 | 无 |
| skills/install ZIP | P1 | ✅ **确认**。zipPath 含上传文件名，单引号内 `'` 可逃逸；skillName 来自 frontmatter 用于路径拼接 | 无 |
| in-flight 去重 | P1 | ✅ **确认**。`runAgent` 无 running 标志位，`lastRunAt` 仅在成功后更新，失败时每 10s 重派 | 无 |
| SSE cancel 泄漏 | P1 | ⚠️ **降级**。生产环境无沙盒（Docker CMD 不启动），该路径仅开发/测试触发 | 严重度从 P1 降为 P2 |
| runAgent 无 try/catch | P1 | ⚠️ **部分缓解**。调用方（cron route、heartbeat-scheduler）均有 `.catch()`，但 WorkflowRun 仍卡 running | 严重度维持 P1 |

**总评**：报告中的 3 个 P0 全部经代码核实准确，5 个 P1 中 4 个准确、1 个（SSE cancel）因生产不触发可降级。

---

## 二、修复总览

| 序号 | 优先级 | 文件 | 改动量 | 风险 |
|-------|--------|------|--------|------|
| F1 | **P0** | `github-connector.ts` — RCE 命令注入 | ~30 行 | 低（spawn 替换 exec） |
| F2 | **P0** | `intel-heartbeat/route.ts` + `heartbeat-scheduler.ts` — cron 全量 | ~50 行 | 中（调度行为变更） |
| F3 | **P0** | `llm-provider.ts` — DeepSeek/MiniMax 文本超时 | ~25 行 | 极低（加 AbortSignal） |
| F4 | P1 | `github-connector.ts` — SSRF 复用已有 check | ~20 行 | 低（已有实现） |
| F5 | P1 | `skills/install/route.ts` — ZIP 安全 | ~40 行 | 中（需兼容 win/mac/linux） |
| F6 | P1 | `heartbeat-scheduler.ts` — in-flight 去重 | ~15 行 | 极低 |
| F7 | P1 | `agent-runner.ts` — runAgent try/catch | ~20 行 | 低 |

**预计总改动**：~200 行，7 个文件，2-3 小时

---

## 三、逐项修复方案

### F1 🔴 P0 — RCE 命令注入（github-connector.ts:402）

**根因**：`execAsync(command)` 将用户 URL 交 shell 执行，双引号内 `$(cmd)` 被展开。

**修复方案**：`exec` → `spawn` 传参数数组，彻底消除 shell 解释。

```ts
// 改造前（行 396-404）：
const proxyParam = proxy ? `-x ${proxy}` : "";
const timeoutParam = proxy ? "--connect-timeout 5 --max-time 15" : "--max-time 12";
const command = `${curlCmd} ${proxyParam} -k -L ${timeoutParam} --tlsv1.2 -A "${ua}" "${url}"`;
const { stdout } = await execAsync(command, { maxBuffer: 10 * 1024 * 1024 });

// 改造后：
const args: string[] = ["-k", "-L", "--tlsv1.2", "-A", ua]
if (proxy) {
  args.push("-x", proxy, "--connect-timeout", "5", "--max-time", "15")
} else {
  args.push("--max-time", "12")
}
args.push(url)
const { stdout } = await spawnAsync(curlCmd, args, { maxBuffer: 10 * 1024 * 1024 })
```

**关键细节**：
- `spawnAsync` 需要 `import { spawn } from "child_process"` + 手动 `promisify`，或使用内置 Promise 包装
- `maxBuffer` 在 spawn 中可用，参数兼容
- 需要同时修复 `fetchWithPowerShell`（Windows 路径行 696-704），同样存在 shell 注入
- 测试：构造 `http://example.com/$(echo pwned)` 验证 spawn 不执行命令替换

**回滚风险**：极低。spawn 与 exec 对 curl 的输出捕获行为一致。

---

### F2 🔴 P0 — cron 每分钟全量执行（intel-heartbeat/route.ts + heartbeat-scheduler.ts）

**根因**：`dispatchHeartbeat` 无状态、不过滤 elapsed，每分钟返回全部 interval>0 的 Agent。cron 每分钟调用，每次执行 A1+A3+A5 并行 + A2×20 tick。

**修复方案**：让 cron 路径也使用有状态的调度逻辑。

```ts
// heartbeat-scheduler.ts — dispatchHeartbeat 增加 elapsed 过滤
export async function dispatchHeartbeat(
  packId = "industry-intelligence-v2",
): Promise<HeartbeatDispatchResult> {
  const manifest = loadIndustryManifest(packId)
  const bindings = getAgentBindings(manifest)
  const dispatched: HeartbeatDispatchItem[] = []
  const skipped: Array<{ agentId: string; reason: string }> = []

  const now = Date.now()
  for (const binding of bindings) {
    if (binding.heartbeatIntervalSec === 0) {
      skipped.push({ agentId: binding.agentId, reason: "user-initiated only" })
      continue
    }
    // ✅ 新增：elapsed 过滤
    const state = agentStates.get(binding.agentId)
    const intervalMs = binding.heartbeatIntervalSec * 1000
    if (state && (now - state.lastRunAt) < intervalMs) {
      skipped.push({ agentId: binding.agentId, reason: `间隔未到 (${Math.round((now - state.lastRunAt)/1000)}s / ${binding.heartbeatIntervalSec}s)` })
      continue
    }
    dispatched.push({ ... })
  }
  return { dispatched, skipped }
}
```

**同时**：cron route 增加并发锁防重叠。

```ts
// intel-heartbeat/route.ts — 防重叠
let cronRunning = false

export async function GET(request: Request): Promise<Response> {
  // ...
  if (cronRunning) {
    return NextResponse.json({ success: true, skipped: true, reason: "previous cron still running" })
  }
  cronRunning = true
  try {
    // ... 现有逻辑
  } finally {
    cronRunning = false
  }
}
```

**关键细节**：
- `agentStates` Map 在 cron 路径（serverless）每次请求重置，所以 cron 首次执行总是全量
- 在 Vercel cron 中，每次 invocation 是独立进程，`lastRunAt` 不会跨请求持久 → **需要改为 DB 持久化**
- 使用 `prisma.agentHeartbeat.upsert` 或复用现有 `agentStates` 的持久化层
- 短期方案：cron route 读完 `dispatchHeartbeat` 的返回后，通过 `agentStates` 写入 DB 时间戳，下次 cron 先读 DB 再决定
- 实际上，更简单的做法：在 cron route 执行前先查询 WorkflowRun 表中该 Agent 的最新 `startedAt`，如果 < intervalSec 则跳过

**最终简化方案**（推荐）：cron route 执行每个 Agent 前先查 DB 最近一次 WorkflowRun 的 `startedAt`，若距现在 < heartbeatIntervalSec 则跳过。这样就完全解耦了 cron 无状态与调度有状态之间的矛盾。

```ts
// 在 cron route 中，对每个 dispatched agent，执行前：
const lastRun = await prisma.workflowRun.findFirst({
  where: { agentId: item.agentId, status: { not: "running" } },
  orderBy: { startedAt: "desc" },
})
if (lastRun?.startedAt) {
  const elapsed = Date.now() - lastRun.startedAt.getTime()
  if (elapsed < item.heartbeatIntervalSec * 1000) {
    skipped.push({ agentId: item.agentId, reason: `间隔未到` })
    continue
  }
}
```

**回滚风险**：中。调度频率降低后仪表盘数据刷新变慢，需向用户说明。可用 `DISABLE_INTEL_AGENTS` 回退。

---

### F3 🔴 P0 — LLM 非流式调用无超时（llm-provider.ts）

**根因**：`callDeepSeekText`（行 387）、`callMiniMaxText`（行 442）、`callOpenAICompatText`（行 507）的 `fetch` 调用接受 `signal` 参数但所有调用方均不传入；`callAnthropicText`（行 639）不传 signal 但 SDK 有内置超时。

**修复方案**：每个非流式文本函数内部加默认 60s 超时（与 `callDeepSeekJson` 已有的模式一致）。

```ts
// callDeepSeekText — 在 fetch 前加：
const controller = new AbortController()
const timeoutId = setTimeout(() => controller.abort(), options.signal ? 120_000 : 60_000)
// 如果调用方传了 signal，则合并（任一触发即 abort）
if (options.signal) {
  options.signal.addEventListener("abort", () => controller.abort())
}
try {
  const res = await fetch(DEEPSEEK_CHAT_URL, {
    // ... 现有参数
    signal: controller.signal,  // 用内部 controller 替代外部 signal
  })
  // ...
} finally {
  clearTimeout(timeoutId)
}
```

**需要修改的函数**：
1. `callDeepSeekText`（行 380-429）
2. `callMiniMaxText`（行 435-478）
3. `callOpenAICompatText`（行 491-548）
4. `callZhipuText` / `callMoonshotText`（如果独立实现的话——目前它们走 `callOpenAICompatText`）
5. `callAnthropicText`（行 629-660）— 加 signal 支持即可，SDK 有内置超时

**不修改**：
- `callDeepSeekJson`（行 555）— 已有 60s 超时 ✅
- `callAnthropicStructured`（行 686）— 需检查是否有超时

**回滚风险**：极低。60s 对正常 LLM 响应绰绰有余；上游慢于 60s 时用户会收到"请求超时"而非无限挂起，后者明显更差。

---

### F4 🟠 P1 — SSRF 黑名单遗漏（github-connector.ts:246/555）

**根因**：两处 `isInternal` 正则遗漏 `169.254.169.254`、`0.0.0.0`、IPv6、CGNAT。`fetch-meta/route.ts` 已有 `checkSsrf` + `assertDnsResolvedSafe` 三层防护。

**修复方案**：统一复用已有能力。

```ts
import { checkSsrf, assertDnsResolvedSafe } from "@hermesclaw/openclaw-adapter/browser"

// 在 fetchWithCurl 和 executeConnector 中：
const staticCheck = checkSsrf(url)
if (!staticCheck.allowed) {
  throw new Error(`Access Denied: ${staticCheck.reason}`)
}
// 可选：对域名做 DNS 解析后二次检查（fetch-meta 模式）
const dnsCheck = await assertDnsResolvedSafe(parsedUrl.hostname)
if (!dnsCheck.safe) {
  throw new Error(`Access Denied: DNS resolved to internal IP`)
}
```

**评估**：`checkSsrf` 需要确认是否已包含云元数据地址。查看 `packages/openclaw-adapter/src/browser/` 中的实现——如果未包含则需同时补。

**回滚风险**：低。`checkSsrf` 仅比现有正则更严格，不会误拦合法外网 URL。

---

### F5 🟠 P1 — skills/install ZIP 命令注入 + zip-slip

**根因**：
1. `execSync('unzip -o -q \'${zipPath}\' ...')` — zipPath 含上传文件名，单引号可逃逸
2. `targetDir` 从 SKILL.md frontmatter `name` 拼接，可含 `../` 路径穿越
3. 解压后不校验落点

**修复方案**（分层）：

```ts
// 1. zipPath 安全化：用随机名替代用户文件名
const tmpDir = path.join(os.tmpdir(), `skill-install-${crypto.randomUUID()}`)
const safeZipPath = path.join(tmpDir, "upload.zip")
// 将上传的 zip 写入 safeZipPath（不含用户原始文件名）

// 2. 解压改用 spawn 参数数组：
import { spawnSync } from "child_process"
spawnSync("unzip", ["-o", "-q", safeZipPath, "-d", tmpDir], { timeout: 30000 })

// 3. skillName 校验：拒绝路径分隔符和特殊字符
const SAFE_NAME_RE = /^[a-zA-Z0-9_-]+$/
if (!SAFE_NAME_RE.test(skillName)) {
  return errorResponse(`skill name 包含非法字符: ${skillName}`, 400)
}
// name 长度限制
if (skillName.length > 64 || skillName.length < 1) {
  return errorResponse("skill name 长度需在 1-64 字符之间", 400)
}

// 4. 落点校验：所有解压文件必须在 targetDir 内
const targetDir = path.join(SKILLS_INSTALL_DIR, skillName)
for (const entry of fs.readdirSync(tmpDir, { recursive: true })) {
  const resolved = path.resolve(tmpDir, entry)
  if (!resolved.startsWith(path.resolve(tmpDir))) {
    throw new Error(`Zip-slip detected: ${entry}`)
  }
}
```

**回滚风险**：中。跨平台 unzip 命令行为差异（macOS/Linux/Windows）需三平台验证。

---

### F6 🟠 P1 — heartbeat-scheduler in-flight 去重

**根因**：`checkAndDispatch`（行 139）仅检查 elapsed，不检查 Agent 是否正在执行。`runAgent` 失败时 `lastRunAt` 不更新 → 每次 tick 都重派。

**修复方案**：

```ts
// AgentState 加 running 标志
interface AgentState {
  lastRunAt: number
  lastDurationMs: number
  runCount: number
  running: boolean  // ← 新增
  timer: ReturnType<typeof setInterval>
}

// checkAndDispatch 中：
if (elapsed >= intervalMs && !state.running) {
  state.running = true
  executeAgent(binding.agentId)
    .finally(() => { state.running = false })
    .catch(...)
}

// executeAgent 中：catch 后仍更新 lastRunAt
} catch (err) {
  // ... 日志 + 审计
  // ✅ 新增：失败也更新 lastRunAt，防止 10s 重试风暴
  const state = agentStates.get(agentId)
  if (state) {
    state.lastRunAt = Date.now()
    state.lastDurationMs = 0
  }
}
```

**回滚风险**：极低。仅添加保护性条件，不改变正常路径行为。

---

### F7 🟠 P1 — runAgent 异常 → WorkflowRun 卡 running

**根因**：`runAgent`（行 103-410）顶层无 try/catch。`runDag` 或中间步骤抛错 → 不执行 `workflowRun.update`（行 271）→ 状态永久 "running"（直到 5min timeout cron 兜底）。

**修复方案**：

```ts
export async function runAgent(input: AgentRunInput): Promise<AgentRunResult> {
  const { agentId, packId, workspaceId } = input
  const runId = `run-${agentId}-${Date.now()}`
  
  // ✅ 在创建 WorkflowRun 后立即注册 finally 清理
  let workflowRunCreated = false
  try {
    // ... 现有逻辑（创建 WorkflowRun、执行 DAG 等）
    workflowRunCreated = true
    
    // ... 成功路径的 workflowRun.update 移到 finally 之前
    
    return { ... }
  } catch (err) {
    logger.error("[AgentRunner] 执行异常", { agentId, runId, error: ... })
    // ✅ 失败时也更新 WorkflowRun 状态
    if (workflowRunCreated) {
      await prisma.workflowRun.update({
        where: { runId },
        data: {
          status: "failed",
          completedAt: new Date(),
          outputContext: JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          }),
        },
      }).catch(() => {}) // 不抛，确保 AuditLog 写入
    }
    
    await writeAuditLog({ action: "agent.run.failed", ... }).catch(() => {})
    
    return {
      agentId, runId,
      status: "failed",
      durationMs: Date.now() - startTime,
      nodeCount: 0,
      workflowRunId: runId,
    }
  }
}
```

**回滚风险**：低。仅添加异常处理分支，不改变成功路径。

---

## 四、P2 降级/延后项

| 原报告编号 | 问题 | 延后理由 |
|-----------|------|---------|
| P1-4 SSE cancel 泄漏 | 生产无沙盒，仅 dev 触发 | 固化后作为技术债跟踪 |
| P2-1 browser-vnc 独立 compose | 独立文件，不影响生产 compose | 加 TODO 注释即可 |
| P2-2 clear-cookies 0.0.0.0 | 同网络容器需先攻破一个才能利用 | P2 排期 |
| P2-3 code-executor 无沙箱 | 自述"无沙箱"，当前无 MEMBER 暴露路径 | P2 排期 |
| P2-4/5/6/7/8/9/10 | 各类鲁棒性/稳定性/版本锁定 | P2 排期 |

---

## 五、执行顺序与依赖

```
第 1 步（1h）：F1 RCE + F3 LLM 超时 + F4 SSRF
  ↑ 三个文件独立，可并行修复，都是低风险改动

第 2 步（45min）：F2 cron 全量 + F6 in-flight 去重 + F7 runAgent try/catch
  ↑ 这三个都在 agent-runtime 路径上，一起改一起测

第 3 步（30min）：F5 skills/install ZIP
  ↑ 风险最高（跨平台），最后修

第 4 步（30min）：全量复验
  - pnpm typecheck（13/13）
  - pnpm test:kernel（216/216 ← F7 改后需更新 search-routing 断言）
  - pnpm test:boundary（7 passed）
  - 手工验证：curl 构造恶意 URL 验证 RCE 已关闭
```

---

## 六、复验检查清单

修复全部完成后，逐项验证：

- [ ] `pnpm typecheck` — 13/13 通过
- [ ] `pnpm test:kernel` — 216/216 通过（需同步修复 `search-routing.test.ts:142` 断言）
- [ ] `pnpm test:boundary` — 7 passed, 34 tests 全绿
- [ ] RCE 验证：`curl -X POST ... -d '{"url":"http://example.com/$(id)"}'` → 不执行命令
- [ ] SSRF 验证：`http://169.254.169.254/latest/meta-data/` → 拒绝
- [ ] LLM 超时验证：模拟上游不响应 → 60s 后抛超时错误
- [ ] cron 频率验证：观察日志确认每分钟 dispatch 数从 4 降到按 interval 触发
- [ ] ZIP 安全验证：上传含 `'` 文件名的 zip → 拒绝/安全处理
- [ ] runAgent 异常验证：模拟 skill 抛错 → WorkflowRun 状态 "failed"
- [ ] 生产 compose 启动验证：`docker-compose -f docker/docker-compose.prod.yml up` → 健康检查通过

---

## 七、固化操作（修复完成后）

与审查报告 §9 一致：

1. `git tag -a v3.00.18.09-mvp-freeze -m "MVP 固化版本：P0/P1 安全与稳定性修复后"`
2. 分支保护：`V3.00.18.09-MVP` 禁止直接 push，仅接收 hotfix PR
3. 写 `docs/rollback-mvp-v3.00.18.09.md` 回滚预案
4. 部署固化版本到独立 tag，迭代版本基于 `main` 开发

---

*计划生成：2026-08-12 · 基于审查报告代码级复核*
