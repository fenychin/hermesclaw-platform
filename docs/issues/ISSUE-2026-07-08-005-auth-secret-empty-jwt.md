# ISSUE-2026-07-08-005: AUTH_SECRET 缺失时生产环境用空字符串签名 JWT

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（环境与逃逸通道扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/lib/auth.ts`
> **违反契约**: AGENTS.md §6.1 RBAC 与租户边界、§6.3 主会话与 Sandbox

---

## 1. 问题描述

### 1.1 现象

`apps/web/src/lib/auth.ts:33` 中 NextAuth secret 配置为：
```ts
secret: process.env.AUTH_SECRET || (process.env.NODE_ENV === "development" ? "hermesclaw-dev-secret-do-not-use-in-production" : ""),
```

生产环境若未设置 `AUTH_SECRET`，secret 变为空字符串 `""`。NextAuth.js 用空字符串签名 JWT，任何人都能伪造有效的 session token。

### 1.2 证据

```ts
// apps/web/src/lib/auth.ts:33
secret: process.env.AUTH_SECRET || (process.env.NODE_ENV === "development" ? "hermesclaw-dev-secret-do-not-use-in-production" : ""),
```

### 1.3 影响

- 生产环境缺失 `AUTH_SECRET` 时，认证体系完全失效。
- 结合 P0-3（`verifyRequiredEnv()` 死代码），无任何启动期拦截。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/lib/auth.ts:33`

### 2.2 缺失点

生产环境 fallback 到空字符串，而非抛错拒绝启动。

---

## 3. 违反的契约条款

### AGENTS.md §6.1

> 多租户部署必须在配置层显式声明租户隔离策略。

### AGENTS.md §6.3

> 主会话（通常为系统管理员 / Owner）可在本机拥有完整工具权限，但仍须遵守高危动作审批与审计要求。

---

## 4. 修复方案（建议）

### 4.1 方案 A：生产环境强制校验（推荐）

1. `auth.ts` 中若 `NODE_ENV === "production"` 且 `AUTH_SECRET` 缺失，直接抛错。
2. `verifyRequiredEnv()` 将 `AUTH_SECRET` 纳入必填列表。
3. 开发环境 fallback 字符串保持不变（仅供本地开发）。

### 4.2 修复范围估计

- `apps/web/src/lib/auth.ts`
- `apps/web/src/lib/env.ts`
- `apps/web/src/instrumentation.ts`

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（认证失效） |
| 安全风险 | 极高（任意伪造 session） |
| 合规风险 | 极高（§6.1、§6.3） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §6.1、§6.3
- **相关代码**: `apps/web/src/lib/auth.ts:33`

---

## 7. 验收标准

- [ ] 生产环境缺失 `AUTH_SECRET` 时应用拒绝启动
- [ ] `verifyRequiredEnv()` 将 `AUTH_SECRET` 列为必填
- [ ] 开发环境仍可保留 fallback 字符串
- [ ] 启动日志明确提示缺失 `AUTH_SECRET`
