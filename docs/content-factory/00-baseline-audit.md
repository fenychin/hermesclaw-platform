# Orrix Content Factory — 基线审查报告（00-baseline-audit）

> 阶段：Prompt 0（M0 工程底座）交付物 ①
> 审查日期：2026-09-15
> 底稿来源：[01-execution-plan.md](./01-execution-plan.md) §2-§5（全量存量审查结论），本文档在其上补全目录导图、不可触碰边界、重复模块清单与增量路线。
> 权威执行规范：[02-prompt-pack.md](./02-prompt-pack.md) v2.0

---

## 1. 当前技术栈与目录结构

### 1.1 技术栈（不替换，全部沿用）

| 层 | 选型 | 状态 |
|---|---|---|
| 前端 | Next.js App Router + TypeScript + Tailwind（Turbopack dev，禁 webpack dev） | ✓ |
| 数据库 | PostgreSQL + Prisma 7.8.0（generator `prisma-client` → `src/generated/prisma-v3`） | ✓ |
| 鉴权 | withRBAC（MEMBER/ADMIN/OWNER + CSRF Origin 校验 + mustChangePassword 拦截） | ✓ |
| 单测 | Vitest 4.1.8（jsdom，`pool: 'forks'`） | ✓ |
| E2E | Playwright 1.61 多 project（perf / projection / dynamic-browser / prod-flicker / **content-factory 新增**） | ✓ |
| CI | 4 workflows（ci / domain-boundary / projection-ui-gate / build-push） | ✓ |
| 异步队列 | **无**（全同步 HTTP）→ P5 评估 BullMQ vs 复用 workflow runtime-engine | ✗ 待建 |
| 对象存储 | media-storage（local / oss 可插拔，S3 兼容 = oss 模式） | ✓ |
| 可观测 | logger + AuditLog + ActionReceipt | ✓（本阶段扩枚举） |

### 1.2 与内容工厂相关的目录导图

```
apps/web/
├─ src/
│  ├─ app/(workspace)/growth/            # 旧工作台入口（page-client.tsx 1057 行，双模编排）
│  │  ├─ library/ assets/ monitor/ projects/   # 4 个子页面骨架（保留改造）
│  │  └─ api/growth/factory/            # 旧工厂 API 路由（legacy，M0-M2 不动）
│  │     └─ reference/deconstruct/      # D1 修复点（本阶段已收口）
│  ├─ components/growth/                # 治理 UI 资产（审批卡/成本/合规/管线组件，保留）
│  │  └─ content-factory/               # ★ 新：内容工厂组件目录（P0 建立，暂 .gitkeep）
│  ├─ hooks/use-content-factory.ts      # 病根：浏览器内 8 步编排（D5，P5 根除）
│  ├─ lib/server/growth/                # 13+ 服务（hot-reference 真实，其余 SIMULATED）
│  │  └─ simulated-fixtures.ts          # ★ 新：确定性模拟产物单源（P0 抽取）
│  ├─ lib/server/content-factory/       # ★ 新：内容工厂服务端域（P0 建立）
│  │  ├─ audit.ts                       # 审计桥（AuditEvent→AuditLog 映射 + computeInputHash）
│  │  └─ __tests__/audit.test.ts        # 7 测试全绿
│  └─ lib/server/audit.ts               # 审计单源（本阶段扩展 inputHash 透传）
├─ e2e/content-factory/                 # ★ 新：content-factory E2E 专用目录（P0 建立）
└─ playwright.config.ts                 # ★ 本阶段注册 chromium-content-factory project

prisma/
├─ schema.prisma                        # 15 个 growth 模型（L4297-4596）+ AuditLog.inputHash（新）
└─ migrations/20260915000000_auditlog_input_hash/   # ★ 新迁移（additive only）

packages/agent-os/src/event-contracts/
└─ audit-action.ts                      # 审计枚举单源（+26 GROWTH_* 动作）

docs/
├─ content-factory/                     # 本文档族（00 审计 / 01 执行计划 / 02 Prompt 包 / README）
├─ decisions/                           # ADR 目录（新 ADR 续号 ADR-041 起）
└─ verification/                        # 阶段验收报告（M0-foundation.md 落点）
```

### 1.3 目录映射裁决（用户包路径 → 本仓路径）

| 用户包原路径 | 本仓实际路径 | 理由 |
|---|---|---|
| `docs/adr/` | `docs/decisions/`（续号 ADR-041 起） | 本仓已有 ADR-037~040 与 ADR-N3 序列，避免目录分叉 |
| `tests/e2e/` | `apps/web/e2e/`（playwright）+ `apps/web/src/test/e2e/`（既有 e2e 集成测试） | Playwright 约定 testDir 已在 `apps/web/e2e/`；`src/test/e2e/` 已有 14 个 vitest e2e 文件，两套语义不同，不合并 |
| `src/modules/content-factory/` | `apps/web/src/lib/server/content-factory/` | 本仓服务端域均按 `lib/server/<domain>/` 组织（与 growth/ 一致），不引入 modules 层 |

---

## 2. 已存在能力与可复用模块

### 2.1 前端资产（详见执行计划 §2.1）

- **保留**：爆款库（6 维筛选/热度排序/一键复刻）、assets / monitor / projects 页骨架、hot-reference-grid、治理 UI 组件族（video-approval-card / cost-meter / compliance-trust / pipeline-stepper / shot-candidate-grid / factory-steps）。
- **改造**：page-client.tsx → P3 重构为首页（任务入口 + Command Bar）；chat-creator-dialog → Command Bar 骨架；pipeline-stage-workbench 数据源改订阅。
- **降级**：use-content-factory.ts（726 行浏览器内编排状态机）→ P5 降级为 GenerationJob 订阅 hook，编排职责移交服务端。

### 2.2 后端服务（13+，详见执行计划 §2.2）

- **真实可保留**：hot-reference-service（427 行）、projects-service、media-storage（S3 兼容目标即 oss 模式）、pack-modules / pack-contract-types。
- **SIMULATED 待接真实 Provider**：shot / image-gen / voice / compose / avatar / publish / analytics / product / reference（86-158 行，UUID 占位 + `simulated:true` 回执）→ P9 门控接入。
- **待替换内核**：script-service（模板字符串→LLM，P2）、feedback-service（硬编码归因→真实数据，P7）。

### 2.3 数据模型（15 个 growth 模型）

关键缺口（P1-P7 逐个补齐）：BrandKit 仅 5 字段；ProductSnapshot 为一次性假快照；无 Campaign / Brief / Template / GenerationJob / PublishTask / Experiment 实体。

### 2.4 治理资产（差异化底座，全部保留复用）

1. **withRBAC** 中间件：服务端强制跨租户过滤；
2. **ApprovalCheckpoint**：L3 门禁 + confirm 二次确认；
3. **ActionReceipt**：含 `simulated` 标记，growth-projection 已区分真实/模拟成功；
4. **成本熔断** checkBudget：前后端同源公式；
5. **合规门禁**：licenseNote 必填禁反拆 / 无证据拒生成 / 禁用主张阻断 / 声音 consent 降级 TTS。

---

## 3. 架构风险与缺陷处置状态

### 3.1 即时缺陷清单（D1-D5）

| # | 缺陷 | 位置 | 状态（2026-09-15） |
|---|---|---|---|
| D1 | deconstruct 接受客户端 `body.deconstruct` 伪造分析结果（可绕过原创性合规红线） | factory/reference/deconstruct/route.ts | **✅ 本阶段已修复**：移除透传，强制服务端 `buildSimulatedDeconstruct`；TDD 3/3 绿（伪造 payload 被忽略） |
| D2 | 全域共用 `AuditAction.GROWTH_PROSPECT_SCORE` 一个枚举 | 13 个服务 | **🔶 防线已建，legacy 未改**：新模块禁用旧枚举（grep 验收=0）；26 个 GROWTH_* 新枚举已就位供新链路使用 |
| D3 | product-parse 标题硬编码 `（SIMULATED 标题）` | product-service.ts | **✅ 本阶段已修复**：改「演示数据，非真实商品」+ UI 文案同步（原 `slice(0,16)` 会截掉标注尾缀，已一并修正）；34/34 回归绿 |
| D4 | feedback baseline 固定 0.4、归因硬编码 | feedback-service.ts | **⚪ 登记，P7 新模块替代** |
| D5 | 旧 4-Agent 前端编排刷新即丢、无恢复 | use-content-factory.ts | **⚪ 登记，P5 服务端 Job 状态机根除** |

### 3.2 结构性风险

- **新旧编排并存**：生产环境 os.acadai.cn/growth 正跑旧 4-Agent 链路，过渡期双链路并行（见 §5 边界与执行计划 §4 蓝绿策略）。
- **无异步队列**：分钟级真实生成无法走同步 HTTP，P5 必须建立 Job 队列与服务端状态机。
- **审计语义**：禁止并行审计系统，一切经 `lib/server/audit.ts` 单源；新模块关键输入必须携带 inputHash。

---

## 4. 重复模块清单（并存现状，防误改）

| 并存对 | 旧（legacy） | 新（content-factory） | 裁决 |
|---|---|---|---|
| 反拆产物 | route.ts 内联 buildSimulatedDeconstruct | lib/server/growth/simulated-fixtures.ts（单源） | 旧路由已改引用新模块，不留副本 |
| 编排 | use-content-factory.ts（前端 8 步） | P5 GenerationJob 服务端状态机 | 过渡期旧链路原样可用，P5 完成后旧 hook 降级为订阅 |
| 审计枚举 | GROWTH_PROSPECT_SCORE（legacy 共用） | 26 个 GROWTH_*（audit-action.ts 单源） | 新模块 grep 旧枚举必须为 0 |
| 商品展示 | 「SIMULATED 标题」 | 「演示数据，非真实商品」 | UI 消费点 use-content-factory.ts 已同步 |
| E2E 工程 | chromium-projection（testDir ./e2e 全量匹配） | chromium-content-factory（testDir ./e2e/content-factory） | projection 已加负向断言 `^(?!.*content-factory)` 防双跑 |

---

## 5. 不可触碰边界（M0-M2 期间）

1. **legacy growth/ 全部路由与服务**：生产正在跑，M3-3 验收前不改行为；唯一例外是本阶段 D1/D3 最小安全修复（已完成并有测试锚定）。
2. **蓝绿发布配置与流程**：AGENTS.md §13（构建 `pnpm build --concurrency=1`、停活跃色 + sidecar、§13.8 公网候选预览、§13.7 promote 批准），任何上线动作不得绕过。
3. **`.vscode/`**：编辑器配置不动。
4. **`scripts/pre-commit-check.mjs` 与既有 CI workflow 结构**：ci.yml 增 e2e job 留到 P8。
5. **审计单源**：`lib/server/audit.ts` + `packages/agent-os/.../audit-action.ts` 是唯一写入与枚举来源，禁止任何并行审计实现。
6. **旧 4-Agent feature flag 语义**：切换默认入口只能发生在 M3-3 验收后，且旧 use-content-factory 保留一个发布周期方可删除。

---

## 6. 推荐的增量实现路线（Prompt 1-10，详见 02-prompt-pack）

| Prompt | 交付 | 依赖 |
|---|---|---|
| P0（本阶段） | 工程底座：D1/D3 修复、审计扩展、目录骨架、基线审查、README、验证模板 | — |
| P1 | 品牌与产品上下文：BrandKit 扩展 / Product Card / Asset 授权硬门禁 | P0 |
| P2 | Campaign / Brief / Template Contract + LLM 策划内核 | P1 |
| P3 | 生成编排雏形：首页任务入口 + GenerationJob 落库（Mock-first Provider） | P2 |
| P4 | 分镜/资产流水线（storyboard 状态机 + 资产归档） | P3 |
| P5 | 服务端 Job 状态机 + 队列（根除 D5） | P4 |
| P6 | 审批中心（审批人不可自审高风险） | P4 |
| P7 | 数据闭环（真实归因替代 feedback 硬编码，根除 D4） | P6 |
| P8 | E2E 全链路 + CI e2e job + demo runbook | P7 |
| P9 | 真实 Provider 门控接入（image/voice/compose/publish） | P8 验收 |
| P10 | 旧 facade 退役 + 发布 | P9 |

红线提示（每个 Prompt 携带）：不自研底层模型、不做专业剪辑器、模板 30-50 高质量场景、DRAFT_ONLY 起步禁 AUTO_APPROVED、参考视频只拆结构必产 adaptation_constraints、AI 不得绕过 BrandKit 禁用词/审批/合规校验。

---

## 7. Prompt 0 落地记录（2026-09-15）

| 项 | 内容 | 验证 |
|---|---|---|
| D1 修复 | route.ts 移除 `body.deconstruct` 透传；抽取 simulated-fixtures.ts 单源 | 新增 route 测试 3/3 绿（含伪造 payload 被忽略） |
| D3 修复 | product-service 标题改「演示数据，非真实商品」；use-content-factory UI 同步 | `vitest run src/lib/server/growth` 34/34 绿 |
| 审计扩展 | AuditLog + inputHash 可空列；migration `20260915000000_auditlog_input_hash`；audit-action.ts +26 GROWTH_* 枚举；audit.ts 双写入路径透传 | `pnpm db:generate` 成功 |
| 审计桥 | lib/server/content-factory/audit.ts（computeInputHash 稳定序列化 sha256 + recordContentFactoryAudit 映射） | 新增测试 7/7 绿（同输入同 hash/键序规范化/篡改变化/字段映射/幂等追溯） |
| 目录骨架 | lib/server/content-factory/、components/content-factory/、e2e/content-factory/ | 已建立（.gitkeep 占位） |
| E2E 工程 | playwright.config.ts 注册 chromium-content-factory project（1440x1000 / zh-CN / UTC / reducedMotion）+ projection 负向断言防双跑 | `playwright test --list` 项目注册确认（0 spec 符合空骨架预期） |

---

## 8. 后续指针

- 阶段验收报告：[../verification/M0-foundation.md](../verification/M0-foundation.md)（本阶段完成后生成）
- 产品边界与验收规则：docs/content-factory/README.md（本阶段交付物 ②）
- 执行计划全量细节：[01-execution-plan.md](./01-execution-plan.md)；分步规范：[02-prompt-pack.md](./02-prompt-pack.md)
