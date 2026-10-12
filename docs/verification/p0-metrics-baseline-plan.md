# P0 度量基线方案

- **阶段**：接线分析（[1n1-dialog-wiring-analysis.md](../1n1-dialog-wiring-analysis.md)）第 12 节的 P0 阶段
- **性质**：度量基线建设（纯观测，不改产品行为）
- **日期**：2026-08-21
- **目标**：在「1+N+1 蓝图 × 对话框」接线动工前，先建立可度量的基线，证明：① 慢道收益真实存在；② 快道速度不被劣化；③ KB 内容覆盖率足够支撑慢道（否则空库走慢道是纯延迟成本）。

## 版本记录

| 版本 | 日期 | 变更说明 |
|---|---|---|
| v0.1-draft | 2026-08-21 | 初稿：指标定义 + 埋点说明 + 聚合方法 + KB 门槛 + 质量抽样框架。已完成代码改动（埋点 + 盘点脚本），基线数值待首次采集填入。 |

---

## 1. 度量指标定义

| 指标 | 定义 | 采集点 | 用途（对应接线分析门禁） |
|---|---|---|---|
| chat 首 token 延迟 | 请求进入 `handleChatPost` → 首个流式 delta（reasoning 或 text）到达的毫秒数 | chat-route-service 埋点 | 快道 SLO：P95 < 2.5s；慢道 SLO：P95 < 12s |
| chat 端到端耗时 | 请求进入 → `chat.completed` 落库的毫秒数 | 同上 | 观测总链路，区分「首 token 慢」vs「生成/后处理慢」 |
| KB active 资产量 | 各 workspace `knowledge_assets` 中 `status='active'` 的资产数 | `kb-inventory.ts` | 慢道路由门槛（空库/低库短路） |
| 引用覆盖率 | 有真实证据引用的回答占比 | 人评 / Golden Dataset | 慢道质量门禁 ≥ 80% |
| 忠实度 | 答案与证据一致（抽样人评） | 人评 | 慢道质量门禁 ≥ 基线 +15pp |
| 编造引用数 | 引用无法回溯到资产/证据的次数 | 人评 | 硬门禁 = 0（一票否决） |
| 人工推翻率 | 用户否定/纠正回答的占比 | 复用现有反馈机制 | ≤ 基线 |

---

## 2. 已实施的代码改动

### 2.1 chat 首 token / 端到端埋点

文件：[chat-route-service.ts](../../apps/web/src/lib/server/chat/chat-route-service.ts)

- 入口计时：`chatMetricStartMs = Date.now()`（函数体首行，覆盖前置 inject/capsule/memory 的阻塞延迟）。
- 首 token 回填：在 `openStream` 包装的 `wrappedDelta` 中，首个 delta 到达时回填 `firstTokenLatencyMs`，并输出结构化日志 `logger.info("chat.metric.first_token", { firstTokenMs, provider, model, workspaceId, traceId })`。
- 持久化：`chat.completed` 的 `executionEvent.payload` 追加 `firstTokenMs` / `totalMs` 字段（`payload` 为 Json，无需改 schema）。

> 说明：本埋点只新增 `Date.now()` 计时与日志/字段，不改变流式内容、不改变任何分支行为，属纯观测。

### 2.2 KB 资产盘点脚本

文件：[kb-inventory.ts](../../scripts/perf/kb-inventory.ts)

- 只读 `groupBy(tenantId, status)` 统计，输出各 workspace 的 `total` / `active` / 状态分布 / `flag`（ok / low / empty）。
- 支持 `KB_THRESHOLD` 环境变量（默认 10）。
- 输出 stdout + `docs/performance/kb-inventory-<ts>.json`。

---

## 3. 数据采集与聚合方法

### 3.1 chat 延迟样本采集（从 ExecutionEvent 表）

首 token 与端到端已随 `chat.completed` 事件持久化到 `ExecutionEvent.payload`（Json 字段）。聚合查询：

```sql
SELECT
  payload->>'workspaceId' AS workspace_id,
  (payload->>'firstTokenMs')::numeric AS first_token_ms,
  (payload->>'totalMs')::numeric AS total_ms,
  "createdAt"
FROM "ExecutionEvent"
WHERE "eventType" = 'chat.completed'
  AND payload ? 'firstTokenMs'
  AND payload->>'firstTokenMs' IS NOT NULL
ORDER BY "createdAt" DESC
LIMIT 1000;
```

### 3.2 分位计算（P50 / P95 / P99）

与 [baseline.ts](../../scripts/perf/baseline.ts) 一致：

```
sorted = sort(samples)
percentile(p) = sorted[floor(p/100 * len)]   // 最接近（floor）分位
```

快道/慢道判定需按 `provider` / `model`（payload 之外的日志字段）与意图分流分层统计。

### 3.3 KB 资产盘点采集

```bash
pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/perf/kb-inventory.ts
# 自定义门槛
KB_THRESHOLD=10 pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/perf/kb-inventory.ts
```

---

## 4. KB 门槛（质量上界管理）

以 `active` 资产量作为「慢道有无收益」的代理指标：

| active 资产量 | 判定 | 建议动作 |
|---|---|---|
| 0 | 空库 | 慢道强制短路为快道，附提示「知识库内容不足」 |
| 1 ~ THRESHOLD-1（默认 < 10） | 低库 | 不自动触发慢道；用户显式升档时允许，但附覆盖率不足提示 |
| ≥ THRESHOLD | 达标 | 允许强信号自动触发（L2，误判率 < 5% 后放量） |

> 门槛值 `10` 是建议初值，待首次盘点后按真实分布校正（见 §6 待执行步骤第 3 条）。空库短路必须在路由层（进 plan 之前），避免白付检索往返。

---

## 5. 回答质量抽样框架

P0 不自动评定质量（需人工 + Golden Dataset），先定义方法，供后续阶段执行：

### 5.1 抽样对象

- 从 `ExecutionEvent`（`chat.completed`）抽取 N 条（建议 ≥ 30，覆盖 chat/analysis/知识提问三类）。
- 优先覆盖命中知识库意图的提问（慢道候选样本）。

### 5.2 评定维度（每条样本 4 项）

| 维度 | 判定标准 | 取值 |
|---|---|---|
| 都有哪些引用 | 回答是否携带 `knowledge:<receiptId>` 等可回溯引用 | 有引用 / 无引用 |
| 忠实度 | 答案是否与支撑证据一致 | 1–5（人评） |
| 编造引用 | 引用能否回溯到真实资产/证据 | 是 / 否（硬门禁） |
| 需要的人工推翻 | 用户是否需纠正 | 是 / 否 |

### 5.3 输出

- 引用覆盖率 = 有引用样本数 / 总样本数
- 忠实度均值
- 编造引用数（必须为 0）
- 人工推翻率

---

## 6. 待执行步骤（基线数值首次采集）

1. 部署埋点后，采集 chat 首 token / 端到端样本（§3.1），产出快道 P50/P95 基线。
2. 运行 `kb-inventory.ts`，产出各 workspace active 资产清单 + 空库/低库清单。
3. 按真实 KB 分布校正 `KB_THRESHOLD`（若多数 workspace 资产数集中在某区间，阈值取该区间的自然分界）。
4. 从 `ExecutionEvent` 抽取 30 条样本，完成 §5 的质量抽样基线。

以上数值回填到本文件的 `docs/performance/baseline-*.md` 或本文件附录，作为后续 C 阶段（慢道接线）的对比基准。

---

## 7. 回滚说明

- 埋点改动为零行为变更（仅计时 + 日志 + ExecutionEvent.payload 字段），无需功能回滚；如需停止采集，移除 `wrappedDelta` 包装与 `chatMetricStartMs`/`firstTokenLatencyMs` 即可。
- `kb-inventory.ts` 为只读脚本，无回滚需求。
- 本阶段不引入 schema 变更、不新增持久化表、不改任何产品决策路径。