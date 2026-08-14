# N3 首个真实 Epoch 证据（capability execution 接线）

- **日期**：2026-08-14
- **性质**：N3 follow-up —— 把 golden path 的 CAPABILITY 执行从 DI stub 换成真实「resolve entryRef → 读 YAML → 解析 skill」路径，证明链路真实可跑通。
- **执行方式**：`capability-executor.ts` 的 `executeCapabilitySkill`（真实文件 I/O + YAML 解析），非 mock 冒充。

---

## 1. 全链路 ID 链（可回溯）

```
taskId            = task-real-1
  → planId        = plan-task-real-1
    → authorizationId = auth-plan-task-real-1
      → executionId = exec-real-1
        → (无 ACTION 节点，故无 receiptId；认知链不含外部写)
```

三能力（CAPABILITY 节点）各自产出 `evidenceRef = skill:<skillId>@<version>`，链路闭环。

---

## 2. 三能力真实执行结果（实测，非 stub）

| capabilityId | implementationId | skillId | skillName | version | outputContract | durationMs |
|---|---|---|---|---|---|---|
| trade.inquiry.normalize | pack.foreign-trade.inquiry.normalize.v1 | inquiry-grade | 询盘深度分析 | 1.0.0 | [scoreCard, customerProfile, replyDraft, riskWarnings] | 14 |
| trade.quote.generate | pack.foreign-trade.quote.generate.v1 | generate-quotation | 自动生成报价单 | 1.0.0 | [] | 2 |
| trade.response.compose | pack.foreign-trade.response.compose.v1 | write-development-letter | 撰写开发信 | 1.0.0 | [] | 2 |

> `durationMs` 为真实读盘 + YAML 解析耗时（首次 14ms 含 yaml 模块冷加载，后续 2ms）。

---

## 3. 收敛结果

- `convergeAll`（schemaRequiredKeys=["skillId"]、evidenceMinCoverage=1.0、conflictFields=[]）→ `disposition = complete`。
- 三节点均 `success`，无冲突、无越权。

---

## 4. 审计链

`executePlan` 经 DI 注入的 fail-closed 审计写依次触发：

```
harness.plan.authorized
  → harness.node.started (×3)
    → harness.node.completed (×3)
```

（真实执行验证时 `writeAudit` 为测试 spy；生产接线沿用 N1 `fail-closed-audit` 语义，见 ADR-N3-001。）

---

## 5. 真实观测 vs 估计值（诚实声明）

- **成本 costUsd = 0**：本执行器只做「resolve + load」（文件读取 + YAML 解析），**未做 LLM 调用**，故无真实 LLM 成本。
- **时延 durationMs = 2–14ms**：为文件 I/O 开销，非 LLM 推理时延。
- **结论**：这些是「真实执行」的第一批观测（证明链路非 mock），但**不是** N2 评分因子（cost/latency）需要的「能力执行成本/时延」——那需要接入真实 LLM 语义执行（`loadIndustryPrompt` + `llm-provider.callLlmText`）才会产生。**权重校准仍不可行**，N2-F2（评分基于估计值）在本证据后**仍有效**，偏差分析推迟到 LLM 执行接线后。

---

## 6. 边界说明

- 本执行路径覆盖 `runtime.kind = orrix-core-skill` 的能力（foreign-trade 5 个能力中 3 个 skill 型 + 1 个 workflow 型 `trade.inquiry.follow`）。
- `orrix-core-workflow` 型能力的真实执行（DAG 加载）未在本证据覆盖，留待 N4 Case 执行时按需接线。
