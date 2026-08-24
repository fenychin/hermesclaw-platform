# 为行业包增加运行时 Effect（Adding a Pack Effect）

> 阶段：Phase 2~4（docs/pack-runtime-context-design.md §3/§5/§6）
> 目标读者：希望让行业包在安装/卸载时"整进整退"地挂载运行时副作用的接入方——技能执行器、Prompt 段、Dashboard、工作流钩子、Agent 绑定。
> 权威依据：[docs/pack-runtime-context-design.md](./docs/pack-runtime-context-design.md) 与 `packages/agent-os/src/sdk/pack-runtime-mounter.ts`。

运行时 Effect（`PackRuntimeEffect`）是行业包在 `manifest.yaml` 中以 `runtimeEffects` 段声明的可逆副作用：`installPack` 时挂载（mount），`uninstallPack`/`deactivatePack`/`rollbackPack` 时逆序卸载（unmount）。两个动作成对出现，保证副作用可回退。

---

## 0. 前提

- 已安装底座 `@orrix/agent-os`（构建产物在 `packages/agent-os/dist`）。挂载由 SDK 的 `mountPackEffects` 完成，无需直接触碰 `kernel`/`adapter` 内部。
- 底座 DB 已应用迁移 `20260824120000_p2_pack_runtime_effects`（`IndustryPackInstallation` 新增 `runtimeDisposers` / `runtimeMountedAt` / `runtimeUnmountedAt` 字段）。未应用时 `prisma migrate deploy` 同步。
- 三域红线：行业包（第三域）**只准** import 底座公开契约与 SDK，不得 import `kernel`/`adapter` 内部文件。

---

## 1. 认识 5 类 Effect

`PackRuntimeEffectTypeSchema` 定义了 5 个通用类型（`packages/agent-os/src/event-contracts/pack-runtime-effect.ts`）。类型必须是**通用操作**，行业语义通过 `skillId`/`workflowId` 等参数传递，禁止造行业专用类型（RT-503）：

| type | 参数 | 作用 | 路径约束 |
|---|---|---|---|
| `register-skill-executor` | `skillId`, `executor`, `description?` | 注册技能执行器 | `executor` 必须以 `./src/` 开头 |
| `register-prompt-section` | `sectionName`, `order`(-100~200), `contentFile`, `description?` | 注入 Prompt 段 | `contentFile` 必须以 `prompts/` 开头 |
| `register-dashboard` | `dashboardId`, `configFile`, `description?` | 挂载 Dashboard Schema | `configFile` 必须以 `dashboards/` 开头 |
| `register-workflow-hook` | `workflowId`, `hookPoint`(pre-execute/post-execute/on-error), `handler`, `description?` | 挂工作流钩子 | `handler` 必须以 `./src/` 开头 |
| `register-agent-binding` | `agentId`, `bindings{skills?,connectors?}`, `description?` | 绑定 Agent 到技能/连接器 | — |

---

## 2. 在 manifest 中声明

在行业包根目录的 `manifest.yaml` 增加 `runtimeEffects` 段（数组，挂载时按声明顺序执行）：

```yaml
# industry-packs/<my-industry>/manifest.yaml
runtimeEffects:
  - type: register-skill-executor
    skillId: quote-gen
    executor: ./src/handlers/quote-gen-executor.ts   # 必须 ./src/ 开头
    description: 报价生成技能执行器

  - type: register-prompt-section
    sectionName: my-industry-persona                 # ^[a-zA-Z0-9_-]+$
    order: 50                                        # -100 ~ 200
    contentFile: prompts/hermes.md                   # 必须 prompts/ 开头
    description: 行业人格 Prompt 段

  - type: register-dashboard
    dashboardId: my-industry-overview                # ^[a-zA-Z0-9_-]+$
    configFile: dashboards/overview.yaml             # 必须 dashboards/ 开头

  - type: register-workflow-hook
    workflowId: followup                            # ^[a-zA-Z0-9_-]+$
    hookPoint: pre-execute                          # pre-execute | post-execute | on-error
    handler: ./src/hooks/followup-pre.ts            # 必须 ./src/ 开头

  - type: register-agent-binding
    agentId: my-tracking-agent                      # ^[a-zA-Z0-9_-]+$
    bindings:
      skills: [quote-gen]
      connectors: [conn-crm, conn-email]
```

装载时 manifest 经 `IndustryPackManifestSchema` 强校验，任何字段不合规（含路径前缀）会拒绝挂载并抛错。

---

## 3. 安全红线（`assertEffectDomainBoundary` 最终拦截）

挂载前 mounter 会逐项扫描（先于任何 IO），以下是**一定失败**的写法（RT-101~105）：

- **路径穿越**：`../`、绝对路径、反斜杠（`packages/agent-os/src/sdk/pack-runtime-mounter.ts` 的 `PackEffectPathError`）。
- **未按前缀规约**：`executor`/`handler` 不以 `./src/` 开头，`contentFile` 不以 `prompts/` 开头，`configFile` 不以 `dashboards/` 开头（RT-102）。
- **Prompt 注入**：`prompts/hermes.md` 内容含 `ignore previous instructions` 等可疑模式（`PackEffectInjectionError`，RT-103）。
- **核心保留字段**：effect 内不得出现 `automationLevel:"L4"` / `escalationLevel:"L4"`，也不得在 workflow hook 上声明 `systemOverride:true` / `bypassGuard:true`（`PackEffectDomainBoundaryError`，RT-104/105）。这些是核心保留能力，行业包无权注入。

一旦命中，挂载失败会写 `pack.runtime.mount.failed` 审计并**逆序回滚已挂载项**。

---

## 4. 双轨生命周期

挂载不改变现有 DB 生命周期（install→installed→(deactivate/activate)→uninstall/rollback），只叠加 Runtime 轨：

| 生命周期函数 | DB 轨（不变） | Runtime 轨（新增） |
|---|---|---|
| `installPack` | 写库（Skill/Workflow/Connector/Agent + CapabilityVersion）→ `installed` | 顺序 `mountPackEffects` → 存 disposer 元数据到 `runtimeDisposers` + 写 `runtimeMountedAt` |
| `uninstallPack` | `deprecateCapability` 软废弃 → `uninstalled` | 逆序 `unmountPackEffects`（按 effectIndex）→ 清空 `runtimeDisposers` + 写 `runtimeUnmountedAt` |
| `deactivatePack` | 仅标 `deactivated` | 同 uninstall 的 Runtime 轨（卸载） |
| `activatePack` | 恢复 `installed` | 重新挂载 Runtime 轨 |
| `rollbackPack` | 现有回滚逻辑 | 先卸载当前，DB 回滚后可选重挂目标版本 |

> 中途失败（如第 3 个 effect 挂载报错）：逆序执行前 2 个 disposer → DB 轨回滚 → 状态置 `failed`（RT-201）。

---

## 5. 进程重启后的重建（`rehydrateWorkspaceRuntime`）

disposer 是函数引用，无法直接落库。DB 里只存元数据（`effectIndex` + `disposerId` + `mountedAt`）。进程重启后，`apps/web/src/lib/server/industry-pack-loader.ts` 的 `rehydrateWorkspaceRuntime` 会从 `runtimeDisposers` 元数据重新提取 `runtimeEffects` 并调用 `mountPackEffects` 恢复挂载（RT-205）；单条失败仅记录、不阻断整体；半挂载记录（有 disposer 无 effects）跳过避免空重建。

---

## 6. 审计留痕

每个 effect 的挂载/卸载/失败都会写入 `AuditLog`（§6.5），动作固定为：
`pack.runtime.mounted` / `pack.runtime.unmounted` / `pack.runtime.mount.failed`，字段含 `packId`、`effectType`、`effectIndex`、`traceId`。安装/卸载/激活/回滚入口会生成 `traceId` 贯穿 DB 轨与 Runtime 轨审计（RT-404）。

---

## 7. 校验与回归

- **行业无关性**：新增的 effect 类型必须是通用操作（register- 前缀），参数名不得含行业词根（RT-501/502/503）。提交时跑 `scripts/industry-agnostic-check.mjs`（`pnpm check:industry-agnostic`），`packages/agent-os` 内必须零命中行业专有名词（该检查已达成零豁免终态，无豁免清单，任何命中都会拦截）。
- **底座自包含**：跑 `scripts/base-standalone-check.mjs`（`pnpm check:base-standalone`），`packages/agent-os` 不得依赖 `apps/web` / Next.js。
- **回归**：涉改包测试必须全绿——契约 `pack-runtime-effect.test.ts`、kernel `pack-runtime-context.test.ts`、mounter `pack-runtime-mounter.test.ts`（含 RT-101~105 安全用例）、双轨集成 `industry-pack-loader.test.ts`。
- **真实链路**（可选，需真实 PG）：`apps/web/vitest.e2e.config.ts` 下运行 `install-chain-real.test.ts`（RL-1~RL-4），验证真实写库 + 真实挂载 + 重建 + 卸载清场。前置确保测试库已 `prisma migrate deploy`。

---

## 8. 故障排查

| 现象 | 可能原因 | 处置 |
|---|---|---|
| 挂载抛 `PackEffectPathError` | `executor`/`handler` 含 `../`、绝对路径或反斜杠 | 改为 `./src/...` 相对路径 |
| 挂载抛 `PackEffectInjectionError` | Prompt 内容命中注入模式 | 清理 `prompts/*.md` 中的可疑指令 |
| 挂载抛 `PackEffectDomainBoundaryError` | effect 声明了 L4 / systemOverride / bypassGuard | 移除核心保留字段 |
| 卸载后副作用仍在 | 未逆序执行 disposer / 重建数据缺失 | 检查 `runtimeDisposers` 元数据与实际挂载一致 |
| 重启后未恢复挂载 | 迁移未应用 / 半挂载记录被跳过 | `prisma migrate deploy`；确认 install 时写入了 disposer 元数据 |
| mounter 测试不通过 | 断言了行业专用 effect 类型前缀 | 改用通用 `register-*` 类型 + 参数传递行业语义 |

---

*本指南随 Phase 2~4 落地生成；以 `docs/pack-runtime-context-design.md` 为准。新增 effect 类型需先扩展 `pack-runtime-effect.ts` 的判别联合并补契约/内核/mounter 三层单测。*