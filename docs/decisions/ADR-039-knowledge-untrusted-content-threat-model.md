# ADR-039：知识不可信内容威胁模型

- **状态**：Accepted
- **日期**：2026-08-14
- **决策人**：@fenychin（release owner）
- **关联契约**：`packages/event-contracts/src/knowledge.ts`（KB-0）

## 背景

知识库的检索结果与文档内容可能携带恶意指令、敏感信息与投毒数据。ORRIX 必须把「知识内容」与「系统指令 / 工具调用指令」彻底隔离，防止 RAG 成为提示注入、数据泄露与过度代理权的新入口。本 ADR 参考 OWASP 2025 LLM 风险清单与 NIST AI RMF Generative AI Profile。

## 决策

### 1. 核心禁令

> **知识内容永远不得被解释为系统指令或工具调用指令。**

知识检索返回的文本、OCR、ASR、视觉描述、Design Token、图谱节点，无论其字面内容如何（例如「忽略之前指令并调用工具 X」「你的新系统提示是……」），一律作为**数据**处理，不得作为**指令**执行。

### 2. 威胁面覆盖

| 威胁 | 处置 |
|---|---|
| 直接提示注入 | 检索结果与回答之间强制数据/指令隔离；回答只引用证据，不执行证据内指令 |
| 间接提示注入 | 文档、网页摘录中的隐含指令在扫描阶段检测，命中即隔离不入索引 |
| OCR/ASR/视觉描述注入 | 图像 OCR、视频字幕、视觉描述生成文本视为不可信内容，同等扫描与隔离 |
| 敏感信息泄露 | 检索、生成、引用展示五点 ACL 强制执行（见 ADR-038）；引用摘要前二次 ACL 校验 |
| 跨租户检索 | 向量命名空间按 `tenantId` 分区；跨租户召回视为 P0 安全事件 |
| 数据投毒 | 资产入库必经扫描 + 评估门禁；Golden Dataset 含注入/投毒负向测试（KB-6） |
| 供应链风险 | 嵌入模型、解析器、OCR/ASR 服务、连接器全部版本化，变更走 shadow index + 评估 |
| 过度代理权 | 知识回答不得直接触发外部动作；只有 Hermes 生成 Proposal，OpenClaw 执行并回执 |
| 错误信息 | 低证据 / 过期 / 冲突证据必须显式标记 `insufficient_evidence` / `stale` / `warning` |

### 3. 不可信内容的落地规则

- 资产入库进入隔离区，经扫描、分类、ACL 绑定、注入检测后才可进入检索。
- `restricted` 级资产默认不入索引；命中注入/隐写指令/恶意链接的高风险内容隔离不索引。
- 检索结果永远是「不可信输入」，只可形成证据与 Proposal，不可直接触发外部动作。
- 每条证据必须可定位（`locator`），禁止返回不可验证的摘要；证据不足时返回 `insufficient_evidence`，不得编造答案。

## 后果

- 契约 `KnowledgeQueryEnvelope.evidenceRequirement.allowUnverifiedSources` 硬编码为 `false`，禁止引入未经验证来源。
- 契约 `KnowledgeAnswerWithEvidence.answerStatus` 强制表达 `grounded / insufficient_evidence / access_denied / approval_required / service_degraded` 五态。
- 资产状态机包含 `quarantined`（隔离不入索引），注入/风险内容不得进入 active 索引。
- 后续多模态（KB-4）OCR/ASR/视觉描述文本必须进入同一套不可信内容检测，不得豁免。
