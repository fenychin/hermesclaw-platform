# ISSUE-2026-07-08-015: P2 改进项汇总

> **严重度**: P2（改进项）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计
> **报告人**: AI Assistant（总审计工程师）
> **违反契约**: AGENTS.md §3.5、§3.1、§6.2、§6.1、§9.1、§6.3

---

## 1. 问题描述

本 Issue 汇总 9 个 P2 级改进项：

### 1.1 P2-1：workflow-runs/[id]/cancel 缺 ExecutionEvent/ActionReceipt

取消工作流仅写 `task.cancel` AuditLog，未发射 `run.cancelled` ExecutionEvent，未生成 ActionReceipt。

**文件**: `apps/web/src/app/api/workflow-runs/[id]/cancel/route.ts`

### 1.2 P2-2：connectors POST 单阶段审计

`POST /api/connectors` 创建连接器仅单阶段写入 `connector.create`，未采用 pending→success/failed 二阶段审计。

**文件**: `apps/web/src/app/api/connectors/route.ts:16-24`

### 1.3 P2-3：industry-packs deactivate 与 activate 二阶段审计不对称

`activate` 使用完整二阶段审计，`deactivate` 仅 `checkConfirmValue` 二次确认，无二阶段审计。

**文件**: `apps/web/src/app/api/industry-packs/[packId]/deactivate/route.ts`

### 1.4 P2-4：runtime/approvals/[id]/decide 未用 withRBAC

该路由手动检查 `session.user.role`，未走统一 `withRBAC` 包装器；对 MEMBER 直接 403，与 §6.5 可审批自己发起请求的规则不一致。

**文件**: `apps/web/src/app/api/runtime/approvals/[id]/decide/route.ts`

### 1.5 P2-5：AuditLog.workspaceId 默认值 "default"

`schema.prisma:624` 中 `AuditLog.workspaceId String @default("default")`，未显式传入时会写入 default workspace，存在多租户归属风险。

**文件**: `prisma/schema.prisma:624`

### 1.6 P2-6：sandbox server enableMock 依赖 NODE_ENV 隐式推断

`apps/web/src/lib/server/sandbox/server.ts:174` 中 `enableMock = process.env.NODE_ENV !== "production"`，部署遗漏 NODE_ENV 时会静默启用 mock。

**文件**: `apps/web/src/lib/server/sandbox/server.ts:174`

### 1.7 P2-7：health 端点公开暴露 Mock 模式状态

`/api/health` 公开返回 `hermes.mode` / `openclaw.mode` 是否为 mock，为攻击者提供情报。

**文件**: `apps/web/src/app/api/health/route.ts:9-10`

### 1.8 P2-8：CSP 允许 unsafe-eval / unsafe-inline

`apps/web/next.config.ts:70` 的 script-src 包含 `'unsafe-eval'` 与 `'unsafe-inline'`，削弱 XSS 防护。

**文件**: `apps/web/next.config.ts:70`

### 1.9 P2-9：/api/intel/skill-test 废弃路由未清理

旧路由仅做 301 重定向，无 production 403 守卫；AGENTS.md §9.5 文档路径与实际活跃路径不一致。

**文件**: `apps/web/src/app/api/intel/skill-test/[skillId]/route.ts`

---

## 2. 修复方案（建议）

1. **P2-1**: cancel 路由发射 `run.cancelled` ExecutionEvent 并生成 ActionReceipt。
2. **P2-2**: connectors POST 改为 `createAuditEntry(pending)` → 操作 → `updateAuditEntry(success/failed)`。
3. **P2-3**: deactivate 路径补充二阶段审计。
4. **P2-4**: 改用 `withRBAC`，并确认 MEMBER 审批规则是否与 §6.5 一致。
5. **P2-5**: 移除 `AuditLog.workspaceId` 默认值，强制调用方传入。
6. **P2-6**: sandbox server 的 `enableMock` 改为显式参数传入。
7. **P2-7**: health 端点不再公开 mock 模式，或仅对 ADMIN 暴露。
8. **P2-8**: 收紧 CSP，移除不必要的 `unsafe-eval` / `unsafe-inline`。
9. **P2-9**: 删除废弃路由；同步 AGENTS.md 文档路径。

---

## 3. 验收标准

- [ ] P2-1：cancel 产生 ExecutionEvent + ActionReceipt
- [ ] P2-2：connectors POST 二阶段审计
- [ ] P2-3：deactivate 二阶段审计
- [ ] P2-4：runtime approvals decide 使用 withRBAC
- [ ] P2-5：AuditLog.workspaceId 无默认值
- [ ] P2-6：sandbox enableMock 显式参数化
- [ ] P2-7：health 不公开 mock 状态
- [ ] P2-8：CSP 收紧
- [ ] P2-9：废弃路由删除，文档路径一致
