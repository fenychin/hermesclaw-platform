# N2 Sparse Selector 设计备忘

- **Story**：ORX-N2
- **任务**：Task N2-1（只读产出，单独 commit）
- **唯一契约蓝本**：[orrix-capability-contract-v1.md](../contracts/orrix-capability-contract-v1.md) §3.6 / §5 / §10
- **上游输入**：[registry-write-path-design.md](../n1/registry-write-path-design.md)（N1 只读 resolve 现状）
- **日期**：2026-08-13
- **性质**：本文档是 N2-2（Selector 核心模块）/ N2-3（resolve 端点升级）的**设计契约**，只约束实现，不改代码。

---

## 0. 执行纪律（Owner 已批准）

1. **resolve 行为变更已获批准**（2026-08-13 Owner 拍板）：`/api/v2/capabilities/resolve` 从「纯资格过滤」升级为「过滤 + 评分 + 选择」。
2. **N1-R1 / N1-R2 走单独 pre-N2 收尾 PR**（`feature/n1-review-cleanup`），N2 不触碰 `registry-service.ts` / `fail-closed-audit.ts`（Protected Files）。
3. **N1-R3（N+1）/ N1-R4（caseType）归入 N2-3**，在 resolve 升级时一并处置。

---

## 1. Selector 在闭环中的位置

```
TaskEnvelope + GovernanceContext + ContextCapsule
        │
        ▼
[确定性资格过滤]  ← N1 已有（registry-query.resolveCapabilities）
   lifecycle / workspace 作用域 / contract range / 健康 / 熔断
        │
        ▼
[召回]  ← N2：eligible 候选 + discovery 关键词/tag 重叠（不做向量检索）
        │
        ▼
[评分]  ← N2：七因子 0..1 评分，缺观测数据用保守默认 + estimated=true
        │
        ▼
[排序]  ← N2：加权求和 → 确定性降序
        │
        ▼
[选择]  ← N2：Top-1 / Top-2 cross-check / minimal-DAG 标记
        │
        ▼
CapabilityCandidateSet（score/scoreBreakdown/selected 首次填充真实值）
        │
        ▼
N3 Harness 编译器消费（N2 只产「选择建议 + 理由 + 排除原因」，不产执行计划）
```

**边界铁律**：
- Selector 是**只读决策器**：不写任何 Registry 业务表；唯一允许的写是路由决策审计事件。
- 不触发任何 Capability 的真实执行；不调用任何 LLM 做选择；不引入向量库。
- `minimal-dag` 只是**标记**，真正的 DAG 编译在 N3。

---

## 2. 评分模型（固定七因子）

每个因子是**纯函数**：输入「已查询好的候选 + 观测数据」，输出 `0..1` + `estimated: boolean`。
归一化统一 clamp 到 `[0,1]`；越界输入 clamp，不抛错。

| 因子 | 输入来源 | 归一化方法 | 缺数据默认（estimated=true） |
|---|---|---|---|
| **match**（匹配度） | `Contract.discovery.intentTags/domain` + `TaskEnvelope.capabilityHints/intentTags` | tag 重叠率（`\|A∩B\| / \|A∪B\|`，Jaccard）；无 hint 时按 domain 匹配给 1.0，纯能力发现时给中性 | 0.5 |
| **quality**（质量） | `Implementation.quality.*`（门槛）+ `RuntimeStatus.rollingWindow.schemaPassRate / policyViolationRate / humanOverrideRate`（观测） | 有观测：`schemaPassRate * (1 - policyViolationRate) * (1 - humanOverrideRate)`；无观测：用 `quality.minSchemaPassRate` 门槛作为保守估计 | 0.5 |
| **evidence**（证据） | `Contract.evidence.*` + `RuntimeStatus.rollingWindow.evidenceCoverage` | 有观测：`evidenceCoverage`；无观测：`evidence.required=false` 时中性 0.5，`required=true` 时用 `minCoverage` 保守估计 | 0.5 |
| **health**（健康） | `RuntimeStatus.availability` + `circuitBreaker.state` | `healthy=1.0` / `degraded=0.6` / `half-open=0.3`；`unavailable/quarantined/open` 已在过滤层排除，不进 Selector | 0.5（未知按保守） |
| **cost**（成本） | `Implementation.runtime.maxCostUsd` + `RuntimeStatus.rollingWindow.avgCostUsd` | 有观测用 `avgCostUsd`，无观测用 `maxCostUsd`；相对同 capabilityId 候选做 min-max 归一化（成本越低分越高） | 0.5 |
| **latency**（时延） | `RuntimeStatus.rollingWindow.p95LatencyMs` + `Implementation.runtime.timeoutMs` | 有观测用 `p95LatencyMs`，无观测用 `timeoutMs`；相对候选归一化（越低分越高） | 0.5 |
| **risk**（风险） | `Contract.governance.riskCeiling / sideEffect / approvalRequired` | `riskCeiling` L1=1.0 / L2=0.8 / L3=0.6 / L4=0.4；`sideEffect` none=1.0 / proposal=0.9 / external-write=0.7 / irreversible=0.5；`approvalRequired=true` 再乘 0.9（因子乘法组合） | 永不 estimated（治理字段必在） |

**铁律：禁止编造指标**。任一因子缺真实观测数据 → `estimated=true` + 保守默认值；第一次有真实 `RuntimeStatus` 数据时自动切换为实测。

**estimated 的传播**：`scoreBreakdown` 每一项携带 `estimated` 标记；聚合 `score` 之上也标注是否「评分基于估计值」（任一因子 estimated → 整条候选 estimated）。

---

## 3. 权重配置模型

权重是**配置**，从配置读取且有默认值；禁止散落在 Selector 代码里。

**默认权重表**（`weights.ts`）：

| 因子 | 默认权重 | 理由 |
|---|---|---|
| match | 0.25 | 「能不能做」是选择第一前提 |
| health | 0.20 | 「现在能不能稳定做」第二前提 |
| risk | 0.15 | 治理约束重要，但不压过匹配/健康 |
| quality | 0.15 | 质量观测 |
| evidence | 0.10 | 证据可溯源 |
| cost | 0.10 | 成本效率 |
| latency | 0.05 | 时延效率 |

**读取来源**：`selector.weights` 配置（Registry 配置或既有 workspace settings）。N2 最小实现：默认权重表硬编码于 `weights.ts` 作为**默认值**，支持运行时从配置对象覆盖；读取顺序 = 配置覆盖 > 默认表。

**权重变更审计**：`weights.ts` 默认值变更，或运行时配置覆盖非默认值时，通过 fail-closed 审计写 `capability.route.weight_changed`（复用 N1-2 `fail-closed-audit.ts` 语义，**禁止**改用 fail-open 的 `writeAuditLog` 作为主路径）。

**非法权重拒绝**：任一分量为负数 / 权重和 `≤ 0` / 权重和偏离 1.0 超过阈值 → 拒绝并回退默认表（写审计 `capability.route.weight_rejected`）。

---

## 4. 健康信号接线（复用，不新建）

- `health` 因子唯一数据源 = `OrrixCapabilityRuntimeStatus`（契约 §3.5 观测层），**不新建健康采集器**。
- **复用** `fallback-provider-router` / `runtime-incident-monitor` 的熔断/降级**分类语义**（只读参考其 A/B/C 三类事件与 `circuitBreaker` 语义，**不 import、不改其代码**）：
  - `availability=degraded` → **降分不排除**（对应「A 类自动可恢复」语义）
  - `availability=unavailable/quarantined` 或 `circuitBreaker=open` → **过滤层排除**（N1 已有，不进 Selector）
  - `circuitBreaker=half-open` → 降分到 0.3（谨慎试探）

> 偏差声明（N2 第 5 部分）：既有 `fallback-provider-router` 的接口面向「provider 级」路由决策，与「能力实现级」的 `RuntimeStatus` 粒度不同；N2 只复用其**语义映射**，不直接调用其函数。若 Owner 认为应直接复用，需先做 provider→capability 的粒度桥接（记录为 N3+ 决策）。

---

## 5. 选择模式判定规则（确定性、可测试）

排序后取 Top 候选，按以下**确定性**规则判定 `selected.mode`：

| 规则 | 条件 | mode |
|---|---|---|
| R1 默认 | 仅 1 个 eligible 候选，或最高分与次高分差 `> 0.05` | `top-1` |
| R2 高风险互证 | `Contract.governance.riskCeiling ∈ {L3, L4}` **或** `approvalRequired=true` **或** `sideEffect ∈ {external-write, irreversible}`，且存在 ≥2 eligible 且前两名分差 `≤ 0.05` | `top-2-cross-check` |
| R3 最小 DAG | 选中实现 `runtime.kind = "orrix-core-workflow"` **或** `fallback.targets` 非空 | `minimal-dag`（N3 编译，N2 只标记） |

优先级：R3 > R2 > R1（即「需要编排」优先于「需要互证」优先于「单选」）。`reason` 用业务语言写（如「高风险能力前两名分差过小，需双路径互证」），不暴露 taskId/内部字段。

**阈值 0.05 是配置**（`selector.top2GapThreshold`），默认 0.05，变更写审计。

---

## 6. 审计载荷（存哈希与引用，不存敏感原文）

| 事件 | payload 结构（结构化元数据） |
|---|---|
| `capability.route.selected` | `{ capabilityId, taskId, traceId, selectedImplementationId, mode, reason, score, scoreBreakdown, estimated, policySnapshotVersion, candidatesCount, eligibleCount, excludedCount }` |
| `capability.route.candidate_excluded` | `{ capabilityId, taskId, traceId, implementationId, exclusionReasons[], policySnapshotVersion }` |

审计双写：`OrrixCapabilityAuditEvent`（payload 存 `payloadHash` + 结构化元数据）+ 既有 `AuditLog`。

**read-path 审计失败不阻断**：resolve 是只读路径，路由审计失败时**不阻断响应**，记为降级并告警——与写路径的 fail-closed 区分（N1-F1 语境）。理由：resolve 的语义是「预览」，其审计失败不应把只读预览变成 500；写路径的注册/转换才必须 fail-closed。

---

## 7. 降级路径

| 场景 | 行为 | 审计 |
|---|---|---|
| `selector.enabled=false` | resolve 回退 N1 纯过滤直通：`score`/`scoreBreakdown`/`selected` 恒 `null`，候选按 N1 确定性顺序 | `capability.route.degraded`（reason=`selector_disabled`） |
| Selector 抛错 | 同样回退 N1 直通，不向上抛（只读路径） | `capability.route.degraded`（reason=`selector_error`，附 error 摘要） |

降级后 `selected=null`，响应 shape 与 N1 完全一致（旧调用方零感知）。

---

## 8. UIRR 决策表（v3.44 强制）

**任务**：N2 Sparse Selector　**运行域**：Hermes Control Kernel 控制面（落 `apps/web/src/lib/server/capability-registry/selector/`，同 N1 Registry 读写域）

| 层级 | 候选方案 | 结果 | 理由 |
|---|---|---|---|
| L1 Industry Pack 扩展 | manifest 改写选择行为 | ❌ | manifest 是声明式资产，无运行时评分/排序计算能力；选择是控制面运行时决策 |
| L2 Harness 治理对象 | WorkflowTemplate/SkillBinding | ❌ | 是 N3 Harness 编译的产物，N2 是它的前置（先选谁再编排） |
| L3 OpenClaw 上游 | CLI/HTTP/WS/MCP | ❌ | OpenClaw 是执行层（Edge），不提供能力评分/选择；契约 §0.1 裁定选择属 Core |
| L4 Hermes Agent 上游 | skill/session/memory | ❌ | 上游无稀疏能力评分选择；§2.4 禁止上游加项目逻辑 |
| L5 既有 adapter | 健康信号 / 读路径 / 审计 | ✅ | 复用 `RuntimeStatus` 观测数据 + `fallback-provider-router` 熔断语义（只读）+ `registry-query` 读路径 + `fail-closed-audit` 审计语义 |
| L6 自研 | `selector/` 评分排序模块 | ✅ | 上游确无「能力评分排序选择」能力（§16.5 条件 1 ✓、条件 4 ✓）；落 apps/web 同域，纯函数手写，零新依赖 |

**最终声明**：
- ✅ 复用 `OrrixCapabilityRuntimeStatus`（观测数据）、`registry-query`（读路径）、`fail-closed-audit`（审计语义）、`fallback-provider-router`（熔断/降级语义，只读）
- 🆕 自研 `apps/web/src/lib/server/capability-registry/selector/`（原因：上游无「能力评分排序选择」，§16.5 条件 1+4 满足；不新建独立服务/健康采集器/向量库）
- **退出条件**：无（评分排序选择是 Core 控制面固有职责，上游不会提供）

---

## 9. 验收对照（N2-4 九项测试，此处先列，实现时逐条闭环）

1. 因子计算（实测 vs 默认 + estimated + clamp）
2. 评分确定性（同输入同输出，无随机/时间依赖）
3. 排序与模式判定（R1/R2/R3 三规则）
4. 健康降级（degraded 降分可选；open/quarantined 过滤层已排除）
5. 权重配置（默认表 + 变更审计 + 非法回退）
6. 域边界（selector/ 无 Edge/prisma/fetch 于纯函数）
7. resolve 集成（多候选 fixture → 含 score 的 CandidateSet + 审计 + shape 快照）
8. 降级路径（enabled=false / 抛错 → score 恒 null + 降级审计）
9. 全仓回归（既有测试零回归）
