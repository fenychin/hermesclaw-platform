# AI Task Protocol

## 不可违反
- Hermes：唯一控制内核
- OpenClaw：唯一执行层
- Industry Pack：行业差异层
- 前端不得直连 connector
- 外部动作必须有 taskId、workflowRunId、event、receipt/failure reason
- 所有写操作必须有 AuditLog
- 不得新增第二条 Chat 主发送链路

## 每个任务
1. 先读 AGENTS.md、CLAUDE.md 与任务涉及目录
2. 先输出 Plan，不改代码
3. Plan 必须包含：目标、文件、契约、风险、测试
4. 变更超出计划或涉及 schema/API/connector/policy 时，停止并请求确认
5. 完成后运行 typecheck、test、lint 与任务相关 e2e
6. 输出 diff 摘要、测试结果、未解决风险

## 禁止
- 以 mock 状态冒充执行结果
- 前端直接调 OpenClaw connector
- 静默 catch
- 无 taskId/workflowRunId 的执行
- 无 receipt/failure reason 的外部动作