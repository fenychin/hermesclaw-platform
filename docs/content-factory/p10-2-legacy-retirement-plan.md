# P10-2 Legacy 退役计划（计划先行，执行待用户单独批准）

> 依据：`docs/content-factory/02-prompt-pack.md` §13 Prompt 10 条目 10-2。
> 前置：P10-1 已收官（p10-facade.spec.ts 两测试 30.3s 全绿）。
> 原则：删除清单逐文件列路径；保留清单逐项附活跃消费方；所有边界在执行前以 grep 终验兜底；单 PR 整体可 revert。

## 1. 退役范围总览

| 类别 | 数量 | 说明 |
|---|---|---|
| A 类（删） | 12 前端文件 + 3 lib/hooks + 6 单测 + 28 API 路由 | legacy 4-Agent 工作台全部：前端本体、组件、前端编排 hook、专属路由 |
| B 类（留） | 14 API 路由 + 全部 v2/共享面 | 附活跃消费方证据 |
| C 类（决策） | 4 项 | 本文 §4 逐项给出结论 |

## 2. A 类：删除清单

### 2.1 前端本体与组件（12 文件）

| 文件 | 行数/说明 |
|---|---|
| `apps/web/src/app/(workspace)/growth/page-client.tsx` | 1148 行，旧 4-Agent 工作台本体（wizard/chat 双模） |
| `apps/web/src/components/growth/pipeline-stepper.tsx` | 流水线步骤条 |
| `apps/web/src/components/growth/pipeline-stage-workbench.tsx` | 阶段工作台 |
| `apps/web/src/components/growth/video-approval-card.tsx` | 视频审批卡 |
| `apps/web/src/components/growth/cost-meter.tsx` | 成本仪表 |
| `apps/web/src/components/growth/compliance-trust.tsx` | 合规信任条 |
| `apps/web/src/components/growth/shot-candidate-grid.tsx` | 分镜候选网格 |
| `apps/web/src/components/growth/chat-creator-dialog.tsx` | 对话创作弹窗 |
| `apps/web/src/components/growth/factory-steps.tsx` | 向导步骤 |
| `apps/web/src/components/growth/hot-reference-grid.tsx` | legacy 爆款网格（新链路用 hot-reference-video-card 替代） |
| `apps/web/src/components/growth/growth-nav.tsx` | 死代码（全仓零 import） |

### 2.2 hooks / lib（3 文件）

| 文件 | 说明 |
|---|---|
| `apps/web/src/hooks/use-content-factory.ts` | 806 行，R1 之前的 4-Agent 前端编排核心（退役主目标） |
| `apps/web/src/lib/growth/factory-budget.ts` | legacy 预算常量 |
| `apps/web/src/lib/growth/factory-const-info.ts` | legacy 常量信息 |

### 2.3 单测（6 文件）

| 文件 |
|---|
| `apps/web/src/components/growth/__tests__/compliance-trust.test.tsx` |
| `apps/web/src/components/growth/__tests__/factory-steps.test.tsx` |
| `apps/web/src/hooks/__tests__/use-content-factory.test.ts` |
| `apps/web/src/lib/growth/__tests__/factory-budget.test.ts` |
| `apps/web/src/lib/growth/__tests__/factory-const-info.test.ts` |
| `apps/web/src/app/api/growth/factory/reference/deconstruct/__tests__/route.test.ts`（随路由删） |

### 2.4 API 路由（28 条，均在 `apps/web/src/app/api/growth/factory/` 下）

| # | 路由 | 备注 |
|---|---|---|
| 1 | `approvals/context/route.ts` | |
| 2 | `analytics/fetch/route.ts` | legacy 抓取（analytics/metrics/* 另行保留） |
| 3 | `personas/route.ts` | |
| 4 | `reference/ingest/route.ts` | |
| 5 | `reference/deconstruct/route.ts` | 连带其 `__tests__/route.test.ts` |
| 6 | `scripts/route.ts` | |
| 7 | `scripts/approve/route.ts` | |
| 8 | `scripts/[id]/route.ts` | C-4 终验后删 |
| 9 | `scripts/[id]/storyboard/route.ts` | |
| 10 | `product/parse/route.ts` | |
| 11 | `images/route.ts` | |
| 12 | `images/generate/route.ts` | |
| 13 | `images/select/route.ts` | |
| 14 | `avatar/compose/route.ts` | |
| 15 | `avatar/presets/route.ts` | |
| 16 | `shots/route.ts` | |
| 17 | `shots/generate/route.ts` | |
| 18 | `shots/select/route.ts` | |
| 19 | `voice/synthesize/route.ts` | |
| 20 | `compose/route.ts` | |
| 21 | `publish/route.ts` | |
| 22 | `publish/channels/route.ts` | |
| 23 | `feedback/evaluate/route.ts` | |
| 24 | `feedback/approve-next/route.ts` | |
| 25 | `feedback/dispatch-next/route.ts` | |
| 26 | `config/route.ts` | |
| 27 | `cover/generate/route.ts` | C-1：零调用方 |
| 28 | `cover/select/route.ts` | C-1：零调用方 |

### 2.5 共享常量部分清理

`apps/web/src/lib/growth-constants.ts`：
- 删 `FACTORY_MODE_KEY`、`FactoryMode`（唯一消费方是 legacy page-client，退役后成真孤儿）
- 留 `REPLICA_PREFILL_KEY`、`ReplicaPrefillPayload`（`growth/library/page-client.tsx` 活跃消费，见 §4 C-3）

### 2.6 facade flag 与 page.tsx 简化

| 文件 | 动作 |
|---|---|
| `apps/web/src/lib/factory-facade.ts` | 整文件删除（见 §4 C-2） |
| `apps/web/src/app/(workspace)/growth/page.tsx` | 分流壳简化为恒渲染 `FactoryHomeClient`，删除 `resolveFactoryFacadeVariant` 调用与 `GrowthConversationClient` 导入 |

page.tsx 简化后形态：

```tsx
import FactoryHomeClient from "./factory-home-client";

export default function GrowthPage() {
  return <FactoryHomeClient />;
}
```

## 3. B 类：保留清单与依据

### 3.1 API 路由（14 条，`/api/growth/factory/` 下）

| 路由 | 活跃消费方 |
|---|---|
| `analytics/metrics/route.ts` + `template` + `import` + `mock-sync`（4 条） | `growth/insights/page-client.tsx`（P7 数据回流链） |
| `library/route.ts` + `library/[id]` + `ingest` + `ingest-youtube-trending` + `archive` + `replica`（6 条） | `growth/library/page-client.tsx`（爆款库，replica 供"去复刻"计数回填） |
| `monitor/overview/route.ts` | `growth/monitor/page-client.tsx` |
| `projects/route.ts` + `projects/[runId]`（2 条） | `growth/projects/page-client.tsx`、`projects/[runId]/page-client.tsx`（M5 复盘链） |
| `assets/route.ts` | `growth/assets/page-client.tsx` |

### 3.2 前端页面与组件

- `growth/page.tsx`（简化后保留）、`growth/factory-home-client.tsx`（新首页本体）
- `components/growth/hot-reference-video-card.tsx`、`hot-reference-detail-modal.tsx`（新首页悬浮样片复用）
- `components/growth/run-status-bar.tsx`、`outbound-conversation-flow.tsx`（勘察补充归类：被 `components/brain/agents/AgentDetailClient.tsx` 活跃消费，非 growth 域依赖，不删）
- `lib/growth-constants.ts`（部分清理，见 §2.5）
- `hooks/use-user.ts`、`hooks/use-generation-jobs.ts`、`lib/content-factory/client.ts`、`lib/hot-reference-service.ts`
- 页面：`growth/library`、`growth/insights`、`growth/projects`（+`[runId]`）、`growth/monitor`、`growth/assets`
- `api/content-factory/*` 全部（v2 服务端主链）
- e2e fixtures 与其余 8 个 spec

## 4. C 类决策记录

| # | 议题 | 结论 | 依据 |
|---|---|---|---|
| C-1 | `cover/generate`、`cover/select` 两条零调用路由 | **删** | 全仓 grep 零调用方；删除后执行前终验 grep 兜底（§6 步骤 1） |
| C-2 | `factory-facade.ts` 去留 | **删**（修正勘察期"保留"倾向） | flag 的唯一职责是分流新旧首页；legacy 删除后无分流对象，保留即死代码。蓝绿回滚手段在部署层（promote 回滚旧版本），不依赖应用内 flag。`NEXT_PUBLIC_FACTORY_V2` env 与 `?facade=` query 随之失效属预期行为，p10-facade spec 同步改写（§5） |
| C-3 | `growth-constants.ts` 疑似孤儿导出 | **删 `FACTORY_MODE_KEY`/`FactoryMode`；留 `REPLICA_PREFILL_KEY`/`ReplicaPrefillPayload`** | 勘察修正：REPLICA_PREFILL 并非孤儿——`growth/library/page-client.tsx` `replicaToFactory()` 仍在写入并跳转 `/growth`。退役后该预填暂无消费端（新首页不读），记录为已知行为降级：爆款库"去复刻"跳转新首页但不预填；v2 首页后续迭代可将 REPLICA_PREFILL_KEY 接入 Command Bar 恢复预填。写入本身无害（sessionStorage 会话级自清），不阻断退役 |
| C-4 | `scripts/[id]/route.ts` 非 storyboard 路径 | **删（执行前终验）** | 全部 API 调用方 grep 显示仅 A 类文件（use-content-factory.ts / legacy 组件）触及 scripts 族；B 类页面只调 projects 族。执行时按 §6 步骤 1 精确 grep 复核后删 |

## 5. e2e 改写指引

| spec | 处置 |
|---|---|
| `p10-facade.spec.ts` 场景 1（flag 分流） | **改写**：删除 `?facade=v2`/`?facade=legacy` 覆盖断言与 legacy 缺省断言（`LEGACY_PLACEHOLDER`），改为单一断言「`/growth` 缺省渲染新首页 Command Bar」 |
| `p10-facade.spec.ts` 场景 2（发起任务→Job 推进→队列可见全链路） | **原样保留**（纯 v2 链路，与 flag 无关） |
| m1 / m2a / m2b / m3a / m3b / m4 / m5 / m6 共 8 个 spec | **不动**（全部走 v2/共享链，不触 legacy） |

## 6. 执行序（批准后照单执行）

1. **终验 grep**（删除前安全网，任一命中非 A 类文件即中止并回审）：
   ```
   factory/scripts|factory/config|factory/personas|factory/product/parse
   factory/images|factory/avatar|factory/shots|factory/voice|factory/compose
   factory/publish|factory/feedback|factory/approvals|factory/reference
   factory/analytics/fetch|factory/cover
   ```
   预期命中仅：`page-client.tsx`、`use-content-factory.ts`、`hot-reference-grid.tsx`、`pipeline-stage-workbench.tsx`、`video-approval-card.tsx`、`factory-const-info.ts` 及被删路由自身。
2. 删 §2.1–§2.4 全部文件与路由（含空目录）。
3. 删 `factory-facade.ts`，简化 `page.tsx`（§2.6）。
4. `growth-constants.ts` 删 `FACTORY_MODE_KEY`/`FactoryMode`（§2.5）。
5. 按 §5 改写 `p10-facade.spec.ts`。
6. 跑 §7 回归方案，全绿后本 PR 完成。

## 7. 回归方案

五门禁 + E2E 全量：

| 门禁 | 命令 |
|---|---|
| lint | 触碰面零 warning |
| typecheck | `pnpm typecheck` |
| 单测 | legacy 5 个测试随删后其余全绿 |
| E2E | content-factory 全量 10 用例（8 保留 + 改写后 p10-facade） |
| build | `pnpm build --concurrency=1`（服务器 OOM 教训，串行构建） |

## 8. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 误删共享路由 | §6 步骤 1 终验 grep 前置；B 类清单附消费方证据可逐条比对 |
| 预填链路行为降级（C-3） | 已记录，非阻断；v2 后续迭代恢复 |
| 退役后线上回归异常 | 单 PR `git revert` 整体回滚；部署层回滚走 10-3 蓝绿 promote 机制 |
| env `NEXT_PUBLIC_FACTORY_V2` 残留配置 | 删除后无消费方，无害；部署检查单中同步移除该 env 说明 |

## 9. 批准栏

- [ ] 用户批准执行本退役 PR（批准后按 §6 顺序执行，§7 全绿为完成标准）
