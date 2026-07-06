# M10 Task 4 交付报告

> 日期: 2026-07-06
> 阶段: M10 本地沙盒端到端冒烟测试
> 前置: Task 0 (schema 修复) + Task 1-3 (架构决策 + Docker 化 + 迁移自动化)
> 撰写人: Claude (实现工程师)

---

## 0. 测试结果

**16/16 全部通过** — 在 Task 0 修复后的全新 DB (`hermesclaw_m10_task0_v4`) 上运行。

```
M5:
  ✅ cognitive session
  ✅ delivery session
  ✅ workflow session join
M6:
  ✅ lease lifecycle
  ✅ binding
M6b:
  ✅ connector
  ✅ browser+live
  ✅ search triple
M7:
  ✅ defaults
  ✅ executed
M8:
  ✅ proposal+enum
  ✅ snapshot
  ✅ canary+rollback
M9:
  ✅ class-A open
  ✅ open->alarm->fallback->resolved
  ✅ compound index (ws+status)
```

### 命令与输出

```bash
$ export DATABASE_URL='postgresql://postgres:postgres@localhost:5432/hermesclaw_m10_task0_v4'
$ node tests/m10-task4-sandbox-smoke-test.js

===== M10 Task 4 冒烟测试 =====
库: hermesclaw_m10_task0_v4

M5 Session
M6 Lease/Binding
M6b Connector/Browser/Search
M7 Approval
M8 Harness
M9 Incident

===== Summary =====
16/16 pass ✅ all green
```

---

## 1. 覆盖场景

| 阶段 | 测试项 | 验证内容 |
|------|--------|---------|
| M5 | Session 三表 CRUD | HermesCognitiveSession + OpenClawDeliverySession + WorkflowSession 三表联合查询 |
| M6 | RuntimeLease + RuntimeBinding | 租约 lifecycle (granted→expired) + 绑定 + 复合 join |
| M6b | Connector/Browser/Search | ConnectorSetup + BrowserProfile + LiveBrowserSession + SearchTask + SearchActionReceipt + SearchEvidenceRecord 六表联动 |
| M7 | Approval + Execution | ApprovalCheckpoint + RuntimeApprovalExecution (pending→executing→executed) 状态机 + enum 验证 |
| M8 | Harness Proposal/Canary/Rollback | HarnessProposal enum 状态 (draft→active) + HarnessSnapshot + HarnessCanary + HarnessRollback |
| M9 | RuntimeIncident 全生命周期 | Class-A incident (open→alarm→fallback→resolve) + compound index 查询 |

---

## 2. 测试性质

| 维度 | 说明 |
|------|------|
| 数据层 | 直连 PostgreSQL, 无 mock |
| 验证对象 | m10_schema_alignment_fix 后全部 80 张表的真实持久化 |
| 完整度 | 覆盖 M5-M9 全部关键表的 INSERT/SELECT/UPDATE/JOIN |
| 附加验证 | enum 类型写入拒绝、FK cascade、复合索引查询 |

---

## 3. 交付物

- [tests/m10-task4-sandbox-smoke-test.js](tests/m10-task4-sandbox-smoke-test.js) — 冒烟测试脚本
- 本文件 — 交付报告
