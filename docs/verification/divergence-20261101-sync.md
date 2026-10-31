## ORRIX 双轨分歧审计（A 类共通核）

- 时间：2026-10-31 18:02:49（UTC）
- 基线：`origin/v3.00.25.30-beta`
- 目标：`HEAD`
- A 类差异文件：**358**（新增 101 / 修改 122 / 删除 135）

| 状态 | 文件 |
|---|---|
| D | `apps/web/src/lib/server/__mocks__/mock-data.ts` |
| A | `apps/web/src/lib/server/__tests__/account-suspend-resume-preserve.test.ts` |
| M | `apps/web/src/lib/server/__tests__/agent-update-schema.test.ts` |
| M | `apps/web/src/lib/server/__tests__/clawhub-sync-install.test.ts` |
| A | `apps/web/src/lib/server/__tests__/confidential-guard-channels.test.ts` |
| D | `apps/web/src/lib/server/__tests__/e2e-scenario-d.test.ts` |
| D | `apps/web/src/lib/server/__tests__/e2e-scenario-e.test.ts` |
| M | `apps/web/src/lib/server/__tests__/execution-event-bus-routing.test.ts` |
| M | `apps/web/src/lib/server/__tests__/external-plugin-github.test.ts` |
| M | `apps/web/src/lib/server/__tests__/external-plugin-market.test.ts` |
| M | `apps/web/src/lib/server/__tests__/governance-accounts-p1.test.ts` |
| M | `apps/web/src/lib/server/__tests__/governance-accounts-p2.test.ts` |
| M | `apps/web/src/lib/server/__tests__/industry-pack-loader.test.ts` |
| A | `apps/web/src/lib/server/__tests__/llm-gateway.test.ts` |
| M | `apps/web/src/lib/server/__tests__/llm-provider-multimodal.test.ts` |
| M | `apps/web/src/lib/server/__tests__/model-router.test.ts` |
| M | `apps/web/src/lib/server/__tests__/orchestrator.test.ts` |
| M | `apps/web/src/lib/server/__tests__/p1-7-p1-8-pack-runtime.test.ts` |
| A | `apps/web/src/lib/server/__tests__/pack-console-service.test.ts` |
| A | `apps/web/src/lib/server/__tests__/pack-schema-provisioner.test.ts` |
| A | `apps/web/src/lib/server/__tests__/project-task-conversion.test.ts` |
| A | `apps/web/src/lib/server/__tests__/tester-binding-guard.test.ts` |
| M | `apps/web/src/lib/server/account-suspend.ts` |
| M | `apps/web/src/lib/server/adapters/dashboard/event-emitter.ts` |
| M | `apps/web/src/lib/server/adapters/hermes/prompt-assembler.ts` |
| M | `apps/web/src/lib/server/adapters/openclaw/gateway-client.ts` |
| M | `apps/web/src/lib/server/adapters/openclaw/local-executor.ts` |
| D | `apps/web/src/lib/server/agent-runtime/__tests__/agent-runner.test.ts` |
| D | `apps/web/src/lib/server/agent-runtime/__tests__/heartbeat-scheduler.test.ts` |
| D | `apps/web/src/lib/server/agent-runtime/agent-runner.ts` |
| D | `apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts` |
| D | `apps/web/src/lib/server/agent-runtime/skill-executor.ts` |
| M | `apps/web/src/lib/server/answer-composition-service.ts` |
| M | `apps/web/src/lib/server/api-handler.ts` |
| M | `apps/web/src/lib/server/approval.ts` |
| A | `apps/web/src/lib/server/auth-safe.ts` |
| M | `apps/web/src/lib/server/brain.ts` |
| M | `apps/web/src/lib/server/capability-registry.ts` |
| M | `apps/web/src/lib/server/capability-registry/registry-service.ts` |
| M | `apps/web/src/lib/server/case-runtime/epoch-runner.ts` |
| M | `apps/web/src/lib/server/chat-connector-service.ts` |
| M | `apps/web/src/lib/server/chat-memory-service.ts` |
| A | `apps/web/src/lib/server/chat/__tests__/chat-capability-service.test.ts` |
| A | `apps/web/src/lib/server/chat/chat-capability-service.ts` |
| M | `apps/web/src/lib/server/chat/chat-route-service.ts` |
| M | `apps/web/src/lib/server/clawhub-market.ts` |
| M | `apps/web/src/lib/server/clawhub-sync.ts` |
| M | `apps/web/src/lib/server/confidential-output-filter.ts` |
| M | `apps/web/src/lib/server/confidential-prompt.ts` |
| M | `apps/web/src/lib/server/connector-setup-service.ts` |
| … | 其余 308 个文件见 artifact |

说明：差异不一定代表缺陷（ORRIX 架构演进会造成合法差异）；本报告用于**人工审计**，
重点确认生产侧 hotfix 是否已前向移植（见 `docs/spec/base-sync-log.md`）。
