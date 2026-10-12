# N4 真实观测 vs 估计值 — 首轮偏差分析

- **日期**：2026-08-14
- **性质**：N4-6 完成报告的一部分，决定 N5 权重校准起点。
- **结论先行**：**N2-F2 仍有效，权重校准尚不能启动**——N3/N4 的「真实观测」是文件 I/O 开销，不是能力执行成本/时延，与 N2 评分因子所需的 RuntimeStatus 观测不在同一维度。

---

## 1. N2 的估计值（评分因子，estimated=true）

N2 Selector 七因子中，依赖 RuntimeStatus 观测的 5 项在无数据时全部用保守默认 0.5 并标 `estimated=true`：

| 因子 | 估计值 | 所需真实观测 | 当前状态 |
|---|---|---|---|
| quality | 0.5 | `rollingWindow.schemaPassRate / policyViolationRate / humanOverrideRate` | 无 → estimated |
| evidence | 0.5 | `rollingWindow.evidenceCoverage` | 无 → estimated |
| health | 0.5 | `availability` + `circuitBreaker` | 无 → estimated |
| cost | 0.5 | `rollingWindow.avgCostUsd` | 无 → estimated |
| latency | 0.5 | `rollingWindow.p95LatencyMs` | 无 → estimated |

（match / risk 为契约级字段，非观测维度，不参与此偏差分析。）

---

## 2. N3/N4 的真实观测（capability-executor）

N3/N4 的真实执行路径（`executeCapabilitySkill`：resolve entryRef → 读 YAML → 解析 skill）产出的实测值：

| 观测 | 实测值 | 语义 |
|---|---|---|
| costUsd | **0** | 文件读取，无 LLM 调用 |
| durationMs | **2–14ms** | 文件 I/O + YAML 解析（首次 14ms 含 yaml 模块冷加载） |
| successRate | 100%（3/3 skill 解析成功） | 解析成功率，非能力执行成功率 |

---

## 3. 偏差分析（诚实结论）

**关键发现：两组值不在同一维度。**

| 维度 | 估计值（N2 评分因子） | 真实观测（N3/N4） |
|---|---|---|
| 测量对象 | 能力**执行**（LLM 推理）的成本/时延/成功率 | 能力**加载**（文件 I/O + YAML 解析）的成本/时延 |
| cost | 0.5（估计） | 0（文件读） |
| latency | 0.5（估计） | 2–14ms（文件读） |

因此：

1. **无法做有意义的「估计 vs 实测」偏差量化**——估计值针对的是「能力执行」，而 N3/N4 实测的是「能力加载」，二者是不同阶段。用 2–14ms 的加载时延去校准「执行时延」的权重是**语义错配**。
2. **N2-F2 依然成立**：`estimated=true` 的 5 个因子仍未获得真正的 RuntimeStatus 观测。
3. **权重校准（N5）的起点条件未满足**：需要 `capability-executor` 接 LLM 语义执行（`loadIndustryPrompt` + `llm-provider.callLlmText`），产生真实的 `avgCostUsd / p95LatencyMs / schemaPassRate / evidenceCoverage` 后，才能做首轮有意义的偏差分析。

---

## 4. 对 N5 的输入

- N5 的权重校准**不能**以本证据的 2–14ms / cost=0 为观测样本。
- 权重校准的前置 = **LLM 执行接线**（产生真实成本/时延/成功率），这是 N4 之后、N5 之前的独立接线项。
- 建议 N5 开工前先登记该前置项（「CAPABILITY LLM 执行接线 + RuntimeStatus 观测回填」），否则 N5 的权重校准会基于错误的观测维度。

---

## 5. 一以贯之的诚实性声明

N3 与 N4 的「真实执行」均证明**链路真实可跑通**（非 mock 冒充），但都止步于「resolve + load」级别，未做 LLM 语义执行。这一边界在 N3 证据、N4 证据、本偏差分析三处一致声明，未在任何一处把加载开销冒充成执行观测。
