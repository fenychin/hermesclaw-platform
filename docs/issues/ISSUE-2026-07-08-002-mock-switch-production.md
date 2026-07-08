# ISSUE-2026-07-08-002: HERMES_USE_MOCK / OPENCLAW_USE_MOCK 可在生产环境激活假执行

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（环境逃逸通道扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/lib/server/config/adapter-config.ts`、`apps/web/src/lib/server/adapters/hermes/client.ts`
> **违反契约**: AGENTS.md §3.2 任务真相与执行真相、§9.2 Mock 解耦约定

---

## 1. 问题描述

### 1.1 现象

`HERMES_USE_MOCK=true` 或 `OPENCLAW_USE_MOCK=true` 可在生产环境激活 Mock 模式，使 Hermes/OpenClaw API 调用返回假数据，绕过真实执行链路。Mock 层会构造虚假的 ExecutionEvent、TaskResult，且不写入真实审计。

### 1.2 证据

```ts
// apps/web/src/lib/server/config/adapter-config.ts:17-19,29-31
useMock: process.env.HERMES_USE_MOCK === 'true' || process.env.NODE_ENV === 'development',
// 同理 OPENCLAW_USE_MOCK
```

```ts
// apps/web/src/lib/server/adapters/hermes/client.ts:47-49
if (process.env.HERMES_USE_MOCK === 'true') return true
if (process.env.HERMES_USE_MOCK === 'false') return false
return process.env.NODE_ENV === 'development'
```

### 1.3 影响

- 生产环境可静默切换到假执行模式，违反 OpenClaw 是 Execution Truth Source 的契约。
- 虚假 ExecutionEvent 与 TaskResult 污染系统状态，无真实审计留痕。
- 无 `mock.activated.in.production` 审计告警。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/lib/server/config/adapter-config.ts:17-19,29-31`
- `apps/web/src/lib/server/adapters/hermes/client.ts:47-49`

### 2.2 缺失点

Mock 开关检查未与 `NODE_ENV !== 'production'` 绑定，生产环境可被显式激活。

---

## 3. 违反的契约条款

### AGENTS.md §3.2

> OpenClaw 是 Execution Truth Source：动作是否执行、执行到哪一步、设备 / 连接器在线状态。

### AGENTS.md §9.2

> Mock 发生器位于 OpenClaw 层，仅负责模拟事件发射，不触及 Hermes 策略或业务逻辑；仅当 `startHeartbeatScheduler(packId, enableMock=true)` 时触发。

---

## 4. 修复方案（建议）

### 4.1 方案 A：生产环境强制禁用 Mock（推荐）

1. 所有 `useMock` 判定增加 `&& process.env.NODE_ENV !== 'production'`。
2. 生产启动时若检测到 `HERMES_USE_MOCK=true` 或 `OPENCLAW_USE_MOCK=true`，拒绝启动并写入 AuditLog。

### 4.2 修复范围估计

- `apps/web/src/lib/server/config/adapter-config.ts`
- `apps/web/src/lib/server/adapters/hermes/client.ts`
- 其他所有 `HERMES_USE_MOCK` / `OPENCLAW_USE_MOCK` 引用点
- `apps/web/src/lib/env.ts`（纳入校验）

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（Mock 数据替代真实执行） |
| 安全风险 | 极高（执行真相可被伪造） |
| 合规风险 | 极高（§3.2、§9.2） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §3.2、§9.2
- **相关代码**: `apps/web/src/lib/server/config/adapter-config.ts`、`apps/web/src/lib/server/adapters/hermes/client.ts`

---

## 7. 验收标准

- [ ] 生产环境 `HERMES_USE_MOCK=true` 不会激活 Mock
- [ ] 生产环境 `OPENCLAW_USE_MOCK=true` 不会激活 Mock
- [ ] 生产启动时检测到上述变量为 true 拒绝启动
- [ ] 开发环境仍可正常启用 Mock
