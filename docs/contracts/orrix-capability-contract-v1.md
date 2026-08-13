# ORRIX Capability Contract v1

- **文档版本**：v1.0-draft
- **状态**：N0 冻结候选（待 Owner 审批后进入实现）
- **N0 落地修订（Owner 已裁定）**：`DataClass` 复用 `context-security.ts` 的 `DataClassification`（四值，无 `SECRET`）；`RiskLevel` 复用 `shared.ts` 的 `AutomationLevel`（授权等级 `L1`–`L4`），不再使用 `low/medium/high/critical`。§3.1 已按此口径回填。
- **所属层级**：ORRIX Core / Capability Mesh 控制面契约（Runtime Contract，非 UI 投影）
- **适用范围**：`packages/event-contracts`、`packages/orrix-core`（原 hermes-kernel）、`apps/web/src/app/api/capabilities`、`prisma/schema.prisma`（仅新增表）
- **前置依赖**：R 线命名迁移至少完成 R1（术语表冻结）；本文档使用 Canonical Name，Legacy Alias 见 §11
- **关联文档**：`AGENTS.md`、`prd.md`、`docs/ai-task-protocol.md`、`docs/m0-contract-alignment-report.md`、`docs/mcp-boundary.md`

---

## 0. 本文档的六项前置说明（按 AGENTS.md 最高规则）

| 项 | 结论 |
|---|---|
| 1. 所属层级 | **ORRIX Core 控制面子系统**。Capability 的注册、选择、评估、晋升均属控制面决策；执行权仍唯一属于 ORRIX Edge |
| 2. 输入契约 | `CapabilityManifest`（注册）、`CapabilityQuery`（发现）、`LifecycleTransitionRequest`（晋升/撤销） |
| 3. 输出契约 | `CapabilityDescriptor`（注册回执）、`CapabilityCandidateSet`（含排除原因）、`LifecycleTransitionReceipt`、`CapabilityScorecard` |
| 4. 审计日志记录点 | 注册、版本发布、策略绑定、生命周期每次转换、撤销、Scorecard 更新、每次路由候选排除 |
| 5. 人工审批点 | `draft→shadow`、`shadow→canary`、`canary→active` 三次晋升；任何 `riskCeiling` 提升；任何 ToolScope 扩大；`revoked` 后的恢复 |
| 6. 回滚/降级路径 | 生命周期逆向转换（`active→deprecated`）、Fallback Chain 切换、`escalate-human` 终态、Kill Switch 按 `tenant/capability/version` 三粒度撤销 |

---

## 1. 设计原则

1. **Capability 是最小可治理单元**，不是 Agent 人格，不是 Prompt 文件。
2. **契约与实现分离**：一个 `CapabilityContract` 可挂多个 `CapabilityImplementation`（Pack 默认实现 / 租户私有实现 / 模型替代实现）。
3. **声明与观测分离**：版本定义表只追加不修改；健康度、成本、时延等高频观测写入独立 `RuntimeStatus` 表。
4. **Deny 优先于 Allow**：有效权限 = Platform ∩ Pack ∩ Tenant ∩ Case 四层交集，任何一层拒绝即拒绝。
5. **无证据不晋升**：每次生命周期转换必须引用 `EvaluationReport` 或人工审批记录。
6. **不重建已有契约**：本文档是对 `capability-registration.ts`、`harness-proposal.ts`、`execution-proposal.ts`、`evaluation-report.ts` 的收敛升级，不是平行新建一套概念。
7. **Registry 不存秘密**：只允许 `secretRef`，禁止任何明文凭据、Token、密码字段。
8. **一切实体 Workspace 隔离**：所有表强制 `workspaceId`，跨 Workspace 不可见、不可引用、不可泄露存在性。

---

## 2. 术语冻结

| 术语 | 语义 | 禁止混用 |
|---|---|---|
| **ORRIX Capability Mesh** | [N] 的逻辑名称：Core 内可被稀疏激活的能力集合 | 不得称为 "Agent 市场" |
| **Capability Contract** | 能力的语义身份：做什么、输入输出、风险上限、证据要求 | 不得包含 Prompt/模型/连接器等实现细节 |
| **Capability Implementation** | 契约的具体实现版本（Pack 默认 / 租户私有 / 平台实现） | 不得跨契约复用同一 implementationId |
| **Policy Binding** | 某 Workspace 下某实现的可选范围与约束 | 不得作为权限放宽松的工具 |
| **Runtime Status** | 实现的实时健康观测（可高频更新） | 不得写回版本定义表 |
| **ORRIX Runtime Pool** | 运行时进程/租约管理（现有 `hermes-runtime-pool` 语义） | **不得**用于指代 Capability Mesh |

---

## 3. 核心类型定义

> 落点：`packages/event-contracts/src/capability-contract.ts`（**新建文件**）。
> 现有 `capability-registration.ts` 不修改、不删除，标记 `@deprecated` 并保留至 Alias 移除窗口（见 §11）。

### 3.1 枚举与基础类型

```ts
// ---------- 生命周期 ----------
export const CAPABILITY_LIFECYCLE = [
  "draft",       // 契约与测试未完成，不参与任何真实任务
  "shadow",      // 镜像真实输入，只产 Proposal，不影响业务
  "canary",      // 受限 Workspace / 受限流量比例 / 低风险动作
  "active",      // 生产可用
  "deprecated",  // 仅兼容存量 Case，不再被新任务选择
  "revoked",     // 安全/合规/质量事故后立即退出，禁止任何调用
] as const;
export type CapabilityLifecycle = (typeof CAPABILITY_LIFECYCLE)[number];

// ---------- 所有者类型 ----------
export const CAPABILITY_OWNER_TYPE = [
  "platform",        // ORRIX 平台官方
  "orrix-pack",      // 行业包提供（原 Industry Pack）
  "tenant-private",  // 租户私有
] as const;
export type CapabilityOwnerType = (typeof CAPABILITY_OWNER_TYPE)[number];

// ---------- 数据分级（复用 context-security.ts DataClassification，禁止重新定义） ----------
export type DataClass = "PUBLIC" | "INTERNAL" | "CONFIDENTIAL" | "RESTRICTED";

// ---------- 风险/授权等级（复用 shared.ts AutomationLevel L1–L4，禁止重新定义） ----------
export type RiskLevel = "L1" | "L2" | "L3" | "L4";

// ---------- 副作用类型 ----------
export const SIDE_EFFECT = [
  "none",            // 纯认知：抽取/分类/检索/推理
  "proposal",        // 产出 ActionProposal，但不执行
  "external-write",  // 经授权后由 Edge 执行外部写
  "irreversible",    // 不可逆外部动作，必须 Approval Gate
] as const;
export type SideEffect = (typeof SIDE_EFFECT)[number];

// ---------- 冲突组合模式（Pack vs 私有实现） ----------
export const CONFLICT_RESOLUTION_MODE = [
  "replace",      // 私有实现符合 Contract，替换 Pack 默认实现
  "augment",      // Pack 基线 + 私有事实/SOP 增强
  "cross-check",  // 高风险任务双路径互证
  "fallback",     // 私有实现失效时降级到 Pack 基线
] as const;
export type ConflictResolutionMode = (typeof CONFLICT_RESOLUTION_MODE)[number];
```

### 3.2 Capability Contract（语义层）

```ts
export interface CapabilityContractV1 {
  /** 语义 ID，全局唯一，点分层级命名。例：trade.quote.generate */
  capabilityId: string;

  /** 契约主版本。语义/IO/风险上限/副作用发生不兼容变化时必须升主版本 */
  contractVersion: string; // semver

  displayName: string;
  description: string;

  /** 语义所有者：谁拥有这个能力的业务定义权 */
  semanticOwner: {
    type: "platform" | "orrix-pack";
    ownerId: string; // e.g. "foreign-trade"
  };

  /** 发现与路由元数据 */
  discovery: {
    domain: string[];          // e.g. ["foreign-trade", "sales"]
    intentTags: string[];      // e.g. ["quote", "pricing", "rfq"]
    caseTypes: string[];       // 可参与的 Case 类型，空 = 通用
  };

  /** IO 契约：引用 schema-registry，禁止内联 schema */
  io: {
    inputSchemaRef: string;    // e.g. "schema://orrix/trade/QuoteRequest@1"
    outputSchemaRef: string;   // e.g. "schema://orrix/trade/QuoteDraft@1"
    maxInputBytes: number;
    maxOutputBytes: number;
  };

  /** 证据要求：关键结论必须可溯源 */
  evidence: {
    required: boolean;
    requiredEvidenceTypes: string[]; // e.g. ["product-specification","cost-basis"]
    minCoverage: number;             // 0..1，晋升硬门禁使用
  };

  /** 治理上限：任何实现不得突破 */
  governance: {
    riskCeiling: RiskLevel;
    sideEffect: SideEffect;
    forbiddenDataClasses: DataClass[];  // 契约级硬禁，通常含 CONFIDENTIAL/RESTRICTED
    approvalRequired: boolean;          // 契约级强制审批（实现只能收紧不能放宽）
  };

  lifecycle: CapabilityLifecycle;
}
```

### 3.3 Capability Implementation（实现层）

```ts
export interface CapabilityImplementationV1 {
  /** 实现 ID，全局唯一。例：pack.foreign-trade.quote.generate.v1 */
  implementationId: string;

  capabilityId: string;
  contractVersionRange: string; // semver range，e.g. "^1.0.0"
  implementationVersion: string; // semver

  owner: {
    type: CapabilityOwnerType;
    ownerId: string;          // packId / tenantId / "platform"
    teamId: string;
    onCallRef?: string;
  };

  /** 作用域：tenant-private 必须带 workspaceId */
  scope: {
    workspaceId: string | null; // platform/pack 级为 null（表示模板），绑定实例化时必填
    packId: string | null;
    regions: string[];
  };

  runtime: {
    kind: "orrix-core-skill" | "orrix-core-workflow" | "model-prompt" | "edge-adapter-ref";
    /** 执行引用。edge-adapter-ref 仅允许声明"由 Edge 执行的连接器能力"，不代表本实现有执行权 */
    entryRef: string;
    authRef: string | null;    // 仅 secretRef 形式，禁止明文
    timeoutMs: number;
    maxRetries: number;
    maxCostUsd: number;
  };

  modelProfile: {
    providerAllowlist: string[];
    modelRefs: string[];
    promptVersion: string | null;
  } | null;

  /** 实现级权限声明：只能是 Contract governance 的子集 */
  permissions: {
    allowedDataClasses: DataClass[];
    toolScopes: string[];        // e.g. ["catalog.read","pricing.read","crm.read"]
    externalWrite: boolean;      // Contract sideEffect=none/proposal 时此处必须为 false
  };

  /** 质量门禁：晋升评审的量化依据 */
  quality: {
    evaluationProfileRef: string;   // e.g. "eval://foreign-trade/quote-v1"
    minSchemaPassRate: number;
    minEvidenceCoverage: number;
    minPolicyComplianceRate: number; // 通常 = 1.0
    maxHumanOverrideRate: number;
  };

  fallback: {
    mode: ConflictResolutionMode | "escalate-human";
    targets: string[]; // implementationId 列表，按序降级
  };

  lifecycle: CapabilityLifecycle;
}
```

### 3.4 Policy Binding（绑定层）

```ts
export interface CapabilityPolicyBindingV1 {
  bindingId: string;
  workspaceId: string;
  implementationId: string;

  enabled: boolean;
  priority: number; // 同 Contract 多实现冲突时的确定性排序依据之一

  /** 绑定级约束：只能比 Contract/Implementation 更严格 */
  constraints: {
    maxRiskLevel: RiskLevel;
    allowedCaseTypes: string[];
    allowExternalWrite: boolean;
    approvalRequired: boolean;   // true 可收紧；Contract 要求 true 时此处不得为 false
    maxCostUsd: number;
    maxLatencyMs: number;
  };

  effectiveFrom: string; // ISO8601
  effectiveTo: string | null;
  policySnapshotVersion: string; // 与 GovernanceContext.policySnapshotVersion 对齐
}
```

### 3.5 Runtime Status（观测层，与版本定义分离）

```ts
export interface CapabilityRuntimeStatusV1 {
  implementationId: string;
  observedAt: string;

  availability: "healthy" | "degraded" | "unavailable" | "quarantined";
  activeInstances: number;

  rollingWindow: {
    windowMinutes: number;
    sampleSize: number;
    successRate: number;
    schemaPassRate: number;
    evidenceCoverage: number;
    policyViolationRate: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    avgCostUsd: number;
    humanOverrideRate: number;
  };

  circuitBreaker: {
    state: "closed" | "open" | "half-open";
    openedAt: string | null;
    reason: string | null;
  };
}
```

### 3.6 路由输出契约（Selector 的输入/输出，N2 实现，N0 先冻结形状）

```ts
export interface CapabilityCandidate {
  implementationId: string;
  eligible: boolean;
  exclusionReasons: CapabilityExclusionCode[];
  score: number | null; // eligible=false 时为 null
  scoreBreakdown: {
    match: number; quality: number; evidence: number;
    health: number; cost: number; latency: number; risk: number;
  } | null;
}

export const CAPABILITY_EXCLUSION_CODE = [
  "WORKSPACE_SCOPE_VIOLATION",
  "PACK_INCOMPATIBLE",
  "CONTRACT_VERSION_MISMATCH",
  "SCHEMA_MISMATCH",
  "DATA_CLASS_DENIED",
  "TOOL_SCOPE_DENIED",
  "RISK_CEILING_EXCEEDED",
  "BUDGET_EXCEEDED",
  "LIFECYCLE_NOT_SELECTABLE",
  "UNHEALTHY",
  "CIRCUIT_OPEN",
  "QUOTA_EXCEEDED",
  "POLICY_DENIED",
] as const;
export type CapabilityExclusionCode = (typeof CAPABILITY_EXCLUSION_CODE)[number];

export interface CapabilityCandidateSet {
  taskId: string;
  traceId: string;
  capabilityId: string;
  policySnapshotVersion: string;
  candidates: CapabilityCandidate[]; // 必须包含被排除者及其原因
  selected: {
    implementationId: string;
    mode: "top-1" | "top-2-cross-check" | "minimal-dag";
    reason: string;
  } | null;
}
```

---

## 4. ID 与版本规范

### 4.1 capabilityId 命名

```text
<domain>.<noun>.<verb>     全小写，点分三段，语义稳定

合法：trade.quote.generate / trade.inquiry.normalize / trade.compliance.check
非法：QuoteAgent / 报价助手V2 / acme-quote（含实现/租户信息的不是 Contract ID）
```

- `capabilityId` 一经注册**不可改名**；语义变化 = 新 capabilityId。
- 租户私有实现的差异体现在 `implementationId` 与 `PolicyBinding`，不得体现在 `capabilityId` 上。

### 4.2 版本规则

| 变化类型 | contractVersion | implementationVersion |
|---|---|---|
| 修复 bug，IO/语义不变 | 不变 | patch +1 |
| 新增可选输出字段 | minor +1 | minor +1 |
| 输入/输出语义变化、风险上限变化、副作用变化 | **major +1** | 新实现注册 |
| Prompt/模型/阈值调整 | 不变 | patch/minor +1 |

- 兼容性通过 `contractVersionRange`（semver range）声明；Selector 在 N2 只做 range 匹配，不做猜测。
- 契约版本注册进 `schema-registry.ts` 管理体系，与 `contract-versions.ts` 对齐。

---

## 5. 生命周期状态机与转换门禁

```text
                ┌──────────────────────────────────────────┐
                ▼                                          │
 draft ──► shadow ──► canary ──► active ──► deprecated ──► revoked
  │          │         │          │                         ▲
  └──────────┴─────────┴──────────┴──── 任意状态可撤销 ──────┘
```

| 转换 | 硬门禁（全部满足才允许） | 审批 |
|---|---|---|
| `draft → shadow` | IO schema 注册；evaluationProfile 存在；离线评测跑通；权限声明 ⊆ Contract 上限 | Owner 审批 |
| `shadow → canary` | Shadow 样本 ≥ 100 或 ≥ 7 天；schemaPassRate / evidenceCoverage / policyCompliance 达标；无安全事件 | Owner + 治理审批 |
| `canary → active` | Canary 期 policyViolationRate = 0；humanOverrideRate ≤ 阈值；成本/时延在 SLO 内；回滚演练完成 | Owner + 治理审批 |
| `active → deprecated` | 存在替代实现；存量 Case 迁移或冻结计划就绪 | Owner 审批 |
| `任意 → revoked` | 安全/合规/跨租户/伪造回执事故，立即生效，无需前置审批（事后 24h 内补审） | 事后补审 |
| `revoked → draft` | 事故复盘关闭 + 全新 implementationVersion | Owner + 治理审批 |

**熔断联动**：`RuntimeStatus.circuitBreaker.state = open` 或 `availability = quarantined` 时，Selector 必须排除该实现；连续退化自动触发 `active → deprecated` 提案（提案，不自动执行）。

---

## 6. 冲突解决矩阵（Pack 默认实现 vs 租户私有实现）

| 场景 | 模式 | 规则 |
|---|---|---|
| 私有实现完全符合 Contract 且评测达标 | `replace` | 该 Workspace 内私有实现优先；Contract 语义不变 |
| 私有实现提供企业特有事实/SOP | `augment` | Pack 基线先跑，私有实现补充；输出按 schema 合并，冲突字段以权威事实源为准 |
| 高风险/高金额/合规敏感 | `cross-check` | 两实现独立运行，结论不一致即升级审批，禁止投票平均 |
| 私有实现 unhealthy / 版本不兼容 | `fallback` | 自动降级到 Pack 基线；若基线 sideEffect 更保守（如只产 proposal），从保守 |

**铁律**：
- 私有实现可替换实现，**不可替换治理**（Contract 的 riskCeiling / forbiddenDataClasses / approvalRequired 不可被 Binding 放宽）。
- Pack 不得读取租户私有知识库原文；私有实现不得把私有数据写回 Pack 共享域。
- 冲突解析由确定性代码执行，LLM 只能生成解释文本，无裁决权。

---

## 7. 与现有契约的关系映射（升级而非重建）

| 现有文件（`packages/event-contracts/src/`） | 关系 | 动作 |
|---|---|---|
| `capability-registration.ts` | 本契约的前身 | **不修改**；标记 `@deprecated`；提供 `toCapabilityContractV1()` 适配函数；N0 任务 1 必须产出字段级 diff 报告 |
| `task-envelope.ts` | 上游输入 | 扩展可选字段 `capabilityHints?: string[]`（仅提示，不构成路由指令） |
| `harness-proposal.ts` / `harness-bundle.ts` | 下游消费 | N3 升级为携带 `implementationId + implementationVersion` 的冻结 DAG；v1 仅预留字段 |
| `execution-proposal.ts` | 执行提案 | 不变；Capability 产出 `proposal` 时必须走此契约 |
| `action-receipt.ts` | 执行回执 | 不变；`capabilityId` 字段用于贡献归因 |
| `evaluation-report.ts` | 评测输出 | N5 扩展为 Scorecard 载体；v1 复用其 reportId 作为晋升证据引用 |
| `human-approval-checkpoint.ts` | 审批 | 复用；生命周期转换审批复用同一审批基础设施 |
| `context-security.ts` | 数据分级 | **唯一权威来源**；本契约的 DataClass 直接引用，禁止重定义 |
| `contract-versions.ts` | 版本治理 | 注册 `capability-contract@1` 为新契约族 |
| `domain-boundary.ts` | 三域边界 | 新增边界断言：Capability 注册/选择属 Core；执行属 Edge；差异声明属 Pack |
| `evolution-proposal.ts` | 演进提案 | Capability Gap 与晋升提案复用此通道 |
| `runtime-pool.ts` | 进程池 | 无语义交叉；文档互链防止命名混淆 |

---

## 8. 数据层草案（Prisma，仅新增表）

> 原则：**只新增，不改旧表**；全部带 `workspaceId`（模板级记录用 `workspaceId = null` + `scope = "template"`，绑定实例化时落具体 Workspace）；版本表 append-only。

```prisma
model OrrixCapabilityContract {
  id               String   @id @default(cuid())
  workspaceId      String?  // null = platform/pack 模板
  capabilityId     String
  contractVersion  String
  payload          Json     // CapabilityContractV1 全量
  lifecycle        String
  createdBy        String
  createdAt        DateTime @default(now())
  @@unique([workspaceId, capabilityId, contractVersion])
  @@map("orrix_capability_contracts")
}

model OrrixCapabilityImplementation {
  id                   String   @id @default(cuid())
  workspaceId          String?
  implementationId     String
  capabilityId         String
  contractVersionRange String
  implementationVersion String
  ownerType            String   // platform | orrix-pack | tenant-private
  ownerId              String
  payload              Json     // CapabilityImplementationV1 全量
  lifecycle            String
  createdBy            String
  createdAt            DateTime @default(now())
  @@unique([workspaceId, implementationId, implementationVersion])
  @@map("orrix_capability_implementations")
}

model OrrixCapabilityPolicyBinding {
  id                   String   @id @default(cuid())
  workspaceId          String
  implementationId     String
  enabled              Boolean  @default(false)
  priority             Int      @default(0)
  payload              Json     // CapabilityPolicyBindingV1 全量
  policySnapshotVersion String
  createdBy            String
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt
  @@unique([workspaceId, implementationId, policySnapshotVersion])
  @@map("orrix_capability_policy_bindings")
}

model OrrixCapabilityRuntimeStatus {
  id               String   @id @default(cuid())
  workspaceId      String?
  implementationId String
  availability     String
  payload          Json     // CapabilityRuntimeStatusV1 全量（滚动窗口）
  observedAt       DateTime
  @@index([workspaceId, implementationId, observedAt])
  @@map("orrix_capability_runtime_status")
}

model OrrixCapabilityAuditEvent {
  id          String   @id @default(cuid())
  workspaceId String?
  eventType   String   // 见 §10
  capabilityId String?
  implementationId String?
  actorId     String
  payloadHash String   // 审计存哈希与引用，不存敏感原文
  payload     Json
  createdAt   DateTime @default(now())
  @@index([workspaceId, eventType, createdAt])
  @@map("orrix_capability_audit_events")
}
```

---

## 9. API 面草案

> 遵循 `apps/web/src/app/api/ROUTE_CONVENTION.md`；鉴于 `v1/` 与无版本路由并存的现状，**本契约族一律走 `/api/v2/`**，不新增无版本路由。

| 路由 | 方法 | 域 | 说明 |
|---|---|---|---|
| `/api/v2/capabilities` | GET | Core | 发现查询（tag/domain/caseType/lifecycle 过滤），Workspace 隔离 |
| `/api/v2/capabilities` | POST | Governance | 注册 Contract/Implementation（写 AuditLog） |
| `/api/v2/capabilities/[id]` | GET | Core | 详情 + 当前 RuntimeStatus 摘要 |
| `/api/v2/capabilities/[id]/lifecycle` | POST | Governance | 生命周期转换请求；返回审批单或转换回执 |
| `/api/v2/capabilities/[id]/bindings` | GET/POST | Governance | PolicyBinding 管理 |
| `/api/v2/capabilities/resolve` | POST | Core | **只读预览**：返回 `CapabilityCandidateSet`（含排除原因），不产生任何执行 |
| `/api/v2/capabilities/[id]/scorecard` | GET | Core | N5 填充；v1 返回评测引用与当前滚动指标 |

**禁止**：前端直接写 Registry；Pack 直接写 Registry；任何 API 返回 `secretRef` 指向的明文。

---

## 10. 审计事件清单

```text
capability.contract.registered
capability.implementation.registered
capability.lifecycle.transition_requested
capability.lifecycle.transition_approved
capability.lifecycle.transition_rejected
capability.lifecycle.transition_completed
capability.policy_binding.created
capability.policy_binding.updated
capability.revoked
capability.scorecard.updated
capability.route.candidate_excluded   // N2 起，含 exclusionReasons
capability.route.selected             // N2 起，含 scoreBreakdown
```

审计载荷规则：存 `payloadHash + 引用 + 结构化元数据`；不存 Prompt 原文、知识库原文、客户数据原文。

---

## 11. Legacy Alias 与迁移策略

| 旧资产 | 新资产 | 策略 |
|---|---|---|
| `capability-registration.ts` 导出的类型 | `capability-contract.ts` | 旧文件加 `@deprecated` 头注释；新增 `toCapabilityContractV1()` 适配器；双读期至 R 线 Alias 移除窗口 |
| 类型/字段中的 `hermes*` 前缀 | `orrix*` | 跟随 R2 包改名一并处理；本契约文件直接使用 Canonical Name |
| 现有 `/api/capabilities/*` | `/api/v2/capabilities/*` | 旧路由保留只读代理 90 天，响应头加 `Deprecation`；之后下线 |
| 现有 skills/skill-drafts | Capability Implementation | N1 提供一次性迁移脚本，将 foreign-trade Pack 的 skills/workflows 注册为首批 Implementation（默认 `draft`，走正常晋升） |

---

## 12. 验收标准（N0 出口条件）

1. `capability-contract.ts` 通过 schema 校验单测：合法/非法样本各 ≥ 20 例。
2. 版本兼容单测：`contractVersionRange` 匹配/不匹配/边界各 ≥ 5 例。
3. 生命周期状态机单测：全部合法转换 + 全部非法转换拒绝。
4. Workspace 隔离测试：Workspace A 不可读/不可引用 Workspace B 的任何 Registry 记录；拒绝响应不泄露存在性。
5. 权限子集校验单测：Implementation.permissions ⊄ Contract.governance 时注册拒绝。
6. `toCapabilityContractV1()` 适配器对现有 `capability-registration.ts` 样本的字段级 diff 报告（**该报告是 N0 任务 1 的强制产出**）。
7. `domain-boundary.ts` 新增断言通过：Registry 写路径仅经 Governance API；Selector 不触发任何 Edge 调用。
8. 全部新表 migration 在 staging 执行 + 回滚演练通过。

## 13. 明确非目标（v1 不做）

- ❌ Sparse Selector 的实现（N2，本文档仅冻结其 IO 形状）
- ❌ Harness DAG 编译器（N3）
- ❌ Case / Epoch / Checkpoint 长周期运行时（N4）
- ❌ Capability 市场 / 大屏 / 任何新 UI 页面
- ❌ 自动晋升（所有晋升必须经审批，系统只能生成提案）
- ❌ 修改 `capability-registration.ts`、`schema.prisma` 任何现有表
