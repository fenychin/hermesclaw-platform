# ISSUE-2026-07-08-003: DATABASE_URL 缺失静默 fallback localhost 且 verifyRequiredEnv() 为死代码

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（环境与逃逸通道扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/lib/prisma.ts`、`apps/web/src/lib/env.ts`
> **违反契约**: AGENTS.md §6.1 RBAC 与租户边界

---

## 1. 问题描述

### 1.1 现象

- `apps/web/src/lib/prisma.ts:17` 中 `DATABASE_URL` 缺失时静默 fallback 到 `postgresql://localhost:5432/hermesclaw_dev`。
- `apps/web/src/lib/env.ts:14` 定义的 `verifyRequiredEnv()` 函数在 entire codebase 中零调用。
- `apps/web/src/scripts/seed-industry-skill-schemas.ts:11` 和 `seed-industry-skill-md.ts:18` 还有另一组不同 fallback：`postgresql://postgres:postgres@localhost:5432/hermesclaw`。

### 1.2 证据

```ts
// apps/web/src/lib/prisma.ts:17
const connectionString = process.env["DATABASE_URL"] ?? "postgresql://localhost:5432/hermesclaw_dev";
```

```ts
// apps/web/src/lib/env.ts:14
export function verifyRequiredEnv() { ... } // 全代码库零调用
```

### 1.3 影响

- 生产部署遗漏 `DATABASE_URL` 时应用仍可启动，但连接到错误数据库，造成数据错乱或跨租户污染。
- 与 P0-1、P0-5 形成组合风险：缺失 `AUTH_SECRET`/`DATABASE_URL` 时无任何启动期拦截。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/lib/prisma.ts:17`
- `apps/web/src/lib/env.ts:14`
- `apps/web/src/scripts/seed-industry-skill-schemas.ts:11`
- `apps/web/src/scripts/seed-industry-skill-md.ts:18`

### 2.2 缺失点

1. Prisma client 初始化使用 `??` 提供 localhost fallback。
2. `verifyRequiredEnv()` 从未被调用。
3. seed 脚本使用独立的硬编码 fallback。

---

## 3. 违反的契约条款

### AGENTS.md §6.1

> 多租户部署必须在配置层显式声明租户隔离策略。

---

## 4. 修复方案（建议）

### 4.1 方案 A：移除 fallback + 激活启动期校验（推荐）

1. `prisma.ts` 中移除 `?? "postgresql://localhost:5432/hermesclaw_dev"`，缺失时直接抛错。
2. 在 `instrumentation.ts` 的 `register()` 中调用 `verifyRequiredEnv()`。
3. `verifyRequiredEnv()` 将 `DATABASE_URL`、`AUTH_SECRET`、`HERMES_USE_MOCK`、`OPENCLAW_USE_MOCK`、`DEV_BYPASS_AUTH`、`DISABLE_TURNSTILE`、AI Key 等全部纳入校验。
4. 清理 seed 脚本中的硬编码 fallback。

### 4.2 修复范围估计

- `apps/web/src/lib/prisma.ts`
- `apps/web/src/lib/env.ts`
- `apps/web/src/instrumentation.ts`
- `apps/web/src/scripts/seed-industry-skill-schemas.ts`
- `apps/web/src/scripts/seed-industry-skill-md.ts`

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（可能连接错误数据库） |
| 安全风险 | 极高（跨租户数据污染） |
| 合规风险 | 极高（§6.1） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §6.1
- **相关代码**: `apps/web/src/lib/prisma.ts:17`、`apps/web/src/lib/env.ts:14`

---

## 7. 验收标准

- [ ] 缺失 `DATABASE_URL` 时应用拒绝启动
- [ ] `verifyRequiredEnv()` 在 `instrumentation.ts` 的 `register()` 中被调用
- [ ] 启动期校验失败时打印缺失变量列表并退出
- [ ] 所有 seed 脚本不再使用硬编码 localhost fallback
