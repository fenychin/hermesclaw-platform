# ORRIX KB-0 至 KB-7 Claude Code 实施 Prompt

## 使用规则

每个工单都必须先输出以下 6 项，再开始编码：

1. 所属层级：Hermes / OpenClaw / Industry Pack / Governance / UI Projection
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

每个工单完成后必须输出：

A. 本次变更目标  
B. 所属层级  
C. 涉及文件  
D. 闭环链路  
E. 风险点  
F. 验收方法  
G. 最高规则核验  
H. 不符合项与重构方案

禁止事项：

- 禁止跳过契约设计直接编码。
- 禁止用假数据冒充闭环。
- 禁止把行业知识逻辑写入 Hermes 内核。
- 禁止前端绕过 ORRIX Gateway 直接调用外部连接器。
- 禁止无 ExecutionEvent / ActionReceipt / AuditLog 的外部动作。
- 禁止把向量索引当作业务事实源。
- 禁止把“索引成功”显示为“知识可信”。

---

## KB-0：Evidence Plane Contracts & Threat Model

```text
你是 ORRIX 的实现工程师。当前任务是 KB-0：Evidence Plane Contracts & Threat Model。

目标：
在不实现任何检索功能的前提下，先锁定企业知识库的契约、威胁模型、ADR 与测试门禁，防止后续 RAG 成为绕过治理的新入口。

仓库约束：
- 后端契约优先放在 src/orrix-gateway/src/contracts/types.ts 或新增 src/orrix-gateway/src/contracts/knowledge.ts。
- ADR 放在 docs/decisions/，编号从 ADR-037 开始，除非仓库已有更新编号。
- 不修改既有 Hermes / OpenClaw / Harness / Receipt 语义。
- 不引入向量数据库、不实现上传、不实现 UI。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 新增 docs/decisions/ADR-037-knowledge-evidence-plane.md
   - 定义 KnowledgeAsset / KnowledgeAssetVersion / KnowledgeDerivative / KnowledgeIndexSnapshot / KnowledgeEvidence 四层模型。
   - 明确向量索引、关键词索引、图谱、OCR、ASR、视觉描述、Design Token 都是派生物，不是业务事实源。
   - 明确知识谱系：原始资产 → 派生物 → 索引快照 → 检索证据 → Hermes 决策 → OpenClaw 执行 → ActionReceipt。
2. 新增 docs/decisions/ADR-038-knowledge-acl-tenant-isolation.md
   - 定义 tenantId、aclVersion、principals、sensitivity、retentionPolicyId。
   - 明确 ACL 必须在索引、检索、生成、引用展示、下游行动五个点一致强制执行。
   - 明确权限收紧后的派生物隔离/删除任务。
3. 新增 docs/decisions/ADR-039-knowledge-untrusted-content-threat-model.md
   - 覆盖直接提示注入、间接提示注入、OCR/ASR/视觉描述注入、敏感信息泄露、跨租户检索、数据投毒、供应链、过度代理权、错误信息。
   - 明确知识内容永远不得被解释为系统指令或工具调用指令。
4. 新增或扩展契约：
   - KnowledgeAssetKind
   - KnowledgeSensitivity
   - KnowledgeAssetStatus
   - KnowledgeAssetIngestRequest
   - KnowledgeQueryEnvelope
   - KnowledgeEvidenceLocator
   - KnowledgeEvidenceItem
   - KnowledgeAnswerWithEvidence
   - KnowledgeEvidenceReceipt
   - KnowledgeIndexSnapshot
   - KnowledgeEvaluationReport
5. 所有契约必须包含：
   - taskId
   - workflowRunId
   - tenantId
   - actor
   - auditTraceId
   - policySnapshotId（查询时）
6. 新增测试：
   - 缺少 taskId / workflowRunId / tenantId 的请求必须 schema 校验失败。
   - evidence locator 必须支持 page / image_region / video_timecode / design_token / component。
   - allowUnverifiedSources 只能是 false。
   - KnowledgeAnswerWithEvidence 必须能表达 grounded / insufficient_evidence / access_denied / approval_required / service_degraded。

验收：
- pnpm test 或仓库现有测试命令通过。
- 新增契约不破坏既有 TypeScript 编译。
- ADR 明确禁止向量库成为唯一事实源。
- ADR 明确知识回答不能绕过 Hermes 直接触发外部动作。

完成后输出 A-H 交付格式。
```

---

## KB-1：Text Asset Ingest + ACL + Hybrid Retrieval + Evidence Receipt

```text
你是 ORRIX 的实现工程师。当前任务是 KB-1：Text Asset Ingest + ACL + Hybrid Retrieval + Evidence Receipt。

目标：
实现最小可信文本知识闭环：文本资产登记、ACL 绑定、解析、分块、关键词/向量混合检索、证据回执。只做认知型能力，不触发任何外部写动作。

前置条件：
- KB-0 已合并。
- 不修改 Hermes 内核语义。
- 不让前端直接访问向量库或外部连接器。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 在 src/orrix-gateway/src/ 下新增 knowledge/ 模块。
2. 实现内存或 SQLite 版本的 KnowledgeAssetStore：
   - KnowledgeAsset
   - KnowledgeAssetVersion
   - KnowledgeDerivative
   - KnowledgeIndexSnapshot
   - KnowledgeEvidence
   - KnowledgeQuery
3. 实现文本资产 ingest：
   - 接收 KnowledgeAssetIngestRequest。
   - 生成 contentDigest。
   - 状态流：Draft → Scanning → Parsed → Indexed → Evaluated → Approved → Active。
   - 本阶段可以实现简化扫描，但必须保留 scanProfile 与风险标记。
4. 实现 ACL：
   - 每个 chunk 绑定 tenantId、assetVersionId、aclVersion、sensitivity。
   - 查询时先 ACL 过滤，再检索。
   - 引用展示前再次 ACL 校验。
5. 实现 Hybrid Retrieval：
   - 关键词检索可用 SQLite FTS 或简单倒排索引。
   - 向量检索可先用本地 embedding stub / deterministic embedding，但必须保留 embeddingModelVersion。
   - re-rank 可先实现确定性 score 融合，但必须记录 rankingPolicyVersion。
6. 实现 KnowledgeEvidenceReceipt：
   - 每次查询返回 evidence items。
   - 每项 evidence 必须能定位到 page 或 paragraph。
   - 每个 evidence 必须关联 sourceDigest 与 aclDecisionId。
7. 审计：
   - 资产创建、解析、索引、查询、证据生成、权限拒绝都必须写 AuditLog。
   - 所有事件必须绑定 taskId / workflowRunId / tenantId / auditTraceId。
8. API：
   - POST /knowledge/assets
   - POST /knowledge/assets/:id/parse
   - POST /knowledge/assets/:id/index
   - POST /knowledge/query
   - GET /knowledge/evidence/:id
9. 测试：
   - 无权限用户不能检索到 restricted 资产。
   - 资产撤销后，新查询不能返回旧证据。
   - 无证据时返回 insufficient_evidence，不得编造答案。
   - 每次查询必须生成 KnowledgeEvidenceReceipt。

禁止：
- 禁止调用真实外部 LLM。
- 禁止外部写动作。
- 禁止把检索结果直接标记为已批准知识。

验收：
- 可以通过 API 创建文本资产、解析、索引、查询并取得证据。
- 权限负向测试通过。
- 审计链可从 queryId 回溯到 assetVersionId 与 indexSnapshotId。

完成后输出 A-H 交付格式。
```

---

## KB-2：Knowledge Hub UI - Assets / Evidence / Audit

```text
你是 ORRIX 的实现工程师。当前任务是 KB-2：Knowledge Hub UI - Assets / Evidence / Audit。

目标：
在 ORRIX 前端新增“知识证据中心”页面，使用户能直观看到知识资产、证据、索引状态与审计链。UI 必须展示结果如何产生，而不是只展示答案。

前置条件：
- KB-0、KB-1 已合并。
- 前端只能通过 ORRIX Gateway API 获取数据。
- 不直接访问向量数据库、OCR、对象存储或外部连接器。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 在 frontend/src/pages/ 新增 KnowledgeHubPage.tsx。
2. 在 frontend/src/components/ 新增 knowledge/ 组件目录。
3. 页面结构：
   - Overview
   - Uploads & Connectors
   - Assets
   - Retrieval Evidence
   - Evaluation & Releases
   - Risk & Audit
4. KB-2 只实现 Assets / Retrieval Evidence / Risk & Audit 的可用版本；Uploads 与 Connectors 可以先展示真实状态和禁用按钮，不得假上传。
5. Assets 视图必须显示：
   - assetId
   - title
   - kind
   - sensitivity
   - status
   - owner
   - aclVersion
   - indexSnapshotId
   - auditTraceId
6. Retrieval Evidence 视图必须显示：
   - query
   - answerStatus
   - evidence items
   - sourceDigest
   - locator
   - aclDecisionId
   - retrievalConfidence
   - groundingStatus
   - freshnessStatus
7. Risk & Audit 视图必须显示：
   - automationLevel
   - riskLevel
   - approvalStatus
   - event stream status
   - receipt completeness
   - auditTraceId
8. 前端状态必须来自后端真实字段；不得硬编码“AI 已学习 N 份文件”。
9. 路由：
   - 在 App.tsx 增加 /knowledge 路由。
   - 在左侧导航增加“知识证据中心”。
10. 测试：
   - 页面能渲染空状态。
   - 页面能显示 insufficient_evidence / access_denied / approval_required / service_degraded。
   - 证据项必须能跳转到来源摘要与审计 Trace。

验收：
- 用户能从 UI 看到一个资产从 Draft 到 Active 的状态。
- 用户能从一次查询看到证据、权限判定、索引版本与审计 Trace。
- 页面不展示不可验证的营销式指标。

完成后输出 A-H 交付格式。
```

---

## KB-3：Brand Design System Structured Ingest

```text
你是 ORRIX 的实现工程师。当前任务是 KB-3：Brand Design System Structured Ingest。

目标：
将品牌设计系统作为独立结构化知识域接入 Knowledge Evidence Plane，而不是当作普通图片集合。支持 Design Tokens、组件文档、品牌规则与版本谱系。

前置条件：
- KB-0、KB-1、KB-2 已合并。
- Figma 等外部连接器不在本工单实现；本阶段只支持 JSON / Style Dictionary / Markdown / 组件文档上传。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 扩展 KnowledgeAssetKind：
   - brand_design_system
   - design_tokens
   - brand_component_doc
2. 新增 BrandDesignSystemDerivative：
   - tokenPath
   - tokenType
   - tokenValue
   - componentId
   - componentName
   - usageRule
   - prohibitionRule
   - accessibilityNote
   - version
3. 实现 Design Token 解析：
   - 支持 JSON / Style Dictionary 格式。
   - 每个 token 生成稳定 tokenPath。
   - 每个 token 绑定 assetVersionId 与 sourceDigest。
4. 实现品牌规则文档解析：
   - 提取 usageRule / prohibitionRule / accessibilityNote。
   - 每条规则必须能定位到原文段落。
5. 实现品牌查询证据：
   - locator 支持 design_token 与 component。
   - 查询“主 CTA 应该使用什么颜色”必须返回具体 tokenPath 与组件证据。
6. 审批：
   - 品牌设计系统发布为 official 版本必须 approval_required。
   - 未发布版本不得被高风险对外内容生成引用。
7. UI：
   - Knowledge Hub 增加 Brand System 视图。
   - 显示 Token 树、组件列表、版本差异、官方状态、审批状态。
8. 测试：
   - Draft 品牌版本不能被 official 查询引用。
   - 被撤销 token 不得出现在新证据中。
   - 每个品牌证据必须能回溯到 tokenPath 或 componentId。

验收：
- 可以上传一个 Design Token JSON 并生成结构化派生物。
- 可以查询品牌规则并返回可验证证据。
- 官方版本发布需要审批记录。

完成后输出 A-H 交付格式。
```

---

## KB-4：Image & Video Derivatives with Locators

```text
你是 ORRIX 的实现工程师。当前任务是 KB-4：Image & Video Derivatives with Locators。

目标：
为图像与视频资产建立可审计派生物与定位器，使多模态知识能被引用到图像区域或视频时间码，而不是只返回不可验证摘要。

前置条件：
- KB-0 至 KB-3 已合并。
- 不直接调用外部 OCR/ASR 服务；本阶段使用可替换的本地解析接口或 stub。
- 所有外部服务调用必须通过 OpenClaw，本工单只定义接口与本地实现。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 扩展 KnowledgeDerivative：
   - image_ocr
   - image_region
   - visual_description
   - video_transcript
   - video_timecode_segment
   - video_keyframe
2. 图像处理：
   - 记录 imageId、width、height、regions。
   - 每个 OCR 文本块绑定 region。
   - 每个 visual_description 绑定生成器版本与风险标记。
3. 视频处理：
   - 记录 durationMs、transcript segments、keyframes。
   - 每个 transcript segment 绑定 startMs / endMs。
   - 每个 keyframe 绑定 timestampMs。
4. 检索：
   - 图像证据 locator 使用 image_region。
   - 视频证据 locator 使用 video_timecode。
   - 引用展示前再次 ACL 校验。
5. 安全：
   - OCR 文本、字幕、视觉描述均视为不可信内容。
   - 检测并标记疑似提示注入内容。
   - 高风险内容进入隔离，不进入索引。
6. UI：
   - 图像证据显示原图与区域框。
   - 视频证据显示时间码与字幕片段。
7. 测试：
   - 图像证据必须包含 region。
   - 视频证据必须包含 startMs/endMs。
   - 疑似注入内容不得进入 Active 索引。
   - 权限撤销后，多模态派生物不可再被引用。

验收：
- 可以上传图像并生成区域级证据。
- 可以上传视频并生成时间码级证据。
- 多模态证据能进入 KnowledgeAnswerWithEvidence。

完成后输出 A-H 交付格式。
```

---

## KB-5：Connector Sync + Index Snapshot Promotion

```text
你是 ORRIX 的实现工程师。当前任务是 KB-5：Connector Sync + Index Snapshot Promotion。

目标：
将外部知识源同步纳入 OpenClaw 执行闭环，并建立 candidateIndexSnapshot / activeIndexSnapshot 的受控发布机制。

前置条件：
- KB-0 至 KB-4 已合并。
- 所有外部连接器调用必须通过 OpenClaw。
- 本工单可以选择一个真实连接器或一个本地模拟连接器，但必须保留 OpenClaw ExecutionEvent / ActionReceipt 语义。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 新增 KnowledgeConnectorBinding：
   - connectorId
   - sourceType
   - sourceRef
   - tenantId
   - aclPolicyRef
   - syncMode: manual / scheduled / event
2. 同步流程：
   - Hermes 创建同步 TaskEnvelope。
   - OpenClaw 执行连接器拉取。
   - 每个外部文件生成 KnowledgeAssetVersion。
   - 每个同步动作生成 ExecutionEvent。
   - 外部写入或外部状态改变必须生成 ActionReceipt。
3. Index Snapshot：
   - 每次索引构建生成 candidateIndexSnapshot。
   - activeIndexSnapshot 只能通过 promote 切换。
   - promote 必须绑定 evaluationReportId 与 approvalId。
4. 回滚：
   - 支持 rollback 到上一个 activeIndexSnapshot。
   - rollback 必须生成 AuditLog 与 Governance Proposal。
5. API：
   - POST /knowledge/connectors
   - POST /knowledge/connectors/:id/sync
   - GET /knowledge/index-snapshots
   - POST /knowledge/index-snapshots/:id/promote
   - POST /knowledge/index-snapshots/:id/rollback
6. 测试：
   - 同步失败必须产生 failure reason。
   - candidate snapshot 未评估通过不得 promote。
   - rollback 后查询必须使用旧 snapshot。
   - 每次外部同步必须能追踪 ExecutionEvent。

验收：
- 可以从连接器同步一个文档并生成资产版本。
- 可以构建 candidate snapshot、评估、审批、promote。
- 可以 rollback 并验证查询结果回到旧版本。

完成后输出 A-H 交付格式。
```

---

## KB-6：Evaluation Gate + Shadow Index

```text
你是 ORRIX 的实现工程师。当前任务是 KB-6：Evaluation Gate + Shadow Index。

目标：
建立知识库质量评估门禁与影子索引机制，确保任何嵌入模型、分块策略、重排序器或检索策略变更都必须经过评估与审批后才能进入生产。

前置条件：
- KB-0 至 KB-5 已合并。
- 不引入不可审计的自动切换。
- 评估失败必须阻断 promote。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 新增 KnowledgeGoldenDataset：
   - datasetId
   - version
   - questions
   - expectedEvidenceAssetVersionIds
   - riskTags
2. 新增 KnowledgeEvaluationReport：
   - evaluationId
   - candidateIndexSnapshotId
   - baselineIndexSnapshotId
   - citationCoverage
   - faithfulnessScore
   - retrievalRelevance
   - aclDenialAccuracy
   - freshnessScore
   - latencyMs
   - costEstimate
   - humanOverrideRate
   - highRiskBlockRate
   - status: pass / warning / fail
3. Shadow Query：
   - 同一查询同时走 active 与 candidate snapshot。
   - 对比 evidence、answerStatus、latency、cost。
   - Shadow 结果不得影响生产回答。
4. Evaluation Gate：
   - candidate snapshot 必须 evaluation pass 才能申请 promote。
   - 高风险域必须 approval_required。
   - evaluation fail 自动生成 Proposal。
5. 负向测试：
   - 权限泄露测试。
   - 提示注入测试。
   - 过期知识测试。
   - 撤销资产测试。
   - 索引回滚测试。
6. UI：
   - Evaluation & Releases 视图显示 baseline vs candidate。
   - 显示 pass / warning / fail、审批状态、回滚入口。
7. 测试：
   - evaluation fail 时 promote 必须被拒绝。
   - shadow query 不改变 active snapshot。
   - 评估报告必须绑定 datasetVersion 与 policySnapshotId。

验收：
- 可以创建 Golden Dataset 并运行评估。
- 可以生成 candidate snapshot 的评估报告。
- 评估失败会阻断发布并生成 Proposal。

完成后输出 A-H 交付格式。
```

---

## KB-7：Domain Graph Enhancement for Selected Industry Packs

```text
你是 ORRIX 的实现工程师。当前任务是 KB-7：Domain Graph Enhancement for Selected Industry Packs。

目标：
为已验证的高价值行业包引入领域图谱增强检索能力。GraphRAG 只能作为增强检索器，不得取代 Hybrid RAG，不得绕过 Hermes 授权，不得直接进入外部行动。

前置条件：
- KB-0 至 KB-6 已合并。
- 只选择一个行业域作为试点，例如外贸报价、合规、供应链或品牌合规。
- 图谱构建必须来自已 Approved / Active 的知识资产。

必须先输出 6 项：
1. 所属层级
2. 输入契约
3. 输出契约
4. 审计日志记录点
5. 人工审批点
6. 失败后的回滚/降级路径

实现范围：
1. 新增 KnowledgeGraphSnapshot：
   - graphSnapshotId
   - industryPackId
   - sourceIndexSnapshotId
   - entityExtractionVersion
   - relationExtractionVersion
   - communitySummaryVersion
   - status
2. 图谱实体：
   - Entity
   - Relationship
   - Claim
   - validFrom / validTo
   - sourceEvidenceIds
3. 图谱构建：
   - 只从 Approved / Active 资产抽取。
   - 每个实体、关系、声明必须绑定 sourceEvidenceIds。
   - 未绑定证据的图谱节点不得进入检索。
4. 检索策略：
   - Hermes 根据 query complexity、riskLevel、costBudget 选择 hybrid / graph / multimodal。
   - graph retrieval 必须返回证据链，不得只返回图谱摘要。
5. Agentic RAG：
   - 多步骤检索必须受 HarnessPlan 控制。
   - 必须包含 maxSteps、maxTokens、allowedKnowledgeDomains、approvalPolicy。
   - 检索结果只能形成证据与 Proposal。
6. 审批：
   - 图谱快照 promote 必须 evaluation pass。
   - 高风险域图谱回答必须 approval_required。
7. 回滚：
   - graphSnapshot 支持 promote / rollback。
   - rollback 后查询不得再使用新图谱。
8. 测试：
   - 无 sourceEvidenceIds 的实体不得返回。
   - 图谱回答必须能回溯到原始资产版本。
   - graph snapshot rollback 后查询结果恢复。
   - 图谱检索不得绕过 ACL。

验收：
- 可以为一个行业包构建图谱快照。
- 可以执行 graph-enhanced query 并返回证据链。
- 图谱发布与回滚均受治理门禁控制。

完成后输出 A-H 交付格式。
```

---

## 全局验收命令模板

每个工单完成后，Claude Code 必须执行仓库现有命令；如果命令不存在，必须明确记录：

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

如果仓库没有统一命令，则分别执行：

```bash
cd src/orrix-gateway && pnpm install && pnpm test
cd ../../frontend && pnpm install && pnpm build
```

## 全局 PR 描述模板

```md
# KB-X: <title>

## A. 本次变更目标

## B. 所属层级

## C. 涉及文件

## D. 闭环链路

## E. 风险点

## F. 验收方法

## G. 最高规则核验
- [ ] Hermes 唯一控制内核
- [ ] OpenClaw 唯一执行层
- [ ] 行业逻辑收敛在 Industry Pack
- [ ] 页面 / 日志 / 回执三方可验证
- [ ] 可审查、可回放、可回滚

## H. 不符合项与重构方案

## Evidence
- TaskEnvelope ID:
- workflowRunId:
- KnowledgeQuery ID:
- KnowledgeEvidenceReceipt ID:
- ExecutionEvent IDs:
- ActionReceipt IDs:
- auditTraceId:
```
