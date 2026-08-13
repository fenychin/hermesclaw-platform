# Chat MVP（单任务演示）

> 目标：48 小时内一个本地可演示的「用户输入文本 → 总结要点」最小闭环。
> 范围：单一路径，不接真实 Gateway/PG（PG 已存在并真实写 AuditLog）/Docker/外部网络/邮件/文件系统。

## 文件变更一览

| # | 文件 | 角色 |
|---|------|------|
| 1 | `packages/openclaw-adapter/src/executors/text-analysis-local-executor.ts` | OpenClaw 本地 executor（纯算法要点提取，executionMode=local） |
| 2 | `packages/openclaw-adapter/src/index.ts` | 导出 `textAnalysisLocalExecutor` |
| 3 | `packages/openclaw-adapter/src/executors/__tests__/text-analysis-local-executor.test.ts` | executor 单测（4 用例） |
| 4 | `apps/web/src/lib/server/mvp-store.ts` | 内存任务仓 + EventBus（globalThis 单例） |
| 5 | `apps/web/src/app/api/mvp/summarize/route.ts` | 主入口：Hermes 决策 + TaskEnvelope + 同步驱动 executor + 事件链 + 回执 + 摘要 + 审计 |
| 6 | `apps/web/src/app/api/mvp/events/route.ts` | 拉取 ExecutionEvent 流 |
| 7 | `apps/web/src/app/api/mvp/summary/route.ts` | 拉取 ExecutionSummary + ActionReceipt |
| 8 | `apps/web/src/app/api/mvp/audit/route.ts` | 拉取 Prisma AuditLog（按 traceId） |
| 9 | `apps/web/src/app/workspace/chat/mvp/layout.tsx` | 路由 layout |
| 10 | `apps/web/src/app/workspace/chat/mvp/page.tsx` | 客户端投影页（7 项要素） |
| 11 | `apps/web/src/proxy.ts` | `DEV_BYPASS_ROUTES` 加 `/api/mvp`（仅 dev + `DEV_BYPASS_AUTH=true`） |

## 7 项要素 ↔ 实现映射

| # | 要素 | 落地位置 |
|---|------|----------|
| 1 | TaskEnvelope / taskId | `summarize/route.ts` 的 `buildEnvelope` → 经 `TaskEnvelopeSchema.parse` 校验后返回 |
| 2 | Hermes 决策（workflow + riskLevel + automationLevel） | `/api/mvp/summarize` 返回的 `intent` + `envelope.{workflowRunId, automationLevel, riskLevel}` |
| 3 | OpenClaw ExecutionEvent 流 | `/api/mvp/events?taskId=…` 返回 4 事件链：`run.started → tool.call.started → tool.call.completed｜failed → run.completed｜failed` |
| 4 | ActionReceipt（本地文本分析） | `/api/mvp/summary?taskId=…` 的 `receipt.{connectorId="local-text-analysis", response.executionMode="local"}` |
| 5 | ExecutionSummary（completed/failed） | 同上 `summary.finalStatus` + `eventCount` + `receiptHashes` |
| 6 | 审计 traceId | `/api/mvp/audit?traceId=…` 真实查 `prisma.auditLog.findMany({where:{traceId}})` |
| 7 | failureReason | 失败时 `summarize.failureReason`、`summary.error`、`receipt.failureReason`、UI 顶部红色横幅 |

## 硬边界遵守

- ✅ Hermes 生成 task + workflowRun；前端不直接执行
- ✅ OpenClaw 仅本地 executor，未接 HTTP Gateway / GatewayClient / 飞书 / 邮件
- ✅ executor 输出强写入 `executionMode: "local"`（4 处：outputs / receipt.response / audit contextSnapshot / UI 标签）
- ✅ 仅本地 PG（dev 已真实连接，写 AuditLog 两条）
- ✅ 审批状态固定 `not_required`（未引入审批引擎）
- ✅ 限改必要文件（11 个）

## 演示步骤

```bash
# 1. 起 dev（已运行，可跳过）
cd apps/web && pnpm dev

# 2. 浏览器打开
open http://localhost:3000/workspace/chat/mvp

# 3. 输入文本 → 点「总结要点」→ 7 项要素即时呈现
#    也可点击「填入示例文本」一键灌入内置示例

# 4. 失败路径：把示例文本清空或只输入空格 → 提交
#    → 顶部出现红色横幅，显示 failureReason=empty_input
#    → ExecutionEvent 流的最后两条变为 tool.call.failed / run.failed
```

### curl 烟雾测试（已实测通过）

```bash
curl -X POST -H "Content-Type: application/json" \
  -d '{"text":"Hermes Hermes Hermes 是 AI 智能体平台 ...","maxPoints":4}' \
  http://localhost:3000/api/mvp/summarize
# → { ok:true, taskId, workflowRunId, traceId, intent, envelope, outcome, failureReason, durationMs }

curl "http://localhost:3000/api/mvp/events?taskId=$TID"   # 4 事件
curl "http://localhost:3000/api/mvp/summary?taskId=$TID"  # summary + receipt
curl "http://localhost:3000/api/mvp/audit?traceId=$TRID"  # 2 条 AuditLog
```

## 录屏路径

- **自动化环境无 GUI**，浏览器录屏需人工在本地执行
- 录屏脚本：演示步骤 2-4 节，可用 OBS / Windows Game Bar / Playwright 录制
- 推荐录屏时长：30-60 秒（输入 → 点提交 → 7 项要素呈现 → 切空输入看失败横幅）
- 录屏后放置路径建议：`artifacts/mvp-demo-2026-07-18.mp4`（或类似约定）
