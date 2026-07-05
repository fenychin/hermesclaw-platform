# M5 已知验证缺口

> 日期：2026-07-05（M6 阶段更新）
> 阶段：M5 收尾补丁（问题 2 产出）

## 1. Capability Registry partial 状态端到端验证

### 缺口描述

`CapabilityBindingResolution.capabilityEffectiveStatus` 新增的 `"partial"` 枚举值，最初只在**单元测试层面**验证过（`capability-binding.test.ts` 中包含 3 个 partial 场景测试用例），尚未在真实 Next.js 运行时进程中完成端到端验证。

### 为什么不能在 tsx 脚本中验证

`capability-registry.ts` 的顶层静态 import 依赖 `@/lib/prisma` 路径别名，该别名仅在 Next.js (Turbopack/Webpack) 编译环境中可用。`tsx` 裸运行时无法解析 `@/` 别名，导致脚本在 import 阶段即失败。

### 当前验证覆盖程度（M6 更新后）

| 验证层级 | 内容 | 状态 |
|----------|------|------|
| TypeScript 类型编译期 | `"available" \| "partial" \| "unavailable" \| "unbound"` 枚举类型正确，所有返回路径一致 | ✅ 通过 |
| 单元测试（vitest + mock） | `capability-binding.test.ts` 中 3 个 partial 场景测试：hermes.memory / hermes.skill 返回 partial + reason，assert not equal to unavailable | ✅ 通过 |
| 端到端沙盒脚本 | `scripts/m5-e2e-sandbox-check.ts` 步骤 13 | ❌ 被跳过（@/ 别名限制） |
| **Next.js 进程内真实验证（M6 新增）** | `capability-partial-e2e.test.ts`（5 个用例）：在 apps/web vitest 配置下（正确解析 @/ 别名），创建真实 DB RuntimeBinding 记录 → 调用 resolveCapabilityBinding → 验证 partial + cron 降级逻辑 | ✅ **M6 已通过（5/5）** |
| 前端 UI 展示 | CapabilityPanel 组件对 `"partial"` 状态的视觉展示（黄/警示色） | ❌ 未实现 |

### M6 补测文件

- [capability-partial-e2e.test.ts](../apps/web/src/lib/server/__tests__/capability-partial-e2e.test.ts) — 5 个用例，全部通过
- 场景 A：`hermes.memory` 在有 RuntimeBinding + 健康 runtime 时应返回 `partial`
- 场景 B：`hermes.skill` 同理
- 场景 C：无 RuntimeBinding 时的降级行为（返回 unbound，不抛错）
- 场景 D：非 partial capability 在未绑定时返回 unbound
- 场景 E：cron 健康检查中 `partial ≠ downgrade` 逻辑验证

## 2. 前端 Capability Panel partial 状态展示

### 缺口描述

后端 `CapabilityBindingResolution.capabilityEffectiveStatus` 已支持 `"partial"` 枚举值，但前端 `CapabilityPanel` 未实现 `"partial"` 状态的视觉区分。

### 当前行为

前端仅展示了 `available`（绿色）/ `unavailable`（红色）/ `unbound`（灰色）三态。

### 建议方案

为 `"partial"` 添加**黄色/警示色**展示，可选附加 tooltip 显示 `reason` 字段内容。

### 补测计划

列为独立的小任务，M7+ 处理，不阻塞 M6 核心进度。

## 3. Session Adapter 端到端验证（@/ 别名相关）

### 缺口描述

`session-adapter.ts` 的 `openHermesSession` 函数内部使用 `await import` 加载 `@/lib/prisma` 和 `@/lib/logger`，这在 tsx 裸运行环境中同样无法解析。

### 补测计划

M7+ 阶段在 Next.js 进程中完成 `openHermesSession` → `sendMessage` → `closeHermesSession` 全链路验证（需真实 `hermes mcp serve` 的 MCP 子进程），不在 M6 范围内。

---

## 总结（M6 更新后）

| 序号 | 缺口 | 严重程度 | M6 前置 | 状态 |
|------|------|----------|---------|------|
| 1 | Capability Registry partial 端到端验证 | 中 | ✅ 是 | ✅ **M6 已解决** — `capability-partial-e2e.test.ts`（5/5 通过） |
| 2 | 前端 partial 状态展示 | 低 | ❌ 否 | 延后处理（M7+） |
| 3 | Session Adapter 端到端验证 | 中 | ✅ 是 | 延后（M7+，需真实 hermes mcp serve 进程） |
