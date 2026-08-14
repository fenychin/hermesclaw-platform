# ORRIX 企业知识库终极执行方案：Knowledge Evidence Plane

## 执行结论

ORRIX 的企业知识库不应建成“文件上传 + 向量数据库 + 聊天回答”的通用 RAG 功能，而应建成 ORRIX 专属的 **Knowledge Evidence Plane（知识证据平面）**：企业知识只有在完成来源登记、内容安全、权限绑定、版本谱系、可验证引用、质量评估与治理审批后，才能成为 Hermes 可采纳的证据；只有 Hermes 才能把证据转化为 Proposal；只有 OpenClaw 才能执行外部动作并回传 ExecutionEvent 与 ActionReceipt。

向量索引、关键词索引、知识图谱、OCR、ASR、视觉描述和品牌 Token 都只是知识资产的派生物，不是业务事实本身。最终目标是让 ORRIX 形成一条可审计链路：

`原始资产 → 派生知识 → 索引快照 → 检索证据 → Hermes 决策 → OpenClaw 执行 → ActionReceipt → Evaluation → Proposal/Rollback`

## 一、对上一版方案的专业审查

### 1.1 应保留的设计

- 将企业知识能力放在 **Industry Pack Layer**，避免污染 Hermes 控制内核。
- 采用多源接入、Hybrid Retrieval、文档级 ACL、引用回答、审计链与人工审批。
- 将知识回答与后续业务动作建立关联，符合 ORRIX “Every AI Action, Accounted For” 的定位。
- 前端提供上传入口、知识资产状态、模型/索引健康度和审计视图，符合“结果如何产生必须可见”的原则。
- 将 GraphRAG 定位为高价值行业包的增强检索器，而不是 MVP 默认主链路。GraphRAG 适合跨文档、跨实体、全局综合类问题，但其实体/关系抽取、层级聚类与社区摘要带来更高成本、索引周期和错误传播面，因此应按领域增量引入。[web:51]

### 1.2 必须修正的设计

| 审查项 | 上一版风险 | 终极方案标准 |
|---|---|---|
| 产品定义 | “知识库模型库”容易让用户误解为模型仓库或训练集 | 前台命名为“知识资产与证据模型”；向量库、图谱、摘要、OCR、字幕均为后台派生物 |
| 信任边界 | 上传内容容易被默认视为可信知识 | 所有内容先进入隔离区，经扫描、分类、ACL 绑定、注入风险检测与发布审批后才可检索 |
| 多模态 | 图像/视频只停留在 OCR 与摘要层面 | 必须保留原件、派生物、区域/时间码定位和版本谱系；引用可定位到页码、图像区域、视频时间码、Design Token 或组件 |
| RAG 安全 | ACL 被当作单项功能 | ACL 必须在索引、检索、生成、引用展示和下游行动五个点一致强制执行 |
| 自动化边界 | RAG 回答与外部行动边界不够清晰 | 检索结果永远是不可信输入；只有 Hermes 可将其转为受策略约束的 Proposal，OpenClaw 才能行动 |
| 评估 | 指标方向正确但未成为发布门禁 | Golden Dataset、权限泄露测试、提示注入测试、引用验证测试、索引回滚测试必须成为发布门槛 |
| 观测 | 仅记录业务日志 | 采用 ORRIX 审计事件为主，OpenTelemetry GenAI 语义约定为可移植观测层；GenAI 约定当前仍处于 Development 状态，不能替代 ORRIX 自身审计契约。[web:75][web:84][web:88] |

OWASP 2025 LLM 风险清单将提示注入、敏感信息泄露、供应链、数据/模型投毒、过度代理权、向量与嵌入弱点列为关键风险；NIST AI RMF Generative AI Profile 也强调治理、内容溯源、部署前测试与事件披露。因此 ORRIX 的知识库不能只做“可回答”，必须做到“可证明、可追责、可撤回”。[web:45][web:69]

## 二、ORRIX 专属定位

### 2.1 产品命名

建议将左侧导航命名为：

> **Knowledge Hub / 知识证据中心**

副标题：

> 企业知识如何被解析、授权、引用、评估并转化为可追责的 AI 行动。

避免使用“模型库”作为主名称，因为它会让用户误以为企业正在训练基础模型；ORRIX 实际提供的是知识资产、证据、索引快照与治理状态。

### 2.2 三域职责

| 能力 | 所属域 | 边界 |
|---|---|---|
| 意图解析、任务定义、风险分级、检索预算、审批、评估、Proposal/Rollback | Hermes | 唯一控制内核，不保存行业知识逻辑 |
| 知识 schema、行业知识域、内容解析、索引、检索、引用、品牌规则、领域图谱 | Industry Pack：Enterprise Knowledge Pack | 行业差异全部收敛在 Pack |
| 文件上传、外部数据源同步、OCR/ASR、Figma/Git/SharePoint/Confluence 等连接器调用 | OpenClaw | 唯一执行层，所有外部 I/O 必须产生事件或回执 |
| 租户隔离、审计查询、审批记录、保留与删除策略 | Governance | 不允许 Industry Pack 私自绕过 |

## 三、最终目标架构

```text
企业用户 / 管理员
        │
        ▼
[Knowledge Hub UI]
上传 · 连接器 · 资产版本 · 证据浏览 · 风险/审计
        │ TaskEnvelope / KnowledgeAssetIngestRequest
        ▼
[Hermes Control Kernel]
策略判定 · 风险分级 · 工作流编排 · 审批门禁 · 评估/提案
        │ 授权后的 WorkflowRun
        ▼
[OpenClaw Execution Runtime]
对象存储 · 数据源同步 · OCR/ASR · Figma/Git/SharePoint 连接器
        │ ExecutionEvent / ActionReceipt
        ▼
[Enterprise Knowledge Pack]
资产谱系 · 内容安全 · 多模态解析 · Hybrid Retrieval
ACL Filter · Re-rank · Citation Builder · Evaluation
        │ KnowledgeAnswerWithEvidence
        └──────────────────────────────────────────► Hermes
```

### 四层数据模型

1. **原始资产层**：不可变原件，存对象存储，按内容摘要与版本管理。
2. **派生知识层**：页文本、OCR、图片描述、视频字幕、镜头切片、品牌 Token、组件元数据。
3. **可检索索引层**：关键词索引、向量索引、可选领域图谱；任何索引均可重建，不能成为唯一事实源。
4. **证据与治理层**：检索结果、引用、ACL 决策、模型版本、评价结论、审批与动作回执。

知识谱系建议参考 W3C PROV-O 的 Entity / Activity / Agent 模型：资产是 Entity，解析/索引/检索/审批是 Activity，用户、Hermes、OpenClaw、Industry Pack 是 Agent。这样可以把“谁基于什么版本、通过什么活动、产生了什么证据”表达为可交换、可回放的结构。[web:77]

## 四、六项实现前契约

### 4.1 所属层级

- 本需求属于 **Industry Pack Layer + Governance UI Projection**。
- Hermes 只接收知识证据并做策略裁决。
- OpenClaw 只执行连接器和外部动作。
- Enterprise Knowledge Pack 负责知识资产、派生物、索引、检索与评估。

### 4.2 输入契约

```ts
type KnowledgeAssetIngestRequest = {
  taskId: string;
  workflowRunId: string;
  tenantId: string;
  actor: ActorIdentity;

  asset: {
    kind: "document" | "image" | "video" | "brand_design_system";
    source: "upload" | "connector";
    sourceRef?: string;
    contentDigest: string;
    mimeType: string;
    title: string;
    businessDomain: string;
    sensitivity: "public" | "internal" | "confidential" | "restricted";
    retentionPolicyId: string;
  };

  accessPolicy: {
    aclVersion: string;
    principals: string[];
    inheritedFrom?: string;
  };

  ingestPolicy: {
    requestedBy: string;
    scanProfile: "standard" | "strict";
    publishMode: "auto_if_low_risk" | "approval_required";
  };
};
```

```ts
type KnowledgeQueryEnvelope = {
  taskId: string;
  workflowRunId: string;
  tenantId: string;
  actor: ActorIdentity;

  query: string;
  purpose: "answer" | "planning_evidence" | "brand_validation" | "drafting";
  retrievalMode: "hybrid" | "graph" | "multimodal";
  evidenceRequirement: {
    minCitations: number;
    freshnessPolicy: "any" | "prefer_latest" | "must_be_current";
    allowUnverifiedSources: false;
  };

  governance: {
    riskLevel: "low" | "medium" | "high";
    approvalStatus: "not_required" | "required" | "approved";
    policySnapshotId: string;
  };
};
```

### 4.3 输出契约

```ts
type KnowledgeAnswerWithEvidence = {
  knowledgeQueryId: string;
  taskId: string;
  workflowRunId: string;

  answer: string;
  answerStatus:
    | "grounded"
    | "insufficient_evidence"
    | "access_denied"
    | "approval_required"
    | "service_degraded";

  evidence: Array<{
    assetVersionId: string;
    derivativeId: string;
    locator:
      | { type: "page"; page: number }
      | { type: "image_region"; region: [number, number, number, number] }
      | { type: "video_timecode"; startMs: number; endMs: number }
      | { type: "design_token"; tokenPath: string }
      | { type: "component"; componentId: string };
    sourceDigest: string;
    aclDecisionId: string;
    relevanceScore: number;
  }>;

  quality: {
    retrievalConfidence: number;
    groundingStatus: "pass" | "warning" | "fail";
    freshnessStatus: "current" | "stale" | "unknown";
  };

  auditTraceId: string;
  executionEventIds: string[];
};
```

### 4.4 审计日志记录点

- 资产入库：上传者、来源、原始文件摘要、租户、敏感级别、保留策略、ACL 初始快照。
- 内容处理：病毒/恶意内容扫描、OCR、ASR、图像解析、Token 提取、模型和提示模板版本。
- 索引构建：分块策略、嵌入模型版本、向量集合/命名空间、索引版本、失败原因。
- 检索调用：查询人、身份声明、检索模式、ACL 过滤数、候选集、最终引用与响应状态。
- 知识采纳：Hermes 是否将回答作为计划证据采纳、采纳的 policy snapshot、后续 Proposal/ActionReceipt ID。
- 变更与删除：资产撤销、权限变更、重新索引、派生物清除、受影响回答与行动链。

### 4.5 人工审批点

| 场景 | 默认动作 | 审批人 |
|---|---|---|
| `restricted` 级资产上传或外部同步 | 暂存，不进入可检索索引 | 数据资产 Owner / 合规管理员 |
| 品牌设计系统发布为“官方版本” | 暂存为 Draft，需发布审核 | 品牌 Owner |
| 发现提示注入、隐写指令、恶意链接或高风险 OCR 内容 | 隔离，不索引 | 安全管理员 |
| 嵌入模型、重排序器、分块策略重大升级 | Shadow Index 后申请切换 | 平台管理员 + AI 治理 Owner |
| 高风险领域回答被用于外部行动 | 只输出证据草案，不自动行动 | 业务审批人 |
| 下游行动引用过期、冲突或低置信知识 | 自动阻断并生成复核任务 | Task Owner |

### 4.6 回滚与降级路径

- 知识资产回滚：撤销 `KnowledgeAssetVersion` 的发布状态；索引切换到上一个已批准版本。
- 索引回滚：每次构建产生不可变 `IndexSnapshot`；检索器按 `activeIndexSnapshotId` 原子切换。
- 模型回滚：嵌入、重排序与生成模型版本化；禁止直接覆盖旧向量，采用双写/影子索引和验证后切换。
- 权限回滚：权限收紧立即阻止新查询；后台高优先级删除或隔离不再可见内容的向量派生物。
- 服务降级：证据不足、ACL 同步异常、检索器不可用或风险扫描未完成时，返回 `insufficient_evidence` 或 `service_degraded`。
- 业务动作回滚：依据 `knowledgeQueryId → proposalId → actionReceiptId` 反向追踪，生成 Rollback Proposal。

## 五、前端终极方案

### 5.1 页面树

```text
知识证据中心 Knowledge Hub
├── 概览 Overview
├── 上传与连接 Uploads & Connectors
├── 知识资产 Assets
├── 品牌系统 Brand System
├── 检索与证据 Retrieval Evidence
├── 评估与发布 Evaluation & Releases
└── 风险与审计 Risk & Audit
```

### 5.2 四类上传入口

| 上传类别 | 用户字段 | 后台派生物 | 前端预览与引用定位 |
|---|---|---|---|
| 文本/文档 | 名称、业务域、敏感度、Owner、权限、保留期 | 原文、页码、分块、摘要、关键词、嵌入 | 原文页、段落高亮、版本差异 |
| 图像 | 图像用途、品牌/业务标签、版权、权限 | OCR、视觉描述、区域对象、嵌入、风险扫描 | 原图、可点击区域、关联文本与来源 |
| 视频 | 标题、语言、时长、类别、权限 | 音频转写、时间轴切片、镜头摘要、关键帧、嵌入 | 视频播放器、时间码引用、字幕证据 |
| 品牌设计系统 | 系统名称、官方版本、品牌 Owner、适用产品线 | Design Tokens、色板、字体、组件、Figma/代码映射、视觉快照 | Token 树、组件画廊、版本差异、官方状态 |

品牌设计系统必须是独立结构化知识域，而不是普通图片集合。它需要包含 Design Tokens、组件、使用规则、禁用规则、可访问性说明与版本历史，并支持后续“品牌合规检查”能力调用。

### 5.3 前端必须显示的真实状态

- 资产生命周期：`Draft → Scanning → Parsed → Indexed → Evaluated → Approved → Active → Deprecated → Revoked`。
- 当前活跃 `IndexSnapshot`、嵌入模型版本、重排序器版本、最后同步时间、权限同步健康度。
- 资产敏感级别、风险等级、审批状态、审计 Trace ID、引用完整性。
- 品牌资产的官方版本标识、Token 完整率、组件映射状态、最近发布/回滚记录。
- 知识谱系：原始资产 → 派生物 → 索引快照 → 查询证据 → Hermes 决策 → OpenClaw 回执。

### 5.4 前端禁止事项

- 不允许前端直接请求向量数据库、OCR 服务、Figma、SharePoint 或任何执行连接器。
- 不允许只显示“AI 已学习 1,000 份文件”这类不可验证文案。
- 不允许把“索引成功”显示为“知识已可信”；必须显示安全扫描、ACL 同步、评估和审批状态。
- 不允许在没有 `KnowledgeAnswerWithEvidence` 的情况下展示“已引用企业知识”的结论。

## 六、后端与数据模型

### 6.1 核心表

- `KnowledgeAsset`：逻辑资产。
- `KnowledgeAssetVersion`：不可变版本，包含 `contentDigest`、来源、敏感级别、保留策略。
- `KnowledgeDerivative`：OCR、ASR、摘要、图像区域、视频切片、Design Token、组件元数据。
- `KnowledgeIndexSnapshot`：索引版本、嵌入模型、分块策略、向量集合、关键词索引、图谱版本。
- `KnowledgeAclDecision`：每次查询的权限判定记录。
- `KnowledgeQuery`：查询上下文、风险级别、检索模式、状态。
- `KnowledgeEvidence`：证据片段、定位器、引用、来源摘要、ACL 决策。
- `KnowledgeEvaluation`：Golden Dataset、质量指标、失败原因、是否允许发布。
- `KnowledgeRelease`：索引/模型/策略发布记录，支持回滚。

### 6.2 API 域标注

| API | 域 | 说明 |
|---|---|---|
| `POST /knowledge/assets` | Industry Pack | 创建资产上传任务，必须生成 TaskEnvelope |
| `POST /knowledge/assets/:id/publish` | Governance | 发布资产版本，触发审批或自动策略 |
| `POST /knowledge/query` | Industry Pack | 创建知识查询，返回 `KnowledgeAnswerWithEvidence` |
| `GET /knowledge/evidence/:id` | Governance | 查看证据与审计链 |
| `POST /knowledge/index-snapshots/:id/promote` | Governance | 索引发布，需评估通过 |
| `POST /knowledge/index-snapshots/:id/rollback` | Governance | 索引回滚 |
| `POST /knowledge/connectors/:id/sync` | OpenClaw | 外部数据源同步，必须产生 ExecutionEvent/ActionReceipt |

## 七、安全与合规设计

### 7.1 威胁模型

必须覆盖：

- 直接提示注入与间接提示注入。
- 文档、图像 OCR、视频字幕、网页摘录中的恶意指令。
- 敏感信息泄露与跨租户检索。
- 数据投毒与向量/嵌入弱点。
- 供应链风险：嵌入模型、解析器、OCR/ASR 服务、连接器。
- 过度代理权：知识回答不得直接触发外部动作。
- 错误信息：低证据、过期证据、冲突证据必须显式标记。

### 7.2 权限与租户隔离

- 每个向量命名空间必须绑定 `tenantId`。
- 每个 chunk 必须绑定 `assetVersionId`、`aclVersion`、`sensitivity`。
- 查询时先执行 ACL 过滤，再执行向量/关键词检索。
- 引用展示前再次执行 ACL 校验，防止通过引用摘要泄露。
- 权限收紧后，必须触发受影响派生物的隔离或删除任务。

文档级访问控制应在数据摄入到查询执行全过程生效；企业检索系统的成熟实践是使用文档 ACL/RBAC 元数据在查询时过滤结果，而不是先取回后在应用侧补过滤。[web:60]

### 7.3 内容溯源

- 原始文件使用内容摘要作为不可变标识。
- 派生物记录生成模型、提示模板、代码版本、输入摘要与输出摘要。
- 图像与视频可逐步支持 C2PA Content Credentials，用于记录来源与编辑历史；C2PA 是面向数字内容来源与真实性的开放技术标准。[web:79][web:86]
- 对外输出内容可携带“由哪些企业知识版本生成”的证据摘要。

## 八、观测与评估

### 8.1 观测模型

- ORRIX AuditLog 是治理事实源。
- OpenTelemetry 是可移植观测层，用于 traces、metrics、logs。
- GenAI spans 可覆盖 `retrieval`、`embeddings`、`chat`、`execute_tool`、`invoke_agent` 等操作，但当前 GenAI 语义约定仍处于 Development 状态，因此不能替代 ORRIX 自身审计契约。[web:75][web:84][web:88]

### 8.2 评估门禁

每次索引、模型、分块策略或检索器发布前，必须通过：

- Golden Dataset 回归。
- 引用完整性测试。
- 权限隔离负向测试。
- 提示注入负向测试。
- 过期知识识别测试。
- 索引回滚测试。
- 服务降级测试。

建议指标：

- 引用覆盖率。
- 忠实度。
- 检索相关性。
- 权限拒绝正确率。
- 证据新鲜度。
- 平均检索延迟。
- 每次查询成本。
- 人工推翻率。
- 高风险查询阻断率。

## 九、分阶段实施计划

### Phase 0：ADR 与契约门禁

交付物：

- `ADR-KB-001`：知识资产、派生物、索引、证据四层定义。
- `ADR-KB-002`：多租户隔离、ACL 继承与查询时权限强制模型。
- `ADR-KB-003`：知识内容提示注入与不可信内容处理规则。
- Runtime contracts：`KnowledgeAssetIngestRequest`、`KnowledgeQueryEnvelope`、`KnowledgeAnswerWithEvidence`、`KnowledgeEvidenceReceipt`。
- 威胁模型与安全测试计划。

验收：

- 无 `taskId`、`workflowRunId`、`tenantId` 的入库或查询请求必须拒绝。
- 任意引用必须可追溯到不可变资产版本和准确定位。
- 任意内容不能仅凭向量相似度跨租户、跨 ACL 被检索到。

### Phase 1：可信文本知识 MVP

范围：

- 文档上传、一个外部连接器、文本 Hybrid RAG、证据回答、基础治理 UI。

功能：

- 文本文件与 PDF 上传。
- 一个高价值源连接器，建议先选 ORRIX 研发文档或外贸产品/报价资料之一。
- 原文、页级/段级分块、关键词检索、向量检索、重排序。
- 用户、角色、租户、文档级 ACL 过滤。
- 证据回答页面：回答、来源、原文高亮、置信/新鲜度、审计 Trace。
- Knowledge Query 以 N3 Harness 中的认知型节点运行，禁止该阶段将回答直接转化为外部写操作。

验收：

- Golden Dataset 的每题答案必须有真实来源引用。
- 权限拒绝、无证据、源文档删除、索引失败四类负向路径必须可观测。
- 引用资产被撤销后，新查询不可再次返回其内容。
- 每条查询必须关联 ExecutionEvent；每次外部源同步必须具备 ActionReceipt 或失败原因。

### Phase 2：多模态与品牌设计系统

范围：

- 图像、视频、品牌设计系统；知识资产可视化成为完整体验。

功能：

- 图片：病毒扫描、OCR、视觉描述、区域级引用、图像提示注入检测。
- 视频：文件存储、转写、按时间窗口切片、关键帧、时间码引用。
- 品牌系统：先支持 JSON/Style Dictionary/Design Token 文件与组件文档；Figma 接入放在连接器阶段。
- 品牌规则问答：如“本页面 CTA 是否符合品牌主色和按钮规范？”必须返回具体 Token 与组件证据。
- 资产关系图和版本差异视图。

### Phase 3：实时同步、质量评估与受控发布

范围：

- 多源同步、索引双写、持续评估、生产化治理。

功能：

- GitHub、Confluence、SharePoint、Slack 等连接器经 OpenClaw 执行。
- 内容变更与 ACL 变更通过事件驱动增量同步。
- `candidateIndexSnapshot` 与 `activeIndexSnapshot` 双索引策略。
- Shadow Query：上线新嵌入模型或分块策略前，与当前生产索引并行评测。
- 质量门禁：引用覆盖率、忠实度、检索相关性、权限拒绝正确率、延迟、成本。
- 评估失败自动生成 Proposal，不允许自动切换活跃索引。

### Phase 4：领域图谱与 Agentic RAG

范围：

- 仅面向已验证需求的行业包，如合规、供应链、外贸报价与品牌合规。

功能：

- 从通过审核的资产中抽取实体、关系、声明和时间有效性。
- 图谱只补充复杂查询，不取代 Hybrid RAG。
- Hermes 根据问题复杂度、风险级别、成本预算选择 `hybrid`、`graph` 或 `multimodal` 检索器。
- 多步骤检索严格受 HarnessPlan 控制，包含最大步数、最大 token/成本、允许知识域、审批策略。
- 检索结果只能形成证据与 Proposal；外部行动继续遵守 Hermes 授权与 OpenClaw 回执机制。

## 十、首个 Golden Path

建议首个真实闭环为：

> 从企业产品知识与品牌规范生成一份对外销售材料草案。

流程：

1. 用户上传产品资料 PDF、价格/服务政策、品牌 Token 与组件文档。
2. OpenClaw 执行存储、解析、嵌入等任务，回传 ExecutionEvent。
3. Enterprise Knowledge Pack 执行 ACL 过滤后的 Hybrid Retrieval。
4. Hermes 基于证据生成销售材料草案 Proposal。
5. 因为这是对外内容，进入品牌 Owner / 销售 Owner 审批。
6. 审批通过后，OpenClaw 才可将内容写入指定 CRM、文档库或营销系统。
7. 外部写入生成 ActionReceipt；Hermes 产出 ExecutionSummary 与质量评估。
8. 如审稿人拒绝或纠正草案，系统生成知识缺口/品牌规则冲突 Proposal，并回写评估集。

## 十一、执行报告模板

```md
# KB-Phase-X Execution Report

## 1. Scope
- 实现的能力：
- 未实现的能力：
- 所属域：Hermes / OpenClaw / Industry Pack / Governance

## 2. Contract Evidence
- TaskEnvelope ID：
- workflowRunId：
- KnowledgeQuery ID：
- KnowledgeEvidenceReceipt ID：
- ExecutionEvent IDs：
- ActionReceipt IDs（如涉及外部动作）：

## 3. Governance Evidence
- automationLevel：
- riskLevel：
- approvalStatus：
- auditTraceId：
- ACL decision：
- source / index / model version：

## 4. Quality Evidence
- Golden Dataset 版本：
- 引用完整性：
- 权限隔离负向测试：
- 提示注入负向测试：
- 索引回滚测试：
- 失败降级测试：

## 5. Decision
- Promote / Hold / Rollback：
- 原因：
- 后续 Proposal：
```

## 十二、最高规则核验

- [x] Hermes 保持唯一控制内核：只做任务、策略、审批、评估和提案裁决。
- [x] OpenClaw 保持唯一执行层：所有外部连接器、同步、OCR/ASR、文件写入均经其执行并回传事件。
- [x] 行业与企业差异收敛在 Enterprise Knowledge Pack：知识 schema、品牌规则、领域图谱均不进入 Hermes。
- [x] 每次知识调用具备 Task、Workflow、Event、Evidence、Audit Trace 的真实链路。
- [x] 外部动作具备 ActionReceipt 或明确失败原因。
- [x] 高风险知识采纳与对外动作有审批 Gate。
- [x] 索引、模型、权限、资产和后续动作均可审查、回放与回滚。
- [x] 前端展示输入、AI 决策、执行证据和人工控制点，而不是仅展示最终答案。

## 十三、开工顺序

1. `KB-0: Evidence Plane Contracts & Threat Model`
2. `KB-1: Text Asset Ingest + ACL + Hybrid Retrieval + Evidence Receipt`
3. `KB-2: Knowledge Hub UI - Assets / Evidence / Audit`
4. `KB-3: Brand Design System Structured Ingest`
5. `KB-4: Image & Video Derivatives with Locators`
6. `KB-5: Connector Sync + Index Snapshot Promotion`
7. `KB-6: Evaluation Gate + Shadow Index`
8. `KB-7: Domain Graph Enhancement for Selected Industry Packs`

最终原则：ORRIX 的企业知识库不是“更会回答问题的知识库”，而是“能把企业知识转化为可验证证据，并把证据安全地接入 AI 行动闭环的治理基础设施”。
