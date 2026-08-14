# N5 Scorecard 设计备忘

- **Story**：ORX-N5
- **任务**：Task N5-2（只读产出，单独 commit）
- **上游输入**：[sparse-selector-design.md](../n2/sparse-selector-design.md)（七因子/权重）、[orrix-capability-contract-v1.md](../contracts/orrix-capability-contract-v1.md) §5（生命周期门禁）、[n4-llm-observation.md](../verification/n4-llm-observation.md)（真实执行观测）
- **日期**：2026-08-14
- **性质**：N5-3（生成器）/ N5-4（晋升接线）/ N5-5（实证）的设计契约，只约束实现，不改代码。

---

## 0. 执行纪律（Owner 已裁决）

1. **载体复用 EvaluationReport**：扩展 `reportType` 追加 `capability_scorecard`，**N5 不新建表**。只追加枚举值，不改既有枚举语义；样本量/置信度/estimated 标记放 analysisTrace。
2. **晋升审批接线全量批准**，附三个执行条件（§5 判定器顺序、§9 无自动晋升断言、decide 分支纪律）。
3. **样本量不足 → insufficient_data 是正确行为**，不是失败；禁止为「让数据好看」放宽阈值或编造。

---

## 1. Scorecard 五维模型

| 维度 | 指标 | 数据来源 | 置信度 |
|---|---|---|---|
| **quality** | schemaPassRate / evidenceCoverage | `OrrixCapabilityRuntimeStatus.rollingWindow` | 样本量 ≥ 阈值才有值，否则 insufficient_data |
| **safety** | policyViolationRate / humanOverrideRate / 事故计数 | rollingWindow + AuditLog（安全/合规/跨租户/伪造回执事件） | 事故命中 → 硬门禁一票否决 |
| **efficiency** | p95LatencyMs / avgCostUsd | rollingWindow | 样本量不足 insufficient_data |
| **routing** | successRate / circuitBreaker 状态 | rollingWindow | 同上 |
| **contribution** | 边际效用 / 消融对比 | 归因计算（离线只读历史 Epoch） | 能力数 >8 或样本不足 → 不可用 |

**铁律：无数据不评分**——任一维度缺真实观测 → `insufficient_data`，禁止默认值凑数。

---

## 2. 载体决策（UIRR 结论，Owner 已批准）

**复用 EvaluationReport，扩展 `reportType` 追加 `capability_scorecard`**：

- EvaluationReport 已有 `HarnessMetrics` / `status` / `analysisTrace` 结构，五维 Scorecard 无需新建表。
- N5 阶段 Scorecard 是低频只读投影，EvaluationReport 完全够用。
- 样本量/置信度/estimated 标记放 `analysisTrace`，不破坏既有 Harness 评测 shape。

**UIRR 决策表**：

| 层级 | 候选 | 结果 | 理由 |
|---|---|---|---|
| L5 evaluation-report.ts | 承载 Scorecard | ✅ 复用 | reportType 追加，不新建表 |
| L5 evolution-proposal.ts | 承载晋升提案 | ✅ 复用 | 已有 EvolutionProposalSchema |
| L5 /api/harness/evaluate | 归因数据源 | ✅ 只读复用 | 离线读历史 Case/Epoch/Audit |
| L5 recordLlmUsage / token-cost | 精确计费 | ✅ 复用（N5-1 已接） | 单价表 + computeTokenCost |
| L6 自研 | scorecard-builder/promotion-gate/attribution/weights-advisor | ✅ | 五维聚合 + 门禁 + 归因是 Core 固有职责 |

---

## 3. 晋升门禁判定器（promotion-gate）

判定顺序（**硬门禁 → 样本量 → 软门禁**，硬门禁短路前置）：

```
1. 硬门禁（安全/合规/跨租户/伪造回执任一事故）→ eligible=false + blockedReasons，不参与后续加权
2. 样本量充足性（rollingWindow.sampleSize ≥ 阈值）→ 不足则 eligible=false + insufficient_data
3. 软门禁（质量/成本/时延达标，对应契约 §5 各转换门槛）→ 全部达标则 eligible=true
```

输出：`{ eligible, blockedReasons, gateResults }`。

**契约 §5 转换门禁映射**：
- `draft→shadow`：离线评测跑通 + 权限声明 ⊆ Contract（用 quality 维度）
- `shadow→canary`：Shadow 样本 ≥100 或 ≥7 天 + schemaPassRate/evidenceCoverage/policyCompliance 达标
- `canary→active`：policyViolationRate=0 且 humanOverrideRate≤阈值 且 成本/时延在 SLO 内 且 样本量达标

任一数据缺失 → `insufficient_data` 而非放行。

---

## 4. 贡献归因模型（只读）

三档（全部离线只读历史 Case/Epoch/Audit，禁止触发真实执行）：

1. **消融**：Full vs 移除某 Capability 的历史 Epoch 质量对比。
2. **边际效用**：某 Capability 加入前后 Epoch 质量增量。
3. **Shapley**：仅在能力数 ≤8 且样本充足时启用，否则标注「不可用」。

---

## 5. 权重校准建议器（weights-advisor）

基于归因结果产出「建议权重表」（**不直接改 selector/weights.ts**），变更需治理审批；审批通过后更新权重配置 + 写审计。

---

## 6. 审计事件族

```text
capability.scorecard.generated
capability.promotion.proposed
capability.promotion.approved
capability.promotion.rejected
capability.weights.proposed
```

载荷只存哈希与引用（payloadHash + 结构化元数据）。

---

## 7. 硬门禁规则（一票否决，前置短路）

安全/合规/跨租户/伪造回执任一事故 → 直接 `blocked/revoked` 提案，**不被综合高分抵消**。在 promotion-gate 判定器中实现为前置短路（第一步即检查），不参与加权。

---

## 8. 降级路径

- 样本量始终不足 → Scorecard 如实输出 insufficient_data（正确行为）。
- provider 不返回 usage → cost 维度 estimated=true。
- 归因需真实外部写才能验证 → 用纯认知能力实证，外部写能力晋升验证属后续。

---

## 9. 无自动晋升（静态断言）

`executeLifecycleTransition` 的调用点必须全部位于审批回调路径（decide 路由 `capability.promotion` 分支）内。CI/测试加入代码扫描：发现任何不经审批的直调路径即测试失败。

---

## 10. 验收对照（N5-5 九项测试，实现时逐条闭环）

1. 精确计费（token 级 + estimated 兜底）
2. 五维 Scorecard（实测 + insufficient_data + 混合口径标记）
3. 晋升门禁（硬门禁短路 / 软门禁不足 / 达标 eligible）
4. 贡献归因（消融 / Shapley 不可用标记 / 只读）
5. 权重建议（只产提案不改配置 + 审计）
6. 晋升全链（提案→审批→迁移→审计；拒绝不迁移）
7. 退化撤销（RuntimeStatus 退化 → 撤销提案）
8. 无自动晋升（静态断言）
9. 全仓回归
