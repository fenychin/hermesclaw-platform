汇总表
#	能力	归属层	契约定义	L 等级	关键缺口
1	多渠道消息	OpenClaw	§2.2 / §3.1 第6行 / §3.2 第7行	L1	飞书/企业微信完全缺失；两套实现均无调用者
2	Gateway Session 路由	OpenClaw	§3.1 第7行 / §4.1 第3行	L1	无 Session 对象；CLI bridge 不支持事件订阅
3	Connector Tools	OpenClaw	§2.2 / §3.1 第6行	L3（浏览器）/ L0（终端、代码执行器）	契约 schema 未统一；无 /api/openclaw/tools/[id] 路由
4	ExecutionEvent 流	OpenClaw	§3.1 / §3.3 / §3.5	L3（intel.）/ L1（run./tool.*）/ L0（artifact.created）	Mock 仍活跃；ExecutionEventAdapter 无生产调用者
5	ActionReceipt 回执	OpenClaw	§3.1 / §3.4 / §3.2 第4行	L4	三个真实连接器写入回执；完整性校验已实现
6	Device/Node 配对	OpenClaw	§3.1 第6行 / §4.1 第7行	L1	无 API 路由；无 Prisma 模型；无调用者
7	MCP Server Registry	OpenClaw + Governance	§3.1.1 / §3.1 第9行 / §3.2 第6行	L1	未与 Capability Registry 打通；无 API 路由
8	Session 会话循环	Hermes	§3.1 第1行 / §4.1 第2行 / §6	L1	无生产调用链；两套并行实现；能力缺口未补齐
9	Memory 记忆检索/写入	Hermes	§2.1 / §4.1 / §3.1 第5行 / §3.2 第8行	L3	hermes-kernel 仅 Prisma 薄封装；无 topK；MemoryRevision 未契约化
10	Skills 技能调用 + 自学习沉淀	Hermes + Industry Pack	§2.1 / §2.3 / §4.1 / §3.2.1	L3（调用）/ L0（自学习沉淀）	learnedSkillDraft 不存在；workflow/skill-executor.ts 标记 @deprecated
11	Model Picker / Provider 路由	Hermes	§2.1 / §6.2 / §3.1 第4行	L3	仅 2 个 Provider；未接入 Hermes 400+ Catalog；无 /api/models/ 路由
12	Cron 任务	Hermes + Governance	§3.5 v3.11/v3.12 / §4.6.1 / §4.4.1（系统内部）；用户级契约未定义	L3（系统内部）/ L0（用户级 Agent Cron）	/api/hermes/cron 不存在；Prisma 无 Cron 模型
13	MCP Server 暴露（stdio）	Hermes（Runtime Pool）	§3.6 / §6	L3	MCP Server 本体属上游 Hermes Agent；ephemeral 模式未实现；默认 NoopAuditLogWriter
14	Kanban 多 Agent 协作	Hermes	§4.6.1 / §4.1 第5行	L3（后端）/ L0（Kanban UI）	/workflows/[id]/kanban 路由不存在；无 Kanban 看板组件
15	Supermemory session-level ingest	推断 Hermes	契约未定义	L0	全仓库无任何代码证据；上游 Hermes 亦未暴露 memory MCP 工具