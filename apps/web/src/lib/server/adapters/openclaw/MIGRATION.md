# OpenClaw Adapter 兼容层迁移状态（M11.2 #3 + #7 + v3.44.08-dev 收尾）

> 记录 `apps/web/src/lib/server/adapters/openclaw/` 目录下各 ad-hoc 文件的迁移状态，
> 区分哪些文件已 deprecated、哪些仍持有真实实现。
>
> 最后更新：2026-07-13（v3.44.08-dev OpenClaw 翼物理迁移收尾）

---

## 1. 目录背景

按 `CLAUDE.md §3.2` 与 `§3.3`，OpenClaw Runtime 适配器已完整迁移至
`packages/openclaw-adapter/`（共享 package）。当前
`apps/web/src/lib/server/adapters/openclaw/` 是兼容层（**re-export + 残留实现**），
计划在 **2026-08-01** 前删除（仅 re-export shim 部分）。

**v3.44.08-dev 修正**：经 UIRR 审查（决策 #009），部分文件原标注为"DEPRECATED 兼容层"
是错误的——它们实际是 Hermes Kernel 编排层（含 skill 路由 / guardrail / audit 编排逻辑），
不应迁移到 packages。本次修正标注。

---

## 2. 文件清单与状态（v3.44.08-dev 修正版）

| 文件 | 状态 | 持有实现？ | 外部 import 数 | 迁移目标 |
|------|------|------------|----------------|----------|
| `index.ts` | DEPRECATED 兼容层 | 否（仅 re-export） | 多 | 删除（让外部直接 import `@hermesclaw/openclaw-adapter`） |
| `client.ts`（`openclawClient`） | **Hermes Kernel 编排层（保留）** | 是 | 2（skill-executor.ts + test） | **不迁移**：含 skill vs http 路由决策，属 Hermes Kernel 编排职责 |
| `event-emitter.ts` | DEPRECATED 兼容层 | 否（100% re-export）| 多（通过 index.ts） | 删除（v3.44.08-dev 已完成 shim 化） |
| `execution-bus.ts` | **Hermes Kernel 编排层（保留）** | 是（dispatchTaskEnvelope）| 1（仅测试/历史调用） | **不迁移**：含 guardrail + audit + http-connector 编排，属 Hermes Kernel 编排职责 |
| `gateway-client.ts` | **保留**（无 DEPRECATED 标识） | 是 | 5+（routes/cli-credential-security） | 保留（OpenClaw Gateway CLI Bridge 适配层） |
| `channel-config.ts` | **保留**（M6b 重写后） | 是 | 4（routes） | 保留（Channel 配置适配层） |
| `device-pairing.ts` | 保留 | 是 | （注释引用） | 保留（Device 配对适配层） |
| `mcp-registry.ts` | 保留 | 是 | （M6b 引入） | 保留（MCP Server 注册表适配层） |
| `execution-event-adapter.ts` | 保留 | 是 | 3（tests + 注释） | 保留（Gateway 事件 → ExecutionEvent 映射） |
| `local-executor.ts` | 保留 | 是 | （旧版本地 LLM 执行） | 保留或迁移（看未来 LLM Provider 拆分计划） |
| `mock.ts` | 保留 | 是 | 1（client.ts） | 保留（OpenClaw Mock 实现） |
| `types.ts` | DEPRECATED 兼容层 | 否（全部 re-export） | 多（通过 index.ts） | 删除 |
| `channels/types.ts` | 保留 | 是 | 1（webhook/[channel]/route.ts） | 保留 |
| `channels/feishu-channel.ts` | 保留 | 是 | 1 | 保留 |
| `channels/wecom-channel.ts` | 保留 | 是 | 1 | 保留 |

---

## 3. 关键文件说明

### 3.1 `execution-bus.ts` —— Hermes Kernel 编排层（v3.44.08-dev 修正）

**原标注**（M11.2 #3）：DEPRECATED 兼容层，dispatchTaskEnvelope 将迁移至 `createOpenClawAdapter().dispatch()`。

**v3.44.08-dev 修正**：经 UIRR 审查（决策 #009），`dispatchTaskEnvelope` 实际是
**Hermes Kernel 编排逻辑**，包含：
- `validateTaskAutomationLevel(envelope)` guardrail 校验
- `writeAuditLog({ action: 'task.dispatch' })` 审计写入
- `executeHttpConnector(lease, ...)` 连接器调用
- ExecutionEvent 广播 + ExecutionSummary 构造

而 packages 的 `dispatchTask` 是纯执行传输层（只做事件广播 + executor 回调委托），
**不含 guardrail/audit/connector 编排**。两者职责不同，不能简单替换。

**结论**：`dispatchTaskEnvelope` 保留在 apps/web，归类为 Hermes Kernel 编排层。
`subscribeExecutionEvents` / `emitBusEvent` 继续 re-export 自 packages。

### 3.2 `client.ts` —— Hermes Kernel 编排层（v3.44.08-dev 修正）

**原标注**（M11.2 #3）：DEPRECATED，等 skill-executor.ts 迁移完成后删除。

**v3.44.08-dev 修正**：经 UIRR 审查，`OpenClawClient.executeTask(envelope)` 实际是
**编排层**，包含：
- `isSkill = envelope.actionType.startsWith('skill.')` 路由判断
- skill 任务 → `executeTaskLocally`（调 `local-executor.ts`，含 prisma/llm-provider 依赖）
- 非 skill 任务 → HTTP `/tasks/execute`
- 构造 `ActionReceipt` 返回

而 packages 的 `OpenClawHttpClient.executeTask(req)` 是纯 HTTP 客户端，
**不含 skill 路由**。两者职责不同。

**结论**：`OpenClawClient` 保留在 apps/web，归类为 Hermes Kernel 编排层。
`skill-executor.ts` 保持 `import { openclawClient } from '@/lib/server/adapters/openclaw/client'` 不变。

### 3.3 `event-emitter.ts` —— v3.44.08-dev 已完成 shim 化

**本次任务**：`emitOpenClawEvent` / `emitWorkflowEvent` 两个兼容层转换函数
已从 apps/web 迁移到 `packages/openclaw-adapter/src/event-emitter.ts`。

apps/web 的 `event-emitter.ts` 现在 100% re-export shim，无任何本地实现。
可在 2026-08-01 删除（让外部直接 import `@hermesclaw/openclaw-adapter`）。

### 3.4 `gateway-client.ts` —— 保留

- 角色：OpenClaw Gateway CLI Bridge 适配层（spawnSync openclaw CLI 子进程）
- 无 DEPRECATED 标识，是 channels/device/mcp 路由的底层依赖
- **不会迁移**，因为 OpenClaw Gateway 是外部系统，CLI 调用层属于 apps/web 集成层职责

### 3.5 `channel-config.ts` —— 保留（M11.2 #1 已重写）

- M11.2 #1 任务中已重写，让它能复用，与 `gateway-client.ts` 组合使用
- **不是** deprecated 候选，是 Channel 适配层的入口

---

## 4. 外部 import 引用清单（apps/web/src/）

```text
# 仍持有实现 + 仍被使用
src/app/api/openclaw/channels/[channel]/route.ts:10   → @/lib/server/adapters/openclaw/gateway-client
src/app/api/openclaw/channels/[channel]/route.ts:11   → @/lib/server/adapters/openclaw/channel-config
src/app/api/openclaw/channels/__tests__/channels-route.test.ts:19  → @/lib/server/adapters/openclaw/gateway-client
src/app/api/openclaw/channels/route.ts:13             → @/lib/server/adapters/openclaw/gateway-client
src/app/api/openclaw/channels/route.ts:18             → @/lib/server/adapters/openclaw/channel-config
src/app/api/openclaw/channels/send/route.ts:11        → @/lib/server/adapters/openclaw/gateway-client
src/app/api/openclaw/channels/send/route.ts:14        → @/lib/server/adapters/openclaw/channel-config
src/app/api/openclaw/channels/webhook/[channel]/route.ts:25-27 → channels/{types,feishu-channel,wecom-channel}
src/lib/server/openclaw-approval-gate.ts:48           → @/lib/server/adapters/openclaw/gateway-client
src/lib/server/workflow/skill-executor.ts:37          → @/lib/server/adapters/openclaw/client
src/lib/server/workflow/__tests__/skill-executor.test.ts:13,28  → @/lib/server/adapters/openclaw/client
src/lib/server/__tests__/cli-credential-security.test.ts:107,121,134 → gateway-client
src/lib/server/__tests__/m6b-core-e2e.test.ts:19      → execution-event-adapter
src/lib/server/__tests__/m6b-execution-event-adapter.test.ts:92,263,323  → execution-event-adapter
src/lib/server/adapters/__tests__/openclaw-contract-pact.test.ts:12,16 → mock + types
src/lib/server/adapters/dashboard/event-emitter.ts:5 （注释引用）
```

---

## 5. 后续动作

1. **M11.4+**：删除 `index.ts` / `event-emitter.ts` / `types.ts` 的 re-export 兼容层（让外部直接 import `@hermesclaw/openclaw-adapter`）。
2. **保留**：`client.ts` / `execution-bus.ts`（Hermes Kernel 编排层，不迁移）。
3. **保留**：`gateway-client.ts` / `channel-config.ts` / `device-pairing.ts` / `mcp-registry.ts` / `execution-event-adapter.ts` / `mock.ts` / `local-executor.ts`（OpenClaw 集成层职责）。

---

## 6. 验证状态

- 修改记录：
  - 2026-07-07：新建本文件（M11.2 #3 任务）
  - 2026-07-13（v3.44.08-dev）：OpenClaw 翼物理迁移收尾
    - `event-emitter.ts` 完成 100% shim 化（emitOpenClawEvent/emitWorkflowEvent 迁移到 packages）
    - `client.ts` / `execution-bus.ts` 修正标注为 Hermes Kernel 编排层（保留）
    - UIRR 决策 #009 记录于 docs/upstream-decisions.md
- 后续每次兼容层迁移需在此文件追加记录。

### 6.1 v3.44.08-dev 回归验证（2026-07-13 完成）

**方法**：git stash 迁移文件 → rebuild package → 运行测试 → git stash pop → rebuild → 运行测试，对比两次结果。

**结果**：迁移前后测试结果完全一致，**0 回归**。

| 测试文件 | 迁移前 | 迁移后 | 结论 |
|----------|--------|--------|------|
| `event-emitter.test.ts` | 4/4 ✅ | 4/4 ✅ | 迁移目标，通过 |
| `openclaw-contract-pact.test.ts` | 5/5 ✅ | 5/5 ✅ | 契约一致 |
| `execution-event-bus-routing.test.ts` | ✅ | ✅ | 无回归 |
| `openclaw-dispatch-task-evidence.test.ts` | ✅ | ✅ | 无回归 |
| `skill-executor.test.ts` | ✅ | ✅ | 无回归 |
| `execution-bus.test.ts` | 2 failed | 2 failed | **预存失败**（非迁移引入） |
| `channel-config.test.ts` | 5 failed | 5 failed | **预存失败**（非迁移引入） |

**预存失败根因**（与本次迁移无关）：
- `execution-bus.test.ts`：测试数据库缺少 ConnectorLease 记录，`executeHttpConnector` 抛
  `"Channel http-connector has no active ConnectorLease"` 错误，导致事件链从
  started+completed+summary(3) 降级为 started+failed(2)
- `channel-config.test.ts`：openclaw CLI 不可用导致 ChannelConfigAdapter 返回
  `unconfigured` 而非 `healthy`（已知环境问题，详见 project_memory）

---

## 7. DevicePairingAdapter 边界（M11.2 #6 文档化）

**当前状态**：DevicePairingAdapter 已实现 8 个方法（pairDevice / approveDevice /
rejectDevice / removeDevice / rotateToken / revokeToken / listDevices / getDevice），
但无 API 路由 / 前端 UI / 生产业务调用方。属于 M11 报告 C.9.1
"Adapter 已实现但无业务调用方"模式。

**为什么无业务调用方是设计而非缺陷**：
- CLI bridge 阶段 device 配对走 `openclaw-approval-gate.ts:310` 的 `revokeDevice()`
  直接拼 CLI 绕过 adapter（设计决策）
- 该实现是 M11 阶段有意保持简单（避免引入 device 一等公民模型）
- 完整 device 配对流程（含 QR Code / 审批 / 前端 UI）是 M12 议题

**易混淆边界**：
- `/api/openclaw/checkin` 路由：移动端 PWA 心跳上报，与 device pairing 无关
- `/api/settings/security`：NextAuth Session 列表，不是 OpenClaw Device 列表
- `openclaw-approval-gate.revokeDevice`：直接拼 CLI 而不调 adapter.removeDevice（设计决策）

**M12 待办**：
- `/api/openclaw/devices` 路由（listDevices / pairDevice / approveDevice /
  rejectDevice / removeDevice）
- `/workspace/settings/devices` 前端 UI（QR Code 扫描 + 审批列表）
- Prisma Device / DevicePairing 模型（独立于 `OpenClawDeliverySession.deviceId` 列）

---

## 8. MCPRegistryAdapter ↔ Capability Registry 打通（M12 议题）

**当前状态**：MCPRegistryAdapter 已实现 6 个方法（listServers / getServer /
listServerStatus / addServer / removeServer / probeServer），但无 API 路由 /
前端 UI / 业务调用方 / 与 Capability Registry 打通。属于 M11 报告 C.9.2
"Adapter 已实现但无业务调用方"模式。

**M11.2 #7 修复（本次任务）**：

- 6 个方法从 `gateway.call("mcp/xxx", params)` 双参/三参调用改为委托给
  GatewayClient 已有的具体 CLI 桥接方法（listMCPServers / showMCPServer /
  mcpStatus / addMCPServer / removeMCPServer / probeMCPServer），消除 4 处
  TS2554 编译错误（tsc-full.txt:58-61）。
- `execOpenClaw` options 扩展支持 `timeoutMs`（向后兼容，默认仍为
  `this.timeoutMs`），用于 `probeMCPServer(name, probeTimeoutMs)` 透传 30000ms
  默认超时。
- `addMCPServer` 的 env 通过 `OPENCLAW_MCP_SERVER_ENV` JSON 字符串注入
  `options.env`，不出现于 argv（与 #1 channel-config / #6 device-pairing
  凭据安全模式完全对齐）。

**为什么不补打通**：

- `packages/event-contracts/src/capability-registration.ts:6` `CapabilityTypeSchema`
  缺 `mcp` 枚举值（当前：`skill` / `connector` / `workflow` / `tool` / `channel` /
  `device`），打通需先扩展 schema 与 Prisma `CapabilityVersion.capabilityType`
  列（CLAUDE.md §2.2 Contract-First 强制）。
- 属于 M12 议题，本阶段不做。

**M12 待办**：

- 扩展 `CapabilityTypeSchema` 加 `"mcp"` + Prisma migration
- `/api/openclaw/mcp` 路由（list / show / add / remove / probe / status）
- `/workspace/settings/mcp-servers` 前端 UI
- MCPRegistryAdapter ↔ CapabilityRegistry.registerCapability 桥接
