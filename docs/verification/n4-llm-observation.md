# N4 真实 LLM 观测（能力执行，非加载开销）

- **日期**：2026-08-14
- **性质**：N4 follow-up —— 接 LLM 执行后的首批**能力执行**观测（与 capability-executor 的「加载」观测区分）。
- **观测方式**：`executeCapabilityWithLlm`（load skill → load prompt → DeepSeek 调用）+ 真实 API 调用（非 mock）。

---

## 1. 真实 LLM 观测（首样本，trade.inquiry.normalize / inquiry-grade）

| 观测项 | 实测值 |
|---|---|
| provider / model | deepseek / deepseek-chat |
| durationMs | **550**（真实 API 往返，含网络） |
| prompt_tokens | 44 |
| completion_tokens | 323 |
| total_tokens | 367 |
| 估算 costUsd | **~0.00037**（DeepSeek 定价：输入 $0.27/1M + 输出 $1.1/1M，粗略估算） |
| success | true |

---

## 2. 与「加载」观测的维度区分（关键）

| 维度 | 加载观测（capability-executor） | 执行观测（llm-capability-executor） |
|---|---|---|
| 测量对象 | 文件 I/O + YAML 解析 | LLM 推理（API 往返） |
| durationMs | 2–14ms | **550ms** |
| costUsd | 0 | **~0.00037** |

这是两种不同阶段的观测：**加载 ≠ 执行**。N2 评分因子的 `avgCostUsd / p95LatencyMs` 需要的是**执行**观测（本表第 1 节），而非加载观测。

---

## 3. 对 N2-F2 与 N5 权重校准的更新

1. **N2-F2 现在有了第一份可用的执行观测样本**：`trade.inquiry.normalize` 的 latency=550ms、cost≈0.00037，可将对应评分因子的 `estimated` 切换为实测（首样本）。
2. **权重校准的起点条件部分满足**：已具备「真实执行观测」的采集链路（`executeCapabilityWithLlm` → `backfillRuntimeStatus` → `OrrixCapabilityRuntimeStatus`）。但**样本量仍为 1**，不足以做统计意义上的权重校准——需对 5 个能力各跑多轮，累积 `rollingWindow` 样本后，N5 才能做有意义的偏差分析。
3. **cost 估算需校准**：当前 costUsd 用「输出字符 × 2e-6」粗略估算，未用 token 级精确计费（DeepSeek 按 token 计费）。`backfillRuntimeStatus` 前的 cost 精度需在 N5 前修正为 token 级。

---

## 4. 结论

- 「接 LLM 执行」已完成：`executeCapabilityWithLlm` + `backfillRuntimeStatus` 打通了「能力执行 → 真实观测 → RuntimeStatus 回填」链路。
- 首份执行观测证明：真实 latency（550ms）与加载 latency（14ms）相差 ~40 倍，若用加载开销做权重校准会严重失真。
- N5 权重校准仍需：① cost 改 token 级精确计费；② 5 能力各累积多轮 rollingWindow 样本。
