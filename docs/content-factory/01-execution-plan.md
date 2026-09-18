# Orrix Content Factory 重构执行文档

| 项 | 值 |
|---|---|
| 版本 | v1.1（§1-§7 基线审查结论持续有效；§8 阶段计划已被 02-prompt-pack v2.0 取代） |
| 日期 | 2026-09-15 |
| 审查基线 | 主工作区当前代码（blue 318547f1 / green d333dbf0 部署事故后的本地树） |
| 配套文档 | [02-prompt-pack.md](./02-prompt-pack.md) v2.0（合并版分步执行 Prompt 包，P0-P10 主干） |
| 上游规范 | 用户执行要求（M0-M6 分阶段 + DoD + 领域对象 + 状态机）；用户分步 Prompt 包（P0-P8）；AGENTS.md §13 部署纪律 |

> **变更记录**
> - v1.0-draft 2026-09-15：初版。基于全量代码审查（前端 5 页面 + 13 后端服务 + Prisma 模型 + 行业包 + CI）与 Higgsfield Marketing Studio 参考图解读产出。
> - v1.1 2026-09-15：与用户分步 Prompt 包（P0-P8）比对合并。§1-§7 基线审查结论与红线不变；§8 M0-M6 阶段计划被 Prompt 包 v2.0（P0-P10 主干）取代（映射与裁决见 §11）；§10 决策点已随合并全部落定（见 §10 裁决记录）；R2 红线细化为 Mock-first 语义（外部能力 Mock 必须显式可替换，内部功能禁止 Mock）。文档自 docs/orrix-content-factory/ 迁入 docs/content-factory/（用户包 canonical 目录）。

---

## 0. 文档目的与防跑偏总纲

本文档回答三个问题：
1. **现状**：现有 /growth 代码到底有什么、什么是真的、什么是假的（§2-§4）；
2. **差距**：与目标架构（五层架构 + 16 领域对象 + 3 状态机 + M0-M6 阶段）的精确差距（§5-§7）；
3. **路径**：每个阶段做什么、复用什么、新建什么、如何验收（§8-§9）。

**防跑偏五条红线（全程有效，任何阶段违反 = P0 回滚）：**

| # | 红线 | 针对的跑偏历史 |
|---|---|---|
| R1 | **禁止在前端新增任何生产编排逻辑**。前端只做：发起任务、订阅状态（SSE/轮询）、渲染结果、提交决策。多步流程串联一律走服务端 GenerationJob | 现状病根：use-content-factory.ts 726 行浏览器内状态机，刷新丢运行 |
| R2 | **禁止新增 `simulated: true` 的回执冒充真实结果**。真实调用接通前，UI 必须显式标注"模拟"。每个生成类任务必须落 GenerationReceipt（含模型、参数、成本、输出 URL） | 现状病根：13 个服务全部 SIMULATED，交付报告声称"完成" |
| R3 | **禁止复用 `GROWTH_PROSPECT_SCORE` 万能审计枚举**。每个领域动作用专属 AuditAction（新增枚举） | 现状病根：脚本/出图/发布共用一个枚举，审计不可检索 |
| R4 | **禁止绕过审批门直出内容**；禁止 AUTO_APPROVED 无人值守发布（沿用现有门禁） | 现有合规资产必须保持 |
| R5 | **生产环境改动必须走 AGENTS.md §13 蓝绿流程**（构建串行、先停活跃色+sidecar、promote 需管理员批准） | 2026-08-26 构建 OOM、2026-09-14 蓝绿版本错误事故 |

---

## 1. 参考图（Higgsfield Marketing Studio）UX 提炼与采纳决策

参考图核心要素 → Orrix 采纳判定：

| Higgsfield 要素 | 描述 | Orrix 决策 | 理由 |
|---|---|---|---|
| 侧边导航（家/我的创作/工具/项目） | 工作流优先的信息架构，选中态品红高亮 | **采纳结构，重映射导航** | 对应 Orrix 六页：首页 Create / 战役 Campaigns / 模板库 Templates / 素材资产 Assets / 审批中心 Approvals / 数据看板 Performance |
| Hero 大标题 + 悬浮样片瀑布 | "将任何产品转化为可直接发布的内容" + 5 张倾斜样片 | **采纳**（首页首屏） | 降认知成本，价值主张一句话 |
| 中央 Command Bar | 左侧模态切换（图/视频/文）+ 大输入框 + 上下文 pills（比例/清晰度）+ 产品按钮 + 亮色 CTA | **采纳形态，注入任务上下文** | 输入框默认携带所选 Campaign/Product/BrandKit 上下文，而非裸 Prompt |
| "产品"按钮 | 商品锚点上传 | **采纳并升级** | 点击后选择/新建 Product Card（M1 产物），而非一次性上传 |
| 模板横滑画廊 + 分类 tabs | 全部/产品图/视频/大字排版/广告/海报/电商 | **采纳** | 模板卡片 = CreativeTemplate（M3），点击即以当前 Product 上下文实例化 |
| 深色主题 + 柠檬绿/品红点缀 | 黑底 #0a0a0f、lime #a3e635 CTA、品红选中态 | **保持项目现有主题系统** | 执行要求："已有技术栈以现有代码规范为优先，不要无谓重构"。现有 Vercel 风格浅色体系已统一；深色皮肤列为 M6 后可选项 |
| 无审批/无数据回流 | 纯生成工具 | **不采纳** | Orrix 差异化 = 审批 + 审计 + 数据闭环（现有治理骨架是资产） |

**首页目标结构（M3-3 交付）：**

```
/growth 首页
├── Hero：任务式标题 + 悬浮样片（复用 HotReferenceVideo 封面）
├── 任务入口 chips：[商品上新素材] [广告测试] [爆款结构改编] [创始人IP] [海外获客] [活动传播]
├── Command Bar：意图输入 + 上下文 pills（Campaign/Product/比例/locale）+ 「选择产品」+ CTA
├── 模板横滑：CreativeTemplate 卡片（分类 tabs），点击 → 以当前上下文实例化
└── 最近战役：Campaign 卡片（状态徽章：进行中/待审/已发布/测量中）
```

---

## 2. 现有代码资产盘点（审查结论）

### 2.1 前端（apps/web/src/app/(workspace)/growth/ + components/growth/）

| 文件 | 行数 | 现状 | 处置 |
|---|---|---|---|
| page-client.tsx（工作台） | 1057 | 对话/深度双模 + 4 Agent chips + 批量生产 | M3-3 重构为首页（任务入口+Command Bar）；旧入口 feature flag 保留至切换 |
| use-content-factory.ts | 726 | **病根：浏览器内 8 步编排状态机** | M0-2 废弃编排职责 → 降级为 GenerationJob 订阅 hook |
| library/page-client.tsx（爆款库） | 301 | 6 维筛选 + 热度排序 + 一键复刻交接 | **保留**，M3 作为 Creative Library 的"参考对标"区 |
| assets/page-client.tsx | 275 | 素材列表 | M1-3 扩展（来源/授权/版本字段） |
| monitor/page-client.tsx | 204 | 5 KPI + 运行卡片 | M5-1 升级为 Performance Center |
| projects/page-client.tsx | 202 | 轮次列表 | M2-1 升级为 Campaign Workspace 入口 |
| pipeline-stage-workbench.tsx | 509 | 8 环节增删改查预览 | 保留组件，数据源改订阅 |
| chat-creator-dialog.tsx | 558 | 对话式创作配置 | 改造为 Command Bar 骨架 |
| hot-reference-grid / detail-modal | 296/615 | 爆款卡片 + 详情 | **保留** |
| video-approval-card / cost-meter / compliance-trust / pipeline-stepper / shot-candidate-grid / factory-steps | 47-319 | 决策卡/成本/合规/管线组件 | **保留**（治理 UI 资产） |

### 2.2 后端服务（lib/server/growth/，13+ 服务）

| 服务 | 行数 | 真实性 | 处置 |
|---|---|---|---|
| hot-reference-service | 427 | 真实（清洗/热度分/摄入） | **保留** |
| projects-service | 389 | 真实 | 保留，M2 扩展 Campaign 投影 |
| script-service | 184 | 真实落库，但内容来自模板字符串 | M2-3 替换生成内核为 LLM |
| shot / image-gen / voice / compose / avatar / publish / analytics / product / reference | 86-158 | **全部 SIMULATED**（UUID 占位 + `simulated:true` 回执） | M3 起逐个接真实 Provider（优先 OpenClaw 连接器/clawhub） |
| feedback-service | 155 | 骨架真实，归因/baseline 硬编码 | M5-3 替换为真实数据归因 |
| media-storage | 89 | 真实（local/oss 可插拔） | **保留复用**（S3 兼容目标即 oss 模式） |
| pack-modules / pack-contract-types | 56/22 | 真实加载器 | 保留，M6 扩展 |

### 2.3 数据模型（prisma/schema.prisma L4297-4596）

已有 15 个 growth 模型（详见 §6 映射表）。关键缺陷：BrandKit 仅 5 字段；ProductSnapshot 是一次性假快照（标题硬编码"SIMULATED 标题"）；无 Campaign/Brief/Template/GenerationJob/PublishTask/Experiment 实体。

### 2.4 治理资产（必须保留的差异化底座）

- **withRBAC** 中间件（MEMBER/ADMIN/OWNER，服务端强制跨租户过滤）；
- **ApprovalCheckpoint**（L3 门禁 + confirm 二次确认）；
- **ActionReceipt**（含 `simulated` 标记；growth-projection 已区分真实/模拟成功）；
- **成本熔断** checkBudget（前后端同源公式）；
- **合规门禁**：licenseNote 必填禁反拆 / 无证据拒生成 / 禁用主张阻断 / 声音 consent 降级 TTS。

### 2.5 工程基线

| 规范要求 | 现状 | 结论 |
|---|---|---|
| Next.js + TS + Tailwind | ✓（Turbopack dev，禁 webpack dev） | 满足 |
| PostgreSQL + Prisma | ✓ | 满足 |
| 鉴权/RBAC | ✓ withRBAC | 满足 |
| 测试 Vitest | ✓（growth 侧 7 个测试文件） | 满足，需补覆盖 |
| Playwright E2E | 项目内有 e2e 基建（历史 54 项检查） | 需确认并接入 CI |
| CI | ✓ 4 个 workflow（ci/domain-boundary/projection-ui-gate/build-push） | 满足，M0 补 e2e job |
| 异步任务队列 | **✗ 无**（全同步 HTTP） | **M0-2 新建**（评估 BullMQ vs 复用 workflow runtime-engine） |
| 对象存储 | ✓ media-storage local/oss | 满足（S3 兼容=oss） |
| 可观测 | ✓ logger + AuditLog + ActionReceipt | 满足，M0-1 扩枚举 |

### 2.6 已确认的即时缺陷（M0-3 修复清单）

| # | 缺陷 | 位置 | 危害 |
|---|---|---|---|
| D1 | deconstruct 接受客户端 `body.deconstruct` 传入任意分析结果（可伪造原创性检查通过） | api/growth/factory/reference/deconstruct/route.ts L29-38 | 合规红线可被绕过 |
| D2 | 所有 growth 动作共用 `AuditAction.GROWTH_PROSPECT_SCORE` | 13 个服务全域 | 审计不可按动作检索 |
| D3 | product-parse 标题硬编码 `"{platform} 商品（SIMULATED 标题）"`、卖点硬编码 | product-service.ts L63-81 | 促销链路输入即假 |
| D4 | feedback baseline 固定 0.4、归因维度硬编码 2 条 | feedback-service.ts L29-36 | "AI 建议"实为常量 |
| D5 | 旧 4-Agent 前端编排刷新即丢、无恢复 | use-content-factory.ts | 生产不可用（真实生成分钟级） |

---

## 3. 产品定位对齐（执行要求 → 落地校准）

**Orrix Content Factory = 企业内容战役生产系统**（不是单次素材生成工具）。最小闭环 8 步，逐环落到阶段：

```
①品牌与产品资料        → M1（BrandKit扩展/Product Card/Asset库）
②内容策略与创意角度     → M2（Campaign/CreativeBrief/LLM策划）
③行业模板→脚本/分镜     → M2后期+M3（Template Contract/Script链）
④多模态生成素材         → M3（GenerationJob/真实Provider接入）
⑤人工审核与审批         → M4（Approval扩展/审批中心）——现有骨架直接复用
⑥导出或发布到渠道       → M4（PublishTask/导出包/连接器评估）
⑦回收内容表现          → M5（PerformanceMetric/回流）
⑧复盘并生成下一轮建议   → M5（归因/复盘报告）→M6（行业包固化方法论）
```

**MVP 边界执行卡（每个 Prompt 都要携带）：**
- 不自研图片/视频/语音/数字人底层模型 → 一律走连接器/Skill/API；
- 不做专业剪辑器/画布；
- 模板做 30-50 个高质量企业场景，不做海量泛模板；
- 不默认自动发布真实社媒（DRAFT_ONLY 起步，SEMI_AUTO 需审批，AUTO_APPROVED 禁用）；
- 参考视频只拆结构（hook/节奏/叙事），不复刻画面/人物/品牌视觉，必须产出 adaptation_constraints；
- AI 不得绕过品牌规则（BrandKit 禁用词）、审批机制、合规校验。

---

## 4. 旧链路过渡策略（防生产事故）

生产环境 os.acadai.cn/growth 正在跑旧 4-Agent 链路。策略：

1. **M0-M2 期间旧链路原样可用**，新代码全部增量（新实体、新路由 `/api/growth/factory/v2/*`、新页面段）；
2. **feature flag**（`NEXT_PUBLIC_FACTORY_V2=1` 或 workspace 级配置）控制新首页/新编排的可见性；
3. **M3-3 完成且验收后**，通过 flag 切换默认入口；旧 use-content-factory 保留一个发布周期后删除；
4. 所有上线走 AGENTS.md §13 蓝绿（构建 `pnpm build --concurrency=1`、先停活跃色+sidecar、§13.8 公网候选预览验收、§13.7 promote 批准）。

---

## 5. 五层架构差距矩阵（结论表）

| 层 | 覆盖度 | 保留 | 重构 | 新建 |
|---|---|---|---|---|
| L1 用户体验 | 40% | 爆款库/monitor/assets/projects 页骨架、治理 UI 组件 | 首页（Prompt框→任务入口）、导航六页化 | Brand&Product OS 页、审批中心页 |
| L2 策略智能 | 5% | — | deconstruct（去客户端伪造） | Campaign Planner、Creative DNA、Brief/Script LLM Agent |
| L3 模板资产运行时 | 10% | RenderProfile/PersonaProfile/VoiceProfile 骨架 | BrandKit 扩展、ProductSnapshot→Product | Template Contract、Slot Engine、Prompt Compiler |
| L4 生产编排 | 15% | 成本熔断、media-storage | 13 个 SIMULATED 服务接真实 Provider | GenerationJob 服务端状态机、Job 队列、Model Router 实装 |
| L5 分发治理 | 25% | 审批三决策/RBAC/回执/合规门禁 | 审计枚举、feedback 归因 | PublishTask、Experiment、渠道连接器、PerformanceMetric 扩展 |

---

## 6. 领域对象映射表（19 对象逐一处置）

| # | 目标对象 | 现有模型 | 处置 | 说明 |
|---|---|---|---|---|
| 1 | Workspace | Workspace | **复用** | 已有租户锚点 |
| 2 | Member/Role | 用户+role 体系 | **复用** | withRBAC 已强制 |
| 3 | BrandKit | BrandKit（5 字段） | **扩展** | +logoUrl/colors Json/typography/toneOfVoice/allowedVisuals/disallowedTerms Json/complianceNotes/multiLanguageRules/version |
| 4 | Product | ProductSnapshot（一次性） | **新建 Product + 保留 Snapshot 为快照** | Product：name/sku/category/price/currency/url/audience/useScenes/sellingPoints Json/differentiators/evidence/complianceNotes/adaptationStatus；ProductCard 可跨任务复用；ProductSnapshot 变为 Product 的导入快照 |
| 5 | Asset | assets-service 无独立模型（生成物 UUID 占位） | **新建 Asset 模型** | type(image/video/audio/document/logo)/source(UPLOAD/GENERATED/IMPORTED)/sourceJobId/licenseNote/usageRights/version/binaryUrl(走 media-storage) |
| 6 | Persona | PersonaProfile | **扩展** | +description/appearance Json/voiceProfileId/linkBrandKit/toneRules |
| 7 | Campaign | ✗ | **新建** | 见 §7 状态机；+businessGoal/targetAudience/budgetSec/brief 关联 |
| 8 | CreativeBrief | ✗ | **新建** | campaignId/strategy Json(渠道目标/人群/钩子/卖点/风险/CTA)/creativeAngles Json(3-5 角度)/requiredAssets Json/channelPlan Json/llmMeta(prompt/model/cost) |
| 9 | CreativeTemplate | ✗（爆款卡片≠模板） | **新建** | category/objective/channels/duration/aspectRatio/requiredSlots/optionalSlots/outputContract/policy（YAML→JSON 契约，industry-packs 内维护源文件） |
| 10 | Script | VideoScript | **扩展** | +campaignId/briefId/templateId/productId/brandKitId（证据链补全）；storyboard 保持 Json（契约由 Zod 强化为 ShotRow[]，含镜头类型/安全区/多比例适配） |
| 11 | Storyboard | VideoScript.storyboard Json | **扩展契约** | ShotRow 增 shotType/productPresentation/subtitleSafeArea/variants 9:16/1:1/16:9 |
| 12 | GenerationJob | ✗ | **新建** | 见 §7 状态机；+agentKind/templateId/inputSnapshot Json/model/params/costEstimate/receipt 关联 |
| 13 | GenerationReceipt | ActionReceipt（部分） | **扩展** | ActionReceipt 增 growth 专属字段（或新建 GenerationReceipt 1:1 关联）：inputAssetVersions/templateVersion/compiledPrompt/modelParams/cost/latencyMs/outputAssetIds/approvalStatus/publishStatus |
| 14 | Approval | ApprovalCheckpoint | **扩展** | +CHANGES_REQUESTED 决策值（现有 approved/rejected）+reviewComment + targetKind(brief/script/master/publish) |
| 15 | PublishTask | ✗（回执直写 ActionReceipt） | **新建** | 见 §7 状态机；+channel/metadata Json/exportBundleUrl |
| 16 | Experiment | ✗ | **新建** | hypothesis/variantAssetIds/metricsSnapshot Json/winner/conclusion |
| 17 | PerformanceMetric | PerformanceSnapshot（5 字段） | **扩展** | +ctr/3sRetention/inquiries/revenue/roi/assetId/templateId/hookType 归因维度 |
| 18 | AuditEvent | AuditLog | **复用+修枚举** | 新增 AuditAction：GROWTH_CAMPAIGN_CREATE / GROWTH_BRIEF_GENERATE / GROWTH_SCRIPT_GENERATE / GROWTH_JOB_DISPATCH / GROWTH_IMAGE_GENERATE / GROWTH_PUBLISH / GROWTH_EXPERIMENT_* 等 |
| 19 | IndustryPack | industry-packs/foreign-trade | **复用+扩展** | M6：模板包/工作流/规则注入 Template Contract 种子 |

> 迁移纪律：每个 Prisma 变更 → `prisma migrate dev`（本地）→ 提交 migration → 部署侧 `prisma migrate deploy` + `prisma generate` + 重启 dev server（项目 memory 已有 P3018/旧 client 教训）。

---

## 7. 核心状态机落地设计

现状：状态只存在于前端 `FactoryPhase`（12 态本地字符串），刷新即丢。目标：**全部状态服务端持久化，前端只读投影**。

```
Campaign:      DRAFT → PLANNED → IN_PRODUCTION → REVIEW → READY_TO_PUBLISH
                    → PUBLISHED → MEASURING → REVIEWED → ARCHIVED
GenerationJob: DRAFT → QUEUED → RUNNING → SUCCEEDED | FAILED | CANCELLED
Approval:      NOT_REQUIRED → PENDING → APPROVED | REJECTED | CHANGES_REQUESTED
PublishTask:   DRAFT → READY → SCHEDULED → PUBLISHED | FAILED | CANCELLED
```

**实现要点：**
1. 状态字段为 Prisma String + Zod 枚举校验（项目现有惯例，不引入 DB enum 以便迁移）；
2. 状态流转必须经服务层 `assertTransition(legal map)`，非法流转抛 400 + 审计；
3. 每次流转写 AuditEvent（专属枚举）+ 状态快照；
4. **Campaign 状态由其子对象派生**（如所有 GenerationJob SUCCEEDED + Approval APPROVED → READY_TO_PUBLISH），派生逻辑在服务端定时/事件驱动计算，前端不计算；
5. 旧 4-Agent 的 phase 映射：producing→GenerationJob.RUNNING、script-approval→Approval(script,PENDING)、video-approval→Approval(master,PENDING)、monitoring→Campaign.MEASURING。

**异步任务基建选型（M0-2 决策点）：**
- 方案 A：复用现有 workflow runtime-engine（dispatchEnvelope 已在反哺闭环使用，已有 Workflow/WorkflowRun 表）承载 GenerationJob —— 零新增基建，推荐优先评估；
- 方案 B：Redis+BullMQ 独立队列（执行要求建议项）—— 适合后期量大后拆分；
- 决策规则：A 能满足（阶段状态持久化、断点查询、SSE 推送）则选 A，不满足再申请 B。

---

## 8. M0-M6 阶段执行计划（v1.1 起已被 Prompt 包 v2.0 取代，保留作历史与验收锚点参考）

> **supersede**：本节 M0-M6 结构已被 [02-prompt-pack.md](./02-prompt-pack.md) v2.0（P0-P10 主干）取代。阶段语义映射：M0→P0、M1→P1、M2→P2/P3、M3→P2/P4/P5、M4→P6、M5→P7、M6→P8，另新增 P9（真实能力接入，门控）/P10（门面、退役、蓝绿上线）。关键裁决变更：① 生成能力 MVP 全面 Mock-first（原 M3-2 直连真实图像后移 P9 门控）；② 模板 MVP 12 个（原 30-50 转 backlog）；③ 双行业包（foreign-trade-growth + ecommerce-performance）。原文保留如下。

### M0 工程与治理底座
| 项 | 内容 |
|---|---|
| 任务 | ①M0-1 领域模型：§6 全部新建/扩展模型 + AuditAction 枚举 + migration；②M0-2 服务端 Run 引擎：GenerationJob 状态机 + 任务派发 + 阶段状态 API（SSE/轮询）+ 前端订阅 hook（use-generation-job）；③M0-3 即时缺陷修复：D1 deconstruct 服务端产出 only / D2 枚举全量替换 / D3 product-parse 真实抓取或显式 SIMULATED 标注 |
| 复用 | withRBAC / ApprovalCheckpoint / media-storage / workflow runtime-engine（评估） |
| 验收门槛 | 本地一键启动 ✓；CI 全绿（含新增单测）；审计事件按新枚举可查（psql 查询演示）；GenerationJob 断点续跑演示（刷新页面状态不丢） |
| 明确不做 | 不接任何真实模型；不动旧前端链路 |

### M1 企业品牌上下文
| 项 | 内容 |
|---|---|
| 任务 | ①BrandKit 扩展 + 管理 UI（/growth/brand）+ API；②Product 实体 + 商品导入（URL 解析真实化或显式标注 + 图片上传）+ 管理 UI；③Asset 模型 + 素材库增强（来源/授权/版本/二进制走 media-storage） |
| 复用 | assets-service、media-storage、asset-cdn、product-service（改造） |
| 验收门槛 | **一个商品可被稳定复用到多个创意任务**（同一 Product 发起 2 个不同任务，引用同一 productId+version）；BrandKit 禁用词在后续脚本生成中被强制校验（单测） |
| 明确不做 | 不做视觉预览编辑器 |

### M2 内容策略编排
| 项 | 内容 |
|---|---|
| 任务 | ①Campaign 实体+状态机+列表/详情页（/growth/campaigns）；②CreativeBrief + 创意角度生成——LLM 接入（优先 callLlmJson 现有跨 Provider 降级通道；先查 clawhub 有无排名靠前的 content-strategy skill，确认无法满足才自研 prompt 编排）；③Script/Storyboard 结构化生产链：LLM 脚本替代 growth-content.ts 模板字符串，输出可执行 ShotRow（镜头类型/时长/prompt/字幕安全区/多比例） |
| 复用 | script-service 落库/版本/审批框架、growth-schemas.ts Zod、pack-modules 加载器、callLlmJson |
| 验收门槛 | **从商品信息生成可人工确认的内容战役**（Product → Brief(3-5 角度) → 人工确认 → Script+Storyboard，全程服务端 Job，刷新不丢）；无证据拒生成/禁用主张阻断回归通过 |
| 明确不做 | 不做多 Agent 协作编排（M6 后） |

### M3 模板化生产
| 项 | 内容 |
|---|---|
| 任务 | ①CreativeTemplate Contract 体系（Zod schema + 种子 30-50 个：外贸10/UGC12/广告图10/IP8/SaaS5）+ 模板库页（Higgsfield 式横滑+分类 tabs）；②Prompt Compiler（Template slots + BrandKit + Product → 编译 prompt）+ **真实图像生成接入**（优先级：OpenClaw 图像连接器 → clawhub 出图 skill → ZHIPU/Seedream 现有通道直连；落 GenerationReceipt 完整版）；③首页改版（§1 结构）+ 生成结果版本管理 + feature flag 切换 |
| 复用 | RenderProfile 路由、checkBudget 熔断、GeneratedImage 模型、chat-creator-dialog 骨架、HotReferenceGrid 样式 |
| 验收门槛 | **能从模板生成可下载的图任务结果**（真实图片文件落 media-storage，可 URL 访问下载；Receipt 含编译 prompt/模型/参数/成本）；未接真实的环节（视频/TTS）UI 显式"暂未接入"而非假成功 |
| 明确不做 | 不自研图像模型；不做 1000+ 模板 |

### M4 人工治理与分发
| 项 | 内容 |
|---|---|
| 任务 | ①Approval 扩展（CHANGES_REQUESTED+评论）+ 审批中心页（/growth/approvals，聚合待办）；②PublishTask 实体+状态机 + **导出包**（视频/封面/字幕/文案 zip，真实下载）；③渠道连接器评估（先查 clawhub social 发布 skill；无 → 仅实现导出 + DRAFT_ONLY 草稿上传占位接口，UI 标注"渠道接入规划中"） |
| 复用 | ApprovalCheckpoint/decide、publish-service 门禁逻辑（checkDistributionMode） |
| 验收门槛 | **未审批内容不能进入发布队列**（e2e：绕过 API 直接创建 PublishTask → 400+审计）；审批中心可批量处理待办 |
| 明确不做 | 不默认自动发布；不做 OAuth 全平台矩阵 |

### M5 数据闭环
| 项 | 内容 |
|---|---|
| 任务 | ①PerformanceMetric 扩展（CTR/3s留存/询盘/转化/ROI + assetId/templateId/hookType 归因维度）+ 数据回流通道（analytics-service 接真实 API 或手工导入 CSV）；②Experiment A/B；③复盘报告 + AI 归因建议（LLM 替代 D4 硬编码，先查 clawhub analytics skill） |
| 复用 | PerformanceSnapshot、feedback-service 闭环派发（dispatchEnvelope）、monitor 页升级 |
| 验收门槛 | **能定位高/低表现素材及其创意原因**（同一 Campaign 下按 template/hook 维度对比报告）；复盘报告含下一轮建议且可一键发起下一轮 Campaign |
| 明确不做 | 不做全平台数据源矩阵 |

### M6 行业工作流包
| 项 | 内容 |
|---|---|
| 任务 | ①foreign-trade pack 端到端：10 个外贸模板 Contract + 工作流（steps.yaml 升级为 Campaign 语义）+ 多语言（英文）写作规则；②端到端演示包：种子数据 + Playwright e2e 全链路 + 演示脚本 |
| 复用 | industry-packs 体系、scenario-pack-loader、growth-schemas |
| 验收门槛 | **一个行业场景端到端交付可演示**（外贸场景：导入商品→英文 Brief→模板出图→审批→导出→（模拟）发布→数据→复盘建议）；Playwright 全链路绿 |
| 明确不做 | 不铺多行业（电商/IP pack 为下一迭代） |

### 阶段依赖与并行性

```
M0 ──→ M1 ──→ M2 ──→ M3 ──→ M4 ──→ M5 ──→ M6
       └──────────────┴── M3 模板体系可与 M2 后期并行
M0-3 缺陷修复独立，可提前插入任何时点
```

---

## 9. 统一 DoD 执行细则（每个 Prompt 必须逐条自检）

1. **领域对象**：变更涉及的状态流转走了 assertTransition；权限经 withRBAC 且测试覆盖 MEMBER 越权 403；
2. **契约**：migration 已提交；Zod schema 与 Prisma 模型同步；API 返回 `{success, error, data}` 项目惯例；
3. **入口**：有真实页面/API 操作路径（禁止只写静态界面）；
4. **测试**：正常路径 + 异常路径（含非法状态流转 400）+ 权限路径三分类单测；关键链路 Playwright；
5. **数据**：种子或 Mock 数据可演示（seed 脚本或 fixtures）；
6. **审计**：新 AuditAction 枚举落库，"谁何时何输入触发何操作"可查；
7. **验收**：提供验收脚本/命令清单，全部可执行通过；
8. **复盘**：按模板产出阶段复盘文档（已完成/未完成/风险/下阶段接口），追加至本目录 `03-retrospectives.md`（滚动追加，不新建散文件）。

---

## 10. 待用户决策项（批准本计划时一并确认）

| # | 决策点 | 建议 |
|---|---|---|
| Q1 | 总体路径：绞杀者分层重构（本文档） | 建议：批准 |
| Q2 | M0-2 任务基建：优先评估复用 workflow runtime-engine（方案 A），不满足再 BullMQ（方案 B） | 建议：A 优先，M0-2 Prompt 内含评估关卡 |
| Q3 | 生成接入顺序：图像→脚本LLM→TTS→视频合成 | 建议：批准（图像上游能力最成熟） |
| Q4 | 自研授权：Template Contract 体系 / Brand-Product OS 建模 / 服务端 Run 引擎 属"现有能力无法满足"的自研项 | 建议：按 §6/§7 批准自研 |
| Q5 | 主题：保持现有浅色主题，深色皮肤延后 | 建议：批准 |
| Q6 | 旧链路退役时点：M3-3 切换 + 一个发布周期后删除 | 建议：批准 |

**v1.1 裁决记录（2026-09-15 与用户分步 Prompt 包合并时全部落定）**：
- Q1 批准：绞杀者分层重构，主干改为 P0-P10（用户包 P0-P8 为基础 + 新增 P9/P10）；
- Q2 批准：runtime-engine 复用评估关卡落在 P5 Job Orchestrator（先评估后实施，不满足再申请 BullMQ）；
- Q3 修订：生成接入顺序不变（图像→脚本→TTS→视频），但**全部后移至 P9 门控执行，MVP 期（P0-P8）全面 Mock-first**——这是与 v1.0 最大的路径变更，目的是先保证全链路与证据链真实完整，再换真实外部能力；
- Q4 批准：自研范围按 §6/§7 建模 + 各 Prompt 注入块标注执行；P9 各子项仍需逐项授权；
- Q5 批准：保持现有主题体系；
- Q6 修订：退役时点后移至 P10，与首页改版（feature flag）、蓝绿上线合并执行。

---

## 11. v1.1 修订记录（Prompt 包合并裁决明细）

| # | 分歧点 | v1.0 本计划 | 用户分步包 | v2.0 裁决 |
|---|---|---|---|---|
| 1 | 外部模型接入时点 | M3-2 直连真实图像 | Mock-first（DeterministicMockProvider 等） | **用户包胜**：P0-P8 全 Mock + 可替换 Provider 接口；真实接入 = P9 门控（复用优先评估 + 用户逐项授权） |
| 2 | 模板数量 | 30-50 | 12 | 12 为 MVP 下限；30-50 扩充清单转 P8 后 backlog |
| 3 | 行业包 | 仅 foreign-trade | foreign-trade-growth + ecommerce-performance | 双包 |
| 4 | 首页 Command Bar | M3-3 | 未提及 | 后移 P10（链路完整性优先于门面） |
| 5 | 旧链路退役 | M3-3 flag 切换 | 未提及 | P10（与蓝绿上线合并，退役 PR 需单独批准） |
| 6 | Prompt 粒度 | 18 个细粒度 | 9 个整块（每个先检查前序交付物） | 用户包 9+2 结构胜（强制前序检查防阶段断裂）；v1.0 的细粒度验收锚点并入各 Prompt「验收增补」 |
| 7 | 审计 | 专属枚举 | AuditEvent 接口 + inputHash | 合并：现有 AuditLog 扩展（禁并行审计系统）+ inputHash + 专属枚举 |
| 8 | 复盘载体 | 03-retrospectives.md 滚动追加 | docs/verification/M*-*.md 每阶段报告 | 用户包结构胜；DoD 第 8 项改为写入对应 M*-*.md（模板由 P0 的 TEMPLATE.md 定义） |
| 9 | 参考内容解析 | M3 服务端真实化（含抓取） | MVP 仅用户提供的结构化摘要/字幕 | 用户包胜：不下载不抓取外部视频；另增 adaptationConstraints 防复刻正向约束输出 |
| 10 | Asset 授权 | licenseNote 警示徽章 | 未声明授权不可用于生产 | 用户包胜：升级为硬门禁（assertAssetUsable，400 拒绝） |

**用户包未覆盖、本仓注入保留项**（详见 02-prompt-pack §0.2）：红线 R1-R5、存量缺陷 D1-D5（D1/D3 在 P0 最小修复，D2/D4/D5 随新模块根治）、legacy 共存与目录隔离（/api/content-factory/* 与 lib/server/content-factory/）、复用清单与评估关卡（§2.3）、P9/P10、Prisma 迁移与蓝绿部署纪律（B7/B6）。
