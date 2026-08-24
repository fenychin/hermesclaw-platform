# 09 - 事件合约（跨域 Zod Schema）

所有跨域合约都位于 `@orrix/agent-os/event-contracts` 中。每个合约都是单一事实依据：Zod 模式加上推断的 TypeScript 类型。这些对象不允许手写接口。

来源：packages/agent-os/src/event-contracts。

> 归档说明：该包已并入 @orrix/agent-os 伞包（Phase 5），现为事件合约子模块。

## 包边界

> 此文件不得导入 `src/lib/server/*` 或 `@/` 别名。它是每个域的共享底层。所有跨域类型都从这里流出。

来源：packages/agent-os/src/event-contracts/index.ts 的顶部评论。

## 常见导入

来自 src/shared.ts：

* CONTRACT_VERSION（当前为 1.0）。
* 版本架构 (semver)。
* VersionRangeSchema（语义版本范围）。
* 时间戳架构。
* IdSchema。
* PayloadSchema 和 typedPayload 助手。
* 自动化级别架构（L1 / L2 / L3 / L4）。
* RiskLevelSchema（低/中/高/严重）。
* EventTypeSchema（运行.*/会话.*/工具.*命名空间）。
* 执行状态架构。
* 类型化事件负载模式（RunPayload、SessionPayload、ToolCallPayload、ApprovalPayload、ArtifactPayload）。 TypedExecutionEventSchema 是 eventType 上的可区分联合。

## 核心合约文件|文件 |架构|使用者 |
|------|--------|---------|
|TaskEnvelope.ts |TaskEnvelope | Hermes 与 OpenClaw 之间的任务调度 |
|ExecutionEvent.ts |ExecutionEvent |执行真相来源 |
|ActionReceipt.ts |ActionReceipt|Connector回执 |
|ExecutionSummary.ts | ExecutionSummary（带有summaryId）|工作流结束总结 |
|执行提案.ts |执行建议+步骤|爱马仕提案汇总|
|能力注册.ts |能力注册 |能力登记|
|Connector租用.ts |Connector租约 |Connector执行租约|
|人类ApprovalCheckpoint.ts |人类审批检查点 | L3/L4 审批门 |
|Harness提案.ts |Harness提案 |自我进化建议|
|Harness-bundle.ts |Harness捆绑 |治理包|
|进化提案.ts |进化提案|进化引擎|
|运行时池.ts |运行时租约 + 运行时租约请求 | Hermes 运行时池 |
| Industry-pack-manifest.ts |Industry Pack装清单 |包发现 |
|行业英特尔快照.ts |行业英特尔快照 |智能投影|
|研究预测.ts |研究预测|深度研究成果|
|研究工作流.ts |研究工作流 | 8节点研究计划|
|研究报告概要.ts |研究报告简介 |研究概况元数据 |
|频道元数据.ts |频道元数据 |飞书/微信频道|
|仪表板配置.ts |仪表板配置 |仪表板架构 |
|域边界.ts |域边界|边界型合约 |
|架构注册表.ts |架构注册表 |模式指针|
|审计操作.ts | AuditAction 枚举 |审计命名标准|
|治理常数.ts |治理常数|审批/Canary（灰度）门槛|
|评估报告.ts |评估报告|Harness评估报告|
|沙盒场景.ts |沙盒场景 |沙箱测试场景|
|场景包.ts |场景包 |场景捆绑 |
|记忆修订.ts |记忆修订|记忆版|
|技能草案.ts |技能草案 |技能草案发布|
|超级记忆.ts |超级记忆 |外部存储器桥|
|推理-trace.ts |推理追踪 | LLM推理追踪|
|性能事件.ts |性能事件 |演出`active`|
|对话投影.ts |对话投影 |聊天记录 |
|英特尔-sse-events.ts |英特尔 SSE `active` |英特尔流|
|搜索.ts |搜索合同 |搜索子系统 |
|邀请.ts |邀请合同|邀请系统 |
|任务有效负载.ts |任务负载助手 |辅助实用程序 |
|Agent消息.ts |Agent留言 |多Agent消息传递 |
|编排-session.ts |编排会议 |编排聚合|
|上下文安全.ts |上下文安全 |胶囊/DLP 门 |
|共享.ts |常见模式 |基金会|
|索引.ts |统一出口|公共面|

## 合约版本控制

每个主要合约文件都声明自己的 `*_CONTRACT_VERSION` 常量。传统的做法是：1. 当架构以非向后兼容的方式更改时，会更改每个合约的版本。
2. 将 `CONTRACT_VERSION` 保留在共享版本中。
3. 对事件有效负载使用版本控制，以便较旧的客户端仍然可以解析。

应用程序必须通过 `apps/web/src/lib/server/contract-versions.ts` 固定到合同版本。查找 `RUNTIME_ENGINE_VERSION`、`ORCHESTRATOR_VERSION` 等。