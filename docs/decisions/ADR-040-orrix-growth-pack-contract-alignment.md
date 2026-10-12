# ADR-040：ORRIX Growth Pack 契约对齐决策记录

- **状态**：Accepted
- **日期**：2026-08-16
- **输入**：CC-0 事实核验报告（真实源码为唯一真相源）
- **影响文档**：《ORRIX_GrowthPack_Master_Execution_Guide_v3.md》

> 本文档为 CC-VERIFY F1 修复：将对话中的 ADR-001（10 项定案）正式落盘，供后续维护追溯。

---

## 1. 决策总表

| # | 决策点 | 定案 |
|---|---|---|
| D1 | TaskEnvelope 字段命名 | 全面采用真实契约：`workspaceId`/`industryId`/`actionType`/`agentId`；`requestedBy.role` 移入 `input` payload（`requestedByRole: string`） |
| D2 | 抽卡「选择式审批」 | **方案 A**：ShotSelection 行业表 + 既有二元审批门；`SELECTION_REQUIRED` 仅作 UI 投影态，不进 ApprovalCheckpoint |
| D3 | Harness DSL 形态 | 放弃 `kind: IndustryHarness`，改写为 **WorkflowDagFile**（pack 资产 `workflows/<id>/dag.yaml`） |
| D4 | Pack 归属 | **扩展现有 `industry-packs/foreign-trade`（packId: foreign-trade）**，不新建 foreign-trade-growth-pack |
| D5 | 三套 manifest 取舍 | 采用 **IndustryManifestSchema**（loader.ts）+ **CapabilityContractV1**（capabilities/manifest.yaml）；types.ts 第三套冻结 |
| D6 | SIMULATED 状态 | 投影层处理：ActionReceipt.outcome 保持 success\|failure；模拟标记存 `response.simulated=true` |
| D7 | EvaluationReport 双结构 | 写入走 hermes-kernel evaluator；Pack 只读投影；行业归因用 packId/packVersion |
| D8 | 审批 API 路径 | 复用 `POST /api/approvals/[id]/decide`；新增 API 走 `/api/growth/...` |
| D9 | 前端落位 | 新建 `/growth` 分区 + mainNav「增长」；既有 `/foreign-trade` 保留 |
| D10 | 连接器注册 | 按 CapabilityContractV1 注册进 capabilities/manifest.yaml，lifecycle 从 `draft` 起步，**晋升走 `promoteCapability` 审批流（draft→shadow→canary→active）** |

## 2. 关键映射规则

| v3 设计字段 | 真实实现载体 |
|---|---|
| `connectorAction` | DAG 节点 `config.capabilityKey`（能力在 capabilities/manifest.yaml 注册） |
| `waitsForApproval: true` | DAG `human-approval` 节点（`config.nodeType: human-approval`） |
| `receiptRequired: true` | `config.receiptRequired: true` + `externalWrite` 标记（写动作） |
| `spec.governance.policyChecks[]` | DAG `VALIDATOR` 节点（HarnessPlan）或输入校验 schema |
| `onApproved: create-next-task` | **`dispatchEnvelope()`**（非 createExecutionProposal，见 §3） |

## 3. 反哺闭环纠偏（CC-VERIFY 前已修正的关键结论）

`createExecutionProposal`（execution-proposal-service.ts:110）**强绑 answerId/conversationId → AnswerSnapshot → executionCandidates**（chat answer 结构），反哺闭环无这些对象。

**正确路径**：`approve-next-proposal`（二元审批）通过 → 调既有 `dispatchEnvelope()`（runtime-engine.ts:1322）创建下一轮 TaskEnvelope + WorkflowRun。**禁止走 createExecutionProposal**。

## 4. 遗留「待确认」项处置（CC-1 已消项）

- ExecutionEvent/ActionReceipt 落库函数名 → 已确认：`ingestExecutionEvent`（execution-event-ingest-service.ts:126）+ `storeReceipt`（receipt-store.ts:118）
- types.ts 第三套 manifest 是否被使用 → 已确认：未被任何 app/server 代码 import，冻结安全
- receiptCompleteness 是否既有投影字段 → 投影层自定义，不进契约

## 5. 晋升流程（CC-VERIFY F2 修复补充）

能力 lifecycle 晋升**不得 YAML 直改**，必须走：
```
draft → shadow → canary → active   （逐级）
```
每级经 `promoteCapability`（capability-registry/scorecard/promotion-service.ts:72）→ 五维 Scorecard → 门禁判定 → 提案 + 审批单（`tryAiSafetyAutoApprove: undefined`，强制人类审批）。
