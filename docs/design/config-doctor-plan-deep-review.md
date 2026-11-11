# 深度审查报告：对话内「配置医生 Config Doctor」执行方案

> **审查对象**：《执行方案：对话内「配置医生 Config Doctor」— 诊断 + 受控修复 + BUG 自动回流意见反馈》（V1 提案稿）
> **审查日期**：2026-11-11
> **审查方法**：3 路并行代码探索（聊天链路 / 治理设施 / 反馈告警）+ 4 处关键事实源码逐行核实
> **审查性质**：设计评审（Design Review），非实现评审。本文所有对缺陷的判定均附 `文件:行` 证据，无证据的推断已在正文标注。
> **状态**：**不建议按 V1 开工**。需按本文 §7 修订后再进入实现。

---

## 0. 审查摘要（TL;DR）

| 维度 | 评分 | 判断 |
|---|---|---|
| 方向正确性 | 8/10 | 命中真实痛点：故障静默导致用户无法自救、底座缺陷无沉淀 |
| 治理严密性 | 4/10 | 审批可自签、AI 自动审批边界靠默认值、作用域无硬约束 |
| 可实现性 | 5/10 | 单事务包裹网络 IO、回滚安全网无数据载体、工具触发路径被 preflight 切断 |
| 价值密度 | 4/10 | 80% 复杂度投在「修复」，而 80% 的痛苦来自「故障不可见」 |
| 契约与合规 | 7/10 | UIRR / §10 / §12 引用准确，但 AGENTS.md 改动流程、§12.2.3 第三套实现风险未处理 |

**一句话结论**：骨架可用、复用面选得准（这是方案的显著优点），但存在 **7 个 P0 阻断缺陷**与 **1 个结构性排序错误**。按现状开工，最可能的结果是：PR-1 上线后工具在真实故障场景不被调用、PR-2 修复事务在行业包场景必然超时、回滚时发现没有可回滚的数据、审批形同确认弹窗。

**核心建议**：将「故障可见化」提为 PR-0，把「修复」推后到 PR-3 并缩减为 3–4 个语义无歧义的 op，并设置止损点（若诊断→人工自修成功率 >70%，修复可整体取消）。

---

## 1. 审查方法与证据基础

### 1.1 三路探索覆盖范围

| 探索方向 | 覆盖内容 |
|---|---|
| 聊天链路与六域配置面 | `api/chat/route.ts` → `chat-route-service.ts` → 内核 `chat-handler.ts` 工具循环；记忆/知识/技能/插件/连接器/行业包的 Prisma 模型、服务层、API 路由、健康检查设施 |
| 治理设施 | `ApprovalCheckpoint` 契约与 16 个 `ApprovalTriggerReason`、`approval.ts` 钩子链、`acp-` 租约物理回校验、二阶段审计、Harness 提案/快照/灰度/回滚、Runtime Pool 隔离能力、§6.7 输出过滤、RBAC 守卫 |
| 反馈与告警 | `FeedbackRecord` 模型与 `/admin/feedback`、`webhook-alarm-dispatcher` 多通道、`mail-service`、SSE 事件流、错误采集现状、23 个 cron 路由与鉴权模式、Prisma 模型全景 |

### 1.2 四处关键事实的源码核实（决定方案可行性）

| # | 核实项 | 证据位置 | 核实结论 |
|---|---|---|---|
| E-1 | 简单问答禁用全部工具 | `apps/web/src/lib/server/chat/chat-route-service.ts:1004` `disableTools: preflight.simple`（注释见 `:1002-1003`） | 方案把触发托付给 LLM 自主判断，恰好落在该路径盲区 |
| E-2 | `refreshCapabilityHealth` 是写操作 | `apps/web/src/lib/server/capability-registry.ts:338`（签名）、`:392` `activePrisma.capabilityVersion.update(...)`、`:404-408` 计数、并写 `capability.health.degraded` 审计 | 方案「只读诊断」前提不成立 |
| E-3 | 自审隔离仅覆盖发布审核 | `apps/web/src/app/api/approvals/[id]/decide/route.ts:84-90` 仅判断 `ApprovalTriggerReason.PUBLISH_REVIEW` | 修复审批可「自提自批」，治理叙事失效 |
| E-4 | AI 自动审批是白名单制 | `apps/web/src/lib/server/ai-safety/auto-approve-policy.ts` `AI_AUTO_APPROVABLE_REASONS`（5 项）、`AI_NEVER_APPROVABLE_REASONS`（3 项）、默认拒绝；`approval.ts:69-96` 默认 deps 已挂载、`:273-283` 自动批准直写 `auto-approved` | 「永不自动执行」目前靠**默认值**而非**设计**，一次白名单追加即可击穿 |

> E-4 的补充说明：`auto-approve-policy.ts` 的注释明确写着「纯配置变更，可 AI 评估后回滚」，且 `MEMORY_POLICY_CHANGE` 已在白名单内。这意味着后续开发者**很有动机**把 `config.doctor.repair` 也加进白名单（它被描述成"纯配置变更"）。因此该条必须升级为结构性禁令，而非依赖默认值。

---

## 2. 总体结论与评分依据

### 2.1 方案的三个真实优点（应保留）

1. **复用面选择精准**：`probeSandboxConnectivity`、`normalizeConnectorHealth`、`isProviderAvailable`、`IndustryPackInstallation.errorMessage`、`webhook-alarm-dispatcher` 都是既有设施，避免了重复造轮子。
2. **对话内工具的模板选对了**：`handleDevMarketplaceTool`（`chat-route-service.ts:114`）已是「RBAC 门禁 + 两阶段确认 + 二阶段审计 + `triggeredBy:"ai_agent"` + 永不抛错返回 JSON」的成熟范式，照抄风险最低。
3. **UIRR 决策表与 §12.4 自研豁免论证站得住**：第 1–5 层确实无一命中「对本项目配置对象的诊断修复循环」，自研豁免条件成立。

### 2.2 方案不成立的四条主因

| 主因 | 对应缺陷 |
|---|---|
| 安全门禁是「声明式」而非「结构性」 | P0-1、P0-6、P0-7 |
| 把「读」和「写」混为一谈 | P0-3（诊断写库）、P0-2（事务写 IO） |
| 关键路径未做端到端可行性验证 | P0-4（工具不被调用）、P0-5（无数据可回滚） |
| 投入产出倒置 | §6 结构性问题 |

---

## 3. P0 阻断性缺陷（7 条，必须全部修复才可开工）

### P0-1 审批自签闭环，整套治理叙事失效

**问题**
对话中发起修复的人通常就是 ADMIN——因为诊断求助往往由最关心系统健康的人提出。现有 decide 路由的角色逻辑是：

- `:52-54` 租户隔离（`workspaceId` 不符 → 404）✅
- `:56-58` `proposalId` 存在时要求 ADMIN/OWNER ✅
- `:76-80` **MEMBER** 只能批准自己发起的工单
- `:84-90` **自审隔离仅对 `PUBLISH_REVIEW` 生效**

即：ADMIN/OWNER 既不受「只能批自己」限制，也不受自审隔离限制。方案中 `CONFIG_DOCTOR_REPAIR` 未进入自审隔离判断 → **同一 ADMIN 让 LLM 提案、再自己点通过**，审批退化为确认弹窗。AGENTS.md §6.5「跨人审批防线」被实质性绕过。

**后果**
治理层无法向企业客户主张「修复动作经过独立审批」。一旦出现误修复事故，审计链显示「请求人与批准人同一人」，责任判定与合规举证均失败。

**修复建议**
1. 在 `decide/route.ts` 将自审隔离从 `=== PUBLISH_REVIEW` 扩展为集合判断 `SELF_APPROVAL_BLOCKED_REASONS.has(record.triggerReason)`，首期成员：`PUBLISH_REVIEW`、`CONFIG_DOCTOR_REPAIR`。
2. 该隔离对 ADMIN/OWNER **一律适用**，不设角色豁免。
3. 若企业只有一个 ADMIN（见 §8 开放问题 2），改用「单人 ADMIN + 强制二次确认 + 24h 冷却 + 事后审计强提示」的降级档，且必须在 AGENTS.md 中显式登记为治理强度降级项，不得默认启用。

**验收红线**
- 测试：ADMIN 自己发起、自己审批 → 403 且不产生副作用。
- 测试：`SELF_APPROVAL_BLOCKED_REASONS` 包含 `CONFIG_DOCTOR_REPAIR`（防回归删除）。

---

### P0-2 单事务包裹网络 IO，实现阶段必然崩

**问题**
方案原文：「审批后单事务逐 op 应用（幂等键）」。但首批 op 的实际执行体是：

| op | 实际执行体 | IO 性质 |
|---|---|---|
| `pack.retry_install` | `industry-pack-loader.ts` `installPack`（`:325`，走 `withInstallGate` 串行门 `:165`、乐观锁去重、依赖解析、能力注册、健康刷新） | 长耗时 + 网络 + 多次 DB 写 |
| `connector.reconnect` | 连接器握手（SMTP/TCP/HTTP） | 网络 |
| `knowledge.asset.reindex` | `knowledge/embedding.ts` + `vector-store.ts` 向量化 | 网络 + 长耗时 |

把这三类塞进一个 Prisma 交互式事务的后果：① 默认 5s 事务超时（Prisma 交互式事务默认 `timeout=5000ms`）；② 网络 IO 期间长期持有行锁；③ 与 `withInstallGate` 的串行门产生锁争用甚至死锁；④ 行业包安装失败时的回滚逻辑本身要写库，在事务内嵌套会污染事务边界。

**后果**
最需要修复的场景（行业包安装失败）恰好是修复事务最先崩的场景。这不是性能问题，是**功能不可用**。

**修复建议**
按 IO 性质把 op 分两类，物理分离：

1. **DB-only op**（`skill.rebind`、`connector.config_reset_field`、`memory.policy.repair`、`connector.lease.clear_stale`）：单 Prisma 事务 + 行级 `beforeSnapshot`/`afterSnapshot`。
2. **IO-bound op**（`pack.retry_install`、`connector.reconnect`、`knowledge.asset.reindex`）：**saga 模式**——落 `ConfigDoctorRepair` 记录置 `running`，逐步执行、每步可补偿、失败按反向补偿链回退。**不得**放入长事务。
3. 在 op 注册表（`repair-ops.ts`）中为每个 op 增加必填字段 `executionMode: "transaction" | "saga"`，由执行器据此分流，禁止运行时猜测。

**验收红线**
- 测试：`pack.retry_install` 在 mock 连接器 3s 延迟下不触发事务超时。
- 测试：saga 中途失败时补偿链按逆序执行且最终状态为 `failed`（非 `running` 悬挂）。

---

### P0-3 「只读诊断」实际会写库，PR-1 的低风险定性是假的

**问题**
方案要求探针复用 `refreshCapabilityHealth`。核实结果（E-2）：

- `capability-registry.ts:392` 对每条 `CapabilityVersion` 执行 `update`，写 `successCount` / `failureCount` / `avgLatencyMs` / `lastHealthCheckAt` / `healthStatus`
- `:404-408` 统计 degraded/unhealthy 计数，并写 `capability.health.degraded` 审计

于是 PR-1 的「只读 diagnose」变成**无审批的批量写**：污染 `CapabilityVersion` 健康列、向 AuditLog 注入 `capability.health.degraded`、与 `api/cron/capability-health` 定时刷新互相覆盖、并可能触发依赖健康列的下游告警。

**后果**
① 方案对 PR-1 的「低风险、全形态可用、无需审批」定性完全失准；② 审计链被诊断行为污染，安全溯源的「谁改的」语义被破坏；③ 用户点一次「帮我诊断」就产生 N 条写操作，属于隐性写放大。

**修复建议**
建立「**探针纯净性**」硬约束并写入文档与代码注释：

1. 探针只允许 `findMany / findFirst / count / aggregate` 与**明确只读**的外部探针（`probeSandboxConnectivity`、`isProviderAvailable`、`normalizeConnectorHealth` 纯函数）。
2. **禁止**调用任何 `refresh*` / `recalc*` / `sync*` / `update*` / `upsert*` / `delete*`。
3. 需要「实时」健康时，读既有列 + 判断陈旧度（`lastHealthCheckAt` 超过阈值 → 判定为 `unknown`，不自行刷新）。刷新动作归 cron，归诊断域之外。
4. 在探针模块入口加统一断言：开发/测试环境下用 Prisma 中间件拦截写操作并抛错（fail fast），防止后续开发者无意引入写。

**验收红线**
- 测试：跑完整 `diagnose` 后，mock prisma 的写调用计数严格为 0。
- 测试：`refreshCapabilityHealth` 不出现在 `config-doctor/` 目录的 import 图中（静态扫描断言）。

---

### P0-4 工具在最需要的时刻被禁用

**问题**
`chat-route-service.ts:1004` 明确设置 `disableTools: preflight.simple`，注释（`:1002-1003`）说明目的是「缩减 system prompt 与 tools 定义，降低 TTFT」。

而用户遇到故障时的真实输入形态是短句：「连接器连不上」「记忆不生效」「技能调不出来」「行业包装不上」。这类短语极可能被判为 `simple`，于是**全部工具被禁用，`config_doctor` 根本不会进入模型可见的工具表**。方案把触发完全托付给 LLM 自主判断，恰好落在该路径的盲区——功能在最该工作的场景不工作，且表现为「AI 装傻」，用户无法察觉是能力缺失。

**后果**
这是「先天缺陷修复方案」自身的先天缺陷：PR-1 上线后，用户仍会得到「看起来能诊断，实际不诊断」的体验，且比原状更糟（期待被拉高后落空）。

**修复建议**
三层触发，不依赖 LLM 自觉：

1. **preflight 短路（主路径）**：在 preflight 判定中增加**窄口径**故障词表（`连不上/连不了/不生效/没反应/用不了/权限被拒/未配置/安装失败/调不出来/一直转圈` 等，且要求命中时不做 `simple`）。命中即强制 `disableTools = false`，并可注入一行「系统检测到配置类求助，可调用 config_doctor」的提示。
2. **工具描述硬约束**：`config_doctor` 的工具 schema description 中显式写明「当上一轮工具结果包含 `CONFIG_*` 错误码，或用户描述某能力不可用时，必须调用本工具」。
3. **显式触发词**：`诊断/体检/帮我查一下配置/修复配置` 直接命中。
4. 词表必须**窄**：只收「能力不可用」语义，不收泛化的「不行/坏了」，避免牺牲既有 TTFT 优化的收益。

**验收红线**
- 测试：`"连接器连不上"` 经 preflight 后 `disableTools === false`。
- 测试：`"今天天气怎么样"` 仍 `disableTools === true`（保护既有 TTFT 收益不变）。
- 测试：故障词表命中后 `config_doctor` 出现在工具定义列表中。

---

### P0-5 回滚安全网是虚构的

**问题**
方案两处表述：「失败自动恢复 before 快照」「快照回滚兜底」。核实 `harness-snapshot.ts` 的 `captureSnapshot({workspaceId, agentId, proposalId?, snapshotType})`：它捕获的是 **agent 级 Harness Bundle**（policy / binding 集合），用于 Harness Proposal 的灰度与回滚。

本次要修改的对象是 `Connector.config`、`Workspace.memoryPolicy`、`SkillBinding` 单行、`IndustryPackInstallation` 状态——**均不在 HarnessSnapshot 的捕获范围内**。同时，方案只定义了 `ConfigDoctorRun`（诊断记录），**没有任何承载 before/after 的数据模型**。

**后果**
回滚路径实现时无数据可回。要么实现者临时把完整行塞进 `ConfigDoctorRun.report` JSON（无结构、无类型、无法校验、无法按 op 定点还原），要么直接跳过回滚——两种结果都是「治理承诺落空」。这是最危险的一类缺陷：**文档承诺的安全网，在代码里不存在**，且只有真实事故时才会暴露。

**修复建议**
1. 新增 `ConfigDoctorRepair` 模型（1:N ops），最小字段：
   `repairId / runId / workspaceId / checkpointId / status / executionMode / createdAt / appliedAt / completedAt`
2. 新增 `ConfigDoctorRepairOp` 模型（或 `ConfigDoctorRepair.ops Json`），每 op 必含：
   `opType / targetKind / targetId / beforeSnapshot / afterSnapshot / compensationStrategy / status / errorMessage / idempotencyKey`
3. **`beforeSnapshot` 必须在审批通过时生成并冻结**（作为 `inputSnapshot` 的一部分），而非应用时才生成——否则审批人看到的 diff 与应用的实际变更可能不一致。
4. 回滚 = 按 op 逆序应用 `beforeSnapshot`；回滚本身走二阶段审计，且防止递归（回滚失败不得再触发修复）。

**验收红线**
- 测试：每个 op 应用前 `beforeSnapshot` 非空且与 `afterSnapshot` 可做 diff。
- 测试：注入应用阶段失败 → 自动回滚后目标对象字段逐字段等于应用前（深比较）。
- 测试：回滚后 `ConfigDoctorRepair.status === 'rolled_back'` 且审计含 `config.doctor.repair.rolled_back`。

---

### P0-6 提示词注入被升级为「动作提案」

**问题**
这是方案引入的**全新攻击面**，V1 完全未识别。

原状态下，提示词注入（恶意知识文档、被污染的记忆条目、外部 MCP 工具返回、项目文件内容）最多污染「回答内容」，后果是误导。而新增 `propose_repair` 后，注入可以把模型引向**生成一份看起来很合规的修复计划**：重置某连接器配置字段、解绑某技能、停用某行业包。管理员看到结构化 diff 与「AI 诊断结论」的背书，极易一键通过。

即：**注入从「说错话」升级为「提交破坏性工单」**。审批是最后一道门，但审批人的判断依据恰恰是攻击者可以影响的诊断文本。

**后果**
一次成功的间接注入即可诱导管理员执行破坏性配置变更，且事后审计显示「管理员批准」，归责于人类，攻击者无痕。

**修复建议**
1. **目标不可由模型自由指定**：`propose_repair` 的 `findingId` 必须引用**本轮 diagnose 服务端已产出并落库的 finding**；服务端校验 `finding.runId === 当前 runId && finding.workspaceId === ctx.workspaceId`。模型只能「选择已有 finding」，不能新造 target。
2. **不信任模型给的 payload**：op 的具体参数由服务端根据 finding 与当前配置推导（`buildRepairPlanFromFinding(finding)`），模型输出的 payload 仅作参考并被服务端校验/覆盖，禁止直接落库。
3. **审批页展示溯源**：审批 UI 必须显示「发起会话的原话」「命中的 finding」「该 finding 的证据来源（含来自哪个知识文档/记忆条目）」。若证据来源是外部内容，显式标注「不可信来源」。
4. **审计记录来源**：`inputSnapshot.triggerSource: "user_message" | "tool_result" | "external_content"`；`proposedBy` 区分 `ai_agent` 与 `user`。
5. **凭据类 op 单列**：任何触及密钥/密码字段的 op 在 v1 中**直接不提供**（见 P1-9），从根上消除「重置到空值」的风险。

**验收红线**
- 测试：`propose_repair` 传入不存在的 `findingId` / 跨 workspace 的 `findingId` → 拒绝且审计 `config.doctor.repair.rejected`。
- 测试：模型在 payload 中注入越界字段（如 `targetId` 指向另一连接器）→ 服务端以 finding 覆盖后目标仍正确。
- 测试：外部内容来源的 finding 在审批 `inputSnapshot` 中标注 `external_content`。

---

### P0-7 部署形态单点门禁 + 缺工作区作用域硬约束

**问题**
三个独立缺陷合并为一条（都属「门禁强度不足」）：

1. **单点 env 门禁**：`DEPLOYMENT_PROFILE` 是一个环境变量。SaaS 实例上具有写 env 权限的人改一行即可打开高风险管理能力。这不是「纵深防御」，是「单点开关」。
2. **默认值可能与目标环境相反**：方案设定缺省 = `saas`（fail-closed，方向正确），但 **os.acadai.cn 的实际部署形态尚未核实**。若它正是企业自建/本地安装（从「企业独立服务器或者用户本地安装版」的原始诉求看，这个概率不低），则 PR-2 交付后功能在目标站点**直接不可用**——功能死在上线前。这是流程性缺陷：方案在未确认目标的条件下定了默认值。
3. **作用域无硬约束（最严重）**：V1 通篇未声明「修复目标必须属于 `ctx.workspaceId`」。而同一套表里存在 `SYSTEM_WORKSPACE_ID`（`lib/server/system-workspace.ts`，cron 维护写入目标）、跨 workspace 共享的 `CapabilityVersion`、以及 `Orrix*` 全局契约对象。若某个 op 的 `targetId` 落到这些对象上，影响面是**全租户**。

**后果**
① 安全强度依赖一行配置；② 功能可能在目标站点不可用；③ 最坏情况：某个 op 修改了系统工作区对象，全租户配置被影响，且当前所有 RBAC 校验都在 workspace 维度——没有第二道防线。

**修复建议**
1. **双信号门禁**：`DEPLOYMENT_PROFILE`（运维可改）+ **构建期常量**（`BUILD_EDITION`，需重新构建才能改）双一致才放行修复能力。单信号缺失/不一致 → 关闭修复、诊断不受影响。
2. **前置动作**：在 PR-3 开工前，先核实 os.acadai.cn 的部署形态（读 §13 拓扑与部署清单），据此确定默认值与 env 配置；核实结果写入本文档附录更新。
3. **作用域硬校验（与门禁正交，无论何种形态都生效）**：
   - `target.workspaceId === ctx.workspaceId`，否则拒绝；
   - 显式黑名单：`SYSTEM_WORKSPACE_ID`、全局 `CapabilityVersion`、`Orrix*` 契约对象、任何 `workspaceId IS NULL` 的对象；
   - 该校验放在**执行器最内层**（紧邻写操作），不放在路由层——防止后续新增调用方绕过。
4. 门禁失效时的行为必须是 `FEATURE_DISABLED` 结构化返回（不抛错、不静默失效），让用户知道「诊断可用、修复未授权」。

**验收红线**
- 测试：`DEPLOYMENT_PROFILE=saas` → `propose_repair` 返回 `FEATURE_DISABLED`，且 diagnose 正常。
- 测试：目标 `workspaceId` 与上下文不符 → 拒绝（无论角色）。
- 测试：目标为 `SYSTEM_WORKSPACE_ID` → 拒绝，并写 `high` 风险审计。

---

## 4. P1 设计与正确性缺陷（10 条）

| # | 缺陷 | 证据 / 现状 | 后果 | 修复建议 |
|---|---|---|---|---|
| **P1-1** | §6.7 脱敏与「可修复」直接冲突 | `confidential-output-filter.ts` 过滤治理文档名、Prisma 模型名、API 路由、源码路径、env 名；`StreamingContentGuard` 在流式中途可整段替换为拒答 | 报告若只说「搜索服务有问题」，管理员无法定位字段 → 原痛点原样保留；若报告含技术明细，则被过滤层拦截变成拒答，诊断体验崩坏 | **源侧分层脱敏**：探针只产出友好名，**从不生成**原始配置 → 过滤层永不触发（优于「先生成再过滤」）。技术明细走**非对话治理控制台**（§6.7.4 明确授权 ADMIN 在 `/settings`、`/brain` 查看配置摘要），对话内仅给「问题 + 影响 + 建议动作」 |
| **P1-2** | 缺故障码分类学 | 方案假设存在「配置类 errorCode」，实际代码库无此枚举 | 触发条件、去重指纹、测试断言、反馈路由四处全依赖它，缺失则每处各自发明字符串（违反 §3.5「禁止自由字符串」精神） | 新建 `ConfigFaultCode` 常量表（`CONFIG_MEMORY_POLICY_INVALID` / `CONFIG_CONNECTOR_KEY_MISSING` / `CONFIG_SKILL_MD_MISSING` / `CONFIG_PACK_INSTALL_FAILED` …），与 finding 一一对应，作为唯一真相源 |
| **P1-3** | 探针假阳性会驱动「乱修」 | `expired lease` 已有 `expire-leases` cron 清理（`connectors.ts:464 expireStaleLeases`）；`SkillBinding pending` 是**正常等待态**；`connector health=down` 可能是瞬时抖动 | 把正常态当故障 → 修复动作制造真实故障（"医生致病"），且反复抖动 | 四态判定 `healthy / degraded / transient / unknown` + **观察窗口**（连续 N 次 或 年龄 > 阈值 才报）+ 瞬态类 finding **不可修复**（`repairable: false`），仅提示观察 |
| **P1-4** | 审批计划无陈旧性防护 | 方案定时效 24h（high）/72h，但未绑定配置版本 | 24h 后应用的计划针对已漂移配置，会**覆盖他人正常修改**（最典型的"审批通过但造成事故"） | 计划绑定**配置指纹**（目标对象 `updatedAt`/`version` 的哈希）；应用前重算比对，不一致则自动转 `changes_requested` 并提示重新诊断 |
| **P1-5** | 幂等 / 并发缺失 | 方案仅提「幂等键」，未定义状态机与互斥；代码库已有 `IdempotencyKey` 模型未提及复用 | 双击审批、网络重试导致重复应用；同 workspace 并发修复互相踩踏（尤其 pack 类） | 状态机 CAS：`updateMany({where:{id, status:'approved'}})` 返回 `count===1` 才继续；per-workspace 互斥复用 `withInstallGate` 范式；`IdempotencyKey` 落库 |
| **P1-6** | 内核 deps 契约破坏 | `ChatHandlerDeps` 是 kernel 强类型接口，消费者含 `chat-route-service.ts`、`im/run-chat-turn.ts`、`project-chat-agent-service.ts`；packages 走 `dist`（§10.1/§10.2） | 新增必填字段 → 其他消费者类型错误或运行时 `undefined`；漏 build 则开发环境持续报 `Export X doesn't exist` | 新增字段一律 **optional + 能力探测**（`if (deps.configDoctor)`）；`@orrix/agent-os` 版本 bump；PR 内执行 `pnpm -r build` 并重启 dev |
| **P1-7** | 租约校验越层复用 | `validateLeaseToken` 位于 `apps/web/src/lib/server/adapters/openclaw/channel-config.ts`，属 OpenClaw 适配层 | config-doctor（业务域）反向依赖适配层，违反 §2 三域边界；未来 adapter 重构会打断修复链路 | 抽出中立原语 `verifyApprovalLease(token, workspaceId, expectedKind)` 至 `approval.ts` 或独立 `approval-lease.ts`；`channel-config.ts` 改为委托，保持**单一实现**（不得复制粘贴） |
| **P1-8** | 第三套实现风险 | §12.2.3 明定「任何新增第三套实现均视为 P0 治理事故」。现有：`connector.lease.clear_stale` vs `expire-leases` cron；`pack.reactivate` vs `activatePack`/`rollbackPack`；`skill.binding.retry_approval` vs `skill-binding-service` | 修复 op 变成第二条/第三条配置变更路径，长期分叉（历史已发生：Cron 双实现被删） | op 注册表为每项强制标注 `delegatesTo: "lib/server/xxx.ts#fnName"`；code review 强制核对；**禁止**任何 op 直接 `prisma.xxx.update` 绕过服务层；v1 只保留能明确委托的 op |
| **P1-9** | 修复 op 语义不明 | `connector.config_reset_field` 未定义重置目标（默认值？env 占位？空？）；`memory.policy.repair` 未定义目标态 | 实现时的自然选择是「置空」→ **清空连接器凭据**，造成真实故障；`memory.policy` 无目标则无法生成 diff | v1 砍到 **3–4 个语义无歧义** op：`skill.rebind`（目标 skillId 明确）、`connector.lease.clear_stale`（委托 expire）、`pack.retry_install`（委托 installPack）、`memory.policy.repair`（目标态 = `DEFAULT_MEMORY_POLICY`，`memory-policy-service.ts:36`）。每个 op 写明**目标态来源**与**字段白名单**；凭据字段一律排除 |
| **P1-10** | 反馈洪水 + 隐私 + 拖慢 chat | 方案仅 7 天指纹去重；`rawContent` 可能含用户配置值与客户数据；同步写 `FeedbackRecord` 会阻塞 SSE | 故障期每轮对话一个新指纹 → 告警风暴淹没管理员；客户数据进入反馈库；首 token 延迟劣化 | ① 按 `(domain, faultCode)` **聚合计数** + `ALERT_COOLDOWN_MS` 冷却；② 写库前过 `logger.redactContext` / `scanRestrictedValues`（`context-security/restricted-blocklist.ts`）；③ 走 `OperationOutbox` 异步，**绝不阻塞 SSE** |

---

## 5. P2 工程与治理细节（6 条）

| # | 项 | 说明与建议 |
|---|---|---|
| **P2-1** | 无 kill switch / 配额 / 熔断 | 缺全局 `CONFIG_DOCTOR_DISABLED`、per-workspace 每日修复上限、修复失败率熔断。企业版运维必须有「一键关停」。建议三者都做成顶层常量 + 环境变量覆盖 |
| **P2-2** | 诊断 RBAC 过宽 | 方案给 MEMBER+。但连接器/知识库状态属项目级敏感信息，非项目成员不应得知某项目连接器健康与配置缺陷。建议：workspace 级聚合对 MEMBER 可见，**项目域 finding 按 `resolveProjectAccess` 过滤** |
| **P2-3** | AGENTS.md 改动需独立人工审批 PR | 新增 §6.2.3 审计动作注册表、§3.5 枚举表增行，属治理边界变更（§0.5、§12.8「本章修订须经 Workspace ADMIN 审批，不得 AI 自动改动」）。**不得**夹在功能 PR 中静默提交 |
| **P2-4** | 迁移前向兼容 | `FeedbackRecord.source` 必须 `default("user")`；新表在蓝绿双色并存期间需向后兼容（旧色不识别新表/新列）。本次不部署，但迁移脚本需按 §13.5 清单预审 |
| **P2-5** | 审计动作注册纪律 | `config.doctor.*` 必须先在 `AuditAction` 枚举注册（`packages/agent-os/src/event-contracts/audit-action.ts`）后方可调用，否则违反 §6.2.1「未注册即禁止调用」。`triggerReason` 在 Prisma 为 `String` 列（无 DB 约束），需契约测试锁定 `ApprovalTriggerReason` const ↔ zod 1:1 |
| **P2-6** | 测试缺口 | 必需 6 类红线：① 探针零写断言；② 自审拦截 403；③ SaaS 形态拒修复；④ 白名单外 op/字段拒绝；⑤ 双击审批幂等（CAS count 校验）；⑥ preflight 故障词表可触发工具且不破坏既有 `simple` 判定 |

---

## 6. 结构性问题：价值排序倒置（比任何单条缺陷更重要）

### 6.1 论证

方案把能力主体放在「修复」，但根因是**故障静默**。核实到的静默降级点（均「不阻断主链路」）：

| 静默点 | 位置 | 表现 |
|---|---|---|
| 记忆检索失败 | `chat-route-service.ts:850-856` | `logger.warn` 后按无记忆回答 |
| 记忆写入失败 | `chat-route-service.ts:1524-1528` | 同上 |
| Slow-lane（知识 RAG）降级 | `chat/slow-lane-pipeline.ts` | 静默降级到 fast lane，`answerStatus` 变 "not grounded" |
| MCP manifest 发现失败 | `chat-route-service.ts:928-948` | 工具静默缺失 |
| 技能挂载注入失败 | `chat-route-service.ts:795-800` | 静默降级 |
| 上下文注入熔断 | `context-security/emergency-circuit-breaker.ts` | 返回空，无用户可见提示 |

用户侧体感即「先天缺陷」：**功能没了，但没人说为什么，也没人知道**。

于是形成一条依赖链：

```
修复自动化  依赖 →  诊断可信  依赖 →  故障可见
（最贵、最危险）      （中）          （最便宜、零治理风险、最高价值）
```

V1 把最便宜的放 PR-3、最贵的放 PR-2，顺序完全相反。

### 6.2 结论

**PR-0（故障可见化）应先行**，理由：

1. **零治理风险**：只写 `AgentLog`/trace，不改任何配置对象，无需审批、无需部署形态门禁。
2. **立即消解大部分痛点**：用户至少知道「记忆这次没用上，因为 X」。
3. **是后续一切的前提**：没有结构化故障事件，诊断探针只能靠猜；没有故障码，反馈去重与告警路由无从谈起。
4. **成本极低**：一个 PR，改动集中在既有 try/catch 分支。

### 6.3 止损点设计

若 PR-1 上线后统计显示「诊断 → 人工自行修复成功率 > 70%」，则 `propose_repair`（PR-3）**可整体延后甚至取消**。这个指标必须在 PR-1 就埋好（finding 与后续 24h 内配置变更的关联统计）。V1 完全没有设计该止损点，属于「只问怎么做，不问值不值得做」。

---

## 7. 修订后的执行计划（PR-0 → PR-3）

### PR-0：故障可见化（最高优先，零治理风险）

**范围**
- 在 6 处静默降级点补结构化 `ConfigFaultEvent`（`AgentLog` error + `faultCode` + `traceId` + `workspaceId`），**不改变**「不阻断主链路」行为
- 新建 `ConfigFaultCode` 常量表（P1-2）
- 对话内给用户一行可读降级提示（如「记忆检索本次不可用，已按无记忆模式回答」）

**关键文件**：`lib/server/chat/chat-route-service.ts`（6 处 catch）、新建 `lib/server/config-doctor/fault-codes.ts`、`lib/server/agent-log.ts`（复用）

**验收门**：故障可按 faultCode 聚合查询；既有测试全绿；无新增写放大（每轮仅 1 条 AgentLog）

---

### PR-1：只读诊断（对话工具）

**范围**
- 六域探针（**纯净只读**，P0-3 约束）+ 四态判定与观察窗口（P1-3）+ 源侧脱敏（P1-1）
- `config_doctor` 工具：照 `handleDevMarketplaceTool` 模板（`chat-route-service.ts:114`）+ 三层触发（P0-4）
- 内核 deps 可选化（P1-6）、包 build、审计动作注册、`ConfigDoctorRun` 落库（report 脱敏后存）
- 止损点埋点：finding → 24h 内配置变更率

**关键文件**：新建 `lib/server/config-doctor/{probes/*, report.ts, chat-tool.ts, fault-codes.ts}`、`packages/agent-os/src/kernel/handlers/chat-handler.ts`（工具定义）、`chat-route-service.ts`（deps 注入 + preflight 词表）、`prisma/schema.prisma`（`ConfigDoctorRun`）、`audit-action.ts`

**验收门**：诊断期间零写断言；脱敏红线（不含 env/路径/表名/路由）；SaaS 形态可用；`"连接器连不上"` 可触发工具

---

### PR-2：BUG 回流 + 管理员告警

**范围**
- `FeedbackRecord.source` + 按 `(domain, faultCode)` 聚合去重 + 冷却（P1-10）
- 多通道告警复用 `webhook-alarm-dispatcher.ts` + `getWorkspaceOwnerEmails`（`user-cron-runner.ts:126`）
- `/admin/feedback` 加来源筛选与「系统自动」徽标
- 异步化：`OperationOutbox`，不阻塞 SSE

**关键文件**：`prisma/schema.prisma`、`lib/server/config-doctor/feedback-autofile.ts`、`app/admin/feedback/page-client.tsx`、`lib/server/feedback-service.ts`

**验收门**：同故障 50 次 → 1 条记录 + 计数（压测）；隐私脱敏断言；chat 首 token 延迟无回归

---

### PR-3：受控修复（仅 enterprise/local，v1 只放 3–4 个 op）

**前置条件**（缺一不可）
1. 核实 os.acadai.cn 部署形态（P0-7）
2. 双信号门禁（`DEPLOYMENT_PROFILE` + `BUILD_EDITION`）
3. 契约新增 `CONFIG_DOCTOR_REPAIR`（const + zod 1:1）并**注册进 `AI_NEVER_APPROVABLE_REASONS`**
4. AGENTS.md 治理变更走独立人工审批 PR（P2-3）

**范围**
- `ConfigDoctorRepair` + `ConfigDoctorRepairOp` 模型 + before/after（P0-5）
- DB-only 事务 / IO-bound saga 分流（P0-2）
- 双人审批（P0-1）+ 目标不可伪造（P0-6）+ 工作区/系统工作区硬校验（P0-7）+ 指纹陈旧性（P1-4）+ CAS 幂等（P1-5）
- op 表标注 `delegatesTo` 委托路径（P1-8/9）；**凭据字段一律不提供 op**
- kill switch + 配额 + 熔断（P2-1）

**验收门**：自审 403；漂移自动退回；双击不重复应用；回滚字段级还原；kill switch 生效；第三套实现静态扫描通过

---

### 7.1 PR 依赖与可回滚点

```
PR-0 (故障可见)  ──独立，可单发上线──▶ 无治理依赖
   │
   ▼
PR-1 (诊断)  ──依赖 PR-0 的 faultCode──▶ 关闭开关：工具不注册即整体下线
   │
   ├──────────────▶ PR-2 (回流)  ──独立可发，依赖 PR-1 的 finding──▶ 关闭开关：不写 FeedbackRecord
   │
   ▼
PR-3 (修复)  ──强依赖 PR-1 + 双信号门禁──▶ 关闭开关：DEPLOYMENT_PROFILE 降级
```

---

## 8. 待决策的开放问题

| # | 问题 | 影响 | 建议 |
|---|---|---|---|
| **Q-1** | **os.acadai.cn 的真实部署形态**（SaaS / 企业独立 / 本地安装） | 决定 PR-3 默认值与是否值得投入；若为 SaaS，PR-3 交付即不可用 | **PR-3 开工前必须先核实**（读 §13 拓扑与部署清单）。核实前不启动 PR-3 |
| **Q-2** | **双人审批是否可接受**：企业若仅 1 个 ADMIN，双人制度使修复流程永久卡死 | 治理强度 vs 可用性 | 提供两档：默认双人；单 ADMIN 场景走「二次确认 + 24h 冷却 + 事后审计强提示」降级档，且必须在 AGENTS.md 登记为治理降级项 |
| **Q-3** | **技术明细展示位置**：对话内（体验好、越 §6.7）vs 治理控制台（合规、多点一次） | 决定 P1-1 的实现形态与用户旅程 | 建议治理控制台。对话内只给「问题 + 影响 + 建议动作」，技术明细放 `/settings` 或 `/brain` 的只读卡片（§6.7.4 已授权） |

---

## 9. 附录 A：证据索引

| 类别 | 文件:行 | 用途 |
|---|---|---|
| 工具被禁用 | `apps/web/src/lib/server/chat/chat-route-service.ts:1002-1004` | P0-4 |
| 静默降级 | `chat-route-service.ts:795-800` / `:850-856` / `:928-948` / `:1524-1528` | §6 |
| 健康刷新写库 | `apps/web/src/lib/server/capability-registry.ts:338`、`:392`、`:404-408` | P0-3 |
| 自审隔离范围 | `apps/web/src/app/api/approvals/[id]/decide/route.ts:84-90` | P0-1 |
| 角色/租户校验 | `decide/route.ts:52-54`、`:56-58`、`:76-80` | P0-1、P0-7 |
| AI 自动审批白名单 | `apps/web/src/lib/server/ai-safety/auto-approve-policy.ts` | P0-1、E-4 |
| 自动审批挂载点 | `apps/web/src/lib/server/approval.ts:69-96`、`:273-283` | P0-1 |
| 审批时效常量 | `approval.ts:15-16`（72h / 24h） | P1-4 |
| 对话工具范式 | `chat-route-service.ts:114-348`（`handleDevMarketplaceTool`） | PR-1 模板 |
| 行业包安装门 | `lib/server/industry-pack-loader.ts:165`（`withInstallGate`）、`:325`（`installPack`） | P0-2 |
| 陈旧租约清理 | `lib/server/connectors.ts:464`（`expireStaleLeases`） | P1-3、P1-8 |
| 租约物理回校验 | `lib/server/adapters/openclaw/channel-config.ts`（`validateLeaseToken`） | P1-7 |
| 快照捕获范围 | `lib/server/harness-snapshot.ts`（`captureSnapshot`） | P0-5 |
| 输出机密过滤 | `lib/server/confidential-output-filter.ts` | P1-1 |
| 审计二阶段 | `lib/server/audit.ts`（`createAuditEntry` / `updateAuditEntry`） | P2-5 |
| RBAC 守卫 | `lib/server/api-handler.ts`（`withRBAC`）、`lib/workspace.ts`（`requireHarnessAdmin`） | P2-2 |
| 告警分发 | `lib/server/webhook-alarm-dispatcher.ts`、`lib/server/mail-service.ts`、`scheduler/user-cron-runner.ts:126` | PR-2 |
| 反馈存量 | `lib/server/feedback-service.ts`、`app/api/feedback/route.ts`、`app/admin/feedback/page.tsx` | PR-2 |
| cron 鉴权 | `lib/server/cron-auth.ts`（`verifyCronSecret`） | PR-2 巡检 |

---

## 10. 附录 B：与 AGENTS.md 条款的映射

| 条款 | 本方案关系 | 审查结论 |
|---|---|---|
| §3.5 四层日志链顶层关联 | `workspaceId` / `targetId` / `traceId` 顶层传递 | V1 有提及，需补 `triggerSource` |
| §4.2 可进化对象边界 | 修复限 Harness 配置层，不碰源码 | **符合**，这是方案最正确的一条边界 |
| §5.2 Level 与 Automation 分离 | `automationLevel=L2`（AI 只提案） | **符合**，但需与逐 op 的 `requiredAutomationLevel` 对齐（连接器 op 受 `checkConnectorActivationGate` 校验） |
| §6.2.1 未注册即禁止调用 | `config.doctor.*` 需先注册 | V1 有提及，需强调「先注册再调用」顺序 |
| §6.5 跨人审批 | 自审隔离缺失 | ❌ **违反**，见 P0-1 |
| §6.6 物理写租约回校验 | 复用 `acp-` 校验 | 方向正确，但复用方式越层，见 P1-7 |
| §6.7 对话机密防护 | 输出脱敏 | ⚠️ 与可修复性冲突，需分层，见 P1-1 |
| §10.1/§10.2 包构建 | 内核工具定义改动 | V1 有提及 `pnpm -F` + 重启，**符合** |
| §12.2.3 禁止第三套实现 | 清扫 op 与既有 cron/service 重叠 | ❌ **风险**，见 P1-8 |
| §12.3/§12.4 UIRR 与自研豁免 | 6 层评估 + 豁免论证 | **符合**，论证成立 |
| §13 部署门禁 | 本任务不部署 | **符合**；但 PR-3 上线须另行走 §13 蓝绿 + 逐版本批准 |

---

## 11. 附录 C：复用清单与禁止清单

### C.1 应当复用（不重复造）

| 能力 | 来源 |
|---|---|
| 沙盒/网关连通性探针 | `lib/server/runtime/runtime-heartbeat-emitter.ts:160` `probeSandboxConnectivity` |
| Provider 密钥可用性 | `lib/server/llm-provider.ts:329` `isProviderAvailable` |
| 连接器健康归一化 | `lib/server/connector-automation.ts:82` `normalizeConnectorHealth` |
| 审批创建/决策/钩子链 | `lib/server/approval.ts` |
| 二阶段审计 | `lib/server/audit.ts` |
| 多通道告警 | `lib/server/webhook-alarm-dispatcher.ts` |
| 反馈存储与管理员收件箱 | `lib/server/feedback-service.ts` + `app/admin/feedback/` |
| RBAC 守卫 | `lib/server/api-handler.ts` `withRBAC` |
| 对话工具范式 | `chat-route-service.ts:114` `handleDevMarketplaceTool` |

### C.2 禁止复用（会引入缺陷）

| 设施 | 禁止原因 |
|---|---|
| `refreshCapabilityHealth` 作为探针 | 它是写操作（P0-3） |
| `HarnessSnapshot` 作为修复回滚载体 | 不覆盖本方案的目标对象（P0-5） |
| 直接用 `adapters/openclaw/channel-config.ts#validateLeaseToken` | 越层反向依赖（P1-7），应抽中立原语 |
| 任何 op 直写 Prisma 绕过服务层 | 第三套实现（P1-8） |
| 对话内输出原始配置键名/表名/路径 | 触发 §6.7 过滤层，导致整段拒答（P1-1） |

---

## 12. 审查结论

方案的问题**不在方向，而在顺序与强度**：

- **顺序**：把「修复」（最贵最险）排在「可见」（最便宜最有效）之前。
- **强度**：把「治理」写成声明（文档承诺的审批/回滚/门禁），而代码里没有对应的结构性保证（自审可绕过、无回滚数据、门禁是单点 env）。

**放行条件**：7 个 P0 全部修复 + PR 顺序按 §7 重排 + Q-1（os.acadai.cn 形态）核实完成，方可进入实现。

**建议的第一个动作**：不是写 `config_doctor` 工具，而是先做 **PR-0 补上 6 处静默降级点的结构化故障事件**——它零治理风险、一天可完成、立刻让「先天缺陷」的体感降低一半，并为后续三个 PR 提供数据基础。
