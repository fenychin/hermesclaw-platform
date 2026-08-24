# 15 - 审计日志

AuditLog 是治理决策的记录系统。每个高风险或治理改变事件都会以workspaceId、workflowRunId 和traceId 作为顶级字段（AGENTS §3.5 v3.28）到达此处。

来源：apps/web/src/lib/server/audit.ts (12KB)。
模型：prisma/schema.prisma AuditLog。
合同：packages/agent-os/src/event-contracts/src/audit-action.ts。

> 归档说明：本文档的合同路径引用符合 @orrix/agent-os 伞包新架构——`packages/event-contracts/` 已并入 `packages/agent-os/src/event-contracts/`。

## API

writeAuditLog（输入：WriteAuditLogInput）：Promise<void>。
createAuditEntry（输入：CreateAuditEntryInput）：Promise<AuditEntry>。
updateAuditEntry(auditId, patch: UpdateAuditEntryInput): Promise<void>。
actorFromSession(): Promise<string> - 解析当前会话参与者（电子邮件或系统）。

### 两阶段审计（AGENTS §3.5 v3.28）

对于改变状态的治理操作，生命周期是：

1. createAuditEntry，状态='pending'。这会预先记录操作，以便即使执行失败审计也能捕获意图。
2.真实动作跑动。
3. updateAuditEntry 设置 status='success' 或 'failed'。
4. 如果发生任何异常，状态仍处于待定状态，并且纠正器（cron / 手动）可以稍后解决。

需要两阶段的状态改变治理行动的示例：

自动化.级别.更改。
Industry.pack.安装/激活/卸载。
回滚。
连接.执行（物理写入）。

其他审计友好的操作可以直接使用 writeAuditLog 和 status='success'。

### 顶级字段

根据 AGENTS §3.5 v3.28：

```ts
await writeAuditLog({
  actor, action, targetType, targetId, detail,
  workspaceId,          // top-level
  workflowRunId,        // top-level
  traceId,              // top-level (M11.1)
  riskLevel,
  automationLevel,
  triggeredBy,
});
```

禁止在 contextSnapshot 中隐藏workspaceId 或workflowRunId。

## 允许的操作者

操作者来源：

1. NextAuth 会话：`actorFromSession` 解析用户的电子邮件或“系统”（如果没有会话）。
2. Cron 作业：字面意思是“cron”。
3. AI Agent事件：文字“ai_agent”（每个 TriggeredBy 类型）。
4. 后备路径：字面意思“系统”。

## 审计失败模式

所有审计调用都包含在 try/catch 中，并在失败时记录警告。他们永远不会向调用者抛出异常，因为审计非致命性是系统属性（否则高风险治理操作将会崩溃）。

详细信息可能包含 PII 或机密，因此呼叫者应对其进行清理。电子邮件Connector显式删除 bodyHtml/bodyText。

## AuditAction 枚举

在packages/agent-os/src/event-contracts/src/audit-action.ts中定义：

提案。*（审批、拒绝、回滚、升级、创建）。
审批。*（请求、审批、拒绝、过期）。
Connector。*（执行、连接、断开连接）。
Industry.pack.*（安装、激活、卸载、回滚）。
自动化.级别.更改。
项目.* /技能.绑定.*（14 个操作，请参阅AGENTS §6.2.1 节）。
能力。*（已注册、已`deprecated`、已取消、健康状况已降级）。
运行时.*（租用.请求、会话.打开、调用.*、耗尽、回收、事件.打开）。
维护。*（任务.完成，任务.失败）。
email.*（已发送、失败、模板.警告）。
提案.生成.后备。

## 项目空间审计注册表（AGENTS §6.2.1）

14 个动作必须先注册才能调用。该表为权威列表。新的 Project 或 Skill Binding 操作必须先在 AGENTS §6.2.1 中登记，才能添加到 `writeAuditLog`。

| ＃|行动|风险|触发|文件 |
|---|--------|------|---------|-----|
| 1 |项目.创建|低|新项目|app/api/projects/route.ts:26 |
| 2 |项目.更新 |低|元数据更改 | lib/server/project-mutations.ts:21 |
| 3 |项目.删除 |高|物理删除| lib/server/project-mutations.ts:40 |
| 4 |项目.soft_deleted |中等|软删除| lib/server/project-mutations.ts:43 |
| 5 |项目.context.注入 |低|上下文Agent注入|app/api/chat/route.ts:862 |
| 6 |项目.context.更新 |低|指令变更 | lib/server/project-context-service.ts:94 |
| 7 |项目.文件.添加 |低|文件已添加 | lib/server/project-context-service.ts:151 |
| 8 |项目.文件.已删除 |中等|文件已删除 | lib/server/project-context-service.ts:181 |
| 9 |项目.技能.绑定 |低|技能限制| lib/server/project-context-service.ts:370 |
| 10 | 10项目.技能.unbound |中等|技能无界| lib/server/project-context-service.ts:443 |
| 11 | 11项目.Connector.添加 |低|添加Connector | lib/server/project-context-service.ts:590 |
| 12 | 12项目.Connector.已删除 |中等|Connector已移除 | lib/server/project-context-service.ts:637 |
| 13 |技能.绑定.审批 |中等|具有约束力的审批| lib/server/project-context-service.ts:496 /Skill Binding-service.ts:534,625 |
| 14 | 14技能.绑定.拒绝 |中等|结合拒绝| lib/server/project-context-service.ts:551 /Skill Binding-service.ts:710 |

## 维护审计（AGENTS §3.5 v3.12）

Cron 作业必须写入 Maintenance.<task>.completed 或 Maintenance.<task>.failed 以及详细的存档和清理计数。
