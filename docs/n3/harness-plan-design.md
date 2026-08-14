# N3 HarnessPlan 设计备忘

- **Story**：ORX-N3
- **任务**：Task N3-1（只读产出，单独 commit）
- **唯一契约蓝本**：[orrix-capability-contract-v1.md](../contracts/orrix-capability-contract-v1.md)
- **上游输入**：[sparse-selector-design.md](../n2/sparse-selector-design.md)（N2 Selector）、[registry-write-path-design.md](../n1/registry-write-path-design.md)（N1 Registry）
- **日期**：2026-08-14
- **性质**：N3-2（契约）/ N3-3（编译器）/ N3-4（执行桥接）/ N3-5（golden path）的**设计契约**，只约束实现，不改代码。

---

## 0. 执行纪律

1. **HarnessPlan ≠ HarnessProposal**：仓库既有 `harness-proposal.ts` / `harness-bundle.ts` / `hermes-kernel/src/harness/` 是「Harness 演进治理」（快照/提案/自迭代），本任务的 HarnessPlan 是「任务级最小执行计划」。两者互链不同义，禁止混用字段、禁止修改既有 harness 文件语义。
2. 节点类型最小集：只做 `CAPABILITY` / `VALIDATOR` / `APPROVAL_GATE` / `ACTION` 四类；`WAIT`/`COMPENSATE`/`REPLAN`/`DECISION_GATE` 推迟 N4。
3. 外部写路径审计 fail-closed（见 [ADR-N3-001](../decisions/ADR-N3-001-audit-semantics.md)）；读路径审计 best-effort。

---

## 1. 语义切割（HarnessPlan vs 既有 Harness 演进治理）

| 维度 | HarnessPlan（本任务） | HarnessProposal/Bundle（既有） |
|---|---|---|
| 目的 | 任务级最小执行计划（编译时冻结） | 能力 Mesh 演进治理（快照/提案/自迭代） |
| 生命周期 | 一次性：编译 → 授权 → 执行 → 收敛 → 归档 | 长期：提案 → 审批 → 应用 → 回滚 |
| 内容 | 四类节点 + 依赖 + 授权 + 预算 + 风险 + 版本冻结 | Harness 规则/策略快照的变更提案 |
| 与任务关系 | 绑定单个 taskId | 与具体任务无关 |

**互链方式**：HarnessPlan 记录其编译时的 `capabilityVersions / packVersions / promptVersions / schemaVersions` 冻结块；演进治理变更只影响后续编译的新 Plan，不影响已冻结的 Plan（版本化隔离）。

---

## 2. 与既有对象的关系

| 对象 | 语义 | 为何不复用 |
|---|---|---|
| `HarnessPlan`（新） | 任务级执行计划 | — |
| `WorkflowRun`（既有） | 运行实例（记录执行进度） | WorkflowRun 存运行态，非计划态；把计划塞进 WorkflowRun 会污染其语义（运行实例 ≠ 计划定义） |
| `TaskEnvelope`（既有） | 任务输入 | TaskEnvelope 是输入契约，不含计划结构 |
| `ExecutionProposal`（既有） | 执行提案（ACTION 节点的底层载体） | HarnessPlan 是更高层的编排；ACTION 节点映射到 ExecutionProposal，但 Plan 本身不是 ExecutionProposal |

**裁决**：HarnessPlan 是**新增**的计划态对象；WorkflowRun 仍作为运行态记录（计划执行过程中产生 WorkflowRun，但计划结构不存 WorkflowRun）。

---

## 3. 节点模型（四类判别联合）

| 节点类型 | 关键字段 | 输入来源 | 输出 schema | 超时/重试/幂等 |
|---|---|---|---|---|
| `CAPABILITY` | `capabilityId` + `implementationId` + `implementationVersion`（版本冻结） | ContextCapsule 引用（节点级最小上下文） | `outputSchemaRef`（能力契约 io.outputSchemaRef） | 超时=impl.runtime.timeoutMs；重试=impl.runtime.maxRetries；幂等键=`nodeId:implementationId:version` |
| `VALIDATOR` | `convergenceTypes[]`（schema/evidence/conflict/policy 四类） | 上游节点的 HarnessNodeResult | `outputSchemaRef` = 收敛结果 schema | 超时/重试小；纯函数无副作用 |
| `APPROVAL_GATE` | `requiredRiskLevel` + `approvalCheckpointId`（执行前回填） | 前置节点结果 | — | 无重试；拒绝即终止 |
| `ACTION` | `executionProposalId`（映射到 ExecutionProposal）+ `isExternalAction` + `isIrreversible` + `compensationStrategy` | 前置节点产物 | ActionReceipt | 幂等键=ExecutionProposal.idempotencyKey |

**边/依赖**：显式 `dependsOn: nodeId[]`；循环依赖在 `validate-plan.ts` 拒绝。

---

## 4. 授权模型（HarnessAuthorization）

- **绑定**：`planHash` + capability 版本 + 工具范围 + 预算 + 有效期 + 审批引用。
- **签发方式**：
  - `auto-policy`：低风险（riskCeiling ∈ L1/L2 且无外部写），策略内自动签发。
  - `human-approval`：高风险（L3/L4 或 external-write/irreversible），必须经过 Approval Gate，引用已通过的 ApprovalCheckpoint。
- **校验**（执行前）：planHash 匹配、未过期、scope 覆盖全部节点、预算未超、审批引用存在且 approved。
- **失败处置**：过期 / planHash 不匹配 / scope 外节点 → 拒绝执行，写 `harness.plan.rejected`。

---

## 5. 四类收敛规则

| 收敛类 | 通过判定 | 失败判定 | 失败处置 |
|---|---|---|---|
| **Schema** | 节点输出满足 `outputSchemaRef` | 解析失败 / 缺必填字段 | blocked |
| **Evidence** | `requiredEvidenceTypes` 覆盖率 ≥ `minCoverage` | 覆盖率不足 / 证据不可溯源 | blocked（可 escalate 补证据） |
| **Conflict** | 多节点关键字段无矛盾 | 检测到确定性矛盾 | **禁止投票平均** → blocked 或 escalate-human |
| **Policy** | 输出不超授权 scope / 无越权工具调用 | 越权 / 超出 maxCost / 超出 externalWrite 声明 | blocked（安全事件） |

**确定性铁律**：收敛判定必须确定性代码执行；任何无法确定性判定的收敛类，标记「需人工复核」并走 escalate，**禁止用 LLM 裁决**。

---

## 6. 回执验证规则

- ACTION 节点成功的**唯一证据**是经验证的 `ActionReceipt`（`receiptId` 关联 + `outcome=success` + `idempotencyKey` 匹配 + `receiptHash` 可验）。
- HTTP 200 / SSE 关闭 / 计时器结束 **均不构成成功证据**（N3 最高规则 8）。
- 缺失 → `RECEIPT_MISSING`；回执与授权/节点不匹配 → `RECEIPT_MISMATCH`；伪造（hash 不匹配）→ `RECEIPT_FORGED`——均为结构化失败 + 审计 `harness.execution.receipt_missing`。

---

## 7. 降级路径

| 场景 | 处置 | 审计 |
|---|---|---|
| 编译失败 | 回退 N2 Top-1 直通（不进入计划执行） | `harness.execution.degraded` |
| Edge 不可用 | `OPENCLAW_RUNTIME_UNAVAILABLE`，ACTION 节点不执行 | `harness.execution.degraded` |
| 授权拒绝 | 不执行，计划终止于受控状态 | `harness.plan.rejected` |
| 收敛失败 | blocked / escalate，不产出完成态摘要 | `harness.convergence.failed` |

---

## 8. 审计事件注册表（写入契约文件）

```text
harness.plan.compiled
harness.plan.authorized
harness.plan.rejected
harness.node.started
harness.node.completed
harness.node.failed
harness.convergence.failed
harness.execution.receipt_missing
harness.execution.degraded
```

载荷只存哈希与引用（`payloadHash` + 结构化元数据），不存敏感原文。

---

## 9. UIRR 决策表（v3.44 强制，三问正面回答）

**任务**：N3 Harness 闭环（计划→授权→执行→回执）　**运行域**：Hermes Control Kernel 控制面 + 既有 Edge 执行链复用

| 层级 | 候选方案 | 结果 | 理由 |
|---|---|---|---|
| L1 Industry Pack | manifest 扩展 | ❌ | manifest 是声明式资产，不承载运行时编排 |
| L2 Harness 治理对象 | 既有 harness-proposal/bundle | ❌ | 语义不同（演进治理 ≠ 任务级计划），禁止混用 |
| L3 OpenClaw 上游 | 直接执行 | ❌ | OpenClaw 是执行层，编排/授权属 Core |
| L4 Hermes Agent 上游 | — | ❌ | 无任务级能力计划执行 |
| L5 既有 adapter | dag-engine / execute-approved-proposal / skill-executor | ⚠️ 部分 | 见下三问 |
| L6 自研 | harness-plan.ts + compiler/validate/converge/authorize | ✅ | 计划/授权/收敛是 Core 控制面固有职责 |

**三问正面回答**：

1. **dag-engine 能否直接承载 HarnessPlan 执行？**
   → **不能直接承载，可作执行原语参考**。`dag-engine.ts` 是通用 DAG 执行器（`DagNode + DagAction` 注入，统一 action 语义）。HarnessPlan 的四类节点执行语义异构（CAPABILITY=skill、ACTION=connector、VALIDATOR=收敛、APPROVAL_GATE=审批），且需授权/收敛/回执验证穿插，非统一 DagAction 能表达。**差距**：dag-engine 无授权校验、无收敛、无回执验证。**结论**：N3 自研轻量编排器（按依赖顺序执行四类节点），不新写「通用执行器」，dag-engine 的依赖遍历/拓扑序模式仅作参考。

2. **execute-approved-proposal 能否承载 ACTION 节点？**
   → **✅ 能，L5 复用核心**。`executeApprovedProposal(params)` 接收 `envelope/workflowRunId/proposalId/traceId/lease/steps/connectorExecutor/callbacks`，校验 lease → 执行 steps → 产出 ExecutionEvent + ActionReceipt。ACTION 节点映射为 `execution-proposal →（如需）approvals → execute-approved-proposal → ActionReceipt` 链路，`connectorExecutor` 由 N3 注入真实 connector 执行器。**禁止新写执行器、禁止改 execute-approved-proposal 源码**。

3. **skill-executor 能否承载 CAPABILITY 节点？**
   → **❌ 语义不符，需 N3 自研 CAPABILITY 执行路径**。既有 `workflow/skill-executor.ts` 的 `executeSkillNode(node: WorkflowNode, ctx: WorkflowRunContext)` 绑定 **legacy `prisma.skill` 表**（`skillId/status/automationLevel`），而 ORRIX Capability 是 `orrix_capability_implementations`（`entryRef` + `runtime.kind`）。**差距**：CAPABILITY 节点需解析 `entryRef`（如 `industry-packs/foreign-trade/skills/inquiry-grade.yaml`）并执行 YAML 定义的 skill/workflow，与 legacy skill 表无映射。**结论**：N3 自研 CAPABILITY 执行路径（industry-pack-sdk 加载 YAML + 最小 skill 执行），记录偏差，不改 legacy skill-executor 源码。

**最终声明**：
- ✅ 复用 `execute-approved-proposal`（ACTION 节点）、`execution-proposal`/`action-receipt`/`human-approval-checkpoint` 契约、N1 `fail-closed-audit`（外部写审计）、N2 `selector`（编译输入）
- 🆕 自研 `harness-plan.ts`（契约）+ `harness-plan/`（compiler/validate/converge/authorize + CAPABILITY 执行路径 + 轻量编排器）
- **退出条件**：无（计划/授权/收敛是 Core 控制面固有职责，上游不提供）

---

## 10. 验收对照（N3-5 九项测试，实现时逐条闭环）

1. 契约校验（合法/非法样本、planHash 稳定性）
2. 编译器（三 mode 编译结构、循环依赖拒绝、最小性剔除、版本冻结）
3. 计划校验（权限/预算/风险/版本闭包）
4. 授权（自动签发/强制审批/过期拒绝/planHash 不匹配/scope 外拒绝）
5. 收敛器（四类正反例、冲突禁止投票平均）
6. 回执验证（RECEIPT_MISSING/MISMATCH/FORGED）
7. Golden path（taskId→planId→authorizationId→executionId→receiptId 全链路可回溯）
8. 负向降级（Edge 不可用/授权失效/编译失败）
9. 全仓回归
