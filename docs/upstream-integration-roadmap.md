# 上游能力 15 项彻底打通路线图（Upstream Integration Roadmap v3）

> 配套规则：[AGENTS.md §12.2](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/AGENTS.md) + [CLAUDE.md §16.3](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/CLAUDE.md)
> 上轮决策：[docs/upstream-decisions.md #001](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/upstream-decisions.md) + **#002**（清单误差修正）+ **#003**（计划中，#1 Session 单列）
> 真相源：[docs/m11-staging-canary-report.md §C.9.1](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md)（行 850-866，等级仅 L0-L3，**无 L4**）+ [§L.9.1](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md) grep 实测（行 2543-2556）
> 报告位置：[docs/m11-staging-canary-report.md §N](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md)
> 状态：执行中（v3.44.02-dev 启动）
> 最后更新：2026-07-09
>
> **归档说明（Phase 5/6）**：本路线图为历史执行文档，文内引用的 `packages/openclaw-adapter`、`packages/hermes-kernel`、`packages/industry-pack-sdk`、`packages/hermes-runtime-pool` 源码路径自 Phase 5 起已并入单一底座伞包 `@orrix/agent-os`（对应子模块 `src/adapter/`、`src/kernel/`、`src/sdk/`、`src/runtime-pool/`，import 说明符 `@hermesclaw/*` → `@orrix/agent-os/*`）。本文保留历史包名以忠实记录彼时（进度收于 2026-07-09）的落地路径；迁移后的权威架构见 [CODE_WIKI.md §3](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/CODE_WIKI.md)。

---

## 0. 版本历史

| 版本 | 日期 | 关键变化 |
|------|------|----------|
| v1 | 2026-07-09 | 初始版，**15 项为自造清单**（6 项不在 §C.9 / 4 项漏列） |
| v2 | 2026-07-09 | 修正为 §C.9 实际 15 项；按 L0-L4 实现等级三档分组；补齐并行实现统一方向 |
| **v3（当前）** | 2026-07-09 | **v3.44.02-dev 二次修正**：等级降回 §C.9 原文（L0-L3，**删除 L4**）；三档重排为 **A9/B4/C2**；按 §C.9.1 逐字对齐 15 项归属与等级；删除「主要问题/差距」列改用「L.9.1 grep 实测 + 真实缺口」；删除虚假「与 §C.9 严格一致」声明 |

**v3 根因**：v2 误用 L4 等级（§C.9 原文仅 L0-L3）、误判 #15 MCP stdio 为 L3（应为 L2）、误判 #10/#11/#12 为 L1（应为 L2）、误写 #5/#11/#14 归属，导致三档分组错误（v2 为 A6/B5/C4）。v3 严格按 §C.9.1 逐字引用 + L.9.1 grep 实测修正。

---

## 1. 路线图目的

用户于 2026-07-09 提出："**已经列举出来 openclaw 和 Hermes 的 15 项功能，必须保障彻底打通可用。这才是我们站在巨人的肩膀上一起强大的根本。必须严格执行三域架构的最高规则。**"

本路线图（v3 二次修正版）把 §C.9.1 的 15 项实际能力按 **§C.9.1 原文 L0-L3 实现等级**（**§C.9 无 L4**，v2 误用 L4 已修正）进行三档分组，每项给出：
- 三域归属（Hermes / OpenClaw / Industry Pack，**逐字引用 §C.9.1**）
- 现状证据（文件路径 / 契约强度 / 实现等级）
- L.9.1 grep 实测（注意 L.9.1 编号与 §C.9 不同）
- 真实缺口
- 目标状态（升级到 L3+ 的最小闭环）
- 落地路径（L1-L5 UIRR 五层判定）
- 验收标准（e2e / 单元测试 / 业务脚本）
- 三域边界（哪些动作归哪个域）

**铁律**：每项落地动作必须严格执行三域架构，**禁止**任何 apps/web 业务代码直接 import 上游私有包；所有接入必须经由 `@orrix/agent-os/adapter` / `@orrix/agent-os/kernel` / `@orrix/agent-os/sdk` 公开 API（Phase 5 起原 `packages/openclaw-adapter` / `packages/hermes-kernel` / `packages/industry-pack-sdk` 并入伞包）。

---

## 2. 三档分组总览（基于 §C.9.1 最高 L 等级，等级仅 L0-L3）

> **关键修正**：§C.9.1 原文等级**仅 L0-L3，无 L4**（v2 误标 #9 ActionReceipt 为 L4 已降回 L3）。三档按每项的**最高 L 等级**归类。

| 档位 | 含义 | 数量 | 列表 |
|------|------|------|------|
| 🟢 **A 档 — 巩固 L3** | 最高等级已达 L3，强化 + 文档化 + 补齐缺口 | **9** | #2 Memory 自建 L3 / #3 Skills 调用 L3 / #4 Model Picker L3 / #5 Cron 系统级 L3 / #6 Kanban 后端 L3 / #7 多渠道通用后端 L3 / #8 ExecutionEvent Intel SSE L3 / #9 ActionReceipt L3 / #13 Connector Tools L3 |
| 🟡 **B 档 — 升级 L2 → L3** | 最高等级为 L2（Adapter 已存在），补齐到 L3 | **4** | #10 Device L2 / #11 MCP Registry L2 / #12 Gateway Session L2 / #15 MCP stdio L2 |
| 🔴 **C 档 — 从 ≤L1 开始打通** | 最高等级 ≤L1，从头接入或显式声明放弃 | **2** | #1 Session L1 / #14 Supermemory L0 |

**A 9 + B 4 + C 2 = 15 项**，与 §C.9.1 原文 15 项**数量对齐**（OpenClaw 7 项 + Hermes 8 项 = 15 项）。

> **不再声称**「与 §C.9 严格一致」——本文件尽力逐字对齐 §C.9.1 原文，但仍以 §C.9.1 原文为最终真相源；任何引用必须以 [m11 §C.9.1 行 850-866](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md) 为准。

---

## 3. A 档 — 巩固 L3（9 项）

A 档的目标是**让已达到 L3 的能力真正可用**，不新增能力，只补齐**回归测试 + 业务调用样例 + 异常路径 + 真实缺口**。

### A.1 #2 Memory 检索/写入（L3 自建 + L1 原生占位）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（自建）+L1（Hermes 原生占位）|
| L.9.1 grep 实测 | L.9.1 #9：MemoryRevision 模型+契约+UI ✅。**§C.9 偏保守**（实际比 §C.9 描述更完整）|
| 真实缺口 | (1) `hermes-kernel` 仅 Prisma 薄封装；(2) 无 topK；(3) §C.9 称 MemoryRevision 未契约化（L.9.1 实测已存在，需复核）|
| 目标状态 | (1) `packages/hermes-kernel/src/memory/` 建立完整封装；(2) `topK` 参数契约化；(3) MemoryRevision 写入 `packages/event-contracts` |
| 落地路径（L1-L5） | L2 + L4 联合（Harness 治理对象 + Hermes kernel 封装）|
| 验收标准 | (1) 单测覆盖 `store` / `retrieve` 4 类操作；(2) e2e 真实 HTTP 调用（参考 `/api/memory` 路由）；(3) 业务调用样例 ≥1 |
| 三域边界 | 记忆存储/检索是 Hermes；记忆 IO 是 OpenClaw Adapter；行业记忆是 Industry Pack |
| 责任模块 | `packages/hermes-kernel/src/memory/`（owner） |
| 优先级 | P0 |

### A.2 #3 Skills 调用（L3 自建 workflow+intel + L1 原生占位）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes + Industry Pack**（§C.9.1 原文逐字）|
| 契约强度 | **弱**（§C.9.1 原文标注「弱」，§3.1/§3.2 无专门条目）|
| §C.9.1 等级 | L3（自建 workflow+intel）+L1（Hermes 原生占位）|
| L.9.1 grep 实测 | **注意**：L.9.1 #10 是「Skills 自学习沉淀」**独立能力**（LearnedSkillDraft 模型 ✅ + approve/reject API ✅ + 页面不存在），与 §C.9 #3「Skills 调用」**不是同一项**。§C.9 #3 仅指调用链 L3 |
| 真实缺口 | (1) 6 套标准 skill YAML（§3.2.1 v3.16.00-dev）需自动注册到 CapabilityRegistry；(2) `StepRun.capabilityId` 统计准确（§5.3）|
| 目标状态 | (1) 6 套 skill 装载时自动注册到 `CapabilityRegistry`（§3.1.1）；(2) `StepRun.capabilityId` 统计准确（§5.3）|
| 落地路径（L1-L5） | L1 Industry Pack 优先（不改 skill 实现）|
| 验收标准 | (1) 新装载行业包自动注册 skill；(2) `prisma.seed-skills.ts` 中 6 套 skill 在 `Capability` 表存在；(3) StepRun 统计准确 |
| 三域边界 | Skill 资产属 Industry Pack；Skill 编排属 Hermes；Skill 执行 IO 属 OpenClaw |
| 责任模块 | `prisma/seed-skills.ts` + `packages/industry-pack-sdk/`（owner） |
| 优先级 | P1 |

### A.3 #4 Model Picker / Provider 路由（L3 简化实现）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（简化实现，未接 Hermes 400+ Catalog）|
| L.9.1 grep 实测 | L.9.1 #11：**4 provider ✅**（非 v2 误称的「2 个」）+ **`/api/models` ✅ 已存在**（非 v2 误称的「不存在」）+ `/settings/models` UI 不存在。**§C.9 偏保守** |
| 真实缺口 | (1) §C.9 称「未接 Hermes 400+ Catalog」；(2) `/settings/models` UI 不存在；(3) **禁止** skill executor 自建 LLM HTTP 客户端 |
| 目标状态 | (1) Provider 列表扩展到 ≥10 个；(2) 接入 Hermes 400+ Catalog；(3) 新增 `/settings/models` UI；(4) **禁止** skill executor 自建 LLM HTTP 客户端 |
| 落地路径（L1-L5） | L5 直接复用 + 强制约束 + L3 上游扩展 |
| 验收标准 | (1) grep `apps/web/src/lib/server/agent-runtime/` 无裸 `fetch` / `axios` 调用 LLM；(2) 单元测试覆盖模型选择策略；(3) 失败时统一 `db-fallback` |
| 三域边界 | 模型选择策略是 Hermes；HTTP 封装是 OpenClaw Adapter；行业 prompt 是 Industry Pack |
| 责任模块 | `apps/web/src/lib/server/llm-provider.ts` + `apps/web/src/app/api/models/route.ts`（owner） |
| 优先级 | P1 |

### A.4 #5 Cron 任务系统级（L3 系统级 + L0 用户级）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes（推导）**（§C.9.1 原文逐字，**非 v2 误称的「Hermes+Governance」**）|
| 契约强度 | **未定义**（§C.9.1 原文标注，§3.1/§3.2 无条目）|
| §C.9.1 等级 | L3（系统级）+L0（用户级）|
| L.9.1 grep 实测 | L.9.1 #12：`/api/hermes/cron` 系统 ✅ + 用户级 `/api/cron/jobs` 不存在。**§C.9 准确** |
| 真实缺口 | (1) M11.3 Phase 0 已删除 B 套 `/api/hermes/cron` 与 `/settings/cron`；(2) 用户级 `/api/cron/jobs` 不存在；(3) 8 模板的 `targetWorkflowTemplateId` 关联真实 WorkflowRun（M.8 遗留）|
| 目标状态 | (1) 用户级 cron API 落地；(2) 8 模板可触发真实 WorkflowRun；(3) 升级 cron 解析到 `cron-parser` npm 包 |
| 落地路径（L1-L5） | L1 Industry Pack + L2 Harness 治理对象 |
| 文件位置 | `apps/web/src/lib/server/scheduler/` |
| 验收标准 | (1) 用户级 `/api/cron/jobs` 路由工作；(2) 8 模板可触发真实 WorkflowRun；(3) 复杂 cron 表达式（`0 9 * * 1-5`）正确解析 |
| 三域边界 | Cron tick 是 OpenClaw；Cron 策略是 Hermes；Cron 模板是 Industry Pack |
| 责任模块 | `apps/web/src/lib/server/scheduler/`（owner） |
| 优先级 | P1（系统级已 L3，用户级缺口需补齐）|

### A.5 #6 Kanban 后端（L3 后端 + L0 前端 Kanban UI）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（后端）+L0（前端 Kanban UI）|
| L.9.1 grep 实测 | L.9.1 #14：`/api/orchestration/[sessionId]/kanban` ✅ + `agents/kanban/page-client.tsx` ✅ **已存在**（非 v2 误称的「路由不存在」）。**§C.9 偏保守** |
| 真实缺口 | (1) §C.9 称前端 Kanban UI L0，但 L.9.1 实测 `agents/kanban/page-client.tsx` 已存在，需复核 §C.9 是否过时；(2) 卡片拖拽 + SSE 实时更新待验收 |
| 目标状态 | (1) 复核 §C.9 vs L.9.1 差异；(2) 巩固 `/api/orchestration/[sessionId]/kanban` + `agents/kanban/page-client.tsx`；(3) 卡片拖拽 + SSE 实时更新 |
| 落地路径（L1-L5） | L1 复用 OrchestrationSession + L5 直接构建 |
| 文件位置 | `apps/web/src/app/(workspace)/workflows/[id]/kanban/` + `apps/web/src/app/agents/kanban/` |
| 验收标准 | (1) `/api/orchestration/[sessionId]/kanban` 路由工作；(2) `agents/kanban/page-client.tsx` 渲染正常；(3) 卡片拖拽 + 列状态切换；(4) SSE 实时更新 |
| 三域边界 | Kanban UI 是 Hermes 可视化；后端是 Hermes 编排；行业 Kanban 模板是 Industry Pack |
| 责任模块 | `apps/web/src/app/(workspace)/workflows/[id]/kanban/` + `apps/web/src/app/agents/kanban/`（owner） |
| 优先级 | P2（后端已 L3，前端 L.9.1 实测已存在，需复核 §C.9）|

### A.6 #7 多渠道消息通用后端（L3 通用后端 + L2 私有 IM + L0 前端）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（通用后端）+L2（私有 IM）+L0（前端）|
| L.9.1 grep 实测 | L.9.1 #1：`ChannelConfigAdapter` ✅ + 6 单测 ✅ + 3 TS2554 错误。**§C.9 偏保守**（实际比 §C.9 更完整）|
| 真实缺口 | (1) 飞书/企业微信私有 IM 仍 L2；(2) 前端 L0；(3) 两套并行实现（channel-config vs email/http-connector）未统一（§C.9.2 强制约束）|
| 目标状态 | (1) 统一两套到 CapabilityRegistry（A 套 channel registry + B 套 connector executor）；(2) 飞书 MCP 接入；(3) 企业微信 MCP 接入；(4) 前端补齐 |
| 落地路径（L1-L5） | L3 在 `packages/openclaw-adapter/src/channel/` 封装 + L2 治理对象桥接 |
| 文件位置 | `packages/openclaw-adapter/src/channel/` + `apps/web/src/lib/server/connectors/` |
| 验收标准 | (1) 两套并行实现统一到 CapabilityRegistry（§3.1.1）；(2) 飞书 MCP 接入；(3) 企业微信 MCP 接入；(4) 至少 1 个真实业务调用方；(5) 前端组件可见 |
| 三域边界 | 多渠道是 OpenClaw；多渠道策略是 Hermes；行业多渠道是 Industry Pack |
| 责任模块 | `packages/openclaw-adapter/src/channel/`（owner） |
| 优先级 | P0（§C.9 识别的并行问题） |

### A.7 #8 ExecutionEvent Intel SSE（L3 契约+Intel SSE + L2 通用 Adapter + L1 真实 WebSocket）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（契约+Intel SSE）+L2（通用 Adapter）+L1（真实 WebSocket）|
| L.9.1 grep 实测 | （L.9.1 未单列此项实测，参考 §C.9.1 原文）|
| 真实缺口 | (1) 标准 ExecutionEvent 事件族（`run.*` / `tool.*`）通用 Adapter 仍 L2，无生产调用方；(2) 真实 WebSocket 仅 L1；(3) Mock 仍活跃 |
| 目标状态 | (1) 补齐 `run.*` / `tool.*` SSE 通道；(2) `ExecutionEventAdapter` 接生产调用方；(3) 真实 WebSocket 升级到 L3 |
| 落地路径（L1-L5） | L3 在 `packages/openclaw-adapter/src/event-stream/` 封装 |
| 文件位置 | `packages/openclaw-adapter/src/event-stream/` |
| 验收标准 | (1) `run.*` / `tool.*` SSE 通道工作；(2) `ExecutionEventAdapter` 至少 1 个生产调用方；(3) `classifyEventError()` 错误归一化 |
| 三域边界 | Event 流是 OpenClaw；Event 路由是 Hermes；行业 Event 是 Industry Pack |
| 责任模块 | `packages/openclaw-adapter/src/event-stream/`（owner） |
| 优先级 | P1（Intel SSE 已 L3，通用 Adapter 待升级）|

### A.8 #9 ActionReceipt 回执（L3 最完整，3 个真实 callsite）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | **L3（最完整，3 个真实 callsite）—— §C.9 原文为 L3，不是 L4** |
| L.9.1 grep 实测 | L.9.1 #5：3 个真实连接器+校验全实现。**L.9.1 称「L4」但 §C.9 原文为 L3，以 §C.9 为准**（§C.9 无 L4 等级）|
| 真实缺口 | (1) §C.9 称「最完整」但仅 L3；(2) 文档化不足 |
| 目标状态 | (1) 文档化现有完整性校验流程；(2) 补齐单元测试覆盖完整性校验 4 类错误 |
| 落地路径（L1-L5） | L5 巩固 + 文档化 |
| 验收标准 | (1) 文档含 3 个 callsite 的触发链；(2) 单元测试覆盖 storeReceipt 完整性校验 |
| 三域边界 | ActionReceipt 是 OpenClaw 唯一真相源；引用方是 Hermes |
| 责任模块 | `apps/web/src/lib/server/audit.ts` + `connectors/`（owner） |
| 优先级 | P2（已 L3 最完整，仅文档化）|

### A.9 #13 Connector Tools（L3 email/http/openclaw-gateway + 两套并行风险）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L3（email/http/openclaw-gateway）+两套并行风险 |
| L.9.1 grep 实测 | L.9.1 #3：`connectors.ts` schema 统一 ✅ + `/api/openclaw/tools/[id]` 不存在。**§C.9 准确** |
| 真实缺口 | (1) §C.9 原文**无** v2 误加的「L0（终端/代码执行器）」子状态；(2) 两套并行风险（§C.9.2 强制约束）；(3) `/api/openclaw/tools/[id]` 路由不存在 |
| 目标状态 | (1) 巩固 email/http/openclaw-gateway；(2) 契约 schema 统一（基于 §3.1.1 CapabilityRegistration）；(3) 新增 `/api/openclaw/tools/[id]` 路由 |
| 落地路径（L1-L5） | L5 巩固 + L2 治理对象补强 |
| 验收标准 | (1) email/http/openclaw-gateway 全部经 CapabilityRegistry；(2) `/api/openclaw/tools/[id]` 路由可查可调 |
| 三域边界 | Connector Tools 是 OpenClaw；Connector 策略是 Hermes；行业 Connector 是 Industry Pack |
| 责任模块 | `packages/openclaw-adapter/src/tools/` + `apps/web/src/app/api/openclaw/tools/`（owner） |
| 优先级 | P1 |

---

## 4. B 档 — 升级 L2 → L3（4 项）

B 档的目标是**让已有 L2 Adapter 真正有业务调用方**，**严格走 L3 路径**（在 `packages/openclaw-adapter` / `packages/hermes-kernel` 中写版本锁定 + 错误归一化层 + 接入生产调用方）。

> **v3 关键修正**：v2 将 #10/#11/#12 误标为 L1，#15 误标为 L3 放入 A 档。§C.9.1 原文均为 L2，全部归入 B 档。

### B.1 #10 Device/Node 配对（L2 Adapter + L0 API/前端/测试）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 中（§4.1 第 4 行；§3.1 无条目）|
| §C.9.1 等级 | L2（Adapter）+L0（API/前端/测试）|
| L.9.1 grep 实测 | L.9.1 #6：`DevicePairingAdapter` ✅ + `/api/devices` 不存在 + 无 Prisma 模型。**§C.9 准确** |
| 真实缺口 | (1) §C.9 称 L2，v2 误标 L1；(2) `/api/devices` 不存在；(3) 无 Prisma 模型；(4) 无前端/测试 |
| 目标状态 | (1) Prisma model `Device` 落地；(2) `/api/devices` 路由工作；(3) 至少 1 个真实业务调用方；(4) 前端组件可见 |
| 落地路径（L1-L5） | L3 在 `packages/openclaw-adapter/src/device/` 封装 + 应用层补齐 |
| 文件位置 | `packages/openclaw-adapter/src/device/` + `apps/web/src/app/api/devices/` |
| 验收标准 | (1) Prisma model `Device` 落地；(2) `/api/devices` 路由工作；(3) 至少 1 个真实业务调用方；(4) 前端组件可见 |
| 三域边界 | 设备 IO 是 OpenClaw；设备策略是 Hermes；行业设备是 Industry Pack |
| 责任模块 | `packages/openclaw-adapter/src/device/`（owner） |
| 优先级 | P1 |

### B.2 #11 MCP Server Registry（L2 两个 Adapter + L0 API/前端/打通）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw + Hermes**（§C.9.1 原文逐字，**非 v2 误称的「OpenClaw+Governance」**）|
| 契约强度 | **未定义**（§C.9.1 原文标注，§3.1/§3.2 无专门条目）|
| §C.9.1 等级 | L2（两个 Adapter）+L0（API/前端/打通）|
| L.9.1 grep 实测 | L.9.1 #7：`MCPRegistryAdapter` 6 方法 ✅ + 单测 ✅ + `/api/mcp/servers` 不存在。**§C.9 准确** |
| 真实缺口 | (1) §C.9 称 L2，v2 误标 L1；(2) §C.9 称归属 OpenClaw+Hermes，v2 误写 OpenClaw+Governance；(3) 与 Capability Registry 未打通；(4) `/api/mcp/servers` 不存在；(5) MCP 概念并行（§C.9.2 强制约束：A 套 Registry vs B 套 Client）|
| 目标状态 | (1) 打通到 `capability-registry.ts`（§3.1.1）；(2) 新增 `/api/mcp/servers` 路由；(3) 前端组件可见；(4) MCP Registry（A 套治理）与 MCP Client（B 套执行，#15）边界清晰 |
| 落地路径（L1-L5） | L3 在 `packages/openclaw-adapter/src/mcp/` 封装 + 治理层打通 |
| 文件位置 | `packages/openclaw-adapter/src/mcp/` + `apps/web/src/app/api/mcp/servers/` |
| 验收标准 | (1) 与 Capability Registry 双向打通；(2) `/api/mcp/servers` 路由可查可调；(3) 至少 1 个真实业务调用方 |
| 三域边界 | MCP Registry 是 OpenClaw+Hermes 治理面；MCP Client（#15）是 OpenClaw 执行面；不可混为一谈（§C.9.2 强制约束）|
| 责任模块 | `packages/openclaw-adapter/src/mcp/` + `apps/web/src/app/api/mcp/servers/`（owner） |
| 优先级 | **P0（首条任务 / W1 启动）** |

### B.3 #12 Gateway Session 路由（L2 CLI Bridge）

| 字段 | 内容 |
|------|------|
| 三域归属 | **OpenClaw**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L2（CLI Bridge）|
| L.9.1 grep 实测 | （L.9.1 未单列此项实测，参考 §C.9.1 原文）|
| 真实缺口 | (1) §C.9 称 L2，v2 误标 L1；(2) CLI bridge 不支持重订订阅；(3) 无 Session 对象模型 |
| 目标状态 | (1) CLI bridge 升级支持重订订阅；(2) 引入 Session 对象模型契约化；(3) 至少 1 个真实业务调用方 |
| 落地路径（L1-L5） | L3 在 `packages/openclaw-adapter/src/gateway/` 封装 |
| 文件位置 | `packages/openclaw-adapter/src/gateway/` |
| 验收标准 | (1) CLI bridge 支持重订订阅；(2) Session 对象模型契约化；(3) 至少 1 个真实业务调用方 |
| 三域边界 | Gateway 是 OpenClaw 唯一执行入口；Session 模型是 Hermes 真相源 |
| 责任模块 | `packages/openclaw-adapter/src/gateway/`（owner） |
| 优先级 | P1 |

### B.4 #15 MCP Server 暴露（stdio）（L2 Runtime Pool + MCP stdio 客户端）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes Runtime Pool**（§C.9.1 原文逐字）|
| 契约强度 | 中（§6.1 目标）|
| §C.9.1 等级 | **L2（Runtime Pool + MCP stdio 客户端）—— §C.9 原文为 L2，不是 v2 误标的 L3** |
| L.9.1 grep 实测 | L.9.1 #13：MCP Server 模型 ✅ + Runtime Pool 已打通。**§C.9 偏保守**（实际比 §C.9 描述更完整，但 §C.9 原文仍标 L2）|
| 真实缺口 | (1) §C.9 称 L2，v2 误标 L3 放入 A 档；(2) ephemeral 模式未实现（§3.6 Phase 2）；(3) 默认 NoopAuditLogWriter |
| 目标状态 | (1) 实现 ephemeral 模式（§3.6 Phase 2）；(2) NoopAuditLogWriter 替换为真实审计写入；(3) 单元测试覆盖 4 类 MCP 错误 |
| 落地路径（L1-L5） | L5 巩固 + L3 上游扩展 |
| 验收标准 | (1) ephemeral 模式可启动/退出；(2) AuditLog 真实写入；(3) `mcpCall` / `mcpList` 错误归一化 |
| 三域边界 | MCP Server 本身属上游 Hermes Agent；ephemeral 模式是 Hermes 编排；MCP 调用审计是 Hermes 治理 |
| 责任模块 | `packages/hermes-runtime-pool/src/mcp/`（owner） |
| 优先级 | P1 |

---

## 5. C 档 — 从 ≤L1 开始打通（2 项）

C 档的目标是**最高等级 ≤L1 的能力从头接入**，但要严格走 §12.4 自研豁免 4 条硬门槛（**先 UIRR 决策 → 后写代码**）。

> **v3 关键修正**：v2 将 C 档列为 4 项（含 #3 Skills 自学习沉淀 / #5 Cron 用户级 / #6 Kanban UI / #14 Supermemory）。v3 修正后：
> - #3 Skills 自学习沉淀：L.9.1 #10 实测 LearnedSkillDraft 模型 ✅ + approve/reject API ✅ 已存在，**非 §C.9 #3「Skills 调用」**，单列决策；
> - #5 Cron 用户级：§C.9 #5 最高等级为 L3（系统级），归入 A.4；
> - #6 Kanban UI：§C.9 #6 最高等级为 L3（后端），归入 A.5；
> - C 档仅剩 #1 Session L1 + #14 Supermemory L0。

### C.1 #1 Session 会话循环（L1 代码占位）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes**（§C.9.1 原文逐字）|
| 契约强度 | 强 |
| §C.9.1 等级 | L1（代码占位）|
| L.9.1 grep 实测 | （L.9.1 未单列此项实测，参考 §C.9.1 原文）|
| 真实缺口 | (1) §C.9 称 L1 代码占位；(2) 无生产调用链；(3) 两套并行实现需统一；(4) 与 §3.6 v3.43.00-dev Session 三表拆分有重叠 |
| 目标状态 | (1) 统一两套并行实现；(2) 接入生产调用链；(3) 与 §3.6 Session 三表（UI Session / HermesCognitiveSession / OpenClawDeliverySession / WorkflowSession）对齐 |
| 落地路径（L1-L5） | L4 Hermes kernel 封装 + L3 上游扩展 |
| 文件位置 | `packages/hermes-kernel/src/session/` |
| 验收标准 | (1) 两套并行实现统一；(2) 至少 1 个真实业务调用方；(3) Session 三表边界清晰 |
| 三域边界 | Cognitive Session 是 Hermes；Delivery Session 是 OpenClaw；Workflow Session 是 Hermes 编排 |
| 责任模块 | `packages/hermes-kernel/src/session/`（owner） |
| 优先级 | P2（待 [upstream-decisions.md #003] 决策单列）|

### C.2 #14 Supermemory session-level ingest（L0 / 0%）

| 字段 | 内容 |
|------|------|
| 三域归属 | **Hermes**（§C.9.1 原文逐字，**非 v2 误称的「Hermes（推断）」**）|
| 契约强度 | **未定义**（§C.9.1 原文标注，§10.3 明确 0% 实现）|
| §C.9.1 等级 | L0（0% 实现）|
| L.9.1 grep 实测 | L.9.1 #15：全仓库无任何代码证据。**§C.9 准确** |
| 真实缺口 | (1) §C.9 称归属 Hermes，v2 误写「Hermes（推断）」；(2) 全仓库无任何代码证据；(3) 上游 Hermes 尚未暴露 memory MCP 工具 |
| 目标状态 | (1) 短期监控上游；(2) 中期准备封装层；(3) 长期上游 release 后接入 |
| 落地路径（L1-L5） | L4 在 `packages/hermes-kernel/src/memory/super/` 准备封装层（占位实现）|
| 文件位置 | `packages/hermes-kernel/src/memory/super/` |
| 验收标准 | (1) 占位接口 `memorySessionIngest()` 落地；(2) `isSupermemoryAvailable()` 探测上游；(3) 退出条件：上游 release |
| 三域边界 | Supermemory 是 Hermes 编排；MCP 工具是上游 Hermes Agent；行业 memory 是 Industry Pack |
| 责任模块 | `packages/hermes-kernel/src/memory/super/`（owner） |
| 优先级 | P3（依赖上游 release） |

---

## 6. 执行甘特图（v3.44.02-dev → v3.46）

> **v3 调整**：按新的 A9/B4/C2 三档分组重排。B 档首条 P0 仍为 #11 MCP Registry。

| 周次 | A 档（9 项）| B 档（4 项）| C 档（2 项）|
|------|--------------|--------------|--------------|
| **W1（7/9-7/15）** | A.1 Memory topK + A.8 ActionReceipt 文档化 | **B.2 MCP Registry 打通（首条 P0）** | C.2 Supermemory 占位（仅监控） |
| **W2（7/16-7/22）** | A.2 Skills 注册 + A.3 Provider 扩展 + A.4 Cron 用户级 | B.1 多渠道统一（A.6 关联）+ B.4 MCP stdio ephemeral 模式 | C.1 Session 会话循环统一（待 #003 决策） |
| **W3（7/23-7/29）** | A.5 Kanban 复核 + A.6 多渠道通用后端巩固 + A.7 ExecutionEvent 通用 Adapter 接生产 | B.3 Gateway Session 路由 | — |
| **W4（7/30-8/5）** | A.9 Connector Tools 契约统一 + `/api/openclaw/tools/[id]` 路由 | B.1 Device 配对补齐 | — |
| **W5（8/6+）** | 全部 A 档关闭验收 | 全部 B 档关闭验收 | UIRR 制度月审（§12.8） |
| **W6+** | 月审 + CI 守卫补齐 | 月审 + CI 守卫补齐 | 季度复审 |

---

## 7. 三档分组 vs §C.9.1 状态对照（v3 逐字对齐）

> **v3 关键修正**：所有等级以 §C.9.1 原文为准（L0-L3，**无 L4**）。v2 误标的等级已在「v2 误标」列标注。

| # | 能力 | §C.9.1 三域归属 | §C.9.1 契约强度 | §C.9.1 等级（原文）| v2 误标 | 本路线档位 | 升级目标 |
|---|------|----------------|----------------|------------------|---------|------------|----------|
| 1 | Session 会话循环 | Hermes | 强 | L1（代码占位）| — | C.1 | L1 → L3 |
| 2 | Memory 检索/写入 | Hermes | 强 | L3（自建）+L1（原生占位）| — | A.1 | 巩固 L3 + 补 topK/MemoryRevision |
| 3 | Skills 调用 | Hermes+Industry Pack | **弱** | L3（自建 workflow+intel）+L1（原生占位）| v2 误拆「自学习沉淀 L0」 | A.2 | 巩固 L3 |
| 4 | Model Picker | Hermes | 强 | L3（简化实现，未接 Hermes 400+ Catalog）| v2 误称「2 provider / 无 /api/models」 | A.3 | 巩固 L3 + 扩展 Provider |
| 5 | Cron 任务（用户级）| **Hermes（推导）** | 未定义 | L3（系统级）+L0（用户级）| v2 误称归属「Hermes+Governance」 | A.4 | 巩固 L3 + 补用户级 |
| 6 | Kanban 多 Agent 协作 | Hermes | 强 | L3（后端）+L0（前端 Kanban UI）| v2 误称「路由不存在」 | A.5 | 巩固 L3 + 复核前端 |
| 7 | 多渠道消息 | OpenClaw | 强 | L3（通用后端）+L2（私有 IM）+L0（前端）| — | A.6 | 巩固 L3 + 补私有 IM/前端 |
| 8 | ExecutionEvent 流 | OpenClaw | 强 | L3（契约+Intel SSE）+L2（通用 Adapter）+L1（真实 WebSocket）| v2 误标「L3+L1+L0」 | A.7 | 巩固 L3 + 升级 Adapter/WebSocket |
| 9 | ActionReceipt 回执 | OpenClaw | 强 | **L3（最完整，3 个真实 callsite）** | **v2 误标 L4** | A.8 | 巩固 L3 + 文档化 |
| 10 | Device/Node 配对 | OpenClaw | 中 | L2（Adapter）+L0（API/前端/测试）| v2 误标 L1 | B.1 | L2 → L3 |
| 11 | MCP Server Registry | **OpenClaw+Hermes** | 未定义 | L2（两个 Adapter）+L0（API/前端/打通）| v2 误标 L1 + 误写归属「OpenClaw+Governance」 | B.2（首条 P0） | L2 → L3 |
| 12 | Gateway Session 路由 | OpenClaw | 强 | L2（CLI Bridge）| v2 误标 L1 | B.3 | L2 → L3 |
| 13 | Connector Tools | OpenClaw | 强 | L3（email/http/openclaw-gateway）+两套并行风险 | v2 误加「L0（终端/代码执行器）」 | A.9 | 巩固 L3 + 契约统一 |
| 14 | Supermemory session-level ingest | **Hermes** | 未定义 | L0（0% 实现）| v2 误写归属「Hermes（推断）」 | C.2 | 监控 + 占位 |
| 15 | MCP Server 暴露（stdio）| Hermes Runtime Pool | 中 | **L2（Runtime Pool + MCP stdio 客户端）** | **v2 误标 L3（A 档）** | B.4 | L2 → L3 |

> **注**：本表已**删除** v2 末尾的「与 §C.9 严格一致」虚假声明。本表尽力逐字对齐 §C.9.1 原文，最终真相源以 [m11 §C.9.1 行 850-866](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md) 为准。L.9.1 grep 实测编号与 §C.9 不同，详见各分项卡片。

---

## 8. 跟踪与验收

### 8.1 每个能力的状态机

```
[未启动] → [UIRR 已审查] → [实现中] → [单元测试通过] → [e2e 通过] → [业务调用样例] → [关闭]
```

每个状态变更需写入本文档对应章节，附 commit hash。

### 8.2 每周汇报节奏

- **每周一**：在 m11-staging-canary-report.md §N 追加本周进展
- **每月 1 号**：OWNER 抽样审计上月 PR，统计上游复用率与自研比例
- **季度复审**：本路线图完成度自评，决定是否升级为上游 PR

### 8.3 关闭标准

每项能力**必须**同时满足：
1. ✅ 单元测试 100% 覆盖（含错误路径）
2. ✅ e2e 真实 HTTP 验证（不仅是直接函数调用）
3. ✅ 业务调用样例（至少 1 个真实业务场景）
4. ✅ 审计动作 100% 覆盖（若涉及物理写）
5. ✅ 三域边界清晰（无 apps/web → src 跨包引用）
6. ✅ 文档化（UIRR 决策表 + 退出条件）

---

## 9. 与 AGENTS.md / CLAUDE.md 的一致性

| 本文件 | 配套规则 |
|--------|----------|
| §2 三档分组（A9/B4/C2）| AGENTS.md §12.2.2（注：AGENTS.md §12.2.2 仍为旧版 A6/B5/C4，待同步修正）|
| §3 A 档打通（9 项）| AGENTS.md §12.2.1 L3 标记的能力 |
| §4 B 档升级（4 项）| AGENTS.md §12.2.1 L2 标记的能力 |
| §5 C 档从 ≤L1 打通（2 项）| AGENTS.md §12.2.1 L0/L1 标记的能力 |
| §6 甘特图 | AGENTS.md §12.8 制度生效与审查 |
| §7 状态对照 | 与 m11 §C.9.1 原文逐字对齐（**不再声称「严格一致」**）|
| §8 跟踪验收 | CLAUDE.md §16.9 制度生效与审计 |

**本文件是 AGENTS.md §12 / CLAUDE.md §16 的执行手册，不是替代品。**
任何规则变更必须先改 AGENTS.md / CLAUDE.md，再回写本文件。

> **同步提醒**：AGENTS.md §12.2.2 三档分组表仍为 v3.44.01-dev 的旧版 A6/B5/C4，与本文 v3 的 A9/B4/C2 不一致。需在下一次 AGENTS.md 修订（须 Workspace ADMIN 人工审批，禁止 AI 自动修改）时同步对齐。

---

## 10. 修正记录

### 10.1 v1 → v2 修正记录

| 项 | v1（已废）| v2 |
|----|----------|------------|
| 清单来源 | **自造**（产品功能维度）| **§C.9 grep 核实**（项目真相源）|
| 能力 #1 | 网络搜索 | Session 会话循环（§C.9 #1）|
| 能力 #2 | 网络抓取 | Memory 检索/写入（§C.9 #2）|
| 能力 #7 | 邮件发送 | 多渠道消息（§C.9 #7）|
| 能力 #9 | 审批/工作流 | ActionReceipt 回执（§C.9 #9）|
| 能力 #14 | 审计/日志 | Supermemory session-level ingest（§C.9 #14）|
| 能力 #15 | RBAC | MCP Server 暴露 stdio（§C.9 #15）|
| 三档分组 | 凭"打通/补齐/自研"主观分档 | **基于 L0-L4 实现等级**客观分档（但 v2 误用 L4）|
| 状态证据 | 仅声称"已落地"位置 | **每项 L0-L4 + 契约强度 + 真实问题** |

### 10.2 v2 → v3 修正记录（v3.44.02-dev 二次修正）

| 项 | v2（已废）| v3（当前）| 修正依据 |
|----|----------|------------|----------|
| 等级体系 | L0-L4（含 L4）| **L0-L3（§C.9 原文无 L4）** | §C.9.1 行 850-866 逐字引用 |
| #9 ActionReceipt | L4 | **L3（最完整，3 个真实 callsite）** | §C.9.1 原文为 L3；L.9.1 #5 称 L4 但以 §C.9 为准 |
| #10 Device | L1 | **L2（Adapter）+L0** | §C.9.1 原文为 L2 |
| #11 MCP Registry | L1 + 归属「OpenClaw+Governance」| **L2 + 归属「OpenClaw+Hermes」** | §C.9.1 原文逐字 |
| #12 Gateway Session | L1 | **L2（CLI Bridge）** | §C.9.1 原文为 L2 |
| #15 MCP stdio | L3（A 档）| **L2（B 档）** | §C.9.1 原文为 L2 |
| #8 ExecutionEvent | L3+L1+L0 | **L3+L2+L1** | §C.9.1 原文为 L3+L2+L1 |
| #5 Cron 归属 | 「Hermes+Governance」| **「Hermes（推导）」** | §C.9.1 原文逐字 |
| #14 Supermemory 归属 | 「Hermes（推断）」| **「Hermes」** | §C.9.1 原文逐字 |
| #3 Skills | 拆「调用 L3」+「自学习沉淀 L0」| **仅「调用 L3+L1」（§C.9 原文无 L0）** | §C.9.1 原文；L.9.1 #10 是独立能力 |
| #13 Connector Tools | 加「L0（终端/代码执行器）」| **删除该子状态** | §C.9.1 原文无此子状态 |
| #4 Model Picker | 「仅 2 个 Provider」「无 /api/models 路由」| **4 provider + /api/models 已存在** | L.9.1 #11 实测 |
| #6 Kanban | 「路由不存在」| **`/api/orchestration/[sessionId]/kanban` + `agents/kanban/page-client.tsx` 已存在** | L.9.1 #14 实测 |
| 三档分组 | A6/B5/C4 | **A9/B4/C2** | 基于 §C.9.1 最高 L 等级 |
| 表格列 | 含「主要问题/差距」列 | **改为「L.9.1 grep 实测」+「真实缺口」两列** | §C.9 原文无「主要问题/差距」列 |
| 虚假声明 | 含「与 §C.9 严格一致」| **删除虚假声明，改为「尽力逐字对齐」** | v2 声明不实 |
| #1 Session | 未列入三档 | **归入 C.1（L1 → L3）** | §C.9.1 原文为 L1 |

**v2 已废止，v3 是唯一生效版本。** 任何引用 v2 的文档视为不合规。

### 10.3 v3 仍需跟进的事项

1. **AGENTS.md §12.2.2 同步**：AGENTS.md §12.2.2 三档分组表仍为旧版 A6/B5/C4，需 Workspace ADMIN 人工审批后同步为 A9/B4/C2（AGENTS.md §0 元规则第 5 条禁止 AI 自动修改）。
2. **#3 Skills 自学习沉淀单列**：L.9.1 #10 实测 LearnedSkillDraft 模型 + approve/reject API 已存在，但页面不存在。此为独立能力（非 §C.9 #3），需在 [upstream-decisions.md] 单列决策。
3. **#6 Kanban 前端复核**：§C.9 称前端 L0，L.9.1 实测 `agents/kanban/page-client.tsx` 已存在，需复核 §C.9 是否过时。
4. **#1 Session 决策**：与 §3.6 v3.43.00-dev Session 三表拆分有重叠，待 [upstream-decisions.md #003] 决策单列。
