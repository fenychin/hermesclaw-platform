# ORRIX OS 第三方集成兼容性与稳定性规范（智慧大脑）

> 适用：Skill / Connector / MCP Server / 外部插件（Plugin）接入「智慧大脑」。
> 目标：**动态 Harness 的根本要求** —— 第三方接口再不可控，底座行为也必须可预期、可降级、可观测。

## 1. 接入契约（强制）

任何第三方描述符（manifest / descriptor / registry 条目）必须先通过结构校验：

```ts
import { validateIntegrationDescriptor } from "@/lib/server/integrations/resilience"
const result = validateIntegrationDescriptor(descriptor)
if (!result.ok) throw new Error(result.errors.join("; "))
```

| 字段 | 规则 |
|---|---|
| `id` | `[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}`，全局唯一 |
| `name` | 必填，非空 |
| `version` | semver（`x.y.z`） |
| `kind` | `skill` / `connector` / `mcp` / `plugin` |
| `endpoint` / `command` | connector 必须 endpoint；MCP 必须 command 或 endpoint |

版本兼容：包/插件 manifest 继续使用 `compatibleOsVersion` + `compatibleRuntimeApi` 区间；不在区间内拒绝安装。

## 2. 稳定性三件套（强制）

```ts
import { runIntegrationCall } from "@/lib/server/integrations/resilience"

const result = await runIntegrationCall("connector.http", () => doCall(), {
  key: "connector.http:<id>",
  timeoutMs: 15_000,      // 必须有上限
  retries: 1,             // 仅可重试错误
  backoffMs: 200,         // 指数退避 + 抖动
  failureThreshold: 5,    // 连续失败熔断
  cooldownMs: 30_000,
})
```

| 能力 | 行为 |
|---|---|
| 超时 | 超时抛 `INTEGRATION_TIMEOUT`（可重试），禁止永久 pending |
| 重试 | 网络错误/超时/429/5xx 可重试；4xx/校验失败不重试 |
| 熔断 | 连续失败达阈值后短路 `INTEGRATION_CIRCUIT_OPEN`，冷却后半开放行 |
| 状态 | `listCircuitStates()` 供健康页/运维查看 |

## 3. 健康与可观测

`GET /api/integrations/health`（VIEWER，只读、无外网调用）返回：

- `connectors`：total / byStatus / byHealth
- `skills`：total / bySource（BUILTIN/CUSTOM/EXTERNAL）/ byStatus
- `mcp`：servers / ok / failed / lastCheckedAt（来自 `McpHealthCheck` 最新记录）
- `circuits`：当前熔断状态
- `externalPlugins.installedSkills`：外部插件技能数
- `status`：`ok | degraded | unknown`；DB 不可用时返回 unknown，不抛 500

前端面板：`/settings/integrations-health`（adminOnly，只读）展示连接器/技能/MCP/外部插件与熔断器状态。

## 4. 各类第三方接口要求

### 4.1 Connector
- endpoint 必须 HTTPS（本地开发可 http）；
- 凭据只经 Secret/环境变量注入，写入日志前脱敏；
- 写操作必须走自动化门禁（L2+ 审批）；失败返回三段式错误；
- 心跳/健康写入 `Connector.health` 与 `lastHeartbeatAt`。

### 4.2 Skill
- 外部安装技能标记 `source=EXTERNAL`，保留 `skillMdContent`/`zipPath` 以便审计回滚；
- 导入前校验 SKILL.md frontmatter（name/description/version）；
- 技能执行超时与错误统一经 `runIntegrationCall`，不允许透传裸异常到对话。

### 4.3 MCP Server
- 注册面仅 ADMIN；仅执行注册表中已登记配置，不接受对话侧传 command；
- `initialize` / `tools/list` / `tools/call` 均有超时（默认 20s/60s）；
- 破坏性工具名（delete/destroy/drop…）MVP 硬拦截；
- 凭据仅注入子进程 env，不写日志/审计；
- 失败静默跳过并记录 `McpHealthCheck`，不得阻断对话主链路。

### 4.4 外部插件（Plugin）
- 安装前校验 descriptor + 版本区间 + 来源信任级别；
- README 抓取/仓库访问必须有超时与候选降级（raw → api）；
- 插件技能注入后标记 EXTERNAL，支持卸载与幂等重装；
- 禁止在插件安装路径执行任意脚本（Phase 2 走沙箱）。

## 5. DoD 清单

- [ ] descriptor 通过 `validateIntegrationDescriptor`
- [ ] 所有外部 I/O 经 `runIntegrationCall`（或显式 timeout）
- [ ] 失败语义可预期：超时/可重试/不可重试/熔断 四类
- [ ] 健康快照 `GET /api/integrations/health` 可读取
- [ ] 凭据不出现在日志、审计、返回值
- [ ] MCP/Connector 写操作仍有审批与审计
- [ ] 更新 `docs/spec/base-sync-log.md`（涉及 A 类改动时）

## 6. 参考实现

- `apps/web/src/lib/server/integrations/resilience.ts`
- `apps/web/src/lib/server/integrations/integration-health-service.ts`
- `apps/web/src/app/api/integrations/health/route.ts`
- MCP 执行：`apps/web/src/lib/server/mcp-executor.ts`
- 外部插件：`apps/web/src/lib/server/external-plugin-adapter.ts`
