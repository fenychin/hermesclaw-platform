# ISSUE-2026-07-08-010: /brain 子页面违反 §8.2 边界隔离

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（前端证据映射扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/app/brain/connectors/page.tsx`、`apps/web/src/app/brain/skills/page.tsx`、`apps/web/src/__tests__/store-boundaries.test.ts`
> **违反契约**: AGENTS.md §8.2 脑中枢 `/brain` 边界隔离

---

## 1. 问题描述

### 1.1 现象

`/brain/connectors` 与 `/brain/skills` 页面 import 了 `useAgentStore`（工作空间 Store），并通过 `loadAgents` 拉取 agents 列表。AGENTS.md §8.2 明确规定 `/brain` 页面及其全部子页面绝对禁止 import 任何工作空间 Store（`sessionStore`、`agentConfigStore` 等）。

### 1.2 证据

```ts
// apps/web/src/app/brain/connectors/page.tsx:29
import { useAgentStore } from "@/stores/agent-store";

// apps/web/src/app/brain/connectors/page.tsx:204
const storeAgents = useAgentStore((s) => s.agents);

// apps/web/src/app/brain/connectors/page.tsx:1451
const loadAgents = useAgentStore((s) => s.loadAgents);

// apps/web/src/app/brain/skills/page.tsx:23
import { useAgentStore } from "@/stores/agent-store";

// apps/web/src/app/brain/skills/page.tsx:81
const loadAgents = useAgentStore((s) => s.loadAgents);
```

### 1.3 影响

- 脑中枢与工作空间 Store 耦合，违反三域 Store 隔离防线。
- `store-boundaries.test.ts` 守卫列表不完整，未包含 `useAgentStore`，无法检测此类违规。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/app/brain/connectors/page.tsx:29,204,1451`
- `apps/web/src/app/brain/skills/page.tsx:23,81`
- `apps/web/src/__tests__/store-boundaries.test.ts:95-98`

### 2.2 缺失点

1. brain 页面需要从 agent 获取"关联智能体"信息，但错误地直接使用了工作空间 Store。
2. store-boundaries 测试只检查 `sessionStore`、`agentConfigStore`、`sessionContextStore`，未覆盖 `useAgentStore`。

---

## 3. 违反的契约条款

### AGENTS.md §8.2

> `/brain` 页面及其全部子页面绝对禁止 `import` 任何工作空间 Store。脑中枢的所有数据必须通过独立的 `api/brain/*` 管道获取。

---

## 4. 修复方案（建议）

### 4.1 方案 A：改用 api/brain/* 管道（推荐）

1. 在 `api/brain/connectors` 和 `api/brain/skills` 接口中返回关联 agent 信息。
2. brain 页面移除 `useAgentStore` 导入，改用 `useBrainFetch` 或类似独立 hook。
3. 扩展 `store-boundaries.test.ts` 守卫列表，加入 `useAgentStore`、`useProjectStore`、`useTradeStore`、`useUiStore` 等工作空间 Store。
4. 测试应检查字符串字面量 `useAgentStore` 而非依赖 `agentConfigStore` 的包含匹配。

### 4.2 修复范围估计

- `apps/web/src/app/brain/connectors/page.tsx`
- `apps/web/src/app/brain/skills/page.tsx`
- `apps/web/src/app/api/brain/connectors/route.ts`
- `apps/web/src/app/api/brain/skills/route.ts`
- `apps/web/src/__tests__/store-boundaries.test.ts`

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 中（brain 页面需获取关联 agent 信息） |
| 架构风险 | 极高（违反 §8.2 三域 Store 隔离） |
| 合规风险 | 极高（§8.2） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §8.2
- **相关代码**: `apps/web/src/app/brain/connectors/page.tsx`、`apps/web/src/app/brain/skills/page.tsx`、`apps/web/src/__tests__/store-boundaries.test.ts`

---

## 7. 验收标准

- [ ] `/brain/connectors` 不再 import `useAgentStore`
- [ ] `/brain/skills` 不再 import `useAgentStore`
- [ ] `api/brain/connectors` 与 `api/brain/skills` 返回关联 agent 信息
- [ ] `store-boundaries.test.ts` 覆盖 `useAgentStore` 等关键 Store
- [ ] 测试能检测并拦截 brain 页面的 Store 违规导入
