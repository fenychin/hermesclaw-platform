# Orrix Content Factory 分步执行 Prompt 包（合并版）

| 项 | 值 |
|---|---|
| 版本 | v2.0（supersede v1.0 的 M0-M6 结构） |
| 日期 | 2026-09-15 |
| 主干 | 用户分步 Prompt 包 P0-P8（正文全文保留）+ 本仓注入（存量代码防线）+ 新增 P9/P10 |
| 配套 | [01-execution-plan.md](./01-execution-plan.md) v1.1（基线审查结论 + 合并裁决记录 §11） |
| 执行方式 | 严格按序执行，每个 Prompt 先检查前序交付物再继续；任何与红线冲突的情况停止并上报 |

> **变更记录**
> - v1.0 2026-09-15：初版（M0-M6，18 个细粒度 Prompt）。
> - v2.0 2026-09-15：与用户分步 Prompt 包（P0-P8）比对合并。采用 P0-P8 为主干（9+2 结构替代 18 细粒度结构，强制"先检查前序交付物"防阶段断裂）；生成能力改为 MVP 全面 Mock-first（原"直连真实图像"后移 P9 门控）；注入存量代码防线（红线 R1-R5、缺陷 D1-D5、legacy 共存策略、复用评估关卡）；新增 P9（真实能力接入，门控）与 P10（门面/退役/蓝绿上线）。裁决明细见 01-execution-plan.md §11。

---

## §0 比对结论（取长补短）

### 0.1 用户包优势 → 全部采纳

| # | 用户包要素 | 采纳方式 |
|---|---|---|
| A1 | Prompt 0 工程审计先行 + 统一目录 + verification 模板 | P0 全盘采纳；00-baseline-audit.md 以 01-execution-plan.md §2-§5 已完成的存量审查为底稿补全 |
| A2 | AuditEvent 最小接口 + inputHash | P0 在现有 AuditLog/writeAuditLog 上扩展（**禁止并行审计系统**） |
| A3 | Mock-first Provider Adapter（DeterministicMockProvider / MockStrategyProvider / MockPublisher / DeterministicMockMetricsProvider） | P3-P7 全部采纳；替代 v1.0 的"M3-2 直连真实图像"冒进路径；真实接入后移 P9 门控 |
| A4 | 软删除/归档 + Product 必须挂 BrandKit + Asset 无授权不可用于生产 | P1 数据规则采纳（Asset 授权从"警示徽章"升级为硬门禁） |
| A5 | 审批人不可自审高风险内容 | P6 采纳（riskLevel=high 且 reviewer==requestedBy → 403） |
| A6 | 复盘三分离（可观测事实/系统推断/待验证假设） | P7 采纳为硬输出 schema |
| A7 | 双行业包（foreign-trade-growth + ecommerce-performance）/ 12 模板 MVP | P2 采纳（30-50 扩充转 P8 后 backlog） |
| A8 | 参考内容 MVP 仅接受用户提供的结构化摘要/字幕文本 | P4 采纳（不下载、不抓取外部视频；另输出 adaptationConstraints 防复刻正向约束） |
| A9 | 重新生成=新 Job 不覆盖旧版本 / Receipt 版本快照不可变 | P5 采纳 |
| A10 | 12 域最终验收清单 + Demo Runbook + BLOCKED 语义 | P8 采纳并增补 4 域（见 §14） |
| A11 | 5 周执行节奏 | 采纳，另加第 6-7 周 P9/P10（门控可选，见 §15） |

### 0.2 本包 v1.0 独有 → 注入保留（用户包未覆盖、本仓必需）

| # | 注入项 | 为什么必须有 |
|---|---|---|
| B1 | 红线 R1-R5（尤其 R1：禁止前端生产编排） | 现仓病根：use-content-factory.ts 726 行浏览器状态机，刷新丢运行；用户包未感知存量代码 |
| B2 | 存量缺陷 D1-D5 修复（D1 反拆可被客户端伪造 = 安全漏洞） | 生产环境 os.acadai.cn 正在跑旧链路，不能等新链路建成再修 |
| B3 | 旧链路共存与退役策略（feature flag + P10 退役） | 用户包未涉及生产可用性 |
| B4 | 复用清单与评估关卡（withRBAC/ApprovalCheckpoint/media-storage/checkBudget/HotReference/callLlmJson/runtime-engine） | 项目最高优先级指令：优先复用上游能力，禁止默认自研 |
| B5 | P9 真实能力接入（OpenClaw/clawhub 评估门 + 自研授权门） | Mock 终究要换真，接入路径与回滚开关预先定义 |
| B6 | P10 门面（Command Bar 首页）+ AGENTS.md §13 蓝绿部署纪律 | 部署纪律是本仓 P0 级治理规则（2026-08-25/26 事故后强制） |
| B7 | Prisma 迁移纪律（migrate deploy + generate + 重启 dev server；P3018 处理） | 本仓血泪教训（project memory 已固化） |
| B8 | 新旧模块目录隔离（lib/server/content-factory/ 新目录，不纠缠 legacy growth/） | 降低对生产代码的扰动；legacy 13 个 SIMULATED 服务不迁移不改造，P10 统一退役 |

### 0.3 分歧裁决

| 分歧 | v1.0 本包 | 用户包 | 裁决 |
|---|---|---|---|
| 外部模型接入时点 | M3-2 直连真实图像 | Mock-first | **用户包胜**：P0-P8 全 Mock + 可替换接口；P9 门控接真 |
| 模板数量 | 30-50 | 12 | 12 为 MVP 下限，30-50 转 backlog |
| 行业包数量 | 1（foreign-trade） | 2 | 双包 |
| 首页 Command Bar | M3-3 | 未提及 | 后移 P10（链路完整性优先于门面） |
| 旧链路退役 | M3-3 flag 切换 | 未提及 | P10（与蓝绿上线合并） |
| Campaign 9 态状态机 | 相同 | 相同 | 一致，直接沿用 |

### 0.4 「真实落地」统一定义（最高原则，先于一切 Prompt）

> 本项目的历史病根是"SIMULATED 假实现冒充完成"。为杜绝再次跑偏，"每个功能真实落地"精确定义为：

| 类别 | 要求 |
|---|---|
| **必须真实实现（禁止 Mock）** | 领域模型与迁移、状态机与流转校验、服务层逻辑、API 与错误处理、页面交互、权限边界、审批门禁、审计事件（含 inputHash）、导出包（zip 真实文件可下载）、文件存储链路（写盘→URL 可访问）、测试、种子数据 |
| **允许 Mock（必须显式）** | 外部付费/模型能力：策略 LLM、脚本 LLM、图像/视频/语音生成、真实发布平台、真实广告平台 API。一律通过 Provider Adapter 接口 + DeterministicMockProvider 实现；Receipt 如实记录 `provider: "DeterministicMock*"`；UI 显式「模拟」标注 |
| **绝对禁止** | 假装外部能力真实（simulated:true 冒充成功）；只写静态界面无 API；只写服务无页面入口；测试不覆盖权限/异常路径 |

---

## §1 通用头部（每个 Prompt 自动携带，不重复书写）

```
【角色】你是 Orrix Content Factory 重构执行者。产品定义：企业品牌资产与增长目标驱动的 AI 内容战役生产系统（非单次素材生成工具）。

【全局红线（违反任一 = 立即停止并上报）】
R1 禁止在前端新增生产编排逻辑；前端只做发起/订阅/渲染/决策。多步流程串联一律走服务端 Job/状态机。
R2 禁止假实现冒充真实（见 §0.4 定义）：内部功能禁止 Mock；外部能力 Mock 必须显式命名（DeterministicMock*/Mock*）、Receipt 如实记录 provider、UI 标注「模拟」。
R3 禁止使用 GROWTH_PROSPECT_SCORE 万能审计枚举；每个动作用 P0 定义的专属 AuditAction；关键审计带 inputHash。
R4 禁止绕过审批门直出内容；模板 policy.human_review_required=true 强制审批；AUTO_APPROVED 无人值守发布禁止。
R5 生产部署必须走 AGENTS.md §13 蓝绿流程（构建 --concurrency=1、先停活跃色+sidecar、§13.8 候选预览、§13.7 promote 批准）；本阶段不部署则不涉及。

【工程规范】Next.js(App Router)+TS+Tailwind；Prisma+PostgreSQL（迁移必须提交 migration；部署侧 migrate deploy + generate + 重启 dev server）；API 返回 {success,error,data}；测试 Vitest（正常/异常/权限三路径）+ Playwright（apps/web/playwright.config.ts 已有，新增 content-factory project）；状态机流转必须经 assertTransition（非法跳转 400+审计）。

【复用优先指令（最高优先级）】开发任何新能力前：①查询 OpenClaw/Hermes 上游现有能力；②查 clawhub 排名靠前且安全验证的 Skill；③确认无法满足 → 向用户说明并申请自研授权；④获授权后执行。各 Prompt 标注的复用清单见 §2。

【完成定义 DoD（缺一即未完成）】①领域对象/状态流转/权限规则明确；②migration+类型+接口契约+错误处理；③真实页面或 API 入口；④正常/异常/权限三路径自动化测试；⑤可演示种子数据；⑥审计事件落库可查；⑦验收脚本全部通过；⑧复盘写入 docs/verification/M*-*.md（按 §2 模板 TEMPLATE.md）。
```

---

## §2 目录与复用映射（每个 Prompt 执行前必读）

### 2.1 目录映射（用户包要求 → 本仓实际）

| 用户包要求 | 本仓落地 | 说明 |
|---|---|---|
| docs/content-factory/ | ✅ 本目录 | 01-execution-plan.md（基线审查）+ 02-prompt-pack.md（本包）已迁入 |
| docs/adr/ | → **docs/decisions/** | 既有 ADR-037~040 所在；新 ADR 续号（ADR-041 起） |
| docs/verification/ | ✅ 既有目录 | 直接追加 M0-foundation.md 等各阶段报告；TEMPLATE.md 由 P0 建立 |
| tests/e2e/ | → **apps/web/src/test/e2e/** | 既有 e2e 位置（foreign-trade-smoke.test.ts）；Playwright 配置在 apps/web/playwright.config.ts |
| src/modules/content-factory/ | → **apps/web/src/lib/server/content-factory/**（服务）+ **apps/web/src/components/content-factory/**（组件）+ **apps/web/src/hooks/use-content-factory-v2.ts**（订阅 hook） | 新模块目录，与 legacy growth/ 完全隔离 |
| API 前缀 | **/api/content-factory/\*** | 与 legacy /api/growth/factory/\* 零冲突 |
| 页面路由 | 新页面用不冲突路径：/growth/brand、/growth/products、/growth/templates、/growth/campaigns、/growth/approvals、/growth/performance | /growth 首页改造延后 P10；legacy 页面（library/assets/monitor/projects）P10 前不动 |

### 2.2 质量门禁现状（P0 验证而非新建）

| 门禁 | 现状 |
|---|---|
| lint | ✅ `pnpm lint`（turbo lint） |
| typecheck | ✅ `pnpm typecheck`（turbo run typecheck） |
| unit test | ✅ `pnpm test`（turbo run test, Vitest） |
| build | ✅ `pnpm build`（turbo build；**生产构建必须 --concurrency=1**，R5） |
| e2e | ✅ apps/web/playwright.config.ts（chromium-projection project）+ apps/web/src/test/e2e/ |
| CI | ✅ .github/workflows/（ci.yml / domain-boundary-check.yml / projection-ui-gate.yml / build-push.yml） |

### 2.3 既有复用清单（禁止重复造轮子）

| 能力 | 位置 | 用途 |
|---|---|---|
| RBAC 中间件 | lib/server/api-handler（withRBAC） | 全部新 API 权限门 |
| 审批系统 | lib/server/approval + ApprovalCheckpoint + /api/approvals/[id]/decide（L3 confirm 门禁） | P3/P4/P6 审批扩展基础 |
| 存储适配层 | lib/server/growth/media-storage（local/oss 可插拔） | P1 Asset 存储（已满足"不硬编码存储厂商"） |
| 成本熔断 | industry-packs/foreign-trade/src/growth-content.ts checkBudget | P5 Job 成本预估/熔断（前后端同源公式） |
| 爆款参考库 | HotReferenceVideo + hot-reference-service + /growth/library | P4 参考内容来源（结构化摘要可从爆款库元数据派生） |
| LLM 通道 | callLlmJson（含跨 Provider 降级，项目硬约束） | P9-1/P9-2 真实 Strategy/Script Provider |
| 工作流引擎 | lib/server/workflow/runtime-engine（dispatchEnvelope） | P5 Job Orchestrator 评估关卡（优先复用） |
| Zod schema 组织 | industry-packs/foreign-trade/src/growth-schemas.ts | P2 模板契约 schema 放置模式 |
| 行业包加载 | lib/server/growth/pack-modules + packages/agent-os scenario-pack-loader | P2 模板/Pack 种子加载（不破坏现有契约） |

---

## §3 Prompt 0：项目审计与工程底座

### 执行正文（用户原版）

```
你是 Orrix Content Factory 的技术负责人。先阅读当前仓库、README、架构文档、数据库模型和现有鉴权方式；不要假设项目是空的，也不要无理由替换既有技术栈。

目标：建立"内容工厂"可持续开发的工程底座，确保后续每个功能可测试、可审计、可复盘。

请完成：
1. 输出 docs/content-factory/00-baseline-audit.md：
   - 当前技术栈与目录结构
   - 已存在能力和可复用模块
   - 架构风险、重复模块和不可触碰边界
   - 推荐的增量实现路线
2. 建立 docs/content-factory/README.md，写明产品边界、核心对象、状态机、开发顺序和验收规则。
3. 建立统一目录：
   - docs/content-factory/
   - docs/adr/
   - docs/verification/
   - tests/e2e/
   - src/modules/content-factory/ 或项目等价目录
4. 建立 AuditEvent 的最小接口或抽象，不要先绑定具体业务；至少包含 workspaceId、actorId、action、entityType、entityId、inputHash、metadata、createdAt。
5. 配置或补齐最小质量门禁：lint、typecheck、unit test、build。
6. 为后续模块定义 Feature Completion Report 模板，位置为 docs/verification/TEMPLATE.md。

限制：
- 不开发 BrandKit、Product、Campaign 等业务功能。
- 不接入真实模型或真实发布平台。
- 不删除或破坏已有功能。
- 所有新增抽象必须有类型、测试和文档。

验证：
- 项目可一键启动。
- lint、typecheck、test、build 全部通过。
- 至少有一个 AuditEvent 单元测试。
- 输出本阶段完成报告 docs/verification/M0-foundation.md，列出命令、结果、遗留风险和下一阶段输入。
```

### 本仓注入（执行前必读）

1. **00-baseline-audit.md 底稿**：docs/content-factory/01-execution-plan.md §2-§5 已完成全量存量审查（5 前端页面 + 13 后端服务 + 15 Prisma 模型 + 治理资产 + 工程基线 + D1-D5 缺陷清单），直接以其为底稿补：目录结构导图、不可触碰边界（legacy growth/ 全部路由与服务、blue-green 配置、.vscode）、重复模块清单（新旧编排并存现状）。
2. **目录映射**：按本包 §2.1 执行——docs/adr/ → docs/decisions/（新 ADR 续号 ADR-041 起）；tests/e2e/ → apps/web/src/test/e2e/；src/modules/content-factory/ → apps/web/src/lib/server/content-factory/。在 00-baseline-audit.md 中写明映射及理由。
3. **AuditEvent 接口**：**禁止新建并行审计系统**。在现有 writeAuditLog/AuditLog 上扩展：①Prisma 加可空列 inputHash（对关键输入做 sha256，截断 500 字符规则沿用现有 reason 脱敏约束）；②定义内容工厂专属 AuditAction 枚举全集（GROWTH_CAMPAIGN_CREATE/UPDATE、GROWTH_BRIEF_GENERATE、GROWTH_SCRIPT_GENERATE、GROWTH_STORYBOARD_UPDATE/APPROVE、GROWTH_JOB_DISPATCH/SUCCEED/FAIL/CANCEL/RETRY、GROWTH_IMAGE_GENERATE、GROWTH_ASSET_UPLOAD/ARCHIVE、GROWTH_PRODUCT_IMPORT/UPDATE、GROWTH_BRANDKIT_UPDATE、GROWTH_TEMPLATE_PUBLISH/ARCHIVE、GROWTH_APPROVAL_REQUEST/DECIDE、GROWTH_PUBLISH/EXPORT、GROWTH_METRICS_IMPORT、GROWTH_EXPERIMENT_CREATE/CONCLUDE）。接口字段映射：actorId=actor、entityType=targetType、entityId=targetId、metadata=contextSnapshot。
4. **质量门禁**：四件套已存在（§2.2），执行验证 + 在 apps/web/playwright.config.ts 增加 content-factory e2e project（空目录骨架即可）。**不动** scripts/pre-commit-check.mjs 与既有 CI workflow 结构（ci.yml 加 e2e job 留到 P8）。
5. **【额外任务】legacy 最小安全修复（不等新链路）**：
   - D1：apps/web/src/app/api/growth/factory/reference/deconstruct/route.ts 移除 body.deconstruct 客户端透传（反拆结果只能服务端产出；保留确定性 SIMULATED 兜底但回执 simulated:true 不变）。补测试：客户端伪造 payload 被忽略。
   - D3：product-service.ts 假标题 `"{platform} 商品（SIMULATED 标题）"` 改为显式"（演示数据）"标注，UI 文案同步。
   - D2/D4/D5 不在本阶段修（D2 由新模块用新枚举自然规避、D4 在 P7 新模块替代、D5 由 P5 根除），在 M0-foundation.md 遗留风险中登记。
6. **Prisma 迁移纪律**：新增 inputHash 列 → migration 提交 → `npx prisma generate` → 本地 dev server 重启验证（防止运行中 dev server 加载旧 client 的 500 问题）。

### 验收增补

- `grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/` 结果为 0（新模块未出生即防线生效）；
- D1 伪造测试通过（客户端传 deconstruct 被忽略）；
- inputHash 往返测试（同输入同 hash、篡改输入 hash 变化）；
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全绿，命令与结果记入 M0-foundation.md。

---

## §4 Prompt 1：品牌与产品上下文层

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M1。先阅读：
- docs/content-factory/README.md
- docs/content-factory/00-baseline-audit.md
- docs/verification/M0-foundation.md
并严格沿用当前项目的技术栈、鉴权和审计方式。

目标：实现企业私有品牌上下文的最小闭环。用户可以创建 BrandKit、创建 Product Card、上传/关联资产，并在后续内容任务中复用它们。

请实现：
1. BrandKit：
   - 名称、品牌描述、目标市场、语调、主色/辅色、Logo
   - 禁用词、敏感主张、合规说明、默认语言
2. Product：
   - 名称、SKU、类目、产品链接、价格区间
   - 卖点、目标用户、使用场景、CTA、地区/语言
   - 与 BrandKit 的必填关联
3. Asset：
   - 文件元信息、用途、来源、授权状态、关联品牌/产品
   - MVP 可采用本地或对象存储适配层，不要硬编码存储厂商
4. 前端：
   - BrandKit 列表、创建、查看、编辑
   - Product 列表、创建、查看、编辑
   - BrandKit 下查看关联产品和资产
5. 权限：
   - 成员只能访问所属 Workspace 数据
   - 仅具备编辑权限者可修改品牌/产品
6. 审计：
   - 创建、编辑、归档 BrandKit/Product/Asset 必须记录 AuditEvent。

数据规则：
- Product 不能脱离 BrandKit 存在。
- 删除采用软删除或归档，不能直接物理删除关键业务记录。
- Asset 必须保留来源与授权字段，未声明授权状态时不可用于生产任务。

验证：
- 编写数据库、服务层、API、权限边界测试。
- 编写 Playwright：创建品牌→创建商品→上传/关联资产→刷新后仍可查看。
- 提供至少 1 个演示 BrandKit、2 个 Product、5 个 Asset 种子数据。
- 输出 docs/verification/M1-brand-product.md，包含页面截图路径或测试结果、API 清单、审计样例、已知限制。
```

### 本仓注入（执行前必读）

1. **BrandKit 模型**：现有 prisma BrandKit（5 字段：subtitleStyle/watermark/intro/outro）**扩展而非新建**——新增可空列：description/targetMarkets/toneOfVoice/primaryColor/secondaryColor/logoUrl/disallowedTerms(Json)/sensitiveClaims(Json)/complianceNotes/defaultLocale/version/archivedAt。迁移兼容存量行。
2. **Product/Asset**：新建模型（Product 与 BrandKit 必填关联 brandKitId；Asset.licenseStatus 枚举 declared/undecided/rejected——undecided 时生产任务引用必须 400，落 service 层函数 `assertAssetUsable()` + 单测，该函数是 P4/P5 校验链输入）。
3. **存储**：直接复用 lib/server/growth/media-storage（local/oss 可插拔，已满足要求），**禁止新建存储层**。
4. **权限**：复用 withRBAC；编辑权限 = ADMIN/OWNER，MEMBER 只读（403 测试覆盖）。
5. **页面路径**：/growth/brand、/growth/products（与 legacy 零冲突）；组件放 components/content-factory/。
6. **种子**：沿用 prisma/seed-growth.ts 模式新建 seed-content-factory.ts。
7. **禁用词校验函数**：本阶段产出 checkBrandCompliance(text, brandKit)（命中 disallowedTerms/sensitiveClaims → blocked+matched），P3/P4 强制调用——这是"品牌一致性"验收域的技术锚点。

### 验收增补

- checkBrandCompliance 中英文禁用词三路径单测；
- Asset 无授权引用拦截单测（assertAssetUsable）；
- 软删除验证：归档后列表不可见、DB 行仍在、审计有 GROWTH_*_ARCHIVE 事件。

---

## §5 Prompt 2：模板合同与行业工作流包

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M2-A。先阅读 M0、M1 的完成报告和当前数据模型。不要修改已完成的 BrandKit、Product、Asset 语义；如需变化，先写 ADR 并提供兼容迁移。

目标：建立 CreativeTemplate 与 IndustryPack，使模板从"视觉封面"升级为"可执行创意合同"。

请实现：
1. IndustryPack：
   - code、name、description、targetIndustry、status、version
   - MVP 内置两个 Pack：foreign-trade-growth、ecommerce-performance
2. CreativeTemplate：
   - 关联 IndustryPack
   - category：ugc_video、product_shot、ad_image、founder_ip
   - objective、channels、aspectRatio、duration、coverAsset
   - requiredSlots、optionalSlots、outputContract、policy，采用结构化 JSON/YAML
   - version、status、isSystemTemplate、workspaceId
3. Template Slot：
   支持 product_asset、product_benefit、target_audience、hook、cta、
   brand_voice、locale、persona、reference_style 等字段，并校验必填项。
4. 提供模板浏览页：
   - 按 IndustryPack、类别、渠道、内容类型筛选
   - 展示封面、使用目标、所需输入、输出规格
   - 模板详情页显示"可替换槽位"和"品牌/合规规则"
5. 内置至少 12 个高质量种子模板：
   - 外贸产品展示 4 个
   - 外贸询盘获客 2 个
   - 电商 UGC 3 个
   - 电商广告图 2 个
   - 创始人/IP 1 个
6. 所有模板创建、编辑、发布、归档都要保留版本和审计记录。

限制：
- 不接真实模型。
- 不做开放模板市场。
- 不能只存自由文本 Prompt；必须有可校验的槽位合同。
- 模板的 policy 必须包含版权、品牌露出和人工审批要求。

验证：
- 单元测试：必填槽位缺失、非法渠道、无授权 Asset、错误模板版本。
- E2E：创建/选择模板→绑定 Product 与 BrandKit→校验缺失槽位提示。
- 输出 docs/content-factory/template-contract.md 和 docs/verification/M2A-template-pack.md。
```

### 本仓注入（执行前必读）

1. **模板源文件位置**：foreign-trade-growth 模板 YAML 放 industry-packs/foreign-trade/templates/；ecommerce-performance 新建 industry-packs/ecommerce-performance/（manifest 结构对齐 foreign-trade）。加载复用 pack-modules 模式，**不破坏 scenario-pack-loader 契约**（packages/agent-os scenario-workflow-alignment 测试必须保持绿）。
2. **模板 policy 三条基线**（所有种子模板强制）：①版权——不复刻参考内容画面/人物/品牌/音乐；②品牌露出规则（product_logo_visible 等）；③human_review_required=true（与 R4 对齐）。
3. **coverAsset**：MVP 用占位封面 Asset（真实封面 AI 生成属 P9-2），占位必须标注来源。
4. **Schema**：Slot/Contract 用 Zod（对齐 growth-schemas.ts 组织方式）；YAML → JSON 契约加载时校验，非法模板拒绝入库。
5. **12 模板为下限**：30-50 扩充清单（外贸 10/UGC 12/广告 10/IP 8/SaaS 5，源自 01-execution-plan §8 原案）记入 M2A 报告 backlog，P8 后执行。
6. **ADR 触发**：若需改动 BrandKit/Product/Asset 语义（应不需要），先在 docs/decisions/ 写 ADR-041+ 并附兼容迁移。

### 验收增补

- 模板契约 Zod 往返测试（空/完整/非法槽位类型）；
- policy 基线三条存在性断言（12 个种子全量）；
- 加载器回归：既有 industry-packs 测试全绿。

---

## §6 Prompt 3：内容战役与策略编排

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M2-B。先阅读 M1、M2-A 的报告、数据模型和模板合同。目标是让用户从"一个商品"得到"可审核的内容战役"，而不是直接跳到素材生成。

请实现：
1. Campaign：
   - 关联 BrandKit、一个或多个 Product、IndustryPack
   - businessGoal：awareness、lead_generation、conversion、retention
   - targetAudience、channels、locale、budgetRange、deadline、status
2. CreativeBrief：
   - campaignId、templateId、creativeAngle、hook、keyMessage、proof、
     CTA、riskNotes、channelSpec、status
3. 策略编排服务：
   输入 BrandKit + Product + Campaign 目标 + 可选热点/参考摘要，
   输出 3 个结构化 CreativeBrief 草案。
   MVP 可通过可替换的 Mock Strategy Provider 实现，但接口必须支持未来接入 LLM。
4. 内容战役工作台：
   - 创建 Campaign
   - 选择商品、行业包、目标、渠道和语言
   - 一键生成 3 个创意角度
   - 人工编辑、保留、驳回创意角度
   - 从一个 CreativeBrief 进入后续脚本/分镜生产
5. 每个创意角度必须可追溯其输入 Product、BrandKit、Template 版本与策略提供者版本。
6. Campaign 状态必须遵循状态机，非法跳转必须被拒绝并记录审计。

内容策略输出必须包含：
- 内容目标
- 目标受众
- Hook
- 核心卖点
- 证据或信任元素
- CTA
- 渠道规格
- 风险提示
- 推荐模板

验证：
- 单元测试：状态机、权限、输入校验、三创意角度结构完整性。
- E2E：创建 Campaign→生成 3 个 Brief→人工保留一个→进入 IN_PRODUCTION。
- 输出 docs/verification/M2B-campaign-strategy.md，写明 Mock 与真实模型接入边界。
```

### 本仓注入（执行前必读）

1. **Campaign 状态机**（9 态）：DRAFT → PLANNED → IN_PRODUCTION → REVIEW → READY_TO_PUBLISH → PUBLISHED → MEASURING → REVIEWED → ARCHIVED。服务层 assertTransition（合法流转表 + 非法 400 + 审计）；**状态派生服务端计算**（如存在 RUNNING GenerationJob → IN_PRODUCTION），前端只读（R1）。
2. **MockStrategyProvider**：必须**确定性**（同输入同输出，保证测试可重复）+ providerVersion 字段（追溯要求）；接口签名按可替换设计，P9-1 接 callLlmJson 真实版。
3. **品牌强制校验**：Brief 生成必须过 checkBrandCompliance（P1 产出）——命中禁用词 → 重试一次 → 仍命中则 FAILED + 审计（R4：AI 不绕过品牌规则）。
4. **审批复用**：CreativeBrief 人工保留/驳回复用 ApprovalCheckpoint（扩展 targetKind=brief）；MEMBER 只能操作本人提交（服务端强制，现有 decide 语义）。
5. **追溯链**：CreativeBrief 落库字段含 inputProductVersion/inputBrandKitVersion/templateVersion/strategyProviderVersion（GenerationReceipt 快照的前置）。
6. **热点输入**：可选参考摘要来源 = HotReferenceVideo 元数据（hookType/trendScore，只取结构元数据，不取画面），P4 的 ReferenceAnalysis 是其深化。

### 验收增补

- 确定性 Mock 测试：同输入两次调用输出完全一致；
- 禁用词拦截链路单测（BrandKit.disallowedTerms 命中 → Brief FAILED）；
- 状态机全非法跳转矩阵测试（9×9 非法对全 400+审计）。

---

## §7 Prompt 4：脚本、分镜与参考内容合规解析

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M3-A。先检查 Campaign、CreativeBrief、Template Contract 是否已经可用。目标：将获批准的创意策略变成可执行、可审核、可生成的 Script 与 Storyboard。

请实现：
1. Script：
   - briefId、语言、标题、口播、屏幕字幕、发布文案、标签、CTA
   - version、status、reviewNotes
2. Storyboard：
   - scriptId、sequence、durationSec、shotType、visualDescription
   - productVisibility、dialogue、caption、audioInstruction、generationPrompt
   - safeArea、assetReferences、approvalStatus
3. Script/Storyboard 生成服务：
   - 输入 BrandKit、Product、CreativeBrief、Template Contract
   - 输出符合模板 outputContract 的脚本和分镜
   - MVP 用 Mock Provider，但保留 Prompt Compiler 接口
4. Reference Analysis：
   - MVP 仅接受用户填写的结构化参考摘要或字幕文本
   - 输出 Hook 类型、叙事结构、镜头节奏、CTA 形式
   - 禁止存储/输出"复刻原画面、人物、品牌、音乐"的指令
5. UI：
   - Script 编辑与版本对比
   - Storyboard 时间线表格
   - 单镜头批准、驳回、要求修改
6. 审计：
   - 所有脚本修改、版本发布、镜头审批均写 AuditEvent。

限制：
- 不下载、抓取或复制外部受版权保护的视频素材。
- 不承诺 AI 生成后可直接免审发布。
- 未通过 Storyboard 审批，不得创建 GenerationJob。

验证：
- 测试镜头时长总和、必填 CTA、禁用词、无授权资产、审批拦截。
- E2E：Brief→Script→Storyboard→审批一个可生产版本。
- 输出 docs/verification/M3A-script-storyboard.md，并列出合规拒绝样例。
```

### 本仓注入（执行前必读）

1. **Script 模型**：扩展既有 VideoScript（新增 campaignId/briefId/templateId/productId/brandKitId/language/title/voiceover/captions/publishCopy/tags/reviewNotes/status 列，可空兼容），**复用其版本递增 + 审计框架**（editStoryboard 的整表替换模式已验证，直接沿用）；不新建平行 Script 表。
2. **ReferenceAnalysis（新模块）**：输入仅限用户提供的结构化摘要/字幕文本（**不下载外部视频**——用户正文限制，也是 D1 根治方案）；输出除 Hook/叙事/节奏/CTA 外，**必须含 adaptationConstraints 防复刻正向约束**（不得复刻原品牌视觉/人物/背景/音乐，必须用本品牌卖点重写）。legacy ReferenceAnalysis 表不迁移，新模块独立实现。
3. **Prompt Compiler 接口**：本阶段只定义接口 + Mock 实现（确定性拼接），真实编译在 P9-1；接口签名：compile(TemplateContract, slots, BrandKit, Product) → compiledPrompt。
4. **门禁固化**：「未通过 Storyboard 审批不得创建 GenerationJob」实现为 service 层断言函数，其单测作为 P5 Job Orchestrator 的前置验收输入。
5. **合规校验链**（生成前全过）：checkBrandCompliance（品牌禁用词）→ checkProhibitedClaims（既有禁用主张清单，growth-content.ts 可复用）→ assertAssetUsable（P1 产出，assetReferences 全检）。
6. **单镜头审批**：approvalStatus 逐镜头 + 整体审批门（全部镜头 APPROVED 才可生成）。

### 验收增补

- 镜头时长总和 = 脚本目标时长（±10%）校验测试；
- adaptationConstraints 存在性断言（所有 ReferenceAnalysis 输出）；
- 合规拒绝样例 ≥4 类（禁用词/禁用主张/无授权资产/未审批生成尝试）记入 M3A 报告。

---

## §8 Prompt 5：生成任务、模型路由与生产回执

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M3-B。先阅读 M3-A 报告。目标：实现可替换模型供应商的生成编排层，并保证每次生成都可审计、可重试、可复盘。

请实现：
1. GenerationJob：
   - workspaceId、campaignId、storyboardId、templateVersion
   - jobType：image、video、voice、subtitle、cover、compose
   - provider、model、inputSnapshot、status、costEstimate、actualCost
   - outputAssetIds、errorCode、retryCount、createdBy
2. GenerationReceipt：
   - 输入 BrandKit/Product/Template/Script/Storyboard 的版本快照
   - 编译后的 Prompt
   - 模型、参数、耗时、成本、结果、失败原因、内容安全结果
3. Provider Adapter：
   - 定义 ImageGenerationProvider、VideoGenerationProvider、VoiceProvider
   - 默认实现 DeterministicMockProvider
   - 不在本阶段接入真实付费模型密钥
4. Job Orchestrator：
   - 已批准分镜才可入队
   - 支持 queued/running/succeeded/failed/cancelled
   - 支持幂等、失败重试、取消和超时
   - 生成结果写入 Asset，并带来源与授权状态
5. UI：
   - 生成队列和任务详情
   - 显示输入版本、任务状态、失败原因、输出预览
   - 支持重新生成，但必须创建新 Job，不覆盖旧版本
6. 所有生成、重试、取消、下载都记录审计。

验证：
- 单元测试：未审批分镜不能生成、失败重试、幂等、版本快照不可变。
- 集成测试：Mock Provider 成功与失败两种场景。
- E2E：批准分镜→创建 Job→完成→查看 Asset 和 GenerationReceipt。
- 输出 docs/verification/M3B-generation-orchestration.md。
```

### 本仓注入（执行前必读）

1. **Orchestrator 评估关卡（先做，结论写入 M3B 报告再继续）**：评估复用 workflow runtime-engine（dispatchEnvelope，反哺闭环已在用）承载 GenerationJob——满足 ①状态持久化 ②断点恢复 ③重试/取消/超时 ④幂等 则复用；任一不满足 → 停止，申请 BullMQ 自研授权。
2. **R1 验收锚点**：Job 状态全程服务端推进；**浏览器刷新/断线后队列与任务详情完整恢复**（这是 legacy use-content-factory 病根的对照验收，Playwright 固化）。前端仅有的 hook 是 use-content-factory-v2.ts（发起/订阅/渲染）。
3. **Mock 产出必须是真实文件**：DeterministicMockProvider 的输出（如确定性生成的占位 PNG）写入 media-storage → Asset 落库 → URL 可访问。**mock 的是模型能力，不是文件链路**——保证 P6 导出包在 mock 阶段即可全链路验证（§0.4 定义）。
4. **Receipt 扩展**：复用/扩展 ActionReceipt（加 compiledPrompt/modelParams/latencyMs/inputVersionSnapshot/outputAssetIds 字段）；**版本快照不可变**（写后禁 update，测试断言）。
5. **成本熔断**：复用 checkBudget（镜数×候选×单价）；costEstimate 入队前算、actualCost 完成后记、超限熔断复测。
6. **legacy 不动**：legacy 13 个 SIMULATED 服务不迁移不改造（P10 统一退役），新模块从零写在 lib/server/content-factory/。
7. **重新生成 = 新 Job**（用户正文）+ 旧 Job/旧 Asset 保留版本链。

### 验收增补

- 幂等测试：同 idempotencyKey 重复派发不重复执行/扣费；
- 熔断测试：costEstimate 超限 → QUEUED 前拒绝 + 审计；
- 刷新恢复 Playwright 用例（R1 对照验收）；
- Receipt 快照不可变性测试。

---

## §9 Prompt 6：审核、发布包与安全分发

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M4。先确认 GenerationJob、Asset、Campaign 状态机和审计系统可用。目标：让内容从"生成完成"变成"经授权审核后可发布或导出"，但首期不得默认真实自动发帖。

请实现：
1. Approval：
   - entityType、entityId、requestedBy、reviewerId、status
   - comment、checklist、decisionAt
   - 支持 APPROVED、REJECTED、CHANGES_REQUESTED
2. 审批规则：
   - 模板 policy 中 human_review_required=true 时必须审批
   - 未声明资产授权、命中禁用词、缺少品牌信息时自动拦截
   - 审批人不可审批自己的高风险内容
3. PublishTask：
   - channel、locale、scheduledAt、caption、hashtags、coverAssetId
   - contentAssetIds、status、externalReference、failureReason
4. 发布方式：
   - MVP 支持 Export Package：视频/图片、封面、字幕、标题、标签、发布说明
   - 提供 Mock Publisher Connector，模拟成功、失败和回执
   - 为未来真实渠道连接器定义统一接口
5. UI：
   - 审批中心
   - 发布前检查清单
   - 发布包下载与模拟发布记录
6. 审计：
   - 请求审批、决策、导出、发布、失败重试必须可查。

验证：
- 权限测试：创作者不能自审高风险任务；未批准内容不能发布。
- E2E：生成素材→申请审批→批准→创建发布包→Mock 发布→获得回执。
- 输出 docs/verification/M4-approval-publishing.md，附完整审批证据链样例。
```

### 本仓注入（执行前必读）

1. **审批系统扩展**：复用 ApprovalCheckpoint + /api/approvals/[id]/decide（**保留 L3 confirm 二次确认门禁**），扩展：CHANGES_REQUESTED 决策值 + reviewComment + checklist 字段 + entityType（brief/script/storyboard/master/publish）。
2. **自审隔离落地**：riskLevel=high 且 reviewerId==requestedBy → 403 + 审计告警（现有 ADMIN/OWNER 全审/MEMBER 仅本人规则保留不变）。
3. **自动拦截三件套**（发布前检查清单的机器执行层）：assertAssetUsable（无授权资产）→ checkBrandCompliance（禁用词）→ 品牌信息完整性（BrandKit 必填字段检查）；任一失败 → PublishTask 创建 400 + 结构化 failureReason。
4. **Export Package 是 MVP 的"发布"真产物**：zip 内含真实文件（mock 生成的真实文件 + 真实字幕/文案），走 media-storage，exportBundleUrl 可下载（curl 200 验证）。
5. **Mock Publisher Connector**：回执必须显式 `provider: "MockPublisher"` + UI「模拟发布」标注（R2）；模拟成功/失败/超时三态都可演示（失败路径是验收必需）。
6. **通知**：审批创建通知复用现有 notification-channels 通道（先查能力清单再接，禁止新建通知系统）。
7. **PublishTask 状态机**：DRAFT → READY → SCHEDULED → PUBLISHED/FAILED/CANCELLED，assertTransition + 审计（对齐 01-execution-plan §7）。

### 验收增补

- 未审批内容创建 PublishTask → 400 e2e（R4 对照验收）；
- 自审隔离 403 三角色矩阵测试（MEMBER/ADMIN/OWNER × 自审/他审）；
- 完整证据链样例：从 Approval 记录到 Export Package 下载 URL 到 Mock 回执的逐条审计 ID 串联，记入 M4 报告。

---

## §10 Prompt 7：数据回流、实验与复盘

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M5。先阅读 M4 报告，并确保 PublishTask 已有稳定 ID、模板版本、Brief 和 Asset 关联。目标：把一次发布转化为可比较、可归因、可指导下一轮内容生产的数据资产。

请实现：
1. PerformanceMetric：
   - publishTaskId、metricDate、impressions、views、watch3sRate
   - completionRate、clicks、ctr、engagements、leads、conversions、revenue
   - source、rawPayload、syncedAt
2. Experiment：
   - campaignId、hypothesis、primaryMetric、status
   - variants、winningVariantId、decisionReason
3. Metrics Provider：
   - 定义渠道数据回流接口
   - 实现 CSV 导入和 DeterministicMockMetricsProvider
   - 不在首期强制接入真实广告平台 API
4. Analytics：
   - Campaign 总览：素材数量、发布数、核心指标、成本
   - 对比维度：模板、创意角度、Hook、渠道、语言、素材版本
   - 自动复盘：表现最好/最差的素材、可能原因、下一轮建议
5. 复盘必须明确区分：
   - 可观测事实：指标变化
   - 系统推断：可能原因
   - 待验证假设：下一次实验要验证的变量
6. UI：
   - 指标导入
   - Campaign 数据看板
   - Experiment 详情与复盘报告
7. 所有导入、覆盖、计算、结论生成都写审计。

验证：
- 单元测试：CTR、完播率、胜出变体计算、空数据与异常数据。
- E2E：Mock 发布→导入指标→生成实验结论→创建下一轮 CreativeBrief 建议。
- 输出 docs/verification/M5-analytics-retrospective.md，附一个完整实验示例。
```

### 本仓注入（执行前必读）

1. **复盘三分离为硬 schema**：复盘报告输出结构化 JSON（facts[] / inferences[] / hypotheses[] 三段，每段有 schema），UI 分区渲染——这是"复盘质量"验收域的技术锚点，禁止混排成一段自然语言。
2. **legacy D4 在此替代**：新模块 Analytics 独立实现（基线=同 Campaign 历史数据或用户设定，不硬编码 0.4；归因维度=模板/角度/Hook/渠道/语言/素材版本真实数据），legacy feedback-service 不动。
3. **归因维度数据源**：PublishTask → PublishReceipt → GenerationReceipt 的版本快照链（P5 产出）保证每条指标能绑定 templateVersion/briefId/assetVersion——先断言这条链完整再写计算逻辑。
4. **CSV 导入**：列模板文档化 + 逐行校验（错误行报告不中断整批）+ 覆盖导入需显式确认 + 全程审计（用户正文"导入、覆盖…写审计"）。
5. **下一轮建议 → 一键创建**：复用 dispatchEnvelope 派发模式（legacy feedback-service 的 dispatchNextAfterApproval 模式可参考），创建下一轮 CreativeBrief 草案（进 P3 的人工确认流，不自动生产）。
6. **指标计算**：CTR=clicks/impressions、完播率=completionRate 均值、胜出判定=primaryMetric 显著性（MVP 用简单占比对比+最小样本量阈值，方法写入报告）。

### 验收增补

- 空数据/异常数据（负数、超 1 比率、重复导入）测试；
- 版本快照链完整性断言（指标→资产→模板→Brief 可追溯 e2e）；
- 完整实验示例（含三分离复盘报告全文）记入 M5 报告。

---

## §11 Prompt 8：外贸行业工作流包与端到端验收

### 执行正文（用户原版）

```
你正在实施 Orrix Content Factory 的 M6。先阅读所有 M0-M5 验收报告。目标：交付第一个可对外演示、可复盘、可扩展的 Industry Pack：foreign-trade-growth。

请实现：
1. 外贸行业包配置：
   - 目标：海外询盘、品牌信任、产品展示
   - 渠道：LinkedIn、TikTok、Instagram、独立站
   - 语言：英文优先，预留多语言
   - 合规规则：不得虚构认证、客户案例、产能、物流时效或产品功效
2. 内置工作流：
   "产品资料 → 英文内容战役 → 三个创意角度 → 脚本与分镜
   → UGC/产品展示生成 → 审批 → 发布包 → Mock 指标 → 复盘"
3. 内置至少 6 个外贸模板：
   - 工厂实力展示
   - 产品细节与工艺
   - 应用场景
   - 常见采购疑问
   - 产品对比
   - 客户询盘 CTA
4. 生成一个演示 Workspace 的完整种子数据：
   - 1 个 BrandKit
   - 2 个 Product
   - 1 个 Campaign
   - 3 个 CreativeBrief
   - 1 个已完成 Storyboard/Generation/Approval/Publish/Metrics 链路
5. 交付 Demo Runbook：
   - 从零演示步骤
   - 每一步预期页面/状态
   - 常见失败如何恢复
   - 业务验收问题清单
6. 执行最终质量审查：
   - 租户隔离
   - 权限
   - 状态机
   - 审批拦截
   - 审计证据
   - 生成回执
   - 指标回流
   - 可重复运行性

验证：
- 编写完整 Playwright E2E 测试，覆盖上述端到端工作流。
- 执行 lint、typecheck、unit、integration、e2e、build。
- 输出 docs/verification/M6-e2e-release-review.md：
  已验证功能、失败用例、风险等级、修复建议、是否允许进入 staging。
- 未通过任何关键安全或审计项时，明确标记为 BLOCKED，不得写"已上线"。
```

### 本仓注入（执行前必读）

1. **外贸 6 模板对齐 P2 种子**（P2 已含外贸产品展示 4 + 询盘获客 2 = 6 个，本阶段精化英文 locale 写作规则与合规规则注入，不重复造模板）。
2. **多语言**：英文 Brief/Script 生成的 locale 参数贯通（BrandKit.multiLanguageRules 注入 Provider prompt 上下文——mock 阶段即验证参数贯通，真实 LLM 在 P9）。
3. **e2e 入 CI**：ci.yml 新增 e2e job（Playwright content-factory project 全链路）。
4. **BLOCKED 语义**（用户正文）+ 蓝绿前置检查：M6 报告若结论"允许进入 staging"，附 AGENTS.md §13.5 checklist 核对结果（实际部署动作在 P10）。
5. **legacy 共存验证**：新旧链路同时可用互不干扰（旧 /growth 首页照常跑、新 /growth/campaigns 等正常），列入最终质量审查第 9 项。
6. **D1-D5 终验**：D1 伪造测试、D3 标注、D2 新模块零残留、D4 已替代（P7）、D5 已根除（P5 刷新恢复）——逐项在 M6 报告勾销。

### 验收增补

- §14 最终验收清单全项核查表（逐域 PASS/FAIL/BLOCKED）；
- Demo Runbook 按模板写入 docs/content-factory/demo-runbook.md；
- 完整证据链演示记录（BrandKit→…→Experiment Retrospective 逐环审计 ID 串联）。

---

## §12 Prompt 9：真实能力接入（新增，门控——P8 验收通过 + 用户逐项授权后才执行）

```
你正在实施 Orrix Content Factory 的真实能力接入阶段。前置：M6-e2e-release-review.md 结论"允许进入 staging"，且用户已逐项授权本 Prompt 涉及的真实接入范围。

【复用优先关卡（每子项先做，结论写入报告再实施）】
按"OpenClaw 上游能力 → clawhub 排名靠前安全 Skill → 现有 API 通道"顺序评估，取首个可用；全部不可用 → 停止并申请自研授权。

9-1 策略/脚本 LLM：
  评估 clawhub content-strategy/copywriting skill → 无法满足则用 callLlmJson
  （现有跨 Provider 降级通道，禁止自建 fetch LLM）实现 StrategyProvider/ScriptProvider
  真实版，替换 Mock；Brief/Script 仍强制过 checkBrandCompliance 与审批门。

9-2 图像生成：
  按 OpenClaw 图像连接器（GPT Image 2/Nano Banana/Seedream 通道）→ clawhub 出图
  skill → ZHIPU/Seedream 现有通道顺序评估；实现 ImageGenerationProvider 真实版。

9-3 语音/视频/合成：
  评估 clawhub voice/ffmpeg/lip-sync skill；全部不可用 → 申请自研 FFmpeg Composer 授权。

9-4 发布连接器：
  评估 clawhub social-publish skill；不可用 → 保持 Export Package + Mock Publisher
  （不阻塞本阶段其他子项）。

9-5 指标回流：
  评估平台 API/ADN 连接器与 clawhub analytics skill；不可用 → 保持 CSV 导入。

通用要求：
- Provider 注册表可配置（env/DB 切换 mock↔real，含回滚开关）；
- Receipt.provider 字段如实切换；真实/Mock 数据以 providerVersion 区分，统计不混算；
- 成本熔断与真实计费单价校准一次；真实链路每类至少 3 次成功 + 1 次失败重试记录；
- mock 回滚开关演练（切回 mock 全链路仍绿）。

验证：
- 真实图像产物 curl 可下载（200, image/*）；真实 LLM Receipt 含 prompt/model/cost/token；
- 全量回归（lint/typecheck/unit/e2e/build）绿；
- 输出 docs/verification/P9-real-providers.md：评估结论、选型依据、成本对照、回滚演练记录。
```

---

## §13 Prompt 10：门面、旧链路退役与蓝绿上线（新增，P9 后或与 P9 并行评估）

```
你正在实施 Orrix Content Factory 的门面改版、legacy 退役与生产上线。

10-1 首页 Command Bar（Higgsfield 式，结构见 docs/content-factory/01-execution-plan.md §1）：
  - Hero 任务式标题 + 悬浮样片（复用 HotReferenceVideo 封面）
  - 任务入口 chips（商品上新/广告测试/爆款改编/创始人IP/海外获客/活动传播）
  - Command Bar：意图输入 + 上下文 pills（Campaign/Product/比例/locale）
    + 「选择产品」+ CTA——发起即创建服务端任务（R1：无前端编排）
  - feature flag（NEXT_PUBLIC_FACTORY_V2 或 workspace 配置）控制新旧首页切换

10-2 legacy 退役 PR（仅计划先行，执行需用户单独批准）：
  - 删除 use-content-factory.ts 编排、旧 4-Agent 专属路由与入口
  - 保留共享模块：hot-reference（爆款库）、media-storage、assets 数据兼容
  - 退役后全量回归

10-3 蓝绿部署（AGENTS.md §13 全流程，P0 级治理规则）：
  - 构建 pnpm build --concurrency=1（服务器 7.3G 内存 OOM 教训）
  - 先停活跃色 + 非核心 sidecar 腾内存；构建完恢复
  - §13.8 公网候选预览（X-Hermes-Preview 头）验收；§13.7 promote 需管理员显式批准
  - 切流三切流点完整检查（upstream + /api/schedules + /api/notification-channels）

10-4 放量纪律：
  - admin 账号全量验收通过后才放量普通用户
  - 验收完关闭/改回 preview 头

验证：
- 新首页 e2e（发起任务→Job 推进→产物下载全链路）
- 公网候选预览验收记录 + promote 批准记录
- 退役后回归全绿
- 输出 docs/verification/P10-facade-retirement-release.md
```

---

## §14 最终验收清单（P8 全项核查 + P10 复核）

| 验收域 | 必须验证的问题 |
|---|---|
| 品牌私有上下文 | 不同 Workspace 的品牌、商品和资产是否完全隔离？ |
| 品牌一致性 | 是否能将 BrandKit 的语调、禁用词、视觉规则带入内容生产？ |
| 模板合同 | 一个模板是否明确输入槽位、输出格式、渠道规格和审批要求？ |
| 策略能力 | 是否能从商品和目标生成多个可解释、可编辑的创意角度？ |
| 合规解析 | 参考内容是否仅抽取结构，而非复刻人物、品牌、画面或音乐？ |
| 生产可控性 | 是否能追溯某项生成使用的模型、Prompt、模板、资产和版本？ |
| 审批治理 | 未审批、高风险、无授权资产内容是否被严格阻断？ |
| 发布安全 | 是否优先导出发布包，且模拟发布有回执和失败处理？ |
| 数据闭环 | 是否能把内容表现绑定到创意角度、模板和素材版本？ |
| 复盘质量 | 系统是否区分"事实指标""推断原因""待验证假设"？ |
| 审计能力 | 是否能还原从品牌资产到发布、指标、复盘的完整事件链？ |
| 可回归性 | 所有关键路径是否存在可重复执行的自动化测试？ |
| **（增）旧链路共存** | 新旧链路是否并行可用互不干扰？退役是否走独立批准？ |
| **（增）Mock 显式性** | 所有 Mock 是否显式命名/标注？真实与 Mock 数据是否以 providerVersion 区分不混算？ |
| **（增）部署纪律** | 上线是否走 §13 蓝绿（串行构建/候选预览/promote 批准）？admin 验收后才放量？ |
| **（增）存量缺陷闭环** | D1-D5 是否逐项修复并勾销（P0 修 D1/D3，P5 根除 D5，P7 替代 D4，新模块规避 D2）？ |

---

## §15 执行节奏

| 周 | Prompt | 交付 |
|---|---|---|
| 第 1 周 | P0 + P1 | 工程审计、质量门禁、AuditEvent、BrandKit、Product、Asset |
| 第 2 周 | P2 + P3 | 模板合同、双行业包、Campaign、策略编排 |
| 第 3 周 | P4 + P5 | 脚本、分镜、合规解析、生成任务、生产回执 |
| 第 4 周 | P6 | 审批、发布包、模拟渠道回执 |
| 第 5 周 | P7 + P8 | 指标回流、复盘、外贸行业包、全链路验收（staging 准入结论） |
| 第 6-7 周（门控可选） | P9 + P10 | 真实能力接入（需授权）、门面/退役/蓝绿上线 |

---

## §16 交付物索引

| 文档 | 产生阶段 |
|---|---|
| docs/content-factory/00-baseline-audit.md | P0 |
| docs/content-factory/README.md | P0 |
| docs/verification/TEMPLATE.md（Feature Completion Report 模板） | P0 |
| docs/verification/M0-foundation.md … M6-e2e-release-review.md | P0-P8 逐阶段 |
| docs/content-factory/template-contract.md | P2 |
| docs/content-factory/demo-runbook.md | P8 |
| docs/verification/P9-real-providers.md、P10-facade-retirement-release.md | P9/P10（门控） |
| docs/decisions/ADR-041+（仅当需变更已定稿语义时） | 按需 |

> **首个可演示成果的定义**（最终验收锚点）：不是"生成了一条视频"，而是一条具备完整证据链的企业内容生产记录——
> BrandKit → Product Card → Campaign → CreativeBrief → Template Contract → Script/Storyboard → GenerationReceipt → Approval Record → PublishReceipt → PerformanceMetrics → Experiment Retrospective，每一环有审计 ID 可回溯、有自动化测试可回归。
