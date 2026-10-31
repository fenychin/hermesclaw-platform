# Orrix Content Factory — 模块 README

> 本文件是内容工厂重构的主导航文档：产品边界、核心对象、状态机、开发顺序、验收规则。
> 新会话/新 Prompt 执行前必读本文件与 [00-baseline-audit.md](./00-baseline-audit.md)。
> 权威执行规范：[02-prompt-pack.md](./02-prompt-pack.md) v2.0；全量背景：[01-execution-plan.md](./01-execution-plan.md) v1.1

---

## 1. 产品定位与边界

**Orrix Content Factory = 企业品牌资产与增长目标驱动的 AI 内容战役生产系统**（不是单次素材生成工具）。

最小闭环 8 步（逐环映射阶段）：

```
①品牌与产品资料 → P1        ②内容策略与创意角度 → P2
③行业模板→脚本/分镜 → P2/P3   ④多模态生成素材 → P3-P5
⑤人工审核与审批 → P6         ⑥导出或发布到渠道 → P6
⑦回收内容表现 → P7           ⑧复盘并生成下一轮建议 → P7 → P8 行业包固化
```

### 1.1 MVP 边界执行卡（每个 Prompt 必须携带，违反即跑偏）

- 不自研图片/视频/语音/数字人底层模型 → 一律走连接器/Skill/API（复用优先指令见 02-prompt-pack §1）；
- 不做专业剪辑器/画布；
- 模板做 12 个高质量企业场景为 MVP 下限（30-50 转 backlog）；
- 不默认自动发布真实社媒：DRAFT_ONLY 起步，SEMI_AUTO 需审批，AUTO_APPROVED 禁用；
- 参考视频只拆结构（hook/节奏/叙事），不复刻画面/人物/品牌视觉，必须产出 adaptation_constraints；
- AI 不得绕过品牌规则（BrandKit 禁用词）、审批机制、合规校验。

### 1.2 「真实落地」统一定义（最高原则）

历史病根是 SIMULATED 假实现冒充完成（见 00-baseline-audit §3 D1-D5）。判定标准：

| 类别 | 要求 |
|---|---|
| 必须真实实现（禁止 Mock） | 领域模型与迁移、状态机与流转校验、服务层逻辑、API 与错误处理、页面交互、权限边界、审批门禁、审计事件（含 inputHash）、导出包（zip 真实文件可下载）、文件存储链路（写盘→URL 可访问）、测试、种子数据 |
| 允许 Mock（必须显式） | 外部付费/模型能力：策略 LLM、脚本 LLM、图像/视频/语音生成、真实发布平台、真实广告平台 API。一律经 Provider Adapter 接口 + DeterministicMockProvider；Receipt 如实记录 `provider: "DeterministicMock*"`；UI 显式「模拟」标注 |
| 绝对禁止 | 假装外部能力真实（simulated:true 冒充成功）；只写静态界面无 API；只写服务无页面入口；测试不覆盖权限/异常路径 |

---

## 2. 全局红线（违反任一 = 立即停止并上报）

- **R1** 禁止在前端新增生产编排逻辑；前端只做发起/订阅/渲染/决策，多步流程串联一律走服务端 Job/状态机；
- **R2** 禁止假实现冒充真实（见 §1.2）；
- **R3** 禁止使用 GROWTH_PROSPECT_SCORE 万能审计枚举；每个动作用专属 AuditAction；关键审计带 inputHash；
- **R4** 禁止绕过审批门直出内容；`policy.human_review_required=true` 强制审批；AUTO_APPROVED 禁用；
- **R5** 生产部署必须走 AGENTS.md §13 蓝绿流程。

---

## 3. 核心对象（19 个，处置方式速查）

详细映射见 01-execution-plan §6。速查：

| 组 | 对象 | 处置 |
|---|---|---|
| 基座 | Workspace / Member+Role | **复用**（withRBAC 已强制跨租户） |
| 品牌上下文 | BrandKit / Product / Asset / Persona | **扩展或新建**（P1）；Product 挂 BrandKit；Asset 无授权不可用于生产（硬门禁 assertAssetUsable） |
| 策略层 | Campaign / CreativeBrief / CreativeTemplate | **新建**（P2）；Template Contract 走 YAML→JSON 契约 |
| 生产层 | Script / Storyboard(ShotRow) / GenerationJob / GenerationReceipt | **扩展+新建**（P2-P5）；Job 走服务端状态机+队列 |
| 治理层 | Approval / PublishTask / AuditEvent | **扩展+新建**（P0 审计已就位 / P6）；审批人不可自审高风险 |
| 数据闭环 | Experiment / PerformanceMetric / IndustryPack | **新建/扩展/复用**（P7/P8）；复盘三分离输出 |

## 4. 核心状态机（4 个）

现状病根：状态只存在前端 `FactoryPhase`（刷新即丢）。目标：**全部状态服务端持久化，前端只读投影**。

```
Campaign:      DRAFT → PLANNED → IN_PRODUCTION → REVIEW → READY_TO_PUBLISH
                    → PUBLISHED → MEASURING → REVIEWED → ARCHIVED
GenerationJob: DRAFT → QUEUED → RUNNING → SUCCEEDED | FAILED | CANCELLED
Approval:      NOT_REQUIRED → PENDING → APPROVED | REJECTED | CHANGES_REQUESTED
PublishTask:   DRAFT → READY → SCHEDULED → PUBLISHED | FAILED | CANCELLED
```

实现要点：
1. 状态字段 Prisma String + Zod 枚举校验（沿用项目惯例，不引入 DB enum）；
2. 流转必须经服务层 `assertTransition(legal map)`，非法流转抛 400 + 审计；
3. 每次流转写专属 AuditAction + 状态快照；
4. Campaign 状态由子对象派生（全部 Job SUCCEEDED + 审批 APPROVED → READY_TO_PUBLISH），派生在服务端计算；
5. 旧 phase 映射：producing→GenerationJob.RUNNING、script-approval→Approval(script,PENDING)、video-approval→Approval(master,PENDING)、monitoring→Campaign.MEASURING。

---

## 5. 开发顺序（P0-P10）

| Prompt | 交付 | 状态 |
|---|---|---|
| P0 | 工程底座（D1/D3 修复、审计扩展、目录骨架、文档三件） | **进行中**（见 00-baseline-audit §7） |
| P1 | BrandKit 扩展 / Product Card / Asset 授权硬门禁 | 待启动 |
| P2 | Campaign / Brief / Template Contract + LLM 策划内核 | 待启动 |
| P3 | 生成编排雏形：任务入口 + GenerationJob 落库（Mock-first） | 待启动 |
| P4 | 分镜/资产流水线（storyboard 状态机 + 资产归档） | 待启动 |
| P5 | 服务端 Job 状态机 + 队列（根除 D5） | 待启动 |
| P6 | 审批中心（审批人不可自审高风险） | 待启动 |
| P7 | 数据闭环（真实归因，根除 D4） | 待启动 |
| P8 | E2E 全链路 + CI e2e job + demo runbook | 待启动 |
| P9 | 真实 Provider 门控接入（评估 OpenClaw/clawhub 优先） | 门控 |
| P10 | 旧 facade 退役 + 蓝绿发布 + Command Bar 首页 | 门控 |

每个 Prompt 执行前必须先检查前序交付物（防阶段断裂）。

## 6. 目录与 API 约定

- 服务端新域：`apps/web/src/lib/server/content-factory/`（与 legacy `growth/` 完全隔离）；
- 组件：`apps/web/src/components/content-factory/`；订阅 hook：`use-content-factory-v2.ts`；
- E2E：`industry-packs/content-factory/e2e/`（project `chromium-content-factory`，testDir 指向包内）；
- API 前缀：`/api/content-factory/*`（与 legacy `/api/growth/factory/*` 零冲突）；
- 新页面路由：/growth/brand、/growth/products、/growth/templates、/growth/campaigns、/growth/approvals、/growth/performance（legacy 页面 P10 前不动）；
- 审计：全部经 `lib/server/audit.ts` 单源 + `lib/server/content-factory/audit.ts` 桥（禁止并行审计系统）。

## 7. 验收规则

### 7.1 DoD 8 项（缺一即未完成）

1. 领域对象/状态流转/权限规则明确；
2. migration + 类型 + 接口契约 + 错误处理；
3. 真实页面或 API 入口；
4. 正常/异常/权限三路径自动化测试；
5. 可演示种子数据；
6. 审计事件落库可查；
7. 验收脚本全部通过；
8. 复盘写入 `docs/verification/M*-*.md`（按 [TEMPLATE.md](../verification/TEMPLATE.md)）。

### 7.2 固定质量门禁

`pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build`（生产构建 `--concurrency=1`）全绿，命令与结果记入当阶段 verification 报告。

### 7.3 Prisma 迁移纪律

每个变更：本地 `prisma migrate dev` → 提交 migration → `prisma generate` → 部署侧 `migrate deploy` + `generate` + 重启 dev server（防旧 client 500，P3018 教训）。

## 8. 文档索引

| 文档 | 用途 |
|---|---|
| [00-baseline-audit.md](./00-baseline-audit.md) | 基线审查：目录导图/边界/重复模块/增量路线 |
| [01-execution-plan.md](./01-execution-plan.md) | 全量执行计划 v1.1（背景与验收锚点） |
| [02-prompt-pack.md](./02-prompt-pack.md) | 分步执行 Prompt 包 v2.0（权威规范） |
| template-contract.md（P2 产出） | 模板契约 |
| demo-runbook.md（P8 产出） | 演示手册 |
| [../verification/TEMPLATE.md](../verification/TEMPLATE.md) | 阶段验收报告模板 |
| [../verification/M0-foundation.md](../verification/M0-foundation.md) | M0 验收报告 |

