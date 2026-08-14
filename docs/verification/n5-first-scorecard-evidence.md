# N5 首个 Scorecard 实证（样本量=0 → 全维度 insufficient_data）

- **Story**：ORX-N5
- **任务**：N5-5（首个 Scorecard 证据）
- **日期**：2026-08-14
- **性质**：实证记录，证明门禁判定器在数据不足时**正确拒绝**，而非凑数放行。

---

## 0. 结论（Owner 裁决的对齐点）

> 「样本量 = 0 的处置：N5-5 实证的正确产出就是一份『全维度 insufficient_data 的 Scorecard』
> ——这证明门禁判定器在数据不足时正确拒绝，而不是凑数放行。」

实测产出与裁决一致：当能力实现**无任何 RuntimeStatus 观测**（样本量=0）时，
`buildScorecard` 如实输出 **五维全部 `insufficient_data` + 门禁 `INSUFFICIENT_DATA` 拒绝**，
`value` 一律为 `null`（禁止默认值凑数）。

---

## 1. 实测输入

- `capabilityId: trade.quote.generate`
- `implementationId: pack.foreign-trade.quote.generate.v1`
- 晋升目标：`canary → active`
- `minSampleSize: 100`
- RuntimeStatus 观测：**无**（`getRuntimeStatus → null`）
- 安全事故：无；历史 Epoch：无

---

## 2. 实测输出（ScorecardResult）

```json
{
  "capabilityId": "trade.quote.generate",
  "implementationId": "pack.foreign-trade.quote.generate.v1",
  "sampleSize": 0,
  "gate": {
    "eligible": false,
    "blockedReasons": ["INSUFFICIENT_DATA"],
    "gateResults": [
      { "gate": "sample_size", "passed": false, "reason": "样本量 0 < 100" }
    ],
    "insufficientData": true
  },
  "dimensions": [
    { "dimension": "quality",      "status": "insufficient_data", "value": null },
    { "dimension": "safety",       "status": "insufficient_data", "value": null },
    { "dimension": "efficiency",   "status": "insufficient_data", "value": null },
    { "dimension": "routing",      "status": "insufficient_data", "value": null },
    { "dimension": "contribution", "status": "insufficient_data", "value": null }
  ],
  "weightSuggestion": {
    "weights": { "match": 0.25, "quality": 0.15, "evidence": 0.1, "health": 0.2, "cost": 0.1, "latency": 0.05, "risk": 0.15 },
    "basis": "insufficient_data",
    "reason": "归因样本不足，无法产权重建议"
  }
}
```

---

## 3. 实测输出（EvaluationReport 载体映射）

```json
{
  "reportType": "capability_scorecard",
  "status": "needs-review",
  "analysis": {
    "provider": null,
    "model": null,
    "sampleSize": 0,
    "confidence": "insufficient_data",
    "dimensions": [ "... 五维全 insufficient_data ..." ]
  }
}
```

---

## 4. 语义核对（铁律「无数据不评分」）

| 检查项 | 期望 | 实测 |
|---|---|---|
| 五维 `status` | 全 `insufficient_data` | ✅ 5/5 |
| 五维 `value` | 全 `null`（非 0/0.5 默认值凑数） | ✅ 5/5 |
| 门禁 `eligible` | `false` | ✅ |
| 门禁 `insufficientData` | `true` | ✅ |
| 门禁 `blockedReasons` | `["INSUFFICIENT_DATA"]` | ✅ |
| 权重建议 `basis` | `insufficient_data`（不产假建议） | ✅ |
| 报告 `reportType` | `capability_scorecard` | ✅ |
| 报告 `status` | `needs-review`（非 passed/blocked） | ✅ |

---

## 5. 后续：有观测时的对照

`buildScorecard` 在 `sampleSize ≥ minSampleSize` 且软门禁全达标时输出五维 `measured` +
`gate.eligible=true`，对应 `status=passed` + `confidence=high`。该对照路径由单测
`scorecard-builder.test.ts`「有观测 + 达标 → 门禁 eligible，五维 measured」锁定，
避免「数据不足」被误判为「达标」。

---

## 6. 复现方式

```bash
cd apps/web && pnpm exec tsx scripts/n5-evidence.ts
```

脚本见 `apps/web/scripts/n5-evidence.ts`（只读，零 DB / 零副作用）。

---

## 7. 9 条验收测试对照（设计备忘 §10）

| # | 验收项 | 测试文件 |
|---|---|---|
| 1 | 精确计费（token 级 + estimated 兜底） | `harness-plan/__tests__/llm-execution.test.ts`（N5-1）+ `token-cost.ts` |
| 2 | 五维 Scorecard（实测 + insufficient_data + 混合口径） | `scorecard/__tests__/scorecard-builder.test.ts` |
| 3 | 晋升门禁（硬门禁短路 / 软门禁不足 / 达标） | `scorecard/__tests__/promotion-gate.test.ts` |
| 4 | 贡献归因（消融 / Shapley 不可用 / 只读） | `scorecard/__tests__/attribution.test.ts` |
| 5 | 权重建议（只产提案不改配置） | `scorecard/__tests__/weights-advisor.test.ts` |
| 6 | 晋升全链（提案→审批→迁移；拒绝不迁移） | `scorecard/__tests__/promotion-proposal.test.ts` + `approvals/[id]/decide/__tests__/route.test.ts` |
| 7 | 退化撤销（RuntimeStatus 退化 → 撤销提案） | `scorecard/__tests__/promotion-proposal.test.ts` |
| 8 | 无自动晋升（静态断言） | `scorecard/__tests__/no-auto-promotion.test.ts` |
| 9 | 全仓回归 | CI（typecheck + vitest + eslint + 契约断言） |

