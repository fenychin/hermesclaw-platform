# M5 已知验证缺口

> 日期：2026-07-05
> 阶段：M5 收尾补丁（问题 2 产出）

## 1. Capability Registry partial 状态端到端验证

### 缺口描述

`CapabilityBindingResolution.capabilityEffectiveStatus` 新增的 `"partial"` 枚举值，目前只在**单元测试层面**验证过（`capability-binding.test.ts` 中包含 3 个 partial 场景测试用例），尚未在真实 Next.js 运行时进程中完成端到端验证。

### 为什么不能在 tsx 脚本中验证

`capability-registry.ts` 的顶层静态 import 依赖 `@/lib/prisma` 路径别名，该别名仅在 Next.js (Turbopack/Webpack) 编译环境中可用。`tsx` 裸运行时无法解析 `@/` 别名，导致脚本在 import 阶段即失败。这是已知的环境限制，不值得为单个验证脚本配置独立的 tsconfig path mapping（会增加维护负担）。

### 当前验证覆盖程度

| 验证层级 | 内容 | 状态 |
|----------|------|------|
| TypeScript 类型编译期 | `"available" \| "partial" \| "unavailable" \| "unbound"` 枚举类型正确，所有返回路径一致 | ✅ 通过 |
| 单元测试 | `capability-binding.test.ts` 中 3 个 partial 场景测试：hermes.memory / hermes.skill 返回 partial + reason，assert not equal to unavailable | ✅ 通过（vitest） |
| 端到端沙盒脚本 | `scripts/m5-e2e-sandbox-check.ts` 步骤 13 | ❌ 被跳过（@/ 别名限制） |
| Next.js 进程内真实调用 | 在 Next.js dev/build 模式下调用 `/api/...` 路由并触发 `resolveCapabilityBinding` | ❌ 未执行 |
| 前端 UI 展示 | CapabilityPanel 组件对 `"partial"` 状态的视觉展示（黄/警示色） | ❌ 未实现 |

### 补测计划

**M6 阶段前置检查项**（必须在 M6 正式开工前完成）：

1. 在 Next.js 进程中启动一次完整的请求链路：创建含 `hermes.memory` capabilityKey 的 RuntimeBinding → 调用 `resolveCapabilityBinding("hermes.memory", wsId, { runtimePoolManager })` → 验证返回 `{ capabilityEffectiveStatus: "partial", reason: "..." }`
2. 调用 `/api/cron/capability-health` CRON 端点，验证 `"partial"` 状态的 capability 不被误降级为 `degraded`
3. 此验证不要求连接真实 Hermes Agent 子进程——使用 InMemoryMockProvisioner + mock RuntimePoolManager 即可完成

## 2. 前端 Capability Panel partial 状态展示

### 缺口描述

后端 `CapabilityBindingResolution.capabilityEffectiveStatus` 已支持 `"partial"` 枚举值，但前端 `CapabilityPanel`（`apps/web/src/app/(workspace)/industry-packs/page.tsx`）未实现 `"partial"` 状态的视觉区分。

### 当前行为

前端仅展示了 `available`（绿色）/ `unavailable`（红色）/ `unbound`（灰色）三态。`"partial"` 会被降级显示为空或默认态（因为不存在对应 case 分支）。

### 建议方案

为 `"partial"` 添加**黄色/警示色**展示（区别于 available 的绿色和 unavailable 的红色），可选附加 tooltip 显示 `reason` 字段内容。

### 补测计划

列为独立的小任务，可在 M6 或之后阶段处理，不阻塞 M6 核心进度。

## 3. Session Adapter 端到端验证（@/ 别名相关）

### 缺口描述

`session-adapter.ts` 的 `openHermesSession` 函数内部使用 `await import` 加载 `@/lib/prisma` 和 `@/lib/logger`，这在 tsx 裸运行环境中同样无法解析。E2E 验证脚本已跳过真实 `openHermesSession` 调用。

### 补测计划

M6 阶段在 Next.js 进程中完成 `openHermesSession` → `sendMessage` → `closeHermesSession` 全链路验证（使用 `hermes mcp serve` 的真实 MCP 子进程）。

---

## 总结

| 序号 | 缺口 | 严重程度 | M6 前置 | 状态 |
|------|------|----------|---------|------|
| 1 | Capability Registry partial 端到端验证 | 中 | ✅ 是 | 待 M6 补测 |
| 2 | 前端 partial 状态展示 | 低 | ❌ 否 | 延后处理 |
| 3 | Session Adapter 端到端验证 | 中 | ✅ 是 | 待 M6 补测 |
