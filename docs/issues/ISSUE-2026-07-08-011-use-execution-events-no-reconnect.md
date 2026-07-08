# ISSUE-2026-07-08-011: useExecutionEvents WebSocket 完全无重连

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（SSE/并发时序扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/hooks/useExecutionEvents.ts`
> **违反契约**: AGENTS.md §3.1 ExecutionEvent 契约、§3.2 任务真相与执行真相

---

## 1. 问题描述

### 1.1 现象

`useExecutionEvents` hook 创建 WebSocket 连接后仅设置 `onmessage` 与 `onerror`，无任何重连逻辑、无心跳、无退避。任何网络抖动都会导致后续 ExecutionEvent 永久丢失。

### 1.2 证据

```ts
// apps/web/src/hooks/useExecutionEvents.ts:1-31
const ws = new WebSocket(`${wsUrl}/ws/tasks/${taskId}/events`);
ws.onmessage = (msg) => { appendEvent(event); };
ws.onerror = (err) => { console.error("WS error", err); };
return () => { ws.close(); };
```

### 1.3 影响

- 执行真相在断流期间不可见。
- `eventStreamStatus`、`receiptCompleteness`、`auditTraceId` 在断流期间全部无法保证。
- `wsUrl` 默认 `ws://localhost:3000`，生产未配置则直连 localhost。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/hooks/useExecutionEvents.ts:1-31`

### 2.2 缺失点

1. 无 reconnect 逻辑。
2. 无心跳 / ping-pong。
3. `onerror` 仅 console.error，不通知用户、不写 AuditLog、不退化轮询。
4. `wsUrl` 无生产环境校验。

---

## 3. 违反的契约条款

### AGENTS.md §3.1

> 核心契约对象包括 `ExecutionEvent`。

### AGENTS.md §3.2

> OpenClaw 是 Execution Truth Source：动作是否执行、执行到哪一步、设备 / 连接器在线状态。

---

## 4. 修复方案（建议）

### 4.1 方案 A：实现重连 + 心跳 + 退化轮询（推荐）

1. 实现指数退避重连（参考 `use-openclaw-stream.ts`）。
2. 增加心跳 / ping-pong，检测 TCP 半开连接。
3. WebSocket 连接失败或断开后，退化到 HTTP 轮询 `/api/workflow-runs/[id]/status`。
4. 断流期间 UI 明确提示"连接中断，数据可能过期"。
5. `wsUrl` 缺失或包含 localhost 时，生产环境禁用 WebSocket 并仅使用轮询。

### 4.2 修复范围估计

- `apps/web/src/hooks/useExecutionEvents.ts`
- `apps/web/src/app/workspace/runs/[id]/page.tsx`（UI 状态提示）
- 相关测试

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（执行事件流） |
| 安全风险 | 高（断流期间状态不可见） |
| 合规风险 | 极高（§3.2 Execution Truth Source） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §3.1、§3.2
- **相关代码**: `apps/web/src/hooks/useExecutionEvents.ts:1-31`

---

## 7. 验收标准

- [ ] WebSocket 断开后自动重连
- [ ] 重连采用指数退避
- [ ] 心跳 / ping-pong 检测半开连接
- [ ] 断流期间退化到 HTTP 轮询
- [ ] UI 明确展示 eventStreamStatus（connected / reconnecting / disconnected）
- [ ] 生产环境未配置 wsUrl 时不直连 localhost
