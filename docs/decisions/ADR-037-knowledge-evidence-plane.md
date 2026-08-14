# ADR-037：知识证据平面（Knowledge Evidence Plane）四层模型与知识谱系

- **状态**：Accepted
- **日期**：2026-08-14
- **决策人**：@fenychin（release owner）
- **关联契约**：`packages/event-contracts/src/knowledge.ts`（KB-0）

## 背景

ORRIX 的企业知识库不应建成「文件上传 + 向量数据库 + 聊天回答」的通用 RAG 功能。向量索引、关键词索引、知识图谱、OCR、ASR、视觉描述与品牌 Design Token 都只是知识资产的**派生物**，不是业务事实本身。若把这些派生物当作事实源，后续 RAG 会成为绕过 Hermes 治理、绕开 ACL 与审计的新入口。

本 ADR 在**不实现任何检索功能**的前提下，锁定知识资产的四层数据模型与知识谱系，作为 KB-1 至 KB-7 的契约地基。

## 决策

### 1. 四层数据模型

知识证据平面由四个不可混同的层组成，任何一层都不构成业务事实源：

| 层 | 对象 | 性质 | 可否重建 |
|---|---|---|---|
| **原始资产层** | `KnowledgeAsset` / `KnowledgeAssetVersion` | 不可变原件，按 `contentDigest` 与版本管理 | 不可重建，是唯一事实锚点 |
| **派生知识层** | `KnowledgeDerivative`（页文本、OCR、ASR、视觉描述、视频切片、Design Token、组件元数据） | 由解析/生成器产出的中间表示 | 可由原始资产重新生成 |
| **可检索索引层** | `KnowledgeIndexSnapshot`（关键词索引、向量索引、可选领域图谱） | 检索加速结构，绑定生成器版本 | 可完全重建 |
| **证据与治理层** | `KnowledgeEvidence` / `KnowledgeAnswerWithEvidence` / `KnowledgeEvidenceReceipt` / `KnowledgeEvaluationReport` | 检索结果、引用、ACL 决策、评估结论、审批与回执 | 不可伪造，必须可回溯 |

### 2. 派生物不是事实源（硬性禁令）

以下对象一律定位为**派生物**，禁止作为业务事实源，禁止直接据此触发外部动作：

- 向量索引（vector index）
- 关键词索引（keyword index / FTS）
- 知识图谱（knowledge graph）
- OCR 文本
- ASR 转写
- 视觉描述（visual description）
- Design Token / 组件元数据

派生原则：

- 派生物必须绑定「生成器版本」（如 `embeddingModelVersion`、`chunkingPolicyVersion`、`rankingPolicyVersion`、OCR/ASR 模型版本）。
- 派生物必须绑定其来源资产版本 `assetVersionId` 与 `sourceDigest`，可回溯、可重建。
- 索引快照不可变，检索器按 `activeIndexSnapshotId` 原子切换，禁止原地覆盖。

### 3. 知识谱系（端到端治理链）

```
原始资产 → 派生物 → 索引快照 → 检索证据 → Hermes 决策 → OpenClaw 执行 → ActionReceipt
```

每一条边都必须可审计：

- **原始资产 → 派生物**：记录生成器版本、输入摘要、输出摘要。
- **派生物 → 索引快照**：记录嵌入模型版本、分块策略版本、重排序策略版本。
- **索引快照 → 检索证据**：每条证据携带 `assetVersionId`、`derivativeId`、`locator`、`sourceDigest`、`aclDecisionId`。
- **检索证据 → Hermes 决策**：Hermes 基于证据生成受策略约束的 `Proposal`，检索结果永远是「不可信输入」。
- **Hermes 决策 → OpenClaw 执行**：仅 OpenClaw 执行外部动作。
- **OpenClaw 执行 → ActionReceipt**：外部写/状态变更必须产生回执。

### 4. 域边界

| 能力 | 所属域 | 边界 |
|---|---|---|
| 意图解析、任务定义、风险分级、审批、评估、Proposal/Rollback | Hermes | 唯一控制内核，不保存行业知识逻辑 |
| 知识 schema、行业知识域、内容解析、索引、检索、引用、品牌规则 | Industry Pack（Enterprise Knowledge Pack） | 行业差异全部收敛在 Pack |
| 文件上传、外部数据源同步、OCR/ASR、连接器调用 | OpenClaw | 唯一执行层，所有外部 I/O 产生事件或回执 |
| 租户隔离、审计查询、审批记录、保留与删除策略 | Governance | Industry Pack 不得私自绕过 |

## 后果

- 所有知识相关契约对象必须携带 `taskId` / `workflowRunId` / `tenantId` / `actor` / `auditTraceId`；查询类对象额外强制 `policySnapshotId`。
- 任何把「索引成功」当作「知识可信」的展示被禁止；索引成功只表示「可检索」，可信必须经扫描、ACL、评估、审批四关。
- KB-1 及之后不得引入「向量库成为唯一事实源」的路径；向量检索只能是 Hybrid RAG 的一个分支。
