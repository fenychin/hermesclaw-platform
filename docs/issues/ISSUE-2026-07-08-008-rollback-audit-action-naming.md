# ISSUE-2026-07-08-008: rollback.ts 审计动作命名违规

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（Harness/Canary/Rollback 链路扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/lib/server/rollback.ts`
> **违反契约**: AGENTS.md §4.5.1 回滚实现

---

## 1. 问题描述

### 1.1 现象

`rollback.ts` 在三处审计写入中均使用 `proposal.rollback` 作为 action，而 AGENTS.md §4.5.1 明确要求回滚完成与失败必须分别产生 `harness.rollback.completed` 与 `harness.rollback.failed` 审计事件。源码注释甚至自认"对齐 AGENTS.md §6.2"，但 §6.2 列出的是 proposal 域动作，不替代 harness rollback 域动作。

### 1.2 证据

```ts
// apps/web/src/lib/server/rollback.ts:173-182
// action: 'proposal.rollback'（snapshot missing 路径）

// apps/web/src/lib/server/rollback.ts:578-588
// 注释："使用 proposal.rollback 对齐 AGENTS.md §6.2"
// action: 'proposal.rollback'（success 路径）

// apps/web/src/lib/server/rollback.ts:632-642
// action: 'proposal.rollback'（failure 路径）
```

### 1.3 影响

- 审计链无法按 §4.5.1 关键字过滤定位。
- 回滚完成/失败状态无法与 harness 治理事件族正确关联。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/lib/server/rollback.ts:173-182`
- `apps/web/src/lib/server/rollback.ts:578-588`
- `apps/web/src/lib/server/rollback.ts:632-642`

### 2.2 缺失点

开发者误将 §6.2 的 `proposal.rollback` 作为回滚实现动作，未区分 proposal 域与 harness rollback 域。

---

## 3. 违反的契约条款

### AGENTS.md §4.5.1

> 审计动作：`harness.rollback.completed` / `harness.rollback.failed`

---

## 4. 修复方案（建议）

### 4.1 方案 A：修正审计 action 名称（推荐）

1. 成功路径：`proposal.rollback` → `harness.rollback.completed`
2. 失败路径：`proposal.rollback` → `harness.rollback.failed`
3. snapshot missing 路径：`proposal.rollback` → `harness.rollback.failed`，并附加 `reason: snapshot_missing`
4. 修正 `apps/web/src/lib/server/rollback.ts:578` 注释，引用 §4.5.1。

### 4.2 修复范围估计

- `apps/web/src/lib/server/rollback.ts`
- 相关单元测试（断言 audit action）

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 无（回滚逻辑本身正常） |
| 审计风险 | 极高（审计动作命名错误导致无法追溯） |
| 合规风险 | 高（§4.5.1 显式契约） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §4.5.1
- **相关代码**: `apps/web/src/lib/server/rollback.ts:173-182,578-588,632-642`

---

## 7. 验收标准

- [ ] 回滚成功时写入 `harness.rollback.completed`
- [ ] 回滚失败时写入 `harness.rollback.failed`
- [ ] snapshot missing 路径写入 `harness.rollback.failed` 并带 reason
- [ ] 相关测试断言更新为新的 action 名称
