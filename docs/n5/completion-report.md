# N5 能力评测 / 晋升 / 护城河数据飞轮 — 完成报告

- **Story**：ORX-N5
- **分支**：`feature/n5-evaluation-promotion`
- **基座**：`V3.00.19.00-MVP`
- **日期**：2026-08-14
- **性质**：N5-6 收口（完成报告 + PR 说明）

---

## 1. 交付范围（N5-1 ~ N5-5）

| 子任务 | 交付物 | commit |
|---|---|---|
| N5-1 | token 级成本计费（价格表 + usage 接入 + estimated 兜底） | `80202e07` |
| N5-2 | Scorecard 设计备忘 + UIRR + 载体决策 + 门禁判定器 | `c4961229` |
| N5-3 | 五维聚合生成器 + 晋升门禁 + 贡献归因 + 权重建议 | `3680c2dc` |
| N5-4 | 晋升提案生成 + decide 分支 + 无自动晋升静态断言 | `3931de17` |
| N5-5 | 首个 Scorecard 实证 + 退化撤销验收 + 9 条验收对照 | `9820b655` |

---

## 2. UIRR 决策表（§16.4 强制）

**任务**：能力五维评测 + 晋升门禁 + 晋升提案 + 归因/权重校准
**运行域归类**：Hermes Control Kernel（治理面）
**审查结论**：

| 层级 | 候选方案 | 结果 | 理由 |
|---|---|---|---|
| L1 Industry Pack 扩展 | manifest / workflow template | ❌ | 能力生命周期晋升是 Core 治理，非行业包行为 |
| L2 Harness 治理对象 | WorkflowTemplate / SkillBinding | ❌ | 晋升目标是 CapabilityImplementation，非 Harness 子对象 |
| L3 OpenClaw 上游 | CLI / HTTP / WS / MCP | ❌ | 上游无「能力生命周期晋升门禁」能力 |
| L4 Hermes Agent 上游 | skill / session / memory | ❌ | 上游无能力晋升评测能力 |
| L5 既有 adapter | evaluation-report.ts / evolution-proposal.ts / executeLifecycleTransition / createApprovalCheckpoint | ✅ **复用** | 载体 + 迁移原语 + 审批原语全复用，不新建表 |
| L6 自研 | scorecard-builder / promotion-gate / attribution / weights-advisor / promotion-proposal | ✅ | 五维聚合 + 门禁 + 归因 + 晋升编排是 Core 固有职责 |

**最终方案**：复用 EvaluationReport（reportType 追加 `capability_scorecard`）+ EvolutionProposal（targetObjectType 追加 `CapabilityImplementation`）承载，自研五维聚合与门禁判定（见 [scorecard-design.md](scorecard-design.md) §2）。

---

## 3. 9 条验收测试对照（设计备忘 §10）

| # | 验收项 | 测试文件 | 结果 |
|---|---|---|---|
| 1 | 精确计费（token 级 + estimated 兜底） | `harness-plan/__tests__/llm-execution.test.ts` | ✅ |
| 2 | 五维 Scorecard（实测 + insufficient_data + 混合口径） | `scorecard/__tests__/scorecard-builder.test.ts` | ✅ |
| 3 | 晋升门禁（硬门禁短路 / 软门禁不足 / 达标） | `scorecard/__tests__/promotion-gate.test.ts` | ✅ |
| 4 | 贡献归因（消融 / Shapley 不可用 / 只读） | `scorecard/__tests__/attribution.test.ts` | ✅ |
| 5 | 权重建议（只产提案不改配置） | `scorecard/__tests__/weights-advisor.test.ts` | ✅ |
| 6 | 晋升全链（提案→审批→迁移；拒绝不迁移） | `scorecard/__tests__/promotion-proposal.test.ts` + `approvals/[id]/decide/__tests__/route.test.ts` | ✅ |
| 7 | 退化撤销（RuntimeStatus 退化 → 撤销提案） | `scorecard/__tests__/promotion-proposal.test.ts` | ✅ |
| 8 | 无自动晋升（静态断言） | `scorecard/__tests__/no-auto-promotion.test.ts` | ✅ |
| 9 | 全仓回归 | CI（typecheck + vitest + eslint + 契约断言） | ✅ 本地全绿 |

**本地实测**：`capability-registry + decide + harness-plan` 共 25 文件 175 测试通过；event-contracts 45 文件 998 测试通过；web typecheck 通过。

---

## 4. Owner 执行条件遵守情况

1. **载体复用 EvaluationReport**（扩展 reportType）✅ — 不新建表，样本量/置信度/五维放 `analysisTrace`。
2. **晋升硬门禁短路前置** ✅ — `promotion-gate` 判定顺序：硬门禁 → 样本量 → 软门禁，硬门禁一票否决。
3. **样本量不足 = insufficient_data 是正确产出** ✅ — 首个实证 [n5-first-scorecard-evidence.md](../verification/n5-first-scorecard-evidence.md)：样本量 0 → 五维全 `insufficient_data` + 门禁拒绝，非凑数放行。
4. **decide 分支纪律不变** ✅ — 新增 `capability.promotion` 分支为 append-only，既有 `capability.lifecycle.transition` / case / invite / resume 分支未改动（回归测试锁定）。
5. **无自动晋升静态断言** ✅ — 扫描全源码，`executeLifecycleTransition` 仅允许出现在 decide 路由审批回调内。

---

## 5. 关键文件

- `apps/web/src/lib/server/capability-registry/scorecard/`：promotion-gate / attribution / weights-advisor / scorecard-builder / promotion-proposal（含 `__tests__/`）
- `packages/event-contracts/src/evaluation-report.ts`：reportType `capability_scorecard` + analysisTrace 扩展
- `packages/event-contracts/src/evolution-proposal.ts`：targetObjectType 追加 `CapabilityImplementation`
- `packages/event-contracts/src/human-approval-checkpoint.ts`：ApprovalTriggerReason 追加 `capability.promotion`
- `apps/web/src/app/api/approvals/[id]/decide/route.ts`：`capability.promotion` 分支
- `docs/n5/scorecard-design.md` + `docs/verification/n5-first-scorecard-evidence.md`

---

## 6. 已知事项

- **CI billing 豁免**（EX-CI-001）：GitHub Actions 受 billing「spending limit needs to be increased」阻塞，已登记豁免（详见 `docs/verification/EXEMPTIONS.md`）。本 PR 全部验证在本地完成（typecheck + vitest + eslint + 契约断言）。
- **外部写能力晋升验证**：设计备忘 §8 降级路径约定，N5 阶段用纯认知能力实证，外部写能力晋升验证属后续（归因需真实外部写才能闭环）。
- **`capability.promotion` 完整 DB 接线**：`proposePromotion` 编排的审批单创建与审计已通过 DI 单测覆盖；与真实 prisma / ScorecardDataSource DB 适配器的接线属 N5 后续（首个实证用样本量 0 场景，无需 DB 观测）。
