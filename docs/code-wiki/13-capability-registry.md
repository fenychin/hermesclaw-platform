# 13 - Capability Registry

Capability Registry是存在技能/工作流/Connector、它们所在的版本以及它们的健康状况的唯一事实依据。它是每个下游网关的 L2 治理锚。

来源：apps/web/src/lib/server/capability-registry.ts (38KB)。
相关：apps/web/src/lib/server/connectors/connector-registry.ts、apps/web/src/lib/server/runtime-pool/factory.ts。
合同：packages/agent-os/src/event-contracts/src/capability-registration.ts。

> 归档说明：本文档的合同路径引用符合 @orrix/agent-os 伞包新架构——`packages/event-contracts/` 已并入 `packages/agent-os/src/event-contracts/`。

## 顶级常量

健康成功率=0.95。
健康成功率降低 = 0.80。
HEALTH_MAX_LATENCY_DEGRADED_MS = 3000。
HEALTH_MAX_LATENCY_UNHEALTHY_MS = 8000。
HEALTH_CHECK_WINDOW_MS = 24 * 60 * 60 * 1000。
CAPABILITY_REGISTRY_VERSION（来自contract-versions.ts）。

## 错误类型

CapabilityNotFoundError、CapabilityAlreadyRegisteredError、CapabilityYankedError、InvalidVersionError。

## 版本控制

版本遵循严格的 semver (X.Y.Z)。 parseSemver和compareSemver在apps/web/src/lib/server/utils/semver中实现。

satisfiesSemver(version, range) 支持依赖声明的波形符 (~) 和脱字号 (^) 范围。

## 状态转换

|行动|来自 |至 |
|--------|------|-----|
|注册能力 | - |活跃 |
|`deprecated`功能 |活跃 |已`deprecated`（仍然可用，警告审计）|
|重新激活能力 |已`deprecated` |活跃 |
| yank能力|有效/已`deprecated` | yanked（无法使用，审计高）|

## 健康计算

使用功能使用日志通过 HEALTH_CHECK_WINDOW_MS 进行聚合：

1. 计算 successCount / (successCount + failureCount) = successRate。
2. successRate >= HEALTH_SUCCESS_RATE_HEALTHY AND avgLatency <= HEALTH_MAX_LATENCY_DEGRADED_MS -> 健康。
3. successRate >= HEALTH_SUCCESS_RATE_DEGRADED -> 降级。
4.否则->不健康。

被拉扯的功能永远不会报告健康。

能力健康状态不会绕过绑定的运行时状态（AGENTS §3.6 v3.43）：如果绑定的 RuntimeLease 过期或发生事件，即使计数器统计数据看起来正常，运行状况也会下降。

## 注册逻辑

1. 验证版本。
2.拒绝重复（capabilityId，版本）。
3. 如果此 CapabilityId 为第一个版本，请验证相应的 Prisma 行是否存在：
   a.技能：技能.findUnique。
   b.Connector：按 id 或 config.registryType JSON 路径匹配。
   c.工作流：workflow.findUnique。
4. 在 `active` 中插入 CapabilityVersion 行。
5. 使用workspaceId、capabilityId、版本发出capability.registered 审计。

## 依赖注入

注册表函数接受可选的 `RegistryDeps` 来注入 prisma 和 writeAuditLog。测试会覆盖这些以断言审计排放。

## Connector注册

apps/web/src/lib/server/connectors/connector-registry.ts 注册 13 个Connector（6 个内置 + 7 个 OAuth/API 密钥）。 U3 (v3.44.10-dev) 重构将元数据与能力注册统一起来。 R-04 (2026-07-19) 扩展查找以处理 REAL_CONNECTORS（registryType JSON 路径）。

## 能力健康 Cronapps/web/src/app/api/cron/capability-health/route.ts 每小时运行一次以刷新健康统计数据。

## 审计行动

能力.注册
已`deprecated`的功能
能力重新激活
能力.被猛拉（高风险）
能力.健康.降级