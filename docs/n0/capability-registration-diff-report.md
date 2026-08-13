# N0 字段级 Diff 报告：capability-registration → Capability Contract v1

- **Story**：ORX-N0
- **任务**：Task 1（字段级 Diff 报告，强制前置，阻塞性）
- **审查对象**：`packages/event-contracts/src/capability-registration.ts`（旧契约）→ `capability-contract.ts`（新契约，§3 类型）
- **结论**：**COMPATIBLE_WITH_ADAPTER**（升级关系，需 `toCapabilityContractV1()` 适配器；无 CONFLICT）
- **审查时间**：2026-08-13

---

## 0. 审查范围与方法

1. 通读 `capability-registration.ts`，提取全部导出：类型名、字段名、字段类型、枚举值、注释语义。
2. 通读 `/api/capabilities` 系列路由（`route.ts` / `[id]/route.ts` / `binding-status/route.ts`），记录实际消费字段。
3. 全仓 grep `capability-registration` 与旧类型符号的 import 点。
4. 产出表 A / B / C + import 清单 + 明确结论。

---

## 1. 旧契约导出清单（capability-registration.ts）

**导出符号（9 个）**：

| 符号 | 类型 | 说明 |
|---|---|---|
| `CAPABILITY_REGISTRATION_VERSION` | `"1.0.0"` | 版本常量 |
| `CapabilityTypeSchema` / `CapabilityType` | enum | `skill` `connector` `workflow` `tool` `channel` `device` |
| `CapabilityStatusSchema` / `CapabilityStatus` | enum | `draft` `active` `deprecated` `yanked` `available` `degraded` `unavailable` `unregistered` |
| `HealthStatusSchema` / `HealthStatus` | enum | `healthy` `degraded` `unhealthy` `unknown` |
| `CapabilityRegistrationSchema` / `CapabilityRegistration` | object | 主注册对象（24 字段） |
| `CapabilityDescriptorSchema` / `CapabilityDescriptor` | object | `capabilityId` + `capabilityType` + `version` + `workspaceId` |
| `ResolvedCapabilitySchema` / `ResolvedCapability` | object | `registration` + `endpoint?` + `skillHandler?` |

**`CapabilityRegistration` 字段（24 个）**：`capabilityId`（必填）、`runtimeId?`、`type?`、`capabilityType?`、`version`（必填）、`workspaceId`（必填）、`name?`、`supportedActionTypes?`、`automationLevelCeiling?`、`riskLevelCeiling?`、`registeredAt?`、`lastHeartbeatAt?`、`displayName?`、`description?`、`inputSchema?`、`outputSchema?`、`tags?`、`status?`、`healthStatus?`、`successCount?`、`failureCount?`、`avgLatencyMs?`、`lastHealthCheckAt?`、`changelog?`、`publishedAt?`、`publishedBy?`、`deprecatedAt?`、`deprecatedBy?`、`deprecationReason?`。

> 注：`automationLevelCeiling` / `riskLevelCeiling` 为 `z.unknown()` 占位，未强类型化；`inputSchema` / `outputSchema` 为内联 `Record<string, unknown>`。

---

## 2. 现有 API 实际消费字段

| 路由 | 消费来源 | 消费字段 |
|---|---|---|
| `POST /api/capabilities` | Prisma `CapabilityVersion` 表（经 `registerCapability`） | `capabilityId` `capabilityType` `version` `workspaceId` `displayName` `description` `inputSchema` `outputSchema` `tags` `changelog` `publishedBy` `publishedAt` |
| `GET /api/capabilities` | `CapabilityVersion` 表（经 `listCapabilities`） | `capabilityType` `status` `healthStatus` `tags` 过滤 + 分页 |
| `GET /api/capabilities/[id]` | `CapabilityVersion` 表（经 `resolveCapability`） | `capabilityId` `capabilityType` `workspaceId`（并 import `CapabilityType` 类型） |
| `GET /api/capabilities/binding-status` | `CapabilityVersion` + `RuntimeBinding` 表 | `capabilityId` `capabilityType` `version` `runtimeId` `healthStatus` `lastHeartbeatAt` `activeLeaseCount` |

> **关键事实**：现有 `/api/capabilities/*` 读写的实体是 Prisma `CapabilityVersion`（运行时版本表，含 `successCount`/`avgLatencyMs`/`changelog`/`publishedAt` 等运行时字段），**不是** `capability-registration.ts` 这个契约类型。旧契约类型仅作为「能力注册语义」的共享定义存在，真正的数据模型在 `CapabilityVersion` 表（本 N0 不触碰该表）。

---

## 3. 表 A：旧字段 → 新契约映射

| 旧字段 | 新字段 | 动作 | 语义差异说明 |
|---|---|---|---|
| `capabilityId` | `CapabilityContractV1.capabilityId` | keep | 语义一致；新契约强制三段点分命名（§4.1） |
| `version` | `CapabilityContractV1.contractVersion` + `CapabilityImplementationV1.implementationVersion` | split | 旧单版本同时承载语义/实现；新契约分离语义版本与实现版本（§4.2） |
| `workspaceId` | `CapabilityImplementationV1.scope.workspaceId` + `CapabilityPolicyBindingV1.workspaceId` | relocate | 旧版挂在注册对象；新契约模板级 `null`，绑定实例化时落具体 Workspace |
| `type` / `capabilityType` | `CapabilityImplementationV1.runtime.kind` | rename + extend | 旧 6 值（skill/connector/workflow/tool/channel/device）→ 新 4 值（orrix-core-skill/orrix-core-workflow/model-prompt/edge-adapter-ref） |
| `displayName` | `CapabilityContractV1.displayName` | keep | 一致 |
| `description` | `CapabilityContractV1.description` | keep | 一致 |
| `inputSchema` / `outputSchema` | `CapabilityContractV1.io.inputSchemaRef` / `outputSchemaRef` | rename | 旧内联 schema record → 新引用 schema-registry 的 `schema://` ref（禁止内联，§3.2 io） |
| `tags` | `CapabilityContractV1.discovery.domain` / `intentTags` / `caseTypes` | split + extend | 旧自由 tags → 新结构化发现元数据 |
| `status` | `CapabilityContractV1.lifecycle` + `CapabilityImplementationV1.lifecycle` | rename | 旧 8 值 → 新 6 值 lifecycle（draft/shadow/canary/active/deprecated/revoked） |
| `healthStatus` | `CapabilityRuntimeStatusV1.availability` | relocate | 从版本表剥离到观测表（§1.3 声明/观测分离） |
| `successCount` / `failureCount` / `avgLatencyMs` / `lastHealthCheckAt` | `CapabilityRuntimeStatusV1.rollingWindow.*` | relocate | 高频观测从版本表剥离到滚动窗口 |
| `automationLevelCeiling` | `CapabilityContractV1.governance.riskCeiling`（`RiskLevel`=L1–L4） | rename + 强类型 | 旧 `unknown` 占位 → 新强类型授权等级 |
| `riskLevelCeiling` | `CapabilityContractV1.governance.riskCeiling` | merge | 与 automationLevelCeiling 合并为单一 riskCeiling |
| `runtimeId` | `CapabilityImplementationV1.runtime.entryRef` | rename | 旧 runtimeId → 新执行引用 entryRef |
| `supportedActionTypes` | `CapabilityImplementationV1.permissions.toolScopes` | rename | 旧 actionTypes → 新 toolScopes（如 catalog.read） |
| `lastHeartbeatAt` | `CapabilityRuntimeStatusV1.observedAt` | relocate | 心跳时间 → 观测时间戳 |
| `registeredAt` | （Prisma `createdAt`） | drop→数据层 | 时间戳下沉由 Prisma `@default(now())` 管理 |
| `name` | （无） | drop | 与 `displayName` 冗余，废弃 |

## 4. 表 B：旧契约有、新契约没有的字段

| 字段 | 消费方 | 处置 |
|---|---|---|
| `name` | 无（仅 schema 定义） | 废弃（`displayName` 替代） |
| `type` | 无（与 `capabilityType` 冗余） | 废弃（`capabilityType`→`runtime.kind`） |
| `supportedActionTypes` | 无 | 迁入 `permissions.toolScopes` |
| `changelog` | `capability-registry.ts`（写 `CapabilityVersion.changelog`） | **保留在旧契约**（旧表 `CapabilityVersion` 不变，N0 不迁移） |
| `publishedAt` / `publishedBy` | `capability-registry.ts` | **保留在旧契约**（旧表不变） |
| `deprecatedAt` / `deprecatedBy` / `deprecationReason` | `capability-registry.ts` | **保留在旧契约**（旧表不变；新契约治理痕迹由 `CapabilityAuditEvent` 承载） |
| `endpoint` / `skillHandler`（`ResolvedCapability`） | `capability-registry.ts` `resolveCapability` | **保留在旧契约**（运行时解析结果，非契约语义） |
| `registeredAt` | — | 下沉 Prisma `createdAt` |
| `lastHeartbeatAt` | `binding-status` 路由 | 迁入 `CapabilityRuntimeStatusV1.observedAt` |

## 5. 表 C：新契约要求、旧契约缺失的能力

| 新字段 | 默认值/回填策略 | 对现有数据的影响 |
|---|---|---|
| `io.maxInputBytes` / `maxOutputBytes` | N1 迁移脚本回填（如 1MB 上限） | 新增必填，迁移时回填 |
| `evidence.{required, requiredEvidenceTypes, minCoverage}` | 回填 `required=false` / `[]` / `0` | 新增 |
| `governance.forbiddenDataClasses` | 回填 `[CONFIDENTIAL, RESTRICTED]` | 新增 |
| `governance.approvalRequired` | 回填 `false`（或按旧 `automationLevelCeiling` 推导） | 新增 |
| `ImplementationV1.owner.*` / `scope.*` / `runtime.*` / `modelProfile` / `quality.*` / `fallback.*` | N1 迁移时构造 | 全新 |
| `PolicyBindingV1`（全量） | N1 新建 | 全新表 |
| `RuntimeStatusV1.circuitBreaker` | 全新 | 新增 |
| `contractVersionRange`（semver range） | 全新 | 新增 |
| `CapabilityCandidateSet` / `CapabilityExclusionCode`（13 码） | N2 实现，N0 仅冻结形状 | 无运行时影响 |

---

## 6. Import 点清单（capability-registration / 旧类型符号）

**生产 import（直接消费契约符号）**：

| 位置 | 消费方式 |
|---|---|
| `packages/event-contracts/src/index.ts:80-97` | re-export 9 个符号（唯一生产 import 源） |
| `apps/web/src/app/api/capabilities/[id]/route.ts:4` | `import type { CapabilityType } from "@hermesclaw/event-contracts"` |

**测试 import**：

| 位置 | 消费方式 |
|---|---|
| `packages/event-contracts/src/__tests__/capability-registration.test.ts` | `import { CapabilityRegistrationSchema, type CapabilityRegistration, ... }` |

**注释/文档引用（非代码依赖）**：`shared.ts`（API 兼容范围注释）、`execution-proposal.ts`（`ProposalCapabilityType`）、`domain-boundary.ts`（DOMAIN_OWNERSHIP）、`runtime-pool.ts`、`answer-composition.ts`、`task-envelope.ts`、`connector-lease.ts`、`industry-pack-manifest.ts`（`PackCapabilityType`）、`index.test.ts` / `version-compatibility.test.ts`（契约清单枚举名）。

---

## 7. 结论

**COMPATIBLE_WITH_ADAPTER**

**判定依据**：

1. 新契约是旧契约的**收敛升级**（契约文档 §1.6 自述），绝大多数旧字段映射到新契约字段（表 A 的 keep/split/rename/relocate），无字段被静默丢弃（表 B 逐字段给出处置）。
2. 旧 `CapabilityType`（6 值）→ 新 `runtime.kind`（4 值）、旧 `status`（8 值）→ 新 `lifecycle`（6 值）为**非 1:1 语义重映射**，需 `toCapabilityContractV1()` 适配器承载无法直接映射的旧值（进 `unmappedFields`），故为「with adapter」而非纯 COMPATIBLE。
3. 旧表 `CapabilityVersion`（`changelog`/`publishedAt`/`deprecatedAt` 等）**保留在旧契约**，N0 不迁移、不改旧表（§8「只新增，不改旧表」）。这些字段进入表 B「保留在旧契约」处置。
4. 唯一语义冲突点（`DataClass` 含 SECRET、`RiskLevel` L0–L3）已由 Owner 在 N0 落地前裁定：`DataClass` 复用 `DataClassification`（四值）、`RiskLevel` 复用 `AutomationLevel`（L1–L4），并已回填修订契约文档 §3.1（见 `orrix-capability-contract-v1.md` 头部「N0 落地修订」）。

**无 CONFLICT，可进入 Task 2。**

---

## 8. UIRR 决策表（AGENTS.md §12.7 强制）

| 层级 | 候选方案 | 验证结果 | 否决/采用理由 |
|---|---|---|---|
| L1 Industry Pack 扩展 | manifest / workflow template | ❌ | N0 为契约层冻结，无行业包行为可改写 |
| L2 Harness 治理对象 | workflow / skill / policy | ❌ | N0 不改运行时治理对象 |
| L3 OpenClaw 上游 | CLI / HTTP / WS / MCP | ❌ | 本任务为内部契约层，非上游能力接入 |
| L4 Hermes Agent 上游 | skill / session / memory | ❌ | 同上 |
| L5 既有 adapter | `context-security.ts` `DataClassification` / `shared.ts` `AutomationLevel` | ✅ | **复用权威源**，禁止本地重定义 |
| L6 自研实现 | `capability-contract.ts` 新契约类型 | ✅ | 契约冻结为 N0 明确交付物，非上游能力可替代 |

**UIRR 结论**：🆕 新增 `capability-contract.ts`（原因：N0 里程碑的契约冻结交付物，由 `orrix-capability-contract-v1.md` 钦定；`DataClass`/`RiskLevel` 复用 L5 既有权威源，不造第二权威源）。

---

## 9. 旧表 Reconciliation 分析（CapabilityVersion / CapabilityUsageLog）

> 复审 G2 要求：确认旧能力表是否事实上的旧 Registry，并给出 N1 废弃/别名/并存建议。

### 9.1 结论：CapabilityVersion 是事实上的旧 Registry

`CapabilityVersion`（prisma/schema.prisma）是现有 `/api/capabilities/*` 路由实际读写的数据表，同时承载三类字段：

- **语义/实现字段**：`capabilityId` / `capabilityType` / `version` / `displayName` / `description` / `inputSchema` / `outputSchema` / `tags`
- **运行时观测字段**：`successCount` / `failureCount` / `avgLatencyMs` / `lastHealthCheckAt` / `healthStatus`
- **治理痕迹字段**：`changelog` / `publishedAt` / `publishedBy` / `deprecatedAt` / `deprecatedBy` / `deprecationReason`

它把「声明（版本定义）」与「观测（健康度）」混在单表，正是新契约 §1.3「声明与观测分离」要修正的对象。因此 **`CapabilityVersion` 是事实上的旧 Registry，不是旁支**。

### 9.2 字段归属映射（旧表 → 新表）

| 旧字段（CapabilityVersion） | 新表归属 | 说明 |
|---|---|---|
| capabilityId / capabilityType / displayName / description / inputSchema / outputSchema / tags | `OrrixCapabilityContract`（语义）+ `OrrixCapabilityImplementation`（实现） | 单 `version` 拆分为 `contractVersion` + `implementationVersion` |
| successCount / failureCount / avgLatencyMs / lastHealthCheckAt / healthStatus | `OrrixCapabilityRuntimeStatus`（观测表） | 高频观测从版本表剥离 |
| changelog / publishedAt / publishedBy / deprecatedAt / deprecatedBy / deprecationReason | 旧表暂留 + `OrrixCapabilityAuditEvent` | 治理痕迹迁入审计事件 |

### 9.3 CapabilityUsageLog 角色

`CapabilityUsageLog` 是逐次调用明细（capabilityId / version / status / latencyMs / errorCode / calledAt），与新 `OrrixCapabilityRuntimeStatus.rollingWindow` 是「明细 vs 滚动聚合」**互补关系，非冲突**。N1 可保留 `CapabilityUsageLog` 作为明细源，由 RuntimeStatus 做滚动聚合投影。

### 9.4 N1 废弃 / 别名 / 并存建议

1. **并存（不删旧表）**：N0 已确认只新增不改旧表；N1 提供一次性迁移脚本，把 foreign-trade Pack 的 skills/workflows 注册为首批 `OrrixCapabilityImplementation`（默认 `draft`，走正常晋升），旧表数据经 `toCapabilityContractV1()` 迁移。
2. **别名（双读期）**：旧 `/api/capabilities/*` 保留只读代理 ≥ 90 天，响应头加 `Deprecation`（契约 §11）；新写路径走 `/api/v2/capabilities/*`。
3. **废弃（下线）**：双读期后，旧表 `CapabilityVersion` / `CapabilityUsageLog` 与新路由一并下线；在此之前不改旧表结构。
4. **铁律**：N1 写路径必须经新 `OrrixCapability*` 表 + `OrrixCapabilityAuditEvent` 审计，禁止继续直写 `CapabilityVersion`。

---

## 9.5 Owner 裁决（2026-08-13，G2 门禁关闭）

> N1-0 门禁复审发现 §9.4 仅给出建议、未落盘三选一裁决，特此由 Owner 裁定并关闭 G2。

**裁决**：`COEXIST_READONLY`

### 精确写边界（N1 全程遵守，违反即 STOP）

| 对象 | 边界 | 允许动作 |
|---|---|---|
| 旧表 `CapabilityVersion` | **只读** | 仅 `SELECT`；禁止任何 create/update/delete/upsert |
| 旧表 `CapabilityUsageLog` | **只读** | 仅 `SELECT`；保留为明细源，与 `OrrixCapabilityRuntimeStatus.rollingWindow` 互补 |
| 旧契约 `capability-registration.ts` | **只读** | 已标 `@deprecated`；`toCapabilityContractV1()` 仅用于只读分析/展示 |
| 旧路由 `/api/capabilities/*` | **只读代理** | 仅追加 `Deprecation` + `Link` 响应头，禁止改业务逻辑 |
| 新写路径 | **仅新表** | 只写 `OrrixCapabilityContract` / `Implementation` / `PolicyBinding` / `RuntimeStatus` / `AuditEvent` 5 表 |
| 旧表数据迁移 | **禁止** | 不做 ETL / 批量回填 / `toCapabilityContractV1()` 批量迁移；N1-4 只注册新表，旧表数据不动 |

### 复审期限

- **COEXIST_READONLY 状态复审**：**90 天**（对齐契约 §11「旧路由保留只读代理 90 天」），且不晚于 **N2（Selector 评分）出口**。
- 复审时评估是否进入 `DEPRECATE_ALIAS`（双读期结束，旧表/旧路由下线）。
- 复审触发前，任何对旧表的写操作仍视为治理违规。
