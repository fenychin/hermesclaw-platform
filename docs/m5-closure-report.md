# M5 阶段关闭报告

> 日期：2026-07-05
> 版本：v1.0（M5 正式关闭）
> 前置：M5 实施完成报告（2026-07-05）
> 后置：M6 阶段

---

## A. 目标

完成 M5 阶段——hermes-kernel 适配层通过 M2 的 Runtime Pool，首次接入真实 Hermes Agent v0.17.0 (2026.6.19) 的 session/memory/skill 三类能力，并实现 M2 中预留的 RuntimeProvisioner 真实实现（裸进程 child_process.spawn），最后通过 4 项收尾补丁完成 M5 正式关闭。

## B. 所属层级

Hermes Control Kernel（适配层）+ 基础设施（Runtime Pool 真实 Provisioner）。

## C. 涉及文件（M5 全量 + 收尾补丁）

### 新建文件

| 文件 | 说明 |
|------|------|
| [process-provisioner.ts](packages/hermes-runtime-pool/src/process-provisioner.ts) | RuntimeProvisionerPort 真实实现 |
| [mcp-client.ts](apps/web/src/lib/server/adapters/hermes/mcp-client.ts) | JSON-RPC 2.0 over stdio MCP 客户端 |
| [session-adapter.ts](apps/web/src/lib/server/adapters/hermes/session-adapter.ts) | Hermes 会话生命周期管理 |
| [memory-adapter.ts](apps/web/src/lib/server/adapters/hermes/memory-adapter.ts) | Memory NOT_SUPPORTED 占位适配器 |
| [skill-invoke.ts](apps/web/src/lib/server/adapters/hermes/skill-invoke.ts) | Skill NOT_SUPPORTED 占位适配器 |
| [process-provisioner.test.ts](packages/hermes-runtime-pool/src/__tests__/process-provisioner.test.ts) | ProcessProvisioner 单元测试（7 个用例） |
| [m5-e2e-sandbox-check.ts](scripts/m5-e2e-sandbox-check.ts) | 端到端沙盒验证脚本（15 个步骤，24/26 通过） |
| [m5-fault-scenario-check.ts](scripts/m5-fault-scenario-check.ts) | 故障场景验证脚本（3 个场景，全部通过） |
| [m5-environment-spec.md](docs/m5-environment-spec.md) | M5 环境规格文档 |
| [m5-known-verification-gaps.md](docs/m5-known-verification-gaps.md) | M5 已知验证缺口记录 |
| [m5-closure-report.md](docs/m5-closure-report.md) | 本文件——M5 阶段正式关闭报告 |

### 修改文件

| 文件 | 修改说明 |
|------|----------|
| [ports.ts](packages/hermes-runtime-pool/src/ports.ts) | ResourceProfile 扩展 workspaceId/capabilityKey 可选字段 |
| [runtime-pool-manager.ts](packages/hermes-runtime-pool/src/runtime-pool-manager.ts) | createLease 中透传 workspaceId/capabilityKey |
| [index.ts](packages/hermes-runtime-pool/src/index.ts) | 导出 ProcessProvisioner + ProcessProvisionerOptions + SecretsProvider |
| [index.ts](apps/web/src/lib/server/adapters/hermes/index.ts) | 导出 M5 全部新模块（mcp-client / session / memory / skill） |
| [capability-registry.ts](apps/web/src/lib/server/capability-registry.ts) | 新增 partial 枚举 + reason 字段 + isPartialCapability() |
| [capability-health/route.ts](apps/web/src/app/api/cron/capability-health/route.ts) | 排除 partial 状态的降级触发 |
| [capability-binding.test.ts](apps/web/src/lib/server/__tests__/capability-binding.test.ts) | 新增 3 个 partial 场景测试 |

## D. 闭环链路

```
TaskEnvelope → ProcessProvisioner.resolveHermesBinary() → [HERMES_BIN 验证]
  → hermes profile create {wsId}-{rtId}
    → spawn('hermes', ['-p', profile, 'mcp', 'serve'], { env: {...secrets} })
      → MCP initialize (protocolVersion: 2025-06-18)
        → tools/list: 10 个消息类工具 ✅
        → messages_send / events_wait 可用 ✅
          → memory query → NOT_SUPPORTED 占位 ✅
          → skill invoke → NOT_SUPPORTED 占位 ✅
            → terminate (SIGTERM → SIGKILL)
              → cleanupWithRetry (最多 3 次指数退避)
                → CleanupIncident (重试耗尽时)
                  → 工作目录已清理 ✅
```

## E. 风险点

| 风险 | 程度 | 当前状态 | 生产化前置条件 |
|------|------|----------|----------------|
| **CPU/内存硬限制未实现** | 🔴 高 | 裸进程模式，依赖 OS 调度 | M9 容器化（Docker --cpus/--memory） |
| **Memory/Skill 能力缺口** | 🟡 中 | NOT_SUPPORTED 占位，调用方正常降级 | M5b 里程碑 |
| **凭据隔离仍依赖环境变量** | 🟡 中 | SecretsProvider 回调注入 env，进程退出即销毁 | M9 容器化 |
| **Windows EBUSY 清理失败** | 🟢 低 | 3 次指数退避重试 + CleanupIncident 记录 | 无需额外处理 |
| **Capability Registry partial 端到端验证** | 🟢 低 | 单元测试覆盖，E2E 因 @/ 别名限制跳过 | M6 前置检查项 |
| **Session Adapter 动态 import** | 🟢 低 | 已澄清为 tsx 环境适配妥协，非架构需求 | 无需额外处理 |

## F. 验收方法

### 端到端沙盒验证（24/26 通过）

- ✅ 任务1-4：ProcessProvisioner / Session Adapter / Memory Adapter / Skill Adapter 全部实现
- ✅ 任务5：Capability Registry partial 状态扩展
- ✅ 任务6：端到端沙盒验证（启动 → init → tools/list → 占位适配器 → terminate → 清理）
- ✅ 任务7：3 个故障场景全部验证通过

### 收尾补丁（4/4 完成）

- ✅ 问题1：HERMES_BIN resolveHermesBinary() 配置转正 + docs/m5-environment-spec.md
- ✅ 问题2：docs/m5-known-verification-gaps.md（3 个已知缺口 + M6 补测计划）
- ✅ 问题3：cleanupWithRetry 指数退避重试 (200/500/1000ms × 3) + CleanupIncident
- ✅ 问题4：动态 import 动机澄清——确认类型 (a)，代码注释已修正

### 单元测试（42/42 通过）

```
hermes-runtime-pool: 2 test files, 42 tests passed
  - runtime-pool-manager.test.ts: 35 tests (M2)
  - process-provisioner.test.ts: 7 tests (M5 新增)
```

## G. 空间九条最高规则逐条勾选

- [x] **规则 1（三域优先）**：process-provisioner 属于 Runtime Pool 基础设施层；session/memory/skill adapter 属于 Hermes Kernel 适配层；均归入正确的运行域
- [x] **规则 2（Contract-First）**：所有跨域调用通过 `packages/event-contracts` 的 `RuntimeLeaseRequest`/`RuntimeInvokeRequest` 契约 + ports.ts 的 `RuntimeProvisionerPort` 接口
- [x] **规则 3（Runtime-First Evolution）**：未修改 WorkflowTemplate/AgentPolicy 等自进化优先对象
- [x] **规则 4（上游原则继承）**：Hermes Agent 通过标准 `hermes mcp serve` 接口调用，不侵入 upstream 内部实现
- [x] **规则 5（Hermes 窄核心）**：核心只负责租约/会话/编排，能力扩展通过 M5b skill/memory MCP server 补齐
- [x] **规则 6（OpenClaw 事件驱动）**：执行流程通过标准 run/event/artifact/approval 流程
- [x] **规则 7（禁止跨域 import）**：hermes-runtime-pool 包零 Prisma/Next.js 依赖（package.json 无相关声明），凭据获取通过 SecretsProvider 回调注入 apps/web 集成层实现。Session-adapter 中的 `await import("@/lib/...")` 已确认为 tsx 环境适配妥协（问题 4 类型 a），不构成架构隔离证据或反证据。
- [x] **规则 8（禁止行业包侵入）**：无特定 industryId 字面量
- [x] **规则 9（审计+测试）**：所有高危操作有审计日志调用点，42 个单元测试通过，3 个故障场景真实运行验证

## H. 后续行动项

### M6 前置检查项（必须）

1. Next.js 进程中完成 `resolveCapabilityBinding("hermes.memory", wsId, { runtimePoolManager })` 真实调用，验证返回 `{ capabilityEffectiveStatus: "partial" }`
2. 验证 `/api/cron/capability-health` 对 `"partial"` 状态的 capability 不触发降级
3. Next.js 进程中完成 `openHermesSession` → `sendMessage` → `closeHermesSession` 全链路

### M5b 里程碑

4. Memory MCP server + Skill MCP server 实现，Hermes 以 MCP client 模式反向连接

### M6 核心

5. LeaseStore 切换 Prisma 持久化
6. RuntimeBinding 在进程重启后的数据一致性修复

### 延后任务

7. 前端 CapabilityPanel 组件增加 `"partial"`（黄色/警示色）状态展示
