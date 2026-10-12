# ADR-038：知识库 ACL 与租户隔离（五点一致强制执行）

- **状态**：Accepted
- **日期**：2026-08-14
- **决策人**：@fenychin（release owner）
- **关联契约**：`packages/event-contracts/src/knowledge.ts`（KB-0）

## 背景

知识库的 ACL 不能作为「单项功能」在应用侧事后补过滤。若 ACL 只在检索后过滤，已经发生跨租户向量召回与嵌入泄露；若只在展示时过滤，引用摘要仍可能泄露敏感信息。ORRIX 要求 ACL 在知识生命周期的每个阶段**一致强制执行**。

## 决策

### 1. ACL 核心字段

每个知识资产与每个分块（chunk）必须绑定：

- `tenantId` — 租户 / 工作区边界（RBAC 与租户隔离的最小不可绕过单位）
- `aclVersion` — ACL 版本（权限收紧后据此触发派生物隔离/删除）
- `principals` — 被授权主体列表（用户/角色/组）
- `sensitivity` — 敏感级（public / internal / confidential / restricted）
- `retentionPolicyId` — 保留策略（决定派生物与索引快照的生命周期）

### 2. 五点一致强制

ACL 必须在以下五个点一致执行，任一缺失即视为治理违规：

| # | 强制点 | 规则 |
|---|---|---|
| 1 | **索引（index）** | 每个向量命名空间/关键词分片绑定 `tenantId`；每个 chunk 绑定 `assetVersionId` + `aclVersion` + `sensitivity`。跨租户向量不得进入同一命名空间。 |
| 2 | **检索（retrieve）** | 查询时**先 ACL 过滤，再向量/关键词检索**，禁止先召回后补过滤。 |
| 3 | **生成（generate）** | Hermes 采纳证据前再次校验 ACL 决策（`aclDecisionId`），无授权证据不得进入生成上下文。 |
| 4 | **引用展示（display）** | 引用/摘要在展示给用户前再次校验 ACL，防止通过引用摘要泄露。 |
| 5 | **下游行动（downstream action）** | 任何把知识证据转化为外部写动作的路径，必须先经 Hermes 授权与 OpenClaw 回执，ACL 决策随提案流转。 |

### 3. 权限收紧后的隔离与删除

当 `aclVersion` 变更（收紧权限）时：

- 立即阻止新查询命中受影响内容（fail-closed，先阻断后清理）。
- 后台高优先级任务隔离或删除受影响内容的向量/关键词/图谱派生物。
- 隔离/删除任务本身必须产生 `ExecutionEvent` 与审计记录，绑定新的 `aclVersion`。
- 已被撤销资产的旧证据不得出现在任何新查询结果中（KB-1 负向测试门禁）。

### 4. 查询时 ACL 判定留痕

每次查询的 ACL 判定结果必须作为 `KnowledgeAclDecision` 记录，且每条证据携带 `aclDecisionId`，使证据可回溯到「谁在哪个 ACL 版本下、基于什么主体被授权访问」。

## 后果

- 契约 `KnowledgeAssetIngestRequest.accessPolicy` 强制 `aclVersion` + `principals`（至少一个主体）。
- 查询对象 `KnowledgeQueryEnvelope` 强制 `tenantId` + `policySnapshotId`。
- 向量索引仅允许按 `tenantId` 分区；跨租户检索视为 P0 安全事件。
- 权限收紧路径必须可回滚：删除任务失败时保留隔离态，不允许 fail-open 回到旧 ACL。
