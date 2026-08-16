
# ORRIX 外贸增长 Pack · 主执行指导文档 v3.0
## 主动获客 × IP 内容工厂 · PRD + 前端体验设计 + Harness + Claude Code Prompt 全集

> **本文档是 Claude Code 的唯一执行指导文档（Single Source of Truth）。**  
> 整合自：《ForeignTrade_Growth_Pack_PRD_v1》+《ContentFactory_DeepReview_Execution_Report_v2》，并新增前端信息架构与用户体验设计。  
> 产品：ORRIX — Every AI Action, Accounted For.  
> Pack 标识：`foreign-trade`（**扩展现有 pack，不新建 foreign-trade-growth-pack**，见 ADR-001 D4）v0.3.0  
> 周期：14 个工作日 · 方法：AI-first、Harness-driven、Vibe Coding  
> 最高规则：Hermes 唯一控制内核 / OpenClaw 唯一执行层 / 行业逻辑全部在 Industry Pack / 前端永不绕过 Hermes。

---

# 目录

- 第一部分：产品定义与范围
- 第二部分：实施前六项契约（强制门禁）
- 第三部分：前端信息架构与用户体验设计（本次新增重点）
- 第四部分：数据模型与 API 规划
- 第五部分：Harness YAML（两条黄金链路）
- 第六部分：14 天排期
- 第七部分：Claude Code Prompt 全集（CC-0 ~ CC-14）
- 第八部分：验收标准、风险控制与最高规则核验

---

# 第一部分：产品定义与范围

## 1.1 一句话定位

ORRIX 外贸增长 Pack = **可治理的 AI 获客引擎 + 可审计的 IP 内容工厂**。对外贸企业而言，它是两个看得见、点得动、查得到证据的工作台：**「获客工作台」** 与 **「内容工厂」**。

## 1.2 两大子模块

### 模块 A：AI 主动/半主动获客（Outbound Engine）

真实落地链路（G1 黄金链路）：

```
ICP 定义 → 合规线索导入/研究 → AI 评分（带证据）→ 个性化外展草稿
→ 人工审批 → OpenClaw 发送测试邮件 → ActionReceipt → 结果录入 → EvaluationReport
```

- MVP 真实落地标准：**必须能通过官方/许可通道完成一封真实测试邮件的发送并拿到平台回执**，不允许全程模拟；
- 允许的数据源：用户自有 CSV、已授权 B2B 数据连接器、企业自有 CRM；
- 禁止：爬虫抓取私信、批量加好友、自动评论截流、无审批群发。

### 模块 B：IP 内容工厂（Content Factory）

真实落地链路（G2 黄金链路，九段流水线）：

```
参考视频链接/上传 → LLM 反拆学习（结构而非内容）→ IP 脚本+分镜（带证据）
→ 声音克隆（授权后）→ 分段视频生成（每镜 N 候选）→ 抽卡定稿
→ FFmpeg 代码合成 30s 成品 → 封面抽卡 → 审批 → 平台分发（官方 API）
→ 数据监控（24h/72h/7d）→ 归因评估 → Proposal → 审批 → 自动创建下一条任务
```

- MVP 真实落地标准：**必须真实产出一条可播放的 30 秒成片，并真实上传到至少一个平台（草稿模式）拿到平台回执**；
- 视频模型走 RenderProfile 配置化路由（如 Seedance 2.5 官方 BytePlus/火山引擎通道），禁止硬编码；
- 声音克隆必须有授权凭证（consentRef），无授权自动降级通用 TTS 并标记；
- 分发默认 `DRAFT_ONLY`（上传草稿，人手动发布），审批后可升级 `SEMI_AUTO`。

## 1.3 非目标（MVP 明确不做）

- 无人值守全自动外展、全自动发布；
- 绕过平台规则的一切自动化（反检测、养号、私信轰炸）；
- 多语言配音流水线、专业级声音克隆（PVC）、自动排期发布（以上列 P1）；
- 在 Hermes 内核写任何外贸/视频业务逻辑。

---

# 第二部分：实施前六项契约（强制门禁）

> 说不清以下六项，禁止 Claude Code 写任何代码。CC-0 必须先完成。

## 2.1 所属层级

| 能力 | 层级 |
|---|---|
| Task 编排、Workflow、策略、审批、评估、Proposal/Rollback | Hermes |
| 数据连接器、邮件发送、视频下载/STT、声音克隆、视频生成、FFmpeg、封面、平台发布、数据拉取 | OpenClaw |
| ICP、线索评分、外展话术、Persona、反拆结构库、脚本生成、抽卡规则、平台适配、KPI、合规规则 | Industry Pack（`foreign-trade`） |
| 运行投影、审批界面、抽卡界面、审计视图 | Governance / UI Projection |

## 2.2 输入契约

### 获客任务 `OutboundCampaignTaskInput`（ADR-001 D1 修订：字段名对齐 TaskEnvelope 真相源）

```ts
// TaskEnvelope 顶层字段与 event-contracts/task-envelope.ts 对齐；行业字段整体入 input
{
  workspaceId: string                  // （原 tenantId）
  industryId: 'foreign-trade'          // （原 industryPackId）
  agentId: string                      // （原 requestedBy；role 移入 input）
  actionType: 'OUTBOUND_CAMPAIGN'      // （原 taskType）
  automationLevel: 'L1' | 'L2' | 'L3' | 'L4'   // （原 COPILOT→L1，APPROVAL_GATED→L2/L3，按节点细化）
  riskLevel: 'low' | 'medium' | 'high' | 'critical'  // （原 LOW/MEDIUM/HIGH）
  idempotencyKey: string
  input: {                             // 行业字段在此，CC-1 用 Zod 收窄为行业 schema
    requestedByRole: string            // 原 requestedBy.role
    complianceProfileId: string        // 必填，缺失即拒绝
    knowledgeEvidenceRefs: string[]    // 必填，至少 1 条
    payload: {
      campaignName: string
      icpProfileId: string
      sourcePolicyIds: string[]        // 仅已批准数据源
      maxProspects: number             // MVP 上限 20
      channel: 'EMAIL_TEST'            // MVP 只有测试通道
      requireHumanApproval: true       // 恒为 true
    }
  }
}
```

### 内容工厂任务 `ContentFactoryTaskInput`（ADR-001 D1 修订）

```ts
{
  workspaceId: string
  industryId: 'foreign-trade'
  agentId: string
  actionType: 'CONTENT_FACTORY_RUN'
  automationLevel: 'L1' | 'L2' | 'L3' | 'L4'
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  idempotencyKey: string
  input: {                             // 行业字段在此，CC-1 用 Zod 收窄
    requestedByRole: string
    complianceProfileId: string
    reference: {
      type: 'VIDEO_URL' | 'VIDEO_UPLOAD'
      sourceUrl?: string
      uploadedAssetId?: string
      licenseNote: string              // 必填：用途与授权声明
    }
    ipContext: {
      personaProfileId: string         // 企业IP/产品IP/老板IP
      voiceProfileId?: string          // 已授权克隆声音（可选，缺失降级 TTS）
      productAssetIds: string[]        // 产品图（图生视频输入）
      knowledgeEvidenceRefs: string[]  // 事实依据，至少 1 条
      brandKitId: string               // 字幕样式/水印/片头片尾
    }
    production: {
      targetDurationSec: number        // 默认 30
      platforms: Array<'TIKTOK'|'YOUTUBE_SHORTS'|'LINKEDIN'|'X'>
      candidatesPerShot: number        // 抽卡数量，默认 3
      renderProfileId: string          // 视频模型路由
      distributionMode: 'DRAFT_ONLY' | 'SEMI_AUTO' | 'AUTO_APPROVED'
    }
  }
}
```

## 2.3 输出契约

复用现有 Runtime Contract（TaskEnvelope / WorkflowRun / ExecutionEvent / ActionReceipt / ExecutionSummary / EvaluationReport / Proposal / Approval / Rollback），**禁止影子模型**。Pack 侧投影：

```ts
export interface GrowthRunProjection {
  taskId: string
  workflowRunId: string
  industryId: 'foreign-trade'
  scenario: 'OUTBOUND' | 'CONTENT_FACTORY'
  stage: string                        // 当前流水线阶段
  automationLevel: 'L1' | 'L2' | 'L3' | 'L4'
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  // 注：SELECTION_REQUIRED 为 UI 投影推导态，不进契约（推导规则见 ADR-001 §2.3）
  approvalStatus: 'pending'|'approved'|'rejected'|'expired'|'auto-approved'
  eventStreamStatus: 'started'|'progress'|'completed'|'failed'|'cancelled'
  receiptCompleteness: 'NOT_REQUIRED'|'PENDING'|'COMPLETE'|'INCOMPLETE'  // 投影层自定义，不进契约
  auditTraceId: string
  costSummary?: { currency: string; generated: number; limit: number }
  evidenceRefs: string[]
  humanControl: { checkpointId?: string; actionRequired?: string }
}
```

## 2.4 审计日志记录点

配置变更、证据采用、线索导入、AI 生成（含模型/Prompt 版本）、抽卡选择、审批/拒绝、每次外部动作（connector + request 摘要 + receiptId/failureReason）、FFmpeg 合成参数（可复现）、平台发布、数据快照、Proposal 决策——全部写既有 AuditLog。

## 2.5 人工审批点

| 检查点 | 类型 | 场景 |
|---|---|---|
| `approve-prospect-list` | 二元 | 获客：线索清单 |
| `approve-test-send` | 二元 | 获客：测试外发 |
| `approve-script` | 二元 | 内容：脚本/分镜 |
| `select-shot-candidates` | **二元放行门**（抽卡结果存 ShotSelection 行业表，检查点仅做「确认选片并进入合成」的二元放行；`SELECTION_REQUIRED` 为 UI 投影态，见 ADR-001 D2） | 内容：每镜选 1 |
| `approve-master` | 二元 | 内容：成片+封面终审 |
| `approve-publish` | 二元 | 内容：发布/上传草稿 |
| `approve-next-proposal` | 二元 | 反哺：下一条建议 |

## 2.6 失败回滚/降级路径

| 失败 | 路径 |
|---|---|
| 无合规配置/无证据 | 拒绝创建 WorkflowRun |
| 参考视频无授权 | 终止，不进入反拆 |
| 声音克隆未授权 | 降级通用 TTS + 标记 + 人工确认 |
| 单镜候选全部失败 | 重试 1 轮 → 降级产品图 + Ken Burns 动效 |
| 生成成本超 `maxCostPerRun` | 熔断暂停 + Proposal |
| 邮件/发布/渲染失败 | 结构化 failureReason，同幂等键受控重试，禁止自动扩大范围 |
| 监控到限流/负反馈 | AUTO 降 SEMI_AUTO + 告警 + Proposal |

---

# 第三部分：前端信息架构与用户体验设计（重点）

## 3.1 设计原则

1. **两个入口一眼可见**：主导航一级项即「获客工作台」与「内容工厂」，不藏在二级菜单；
2. **每个页面回答四个问题**：当前输入是什么？AI 决策是什么？执行证据是什么？人工控制点在哪？
3. **六个状态字段常驻**：`automationLevel`、`riskLevel`、`approvalStatus`、`eventStreamStatus`、`receiptCompleteness`、`auditTraceId`——以固定状态条（Run Status Bar）形式出现在每个运行详情页顶部；
4. **模拟态永远显式标记**：`SIMULATED` 水印徽章，不与真实执行混排；
5. **审批动作就近可达**：凡是 `PENDING` / `SELECTION_REQUIRED` 的检查点，在列表页即有入口徽章，点击进入操作界面。

## 3.2 主导航结构（新增一级分区「增长」）

```
ORRIX 控制台
├─ （现有）知识库 / 工作流 / 审计 ...
└─ 增长 Growth  ★ 新增一级分区（icon: rocket）
   ├─ 获客工作台  /growth/outbound
   │   ├─ 概览           /growth/outbound                （活动列表 + KPI 卡片）
   │   ├─ 新建获客任务    /growth/outbound/new            （向导式 4 步）
   │   ├─ 任务详情        /growth/outbound/runs/:runId    （Run Console）
   │   ├─ 线索库         /growth/outbound/prospects
   │   └─ 配置           /growth/outbound/settings       （ICP / 合规 / 序列模板）
   └─ 内容工厂   /growth/factory
       ├─ 概览           /growth/factory                 （内容批次列表 + 数据看板）
       ├─ 新建内容任务    /growth/factory/new             （向导式 5 步）
       ├─ 任务详情        /growth/factory/runs/:runId     （流水线视图 Pipeline Console）
       ├─ 抽卡室         /growth/factory/runs/:runId/studio （选择式审批专页）
       ├─ 素材与声音      /growth/factory/assets          （参考视频/产品图/VoiceProfile/BrandKit）
       └─ 配置           /growth/factory/settings        （Persona / RenderProfile / 分发渠道）
```

> 实现时必须先读取 `11-pages-routes.md` 中现有路由约定（文件系路由或集中式路由），按现有模式落位，禁止另起路由体系。

## 3.3 获客工作台 · 页面详设

### 3.3.1 概览页 `/growth/outbound`

- 顶部 KPI 卡片：进行中任务、待审批数（红点徽章）、本月已发送（含真实/模拟拆分）、平均回复率；
- 任务列表列：任务名、阶段、riskLevel、approvalStatus、receipt 状态、更新时间；
- 空状态引导：「创建你的第一个合规获客任务」按钮直达新建向导。

### 3.3.2 新建获客任务向导（4 步）

1. **选 ICP**：卡片式选择已有 ICP 或新建（行业/国家/规模/岗位/排除条件）；
2. **选数据源**：只展示 `已批准` 的数据源（CSV 上传 / 已授权连接器），未批准源灰显并说明原因；
3. **选证据与合规**：勾选知识证据引用、确认 ComplianceProfile（频控/地区/压制名单摘要可视化）；
4. **确认与提交**：生成任务摘要 + 风险提示 + 预计成本，提交后跳转 Run Console。

### 3.3.3 Run Console `/growth/outbound/runs/:runId`

三栏布局：

- **左栏：流水线阶段**（研究→评分→审批→草稿→发送→评估），每阶段显示状态图标与耗时；
- **中栏：当前阶段工作区**：
  - 评分阶段：线索表格（公司/匹配分/理由/风险标签/证据链接），支持人工剔除；
  - 草稿阶段：邮件草稿编辑器（AI 原文 vs 人工修改 diff 视图），证据引用侧栏；
- **右栏：证据与审计面板**：Event Stream 时间线、ActionReceipt 卡片（成功绿色含平台 ID / 失败红色含原因）、Audit Trace ID 一键复制；
- 顶部：Run Status Bar（六字段）+ 主操作按钮（随状态变化：「审批并发送」「停止」「重试」「查看评估」）。

### 3.3.4 线索库 `/growth/outbound/prospects`

- 表格：公司、国家、来源（带来源徽章）、评分、状态（待审批/已联系/已回复/已压制）、最近互动；
- 每条线索可展开：来源证据、评分理由、互动历史、关联的 workflowRunId（点击跳审计）。

## 3.4 内容工厂 · 页面详设

### 3.4.1 概览页 `/growth/factory`

- 顶部 KPI：已发布条数、平均完播率、待抽卡任务数（红点）、累计生成成本；
- 内容批次列表：封面缩略图、标题、平台图标、阶段（反拆中/待审批/抽卡中/合成中/已发布）、数据迷你趋势图；
- 「数据反哺」区：最新 EvaluationReport 摘要 + 待审批的 Proposal 卡片（「AI 建议下一条：换反常识钩子」→ 一键审批创建新任务）。

### 3.4.2 新建内容任务向导（5 步）

1. **参考视频**：粘贴链接或拖拽上传 + 必填授权声明输入框（不填不可下一步）；
2. **选 IP**：选择 Persona（企业/产品/老板卡片，含头像与风格标签）+ VoiceProfile（显示授权状态徽章：已授权/未授权将降级）；
3. **选素材**：勾选产品图（图生视频输入）与知识证据；
4. **生产参数**：时长（默认 30s）、平台多选、每镜候选数（默认 3）、RenderProfile（显示单价与预估总成本）、分发模式（默认 DRAFT_ONLY）；
5. **确认提交**：成本与风险摘要 → 创建任务。

### 3.4.3 Pipeline Console `/growth/factory/runs/:runId`

**九段流水线横向可视化**（核心差异化 UI）：

```
[反拆] → [脚本] → [声音] → [生成] → [抽卡] → [合成] → [封面] → [分发] → [监控]
```

- 每段一个节点卡片：状态（等待/运行/完成/失败/待审批）、耗时、成本、Receipt 状态；
- 点击节点展开该段工作区：
  - 反拆：ReferenceAnalysis 可视化（钩子类型标签、分镜节奏条形图、转录文本带时间戳、originalityCheck 徽章）；
  - 脚本：台词（带情绪/停顿标注）+ 分镜表（镜号/画面 Prompt/时长/产品图引用）+ 证据引用侧栏；
  - 声音：每镜音轨播放器 + 波形图 + 时长（合成对齐依据）；
  - 合成：成片播放器 + 9:16/16:9 变体切换 + FFmpeg 参数折叠面板（可复现审计）；
  - 分发：每平台卡片（状态/平台视频 ID/失败原因/单独重试按钮）；
  - 监控：24h/72h/7d 快照图表 + 归因维度表；
- 顶部 Run Status Bar + 主操作按钮（「去抽卡」「审批成片」「审批发布」）。

### 3.4.4 抽卡室 `/growth/factory/runs/:runId/studio`（选择式审批专页）

- 纵向按分镜排列（镜 1~镜 8），每镜横向并排 N 个候选片段（悬浮即播放）；
- 每镜操作：「选这张」单选 +「全部重抽」（限 1 次，按钮带剩余次数）；
- 右侧摘要栏：已选 X/8、累计成本、降级提示（某镜已降级为产品图动效）；
- 底部主按钮：「确认选片并进入合成」——提交即写入 ShotSelection 审计（选择人/时间/理由选填）。

### 3.4.5 素材与声音 `/growth/factory/assets`

- Tab：参考视频 / 产品图 / 声音（VoiceProfile）/ 品牌套件（BrandKit）；
- VoiceProfile 卡片：音色名、授权状态（已验证 consentRef ✓ / 未授权 ✗）、语言、质量档（IVC/PVC）、试音播放器；
- 上传声音即弹出授权确认对话框（本人授权声明勾选 + 上传授权凭证文件），未完成授权的声音不可用于合成。

## 3.5 全局组件清单（复用优先）

| 组件 | 说明 | 复用/新增（实测于 CC-0 §4） |
|---|---|---|
| `RunStatusBar` | 六字段状态条 | 新增（可基于 `SearchRunStatusBar` / `ExecutionStatusBar` 扩展） |
| `EventStreamTimeline` | 事件时间线 | **复用 `ExecutionEventStream`**（components/pages/new/execution-event-stream.tsx）或 `ExecutionProposalEventTimeline` |
| `ReceiptCard` | 回执卡片（成功/失败/SIMULATED） | 复用 `ActionReceiptList` 内嵌 `ReceiptCard`（components/pages/new/action-receipt-list.tsx）；SIMULATED 走投影标记，见 ADR-001 D6 |
| `ApprovalBadge` | 审批状态徽章 | 基于 `ApprovalCheckpoint`（components/workspace/ApprovalCheckpoint.tsx）+ `GovernanceStrip` 扩展 |
| `EvidenceRefLink` | 证据引用跳转 | 复用 `evidence-badges.tsx` / `answer-evidence-item.tsx` / `execution-proposal-evidence.tsx` |
| `AuditTracePanel` | 审计追溯（auditTraceId 复制） | **复用 `AuditTracePanel`**（components/m8/AuditTracePanel.tsx） |
| `ShotCandidateGrid` | 抽卡网格 | 新增 |
| `PipelineStepper` | 九段流水线可视化 | 新增 |
| `CostMeter` | 成本计（含熔断阈值） | 新增 |

---

# 第四部分：数据模型与 API 规划

## 4.1 新增 Schema（全部 Industry Pack 归属）

| 实体 | 说明 |
|---|---|
| `IcpProfile` / `ComplianceProfile` / `SequenceTemplate` | 获客配置 |
| `Prospect` / `ProspectAssessment` / `OutreachDraft` | 线索与草稿 |
| `PersonaProfile` / `VoiceProfile` / `BrandKit` / `RenderProfile` | IP 与生产配置 |
| `ReferenceAnalysis` | 反拆结果（含 originalityCheck） |
| `VideoScript` / `ShotCandidate` / `ShotSelection` / `VoiceTrack` / `MasterVideo` / `CoverImage` | 生产资产 |
| `PublishReceipt`（投影）/ `PerformanceSnapshot` | 分发与监控 |

## 4.2 API 规划（域标注，命名以现有路由风格为准）

| API | 域 | 说明 |
|---|---|---|
| `POST /api/growth/outbound/tasks` | Hermes | 创建获客 TaskEnvelope（`dispatchEnvelope()`） |
| `GET /api/growth/outbound/runs/:id` | Governance 投影 | Run Console 数据 |
| `POST /api/growth/factory/tasks` | Hermes | 创建内容工厂 TaskEnvelope（`dispatchEnvelope()`） |
| `GET /api/growth/factory/runs/:id` | Governance 投影 | Pipeline Console 数据 |
| `POST /api/growth/factory/runs/:id/selections` | Governance | 抽卡提交（ShotSelection，行业表） |
| `POST /api/approvals/[id]/decide` | Governance | 二元审批（**复用既有路由**，不另起 `/governance/...`，见 ADR-001 D8） |
| 执行派发（审批通过后） | Hermes→OpenClaw | 内部 `dispatchEnvelope` / `dispatchExecutionProposal`；**前端永不直连 connector** |
| 配置类 CRUD（ICP/Persona/Voice/BrandKit/RenderProfile） | Industry Pack | 全部写审计 |

---

# 第五部分：Harness YAML（两条黄金链路）

## 5.1 G1 获客 Harness

> ⚠️ **本节 YAML 为「设计意图文档」，非可执行 DSL**（ADR-001 D3）。`kind: IndustryHarness` / `connectorAction` / `receiptRequired` / `waitsForApproval` 等字段在仓库中不存在。
> 实现以 `industry-packs/foreign-trade/workflows/outbound/dag.yaml`（`WorkflowDagFileSchema`，pack 资产）为准，映射规则见 ADR-001 §2.1。

```yaml
apiVersion: orrix.io/v1alpha1
kind: IndustryHarness
metadata:
  id: foreign-trade-growth.outbound.v1
  industryPack: foreign-trade
  version: 0.3.0
spec:
  ownership: { controlPlane: hermes, executionPlane: openclaw, businessLogic: industry-pack }
  trigger:
    taskType: OUTBOUND_CAMPAIGN
    inputContract: OutboundCampaignTaskInput
  governance:
    automationLevel: APPROVAL_GATED
    defaultRiskLevel: HIGH
    idempotencyScope: tenant-taskType-idempotencyKey
    policyChecks: [compliance-profile-active, source-policy-approved, evidence-present, recipient-suppression-check, campaign-volume-limit]
    approvalCheckpoints:
      - { id: approve-prospect-list, type: BINARY, when: "after:score-prospects", approverRole: SALES_MANAGER }
      - { id: approve-test-send, type: BINARY, when: "before:send-test-email", approverRole: SALES_MANAGER }
    rollback:
      on: [receipt:FAILED, risk:HIGH, policy:VIOLATION]
      action: pause-workflow-and-create-proposal
  workflow:
    - { id: validate-input, domain: hermes, action: validate-task-envelope }
    - { id: resolve-evidence, domain: industry-pack, action: resolve-knowledge-evidence }
    - { id: research-prospects, domain: openclaw, connectorAction: approved-prospect-source.search, receiptRequired: true }
    - { id: dedupe-and-minimize, domain: industry-pack, action: prospect-dedupe-and-data-minimization }
    - { id: score-prospects, domain: industry-pack, action: score-against-icp }
    - { id: approve-prospect-list, domain: governance, action: request-approval, waitsForApproval: true }
    - { id: generate-outreach-draft, domain: industry-pack, action: draft-evidence-grounded-email }
    - { id: approve-test-send, domain: governance, action: request-approval, waitsForApproval: true }
    - { id: send-test-email, domain: openclaw, connectorAction: email.send, receiptRequired: true }
    - { id: evaluate-run, domain: hermes, action: generate-evaluation-report }
  outputs:
    required: [workflowRunId, executionSummary, evaluationReport, auditTraceId, actionReceipts]
```

## 5.2 G2 内容工厂 Harness（九段流水线）

> ⚠️ **本节 YAML 为「设计意图文档」，非可执行 DSL**（ADR-001 D3）。实现以 `industry-packs/foreign-trade/workflows/content-factory/dag.yaml` 为准。
> 反哺闭环（`approve-next-proposal → create-next-task`）**不走 `createExecutionProposal`**（该 service 强绑 answerId/conversationId→AnswerSnapshot，见 ADR-001 §2.2 更正），改走既有 `dispatchEnvelope()` 创建下一轮 TaskEnvelope + WorkflowRun。

```yaml
apiVersion: orrix.io/v1alpha1
kind: IndustryHarness
metadata:
  id: foreign-trade-growth.content-factory.v2
  industryPack: foreign-trade
  version: 0.3.0
spec:
  ownership: { controlPlane: hermes, executionPlane: openclaw, businessLogic: industry-pack }
  trigger:
    taskType: CONTENT_FACTORY_RUN
    inputContract: ContentFactoryTaskInput
  governance:
    automationLevel: APPROVAL_GATED
    defaultRiskLevel: MEDIUM
    policyChecks: [reference-license-declared, voice-consent-verified, evidence-present, prohibited-claim-check, supplier-risk-accepted, budget-limit-check]
    approvalCheckpoints:
      - { id: approve-script, type: BINARY, when: "after:generate-script", approverRole: CONTENT_OWNER }
      - { id: select-shot-candidates, type: SELECTION, when: "after:generate-shot-candidates", approverRole: CONTENT_OWNER,
          config: { allowRespin: true, maxRespinPerShot: 1 } }
      - { id: approve-master, type: BINARY, when: "after:compose-master", approverRole: CONTENT_OWNER }
      - { id: approve-publish, type: BINARY, when: "before:distribute", approverRole: CONTENT_OWNER }
      - { id: approve-next-proposal, type: BINARY, when: "after:feedback-evaluation", approverRole: CONTENT_OWNER }
    rollback:
      on: [receipt:FAILED, policy:VIOLATION, risk:HIGH, budget:EXCEEDED]
      action: pause-workflow-and-create-proposal
  workflow:
    - { id: ingest-reference, domain: openclaw, connectorAction: media.reference.ingest, receiptRequired: true }
    - { id: deconstruct-reference, domain: openclaw, connectorAction: media.reference.deconstruct, receiptRequired: true,
        outputs: [ReferenceAnalysis], policyGate: originality-check }
    - { id: generate-script, domain: industry-pack, action: generate-ip-script-and-storyboard, outputs: [VideoScript] }
    - { id: approve-script, domain: governance, action: request-approval, waitsForApproval: true }
    - { id: synthesize-voice, domain: openclaw, connectorAction: audio.voiceclone.synthesize, receiptRequired: true, outputs: [VoiceTrack[]] }
    - { id: generate-shot-candidates, domain: openclaw, connectorAction: video.generate.shots, receiptRequired: true,
        config: { candidatesPerShot: from-input, trackCost: true }, outputs: [ShotCandidate[]] }
    - { id: select-shot-candidates, domain: governance, action: request-selection, waitsForApproval: true, outputs: [ShotSelection[]] }
    - { id: compose-master, domain: openclaw, connectorAction: video.ffmpeg.compose, receiptRequired: true,
        config: { deterministic: true, variants: ["9:16", "16:9"] }, outputs: [MasterVideo, PlatformVariant[]] }
    - { id: generate-cover, domain: openclaw, connectorAction: image.cover.generate, receiptRequired: true, config: { candidates: 3 } }
    - { id: approve-master, domain: governance, action: request-approval, waitsForApproval: true }
    - { id: distribute, domain: openclaw, connectorAction: social.publish, receiptRequired: true,
        config: { mode: from-input, perPlatformIsolation: true }, outputs: [PublishReceipt[]] }
    - { id: schedule-monitoring, domain: hermes, action: schedule-performance-snapshots, config: { intervals: ["24h", "72h", "7d"] } }
    - { id: collect-analytics, domain: openclaw, connectorAction: social.analytics.fetch, receiptRequired: true,
        triggeredBy: schedule-monitoring, outputs: [PerformanceSnapshot[]] }
    - { id: feedback-evaluation, domain: hermes, action: generate-evaluation-and-proposal, outputs: [EvaluationReport, Proposal] }
    - { id: approve-next-proposal, domain: governance, action: request-approval, waitsForApproval: true, onApproved: create-next-task }
  outputs:
    required: [MasterVideo, PublishReceipt[], EvaluationReport, auditTraceId]
```

---

# 第六部分：14 天排期

| 天 | 任务 | DoD |
|---|---|---|
| D1 | **CC-0** 仓库事实核验 | 现有契约映射表；无臆造接口 |
| D2 | **CC-1** Pack 基座 + Schema + 迁移 | 迁移可跑；契约测试过 |
| D3 | **CC-2** 双 Harness 注册 + Dry Run | Task→WorkflowRun→PLANNED；不调连接器 |
| D4 | **CC-3** ICP + 线索研究 + 评分 | 每条评分带证据与风险标签 |
| D5 | **CC-4a** 外展草稿 + 审批门 | 拒绝审批绝不调 OpenClaw |
| D6 | **CC-4b** 测试邮件真实发送 + Receipt | G1 真闭环；无 Receipt 不显成功 |
| D7 | **CC-5** 获客前端（概览/向导/Run Console/线索库） | 用户可独立走完 G1 界面 |
| D8 | **CC-8** 参考视频接入 + 反拆 | ReferenceAnalysis + originalityCheck |
| D9 | **CC-6 + CC-9** IP 脚本/分镜 + 声音克隆 | 脚本带证据；每镜音轨带时长 |
| D10 | **CC-10** 视频生成 + 抽卡（含选择式审批 API） | 每镜 3 候选入库；成本熔断可用 |
| D11 | **CC-11** FFmpeg 合成 + 封面抽卡 | 30s 成品 + 双比例变体 |
| D12 | **CC-12** 平台分发（DRAFT_ONLY） | 至少 1 平台真实上传草稿拿 Receipt |
| D13 | **CC-13** 数据监控 + 反哺闭环 + **CC-7** 内容工厂前端（Pipeline Console/抽卡室/素材库） | 飞轮可演示；前端走通 G2 |
| D14 | 质量门：E2E（成功+6 条负面）、审计扫描、Demo Seed | 验收脚本全部通过 |

---

# 第七部分：Claude Code Prompt 全集

> **通用前缀（每个 Prompt 内置）**：先读 `CLAUDE.md`、`AGENTS.md`，再读本任务涉及的真实源码文件。严禁猜测文件、API、schema、连接器名称。编码前先输出六项契约（层级/输入/输出/审计/审批/回滚）。每次结束输出：变更文件、运行命令、测试结果、审计证据、TODO 与风险。

## CC-0：仓库事实核验（D1，禁止编码）

```text
你是 ORRIX 实现工程师。先读 CLAUDE.md、AGENTS.md、03-event-contracts.md、04-hermes-kernel.md、
05-openclaw-adapter.md、06-industry-pack-sdk.md、09-prisma-schema.md、10-industry-packs.md、
08-api-routes.md、11-pages-routes.md、12-components-hooks.md、13-tests.md 及相关源码。

任务：为 foreign-trade-growth-pack 做仅事实审查，禁止改代码。
输出：
1. TaskEnvelope/WorkflowRun/ExecutionEvent/ActionReceipt/ExecutionSummary/EvaluationReport/Proposal/Approval/Rollback 的准确字段、文件路径与创建路径；
2. Pack 注册、Harness/Workflow DSL、选择式审批(SELECTION)是否已支持（不支持则给出最小扩展方案）；
3. 现有路由约定与主导航结构，「增长」一级分区的落位方案；
4. 可复用的前端组件（审计时间线、审批徽章、证据链接）清单；
5. 本文档与现有代码不匹配的字段，逐项标出并给兼容改法；
6. 最小变更文件清单与执行顺序。
无事实依据写「待确认」，不可臆测。
```

## CC-1：Pack 基座与 Schema（D2）

```text
基于 CC-0 输出，**扩展 `industry-packs/foreign-trade` pack**（不新建 foreign-trade-growth-pack，见 ADR-001 D4）。
- 用既有 Pack SDK 注册/扩展 pack；新增/扩展：IcpProfile、ComplianceProfile、SequenceTemplate、
  Prospect、ProspectAssessment、OutreachDraft、PersonaProfile、VoiceProfile、BrandKit、
  RenderProfile、ReferenceAnalysis、VideoScript、ShotCandidate、ShotSelection、VoiceTrack、
  MasterVideo、CoverImage、PerformanceSnapshot（18 个，grep 已确认均无对应 Prisma model，全为新增）；
- 每个 schema 标注 runtime contract / industry schema / UI projection；复用既有 Runtime Contract，禁止影子表；
- 字段名对齐 TaskEnvelope 真相源：workspaceId / industryId / agentId / actionType（非 tenantId / industryPackId / requestedBy / taskType）；
- VoiceProfile 含 consentRef 必填约束；RenderProfile 含 maxCostPerRun；
- 全部写操作走既有 AuditLog；Zod/DTO 校验 + Prisma migration + seed + 契约测试。
不实现任何外部连接器调用。
```

## CC-2：双 Harness 注册与 Dry Run（D3）

```text
扩展 `industry-packs/foreign-trade` 的 workflows 资产：`outbound/dag.yaml` 与 `content-factory/dag.yaml`
（对应本文档 G1/G2 两条链路；**不注册** foreign-trade-growth.outbound.v1 / content-factory.v2 新 pack）。
- 以仓库现有 DSL（WorkflowDagFileSchema）为准，本文档 §5 YAML 字段不兼容则按 ADR-001 §2.1 转换并说明差异；
- Dry Run：只产生真实 WorkflowRun 与 ExecutionEvent，不调 OpenClaw；
- 外部动作节点必须要求 Approval；每 Run 绑定 taskId/workflowRunId/auditTraceId/automationLevel/riskLevel；
- 契约测试：无 compliance profile、无 evidence、重复 idempotency key、审批缺失均被拒或停住。
```

## CC-3：ICP 与线索研究（D4）

```text
实现获客 P0「研究而非群发」链路：ICP CRUD（审计）、已批准 CSV/测试 source 导入（≤20 条）、
去重+字段最小化+来源证据、可解释评分（分数/理由/风险标签/证据引用/模型版本）、
approve-prospect-list checkpoint、GrowthRunProjection 查询接口。
禁止爬虫与批量加好友。测试：重复线索、无证据、跨租户、审批拒绝。
```

## CC-4：外展草稿 + 真实测试邮件（D5–D6）

```text
实现 G1 闭环：evidence-grounded OutreachDraft（人可编辑+diff 版本）→ approve-test-send →
Hermes 调度 OpenClaw 既有邮件测试 connector 发送 1 封真实测试邮件 → ActionReceipt/failureReason。
硬约束：前端不调 connector；无有效 approval 不执行；Receipt 未到不显成功；
受控重试不扩大收件范围；压制名单检查。
交付：API、审批 UI、事件/回执投影、EvaluationReport v1、成功+失败+审批拒绝 E2E。
```

## CC-5：获客前端（D7）

```text
实现获客工作台前端四个页面：概览 /growth/outbound、新建向导(4步)、Run Console(三栏)、线索库。
- 顶部固定 RunStatusBar 六字段；审批 PENDING 红点徽章；SIMULATED 显式水印；
- Run Console 左栏流水线阶段、中栏阶段工作区（线索表格/草稿diff编辑器）、右栏证据审计面板
  （EventStreamTimeline 复用现有组件 + ReceiptCard）；
- 每页回答四问：输入/AI决策/执行证据/人工控制点；
- 遵循 11-pages-routes.md 现有路由约定与 12-components-hooks.md 现有组件模式。
```

## CC-6：IP 脚本与分镜（D9 前半）

```text
实现 generate-ip-script-and-storyboard：输入 ReferenceAnalysis+PersonaProfile+产品图+证据，
输出 30s 脚本（台词带情绪/停顿标注）、6-8 分镜（每镜生成 Prompt+产品图引用+时长）、
平台变体、CTA。事实主张必须挂 evidenceRef；命中禁用主张即阻断；
版本+人工编辑+diff 可审计；停在 approve-script。
测试：无 Persona、无证据、禁用主张、审批拒绝。
```

## CC-8：参考视频反拆（D8）

```text
实现 media.reference.ingest 与 media.reference.deconstruct 两个 OpenClaw 连接器动作。
- ingest：VIDEO_URL 合规下载 / VIDEO_UPLOAD 走既有资产通道；licenseNote 必填；产出 assetId+元数据+Receipt；
- deconstruct：FFmpeg scene detect 切镜 → STT 转录（词级时间戳）→ 多模态 LLM 抽帧分析 →
  ReferenceAnalysis（钩子类型/分镜节奏/字幕样式/BGM情绪/CTA模式/封面元素）；
- 版权红线：只抽取结构节奏，输出含 originalityCheck，禁止复刻原台词原画面；
- 全程 Event+Receipt+AuditLog；失败给结构化 failureReason。
```

## CC-9：声音克隆（D9 后半）

```text
实现 VoiceProfile 契约与 audio.voiceclone.synthesize。
- consentRef 必填（本人授权凭证），无授权禁止合成并自动降级通用 TTS+标记+人工确认；
- 按分镜逐段生成音轨，返回每镜 audioAssetId+精确毫秒时长（供 FFmpeg 对齐）；
- 质量分低于阈值同样降级；成本入审计；多语言契约预留（P1）。
```

## CC-10：视频生成与抽卡（D10）

```text
实现 video.generate.shots 与 RenderProfile 路由 + 选择式审批。
- RenderProfile 全配置化（provider/model/tier/endpoint/fallbackChain/maxCostPerRun），禁止硬编码模型；
- 每镜 candidatesPerShot 个候选（默认3），支持产品图 i2v；全部入库+记录单价/总成本；
- 超 maxCostPerRun 熔断暂停+Proposal；单镜全失败→重试1轮→降级产品图 Ken Burns；
- select-shot-candidates：SELECTION 类型审批 API（若 CC-0 确认平台不支持则做最小扩展），
  每镜选1、允许单镜重抽（限1次）、选择记录入审计。
```

## CC-11：FFmpeg 合成与封面（D11）

```text
实现 video.ffmpeg.compose 与 image.cover.generate。
- compose：ShotSelection+VoiceTrack+BrandKit → MasterVideo+9:16/16:9 变体；
  音轨对齐（以音轨时长为准）、字幕烧录（BrandKit 样式+关键词高亮）、BGM ducking、片头片尾、水印；
  确定性可复现（参数入审计）；幂等重试不重复扣生成费；失败保留中间资产；
- cover：成片抽帧+标题排版 3 候选，用户抽卡选 1，入审计。
```

## CC-12：平台分发（D12）

```text
实现 social.publish，首批 TikTok Content Posting API + YouTube Data API v3。
- 默认 DRAFT_ONLY（TikTok inbox upload / YouTube unlisted）；SEMI_AUTO 需 approve-publish；
- 每平台独立 Receipt（平台视频ID/URL 或结构化失败原因）；单平台失败隔离+单独重试；
- OAuth 凭证走既有密钥管理，禁止明文落库；发布参数版本化入审计。
```

## CC-13：数据监控与反哺闭环（D13 前半）

```text
实现 social.analytics.fetch + PerformanceSnapshot + 反哺闭环。
- 发布后 24h/72h/7d 拉取播放/完播/互动/涨粉/转化，Receipt 化；
- 归因维度入库（钩子类型/分镜结构/声音/封面/发布时间/平台）；
- Hermes 生成 EvaluationReport（vs 历史基准）+ 下一条选题建议（落**行业侧 schema**，非 ExecutionProposal/EvolutionProposal）；
- approve-next-proposal 通过 → 调既有 `dispatchEnvelope()`（runtime-engine.ts:1322）创建下一轮 TaskEnvelope + WorkflowRun；
  **禁止走 `createExecutionProposal`**（该 service 强绑 answerId/conversationId→AnswerSnapshot，反哺闭环无这些对象，见 ADR-001 §2.2 更正）；
- 限流/负反馈信号 → 分发模式 AUTO 降 SEMI_AUTO + 告警。
```

## CC-7：内容工厂前端（D13 后半）

```text
实现内容工厂前端：概览 /growth/factory、新建向导(5步)、Pipeline Console(九段横向可视化)、
抽卡室 studio、素材与声音 assets、配置 settings。
- Pipeline Console：九段节点卡片（状态/耗时/成本/Receipt），点击展开各段工作区
  （反拆分析可视化/脚本分镜表/音轨播放器+波形/成片播放器+变体切换/平台分发卡片/监控图表）；
- 抽卡室：分镜纵向排列、候选横向并排悬浮播放、「选这张」单选、「全部重抽」带剩余次数、
  右侧已选进度+成本摘要，提交写 ShotSelection 审计；
- 素材页 VoiceProfile 卡片含授权状态徽章，上传声音强制授权确认对话框；
- 概览页含数据反哺区（最新评估摘要+待审批 Proposal 卡片一键创建新任务）；
- 全局复用 RunStatusBar/ReceiptCard/ApprovalBadge/EvidenceRefLink，新增 PipelineStepper/ShotCandidateGrid/CostMeter。
```

## CC-14：最终质量门（D14）

```text
执行最终验收：
- G1 成功链路 E2E：Task→Workflow→Events→双审批→真实测试邮件→Receipt→Evaluation；
- G2 成功链路 E2E：参考视频→反拆→脚本审批→声音→3候选→抽卡→FFmpeg 30s 成片→封面→
  审批→至少 1 平台真实草稿 Receipt→监控快照→Proposal→审批→自动创建下轮任务；
- 6 条负面链路：审批拒绝/connector失败/无证据/无声音授权降级/预算熔断/单镜降级；
- 审计扫描：100% 写操作有 AuditLog；100% 外部动作绑定 taskId+workflowRunId+Receipt；
- **能力注册验收（ADR-001 §3 新增）**：全部能力经 `industry-packs/foreign-trade/capabilities/manifest.yaml` 注册且 lifecycle 状态可见，至少 1 个能力 lifecycle 从 draft 晋升；
- 前端验收：两入口主导航可见；六字段常驻；SIMULATED 水印；四问可答；
- 输出 Demo Seed、演示脚本、测试命令、风险与 P1 技术债。
任一链路缺 Event/Receipt/Approval/Evaluation 之一，判未完成，先修复不优化样式。
```

---

# 第八部分：验收、风险与最高规则核验

## 8.1 演示验收脚本

1. 主导航点击「增长」→ 两个入口卡片可见；
2. 获客向导 4 步创建任务 → Run Console 看评分与证据 → 审批 → 真实测试邮件 Receipt；
3. 内容工厂向导 5 步（粘贴爆款链接+授权声明）→ 反拆分析可视化 → 脚本审批 → 抽卡室选片 → 30s 成片播放 → 封面抽卡 → 审批 → TikTok/YouTube 草稿 Receipt；
4. 概览页看到 24h 数据快照与 AI 下一条建议 → 一键审批 → 新任务自动创建；
5. 任一环节点开展示 Audit Trace ID 与完整事件链。

## 8.2 关键风险与控制

| 风险 | 控制 |
|---|---|
| 视频模型第三方网关授权风险 | 企业客户走官方通道（BytePlus/火山），RenderProfile 配置化可切换 |
| 爆款模仿版权风险 | 只学结构 + originalityCheck 硬门禁；对外话术用「结构学习」 |
| 声音克隆法律风险 | consentRef 强制 + 授权确认对话框 + 未授权降级 |
| 生成成本失控 | maxCostPerRun 熔断 + CostMeter 前端可视 |
| 平台 API 审核周期 | D1 即提交 TikTok/YouTube 应用审核；MVP 用 DRAFT_ONLY |
| 前端绕过治理 | CC-0/CC-14 双重扫描：任何页面直连 connector 即判不合格 |

## 8.3 最高规则核验

- [x] Hermes 唯一控制内核；OpenClaw 唯一执行层；行业逻辑全在 Pack
- [x] 前端永不直连连接器；UI 只是治理投影
- [x] 全链 Event + Receipt + Audit；无回执不显成功；SIMULATED 显式标记
- [x] 七个审批点（含 SELECTION 抽卡）全部经 Governance
- [x] 失败可暂停、可降级、可回滚；成本可熔断
- [x] 数据反哺形成 Evaluation → Proposal → Approval → 新 Task 的治理闭环
- [x] 前端两模块一级入口，四问可答，六字段常驻

## 8.4 结论

**符合最高规则，本文档可直接交付 Claude Code 执行。执行顺序：CC-0 事实核验 → CC-1 → CC-2 → 之后按 D4–D14 排期推进，前端 CC-5/CC-7 与后端并行日穿插，CC-14 收口。**
