# ISSUE-2026-07-08-001: DEV_BYPASS_AUTH 可在生产环境绕过全部认证

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（环境逃逸通道扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/middleware.ts`、`apps/web/src/lib/workspace.ts`
> **违反契约**: AGENTS.md §6.1 RBAC 与租户边界、§6.3 主会话与 Sandbox

---

## 1. 问题描述

### 1.1 现象

`isDevAuthBypassEnabled()` 函数仅检查 `process.env.DEV_BYPASS_AUTH === "true"`，未增加 `process.env.NODE_ENV === "development"` 门禁。只要设置 `DEV_BYPASS_AUTH=true`，生产环境下以下 13 类路由全部免认证放行：
- `/api/chat`
- `/api/hermes/task`
- `/api/conversations`
- `/api/intelligence/skill-test`
- `/api/v1/sandbox`
- `/api/v1/harness`
- `/api/v1/audit`
- `/api/tasks/dispatch`
- `/api/connectors`
- `/api/openclaw`
- 等

### 1.2 证据

```ts
// apps/web/src/middleware.ts:49
function isDevAuthBypassEnabled(): boolean {
  return process.env.NODE_ENV === "development" || process.env.DEV_BYPASS_AUTH === "true";
}
```

```ts
// apps/web/src/lib/workspace.ts:61
function isDevAuthBypassEnabled(): boolean {
  return process.env.NODE_ENV === "development" || process.env.DEV_BYPASS_AUTH === "true";
}
```

### 1.3 影响

- 生产环境任何获取 `DEV_BYPASS_AUTH=true` 配置的人可完全绕过认证，访问所有治理与执行 API。
- 违反 AGENTS.md §6.3 "非主会话默认运行于 sandbox，只能使用经过 allowlist 的工具"。
- 无 `dev.bypass.activated` 审计告警，异常配置无法被追溯。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/middleware.ts:49`
- `apps/web/src/lib/workspace.ts:61`

### 2.2 缺失点

环境变量检查为单一条件（OR），未对生产环境做双重校验。

---

## 3. 违反的契约条款

### AGENTS.md §6.1

> 所有 Workspace 和 Industry Pack 的管理操作必须在 RBAC 体系下完成。多租户部署必须在配置层显式声明租户隔离策略。

### AGENTS.md §6.3

> 非主会话默认运行于 sandbox（容器、远程节点或受限环境），只能使用经过 allowlist 的工具。不允许通过 OpenClaw 的 channel 配置直接为第三方用户开启与主会话等价的权限。

---

## 4. 修复方案（建议）

### 4.1 方案 A：双重门禁（推荐）

1. 将两处 `isDevAuthBypassEnabled()` 改为：
   ```ts
   function isDevAuthBypassEnabled(): boolean {
     return process.env.NODE_ENV === "development" && process.env.DEV_BYPASS_AUTH === "true";
   }
   ```
2. 在生产启动时若检测到 `DEV_BYPASS_AUTH=true`，调用 `verifyRequiredEnv()` 失败并拒绝启动。

### 4.2 修复范围估计

- `apps/web/src/middleware.ts`
- `apps/web/src/lib/workspace.ts`
- `apps/web/src/lib/env.ts`（纳入 verifyRequiredEnv 校验）
- `apps/web/src/instrumentation.ts`（启动期调用 verifyRequiredEnv）

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 无（正常流程不受影响） |
| 安全风险 | 极高（生产认证可被完全绕过） |
| 合规风险 | 极高（§6.1 / §6.3） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §6.1、§6.3
- **相关代码**: `apps/web/src/middleware.ts:49`、`apps/web/src/lib/workspace.ts:61`

---

## 7. 验收标准

- [ ] 生产环境（`NODE_ENV=production`）设置 `DEV_BYPASS_AUTH=true` 仍要求认证
- [ ] 开发环境（`NODE_ENV=development`）设置 `DEV_BYPASS_AUTH=true` 可继续免认证
- [ ] `verifyRequiredEnv()` 将 `DEV_BYPASS_AUTH` 纳入校验，生产环境必须为 undefined/false
- [ ] 启动期校验失败时应用拒绝启动并打印明确错误
