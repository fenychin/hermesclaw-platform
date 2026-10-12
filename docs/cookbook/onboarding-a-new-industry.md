# 新行业包接入指南（Onboarding a New Industry Pack）

> 阶段：Phase 5 底座剥离准备（docs/pack-runtime-context-design.md）
> 目标读者：在 ORRIX 上新增一个行业（如外贸、医疗、教培）的接入方，按本指南完成行业包从创建到被底座识别的全流程。

行业包装载由底座 SDK（`@orrix/agent-os/sdk`）负责，行业包自身不依赖 `apps/web` 或 Next.js，可独立于底座发布、复用、挂载。本指南所有路径相对行业包根目录（如 `industry-packs/foreign-trade/`）。

---

## 0. 前提

- 已安装底座 `@orrix/agent-os`（构建产物在 `packages/agent-os/dist`，多入口见其 `package.json` 的 `exports`）。
- 三域边界（对照 `docs/pack-runtime-context-design.md`）：行业包属于第三域，**不得** import 底座内部实现（`kernel` / `adapter` 的内部文件），只允许 import 底座公开契约与 SDK。

---

## 1. 创建目录骨架

一个最小行业包至少包含 `manifest.yaml` 与若干资产目录：

```text
industry-packs/<my-industry>/
├── manifest.yaml          # 必填：行业包清单（metadata / agents / skills / workflows / connectors 声明）
├── agents/                # 可选：Agent 定义（agent-*.json 或 *.yaml）
├── skills/                # 可选：技能（*.yaml 元数据 + *.SKILL.md 内容）
├── prompts/               # 可选：系统提示词（*.system.md）
├── connectors/            # 可选：连接器（*.connector.yaml）与 mapping.yaml
├── workflows/             # 可选：工作流（每工作流一个目录，含 meta/dag/steps）
├── dashboards/            # 可选：看板（*.dashboard.yaml）
├── eval-rules/            # 可选：评测规则（*.eval.yaml）
├── schemas/               # 可选：行业实体 schema（*.schema.yaml / fields.yaml）
├── knowledge/             # 可选：知识库（*.md / index.yaml）
├── profiles/              # 可选：研究画像 profile（*.yaml）
├── scenarios/             # 可选：情景包（每个情景一个目录，含 scenario.yaml）
└── src/                   # 可选：行业包强类型逻辑（TypeScript）
    ├── handlers/          # 行业专属 handler（如 inquiry-handler.ts）
    ├── policy/            # 高危动作类型（critical-actions.ts）
    └── growth-*.ts        # 行业专属纯逻辑 / schema / 内容工厂
```

> 最简可识别：只要 `manifest.yaml` 合法，`loadIndustryManifest` 即可装载。其余资产按需补充。

---

## 2. 编写 manifest.yaml

`manifest.yaml` 由 SDK 的 `IndustryPackManifestSchema` 校验，字段缺失会被拒绝。参考最小示例（完整字段以 `packages/agent-os/src/event-contracts/industry-pack-manifest.ts` 为准）：

```yaml
# industry-packs/<my-industry>/manifest.yaml
manifestVersion: "1.0.0"
packId: "my-industry"                    # 全局唯一，行业无关命名
name: "我的行业"
version: "0.1.0"
metadata:
  category: "industry"
  description: "行业包接入示例"
agents: []                               # 或指定 agents/ 下的定义文件
skills: []                               # 或指定 skills/ 下的技能
workflows: []
connectors: []
dashboards: []
eval-rules: []
schemas: []
prompts: []
knowledge: []
profiles: []
scenarios: []
```

校验方式（纯 Node）：

```bash
node examples/standalone.mjs             # 若脚本针对该行业做了扩展校验，或：
node -e "import('./packages/agent-os/dist/sdk.mjs').then(()=>console.log('sdk 可加载'))"
```

---

## 3. 接入底座 SDK 加载

行业包只通过 SDK 的公开入口与底座交互：

```ts
import {
  loadIndustryManifest,
  loadIndustryWorkflows,
  loadIndustryWorkflowSteps,
  registerCriticalActionTypes,
  validateIndustryPackCompatibility,
} from "@orrix/agent-os/sdk"

// 1. 装载清单（强校验，非法即 reject）
const manifest = await loadIndustryManifest({
  dir: "industry-packs/my-industry",
  packId: "my-industry",
})

// 2. 注册高危动作类型（Hermes 控制平面据此做保守拦截，避免硬编码行业常量）
registerCriticalActionTypes("my-industry", ["execute-query", "push-notify"])

// 3. 兼容性检查（跨包版本一致性等）
const compat = await validateIndustryPackCompatibility(manifest)
```

> 三域红线：行业包不应直接调用 `@orrix/agent-os/kernel`、`@orrix/agent-os/adapter` 的内部实现；与底座的数据交互一律经 SDK 与 `@orrix/agent-os/event-contracts` 定义的事件契约。

---

## 4. 声明情景包（Scenario）

情景包声明能力组合，供底座按场景编排（参考 `industry-packs/foreign-trade/scenarios/*/scenario.yaml`）：

```yaml
# industry-packs/<my-industry>/scenarios/<scenario-id>/scenario.yaml
scenarioId: "quote-gen-v1"
name: "报价生成"
requiredAgents: ["agent-quote"]         # 映射到 agents/ 中定义的 agentId
requiresApproval: true                 # 高危动作强制人审
poweredBy: []
```

装载与引用由 `resolveScenarioPack` / `resolveScenarioRef`（由 SDK 导出）处理。

---

## 5. 编写行业包强类型逻辑（可选）

若行业需要跨链路共享的类型 / 纯逻辑 / 内容工厂，放入 `src/`，在 `manifest.yaml` 中声明其路径或由行业包自身接入层引用。三域归属：

- 纯逻辑 / 纯 schema / 内容工厂 → 放行业包 `src/`（Phase 5 已从底座剥离，见 `docs/phase-1-5-coupling-fix-plan.md`）。
- 跨行业通用逻辑 → 严禁下沉到底座，应作为独立通用资产维护，避免行业硬编码进入 `@orrix/agent-os`。

---

## 6. 校验与回归

- **行业无关性拦阻**：新增代码不得在 `packages/agent-os` 内引入任何行业专有名词；提交时跑 `scripts/industry-agnostic-check.mjs`。
- **底座自包含**：`packages/agent-os` 不得依赖 `apps/web` 或 Next.js；提交时跑 `scripts/base-standalone-check.mjs`。
- **回归**：行业包改动后执行 `pnpm --filter @orrix/agent-os test`，必须全绿方可合并。

---

## 7. 独立运行验证

底座不依赖任何宿主应用即可运行，回环基线：

```bash
cd packages/agent-os
pnpm build
pnpm example          # node examples/standalone.mjs
```

四个多入口（event-contracts / kernel / sdk / adapter）应全部 `[ok]`。行业包本身也可在纯 Node 环境调用 SDK 完成装载验证。

---

## 8. 故障排查

| 现象 | 可能原因 | 处置 |
|---|---|---|
| `loadIndustryManifest` 抛 zod 校验错误 | manifest 缺失必填字段 | 对照 `IndustryPackManifestSchema` 补齐字段 |
| 工作流装载失败 | `dag.yaml` / `steps.yaml` 结构不符 | 参考 `workflows/*/meta.yaml` 结构自查 |
| 高危动作未拦截 | 未调用 `registerCriticalActionTypes` | 在装载成功后注册 |
| 底座 import 报错 | 行业包 import 了底座内部实现 | 只经 SDK / 事件契约公开入口 |

---

*本指南随 Phase 5 底座剥离落地生成；新行业包接入以 `packages/agent-os/README.md` 与 `docs/pack-runtime-context-design.md` 为权威依据。*