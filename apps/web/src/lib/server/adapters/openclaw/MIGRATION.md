# OpenClaw Adapter 兼容层迁移状态（M11.2 #3 + #7）

> 记录 `apps/web/src/lib/server/adapters/openclaw/` 目录下各 ad-hoc 文件的迁移状态，
> 区分哪些文件已 deprecated、哪些仍持有真实实现。
>
> 最后更新：2026-07-07（M11.2 #7 任务）

---

## 1. 目录背景

按 `CLAUDE.md §3.2` 与 `§3.3`，OpenClaw Runtime 适配器已完整迁移至
`packages/openclaw-adapter/`（共享 package）。当前
`apps/web/src/lib/server/adapters/openclaw/` 是兼容层（**re-export + 残留实现**），
计划在 **2026-07-01** 前删除（已延期至 2026-08-01）。本文件记录每个文件当前状态，
供迁移 / 重构时参考。

---

## 2. 文件清单与状态

| 文件 | 状态 | 持有实现？ | 外部 import 数 | 迁移目标 |
|------|------|------------|----------------|----------|
| `index.ts` | DEPRECATED 兼容层 | 否（仅 re-export） | 多 | 删除（让外部直接 import `@hermesclaw/openclaw-adapter`） |
| `client.ts`（`openclawClient`） | DEPRECATED（**仍持有实现**） | 是 | 2（skill-executor.ts + test） | 等 skill-executor.ts 迁移完成后删除 |
| `event-emitter.ts` | DEPRECATED 兼容层 | 否（全部 re-export） | 多（通过 index.ts） | 删除 |
| `execution-bus.ts` | **DEPRECATED（仍持有 dispatchTaskEnvelope 实现）** | 是 | 1（仅测试/历史调用） | M4.2+ 迁移至 `createOpenClawAdapter().dispatch()` |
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

### 3.1 `execution-bus.ts` —— 暂留

```ts
/**
 * ⚠️ DEPRECATED — 兼容层，已迁移至 @hermesclaw/openclaw-adapter
 *
 * - subscribeExecutionEvents / emitBusEvent 现 re-export 自 @hermesclaw/openclaw-adapter
 * - dispatchTaskEnvelope 暂留（含 HTTP connector + audit 域逻辑），将于 2026-07-01 前迁移
 */
```

**不修改**。`dispatchTaskEnvelope` 仍持有实现（含 HTTP connector 调用 + 预执行审计），完全迁移需要将
HTTP connector 调用、AuditLog 写入、ExecutionEvent 广播整合到
`@hermesclaw/openclaw-adapter` 的 `dispatch()` 实现里。该迁移在 M4.2+ 排期，
不在本任务（M11.2 #3）范围。

### 3.2 `gateway-client.ts` —— 保留

- 角色：OpenClaw Gateway CLI Bridge 适配层（spawnSync openclaw CLI 子进程）
- 无 DEPRECATED 标识，是 channels/device/mcp 路由的底层依赖
- **不会迁移**，因为 OpenClaw Gateway 是外部系统，CLI 调用层属于 apps/web 集成层职责

### 3.3 `channel-config.ts` —— 保留（M11.2 #1 已重写）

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
src/lib/server/workflow/skill-executor.ts:34          → @/lib/server/adapters/openclaw/client
src/lib/server/workflow/__tests__/skill-executor.test.ts:13,28  → @/lib/server/adapters/openclaw/client
src/lib/server/__tests__/cli-credential-security.test.ts:107,121,134 → gateway-client
src/lib/server/__tests__/m6b-core-e2e.test.ts:19      → execution-event-adapter
src/lib/server/__tests__/m6b-execution-event-adapter.test.ts:92,263,323  → execution-event-adapter
src/lib/server/adapters/__tests__/openclaw-contract-pact.test.ts:12,16 → mock + types
src/lib/server/adapters/dashboard/event-emitter.ts:5 （注释引用）
```

---

## 5. 后续动作（不在 M11.2 #3 范围）

1. **M11.3+**：把 `client.ts`（`openclawClient`）迁移至 `@hermesclaw/openclaw-adapter`，同步迁移 `skill-executor.ts`。
2. **M11.4+**：删除 `index.ts` / `event-emitter.ts` / `types.ts` 的 re-export 兼容层。
3. **M4.2+**：把 `execution-bus.ts` 的 `dispatchTaskEnvelope` 拆解到 `createOpenClawAdapter().dispatch()` + 路由层 AuditLog。
4. **保留**：`gateway-client.ts` / `channel-config.ts` / `device-pairing.ts` / `mcp-registry.ts` / `execution-event-adapter.ts` / `mock.ts`（属于 OpenClaw 集成层职责）。

---

## 6. 验证状态

- 修改记录：
  - 2026-07-07：新建本文件（M11.2 #3 任务）
- 后续每次兼容层迁移需在此文件追加记录。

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
