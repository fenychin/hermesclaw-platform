# @orrix/agent-os

ORRIX AI Agent OS 底座统一发布包。将原五个 `@hermesclaw/*` 底座包源码合并为单一可发布作用域包：

| 子模块 | 入口 | 原包 |
| --- | --- | --- |
| 事件契约 | `@orrix/agent-os/event-contracts` | `@hermesclaw/event-contracts` |
| 控制内核 | `@orrix/agent-os/kernel` | `@hermesclaw/hermes-kernel` |
| 行业包 SDK | `@orrix/agent-os/sdk` | `@hermesclaw/industry-pack-sdk` |
| Edge 执行层 | `@orrix/agent-os/adapter` | `@hermesclaw/openclaw-adapter` |
| 运行时池 | `@orrix/agent-os/runtime-pool` | `@hermesclaw/hermes-runtime-pool` |

## 构建

```bash
pnpm --filter @orrix/agent-os build
```

产出 `dist/` 下的 ESM（`.mjs`）+ CJS（`.js`）+ 类型定义（`.d.ts`），通过多入口 `exports` 暴露。

## 使用

任意消费者（`apps/*`、其他 `packages/*`）按功能模块导入：

```ts
import { TaskEnvelopeSchema } from "@orrix/agent-os/event-contracts"
import { evaluateHarnessPlan } from "@orrix/agent-os/kernel"
import { compilePackManifest } from "@orrix/agent-os/sdk"
import { createExecutionEvent, emitEvent } from "@orrix/agent-os/adapter"
import { acquireLease } from "@orrix/agent-os/runtime-pool"
```

浏览器侧子入口：

```ts
import { createBrowserRuntime } from "@orrix/agent-os/adapter/browser"
```

策略 / 编排子入口：

```ts
import { enforceRole } from "@orrix/agent-os/kernel/policy"
import { planIntent } from "@orrix/agent-os/kernel/orchestration"
```

## 三域边界

`agent-os` 内部各子模块之间已改写为相对导入（消除对私有作用域的跨包依赖）。仍遵循三域原则：

- `kernel`（控制域）不得 import `adapter`（Edge 执行层），通过 `event-contracts` 介导通信。
- `adapter` 不得反向调用 `kernel` 内部实现。
- `sdk`（行业包层）仅依赖 `event-contracts`。

## 自检

```bash
pnpm --filter @orrix/agent-os test      # 单元测试
pnpm --filter @orrix/agent-os typecheck # tsc --noEmit
```