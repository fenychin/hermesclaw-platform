# 09 行业包、技能/工具与增长域

本文覆盖 HermesClaw-v3 的四大可插拔/可运营能力域：行业包（Industry Pack）体系、技能（Skill）体系、工具注册与授权、外部技能市场，以及承载"外贸视频/图文营销"的增长域（内容工厂）。整体仍是 Next.js 单体（apps/web）+ 共享内核包（packages/agent-os，npm 名 @orrix/agent-os）两层结构：行业包 SDK 引擎位于 packages/agent-os/src/sdk，apps/web 只保留薄集成层与路由。

快速对照：

| 域 | 落地形态 | 真相源（DB 表） |
| --- | --- | --- |
| 行业包 | industry-packs/ 目录 + 安装记录 | IndustryPackInstallation |
| 技能 | Skill 表 + 磁盘 SKILL.md | Skill / SkillBinding / ProjectSkillBinding / LearnedSkillDraft |
| 工具 | 注册表 + 短期授权 token | ToolRegistry / ToolGrant |
| 外部技能 | 技能型注入（source=EXTERNAL） | Skill + CuratedPlugin / PluginPromotionApplication |
| 增长域 | 内容工厂流水线服务 + 行业包 growth 模块 | BrandKit…PerformanceSnapshot 表群 |

## 9.1 行业包体系

### 9.1.1 包的磁盘形态与 SDK 实现

行业包是仓库内的一个目录，根在 `industry-packs/`（loader 通过 cwd 三候选探测：`process.cwd()/industry-packs` 及上溯一级、两级）。当前仓库实际分发两个包：

- `industry-packs/foreign-trade`——唯一实际运营包（默认 `DEFAULT_PACK_ID="foreign-trade"`），内部按 agents/、capabilities/、connectors/、dashboards/、knowledge/、profiles/、prompts/、scenarios/、schemas/、skills/、workflows/、src/ 组织；根 `manifest.yaml` 是安装入口；src/ 下含 `growth-content.ts`、`growth-logic.ts`、`growth-schemas.ts` 三个被应用层按需懒加载的运行时模块，以及 handlers/、policy/critical-actions.ts、harness-evolution-engine.ts、output-extractors.ts。
- `industry-packs/industry-intelligence-v2`——行业情报 v2 包，含 agents（a1 战略感知/a2 数据流/a3 知识核/a4 沙盘/a5 演化核）、workflows 心跳流、skill-* 技能等，对接"行业舆情"五板块大屏。

SDK 真实实现在 `packages/agent-os/src/sdk/`（apps/web 侧 `src/lib/industry-pack-sdk/` 四个文件 index/loader/schemas/legacy-mapper 目前只是 `export * from '@orrix/agent-os/sdk'` 的兼容门面）。运行时上下文在 `packages/agent-os/src/kernel/pack-runtime-context.ts`（`createPackRuntimeContext()`）。

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| packages/agent-os/src/sdk/loader.ts | 包解析（resolvePacksDir）、manifest 读取/校验/审计、install/uninstall/rollback 的 SDK 层底座；`configureIndustryPackLoader()` 注入依赖 | configureIndustryPackLoader、resolvePacksDir |
| packages/agent-os/src/sdk/schemas.ts | 包资产 zod schema（WorkflowMeta、WorkflowDagFile、WorkflowStepsFile、PackAgentAsset、PackSkillAsset 等） | WorkflowMetaSchema、PackAgentAssetSchema… |
| packages/agent-os/src/sdk/legacy-mapper.ts | 旧版 manifest 结构映射到新 schema | mapLegacyManifest |
| packages/agent-os/src/sdk/manifest-compiler.ts | 从 manifest.yaml 编译/补全资产清单（应用层路由直接调用 compilePackManifest） | compilePackManifest、clearCache |
| packages/agent-os/src/sdk/pack-runtime-mounter.ts | Pack Runtime 轨挂载/卸载（mount/unmount effects） | mountPackEffects、unmountPackEffects |
| packages/agent-os/src/sdk/skill-validator.ts | SKILL.md 名称/结构强校验（约束 `^[a-z0-9-]+$` 一类） | validateSkillMd |
| packages/agent-os/src/sdk/critical-action-registry.ts | 高危动作类型注册 | registerCriticalActionTypes |
| packages/agent-os/src/sdk/scenario-pack-loader.ts | scenario 包加载（resolveScenarioRef 兜底 DEFAULT_PACK_ID） | （scenario 相关） |
| packages/agent-os/src/kernel/pack-runtime-context.ts | 进程级 PackRuntimeContext（effects registry、disposer store） | createPackRuntimeContext |
| event-contracts/industry-pack-manifest.ts、pack-runtime-effect.ts、industry-manifest.ts | 事件契约层：manifest/运行时 effect 的 schema 与类型 | IndustryPackManifest、PackRuntimeEffect |

### 9.1.2 应用层安装引擎与运行期能力缝

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| apps/web/src/lib/server/industry-pack-loader.ts | 应用层包生命周期引擎：安装/卸载/启停/回滚/运行时挂载，全部写审计；含 workspace 级资产 ID 重写与并发安装守卫 | installPack、uninstallPack、loadManifest、getPackInstallation、listInstalledPacks、activatePack、deactivatePack、rollbackPack、rehydrateWorkspaceRuntime、refreshPackHealthFromRegistry、getPackRuntimeContext、withInstallGate；常量 MAX_DEPENDENCY_DEPTH=5、INSTALLATION_TIMEOUT_MS=300000；错误类 PackManifestInvalidError/PackAlreadyInstalledError/PackDependencyNotMetError/PackCoreVersionIncompatibleError 等 |
| apps/web/src/lib/server/pack-module-loader.ts | 能力缝统一收敛点：按磁盘绝对路径 `pathToFileURL` 运行时 import 包 src/ 模块（解决 Turbopack 模板 import 失败问题） | loadPackSrcModule(packId, modulePath) |
| apps/web/src/lib/server/industry-pack-defaults.ts | 应用层默认运营行业包运行时配置（P6-3） | DEFAULT_PACK_ID（env DEFAULT_INDUSTRY_PACK_ID 兜底 "foreign-trade"） |
| apps/web/src/lib/server/industry-health.ts | 通用健康度采集+纯函数计算（不绑具体行业，packId 入参过滤） | calculateWorkflowHealth（WorkflowHealthStats） |
| apps/web/src/lib/server/industry-intel-service.ts | 行业情报集成层：AgentLog→signalFeed、模型置信度、kpi-snapshot 组装 | getKpiSnapshot 等 |
| apps/web/src/lib/server/growth/pack-modules.ts | Growth 服务与行业包的运行时耦合点：懒加载（进程内缓存）+ 失败抛 GrowthPackUnavailableError | loadGrowthSchemas、loadGrowthLogic、loadGrowthContent |
| apps/web/src/lib/server/growth/pack-contract-types.ts | 对行业包的类型级引用收敛点（import type 编译期擦除） | re-export @foreign-trade/growth-content、@foreign-trade/growth-logic 类型 |

安装记录模型（prisma/schema.prisma `IndustryPackInstallation`，@@unique [workspaceId, packId, packVersion]）：installationId、packId/packName/packVersion、status（installing/installed/failed/uninstalling/uninstalled/paused/deprecated）、installedCapabilities（CapabilityVersion.id JSON）、resolvedDependencies、manifest（完整 manifest Json 快照）、runtimeDisposers/runtimeMountedAt（Phase 2 双轨执行挂载记录）、errorMessage 等。

相关路由（均为 withRBAC 门禁）：

- `/api/industry-packs`——GET 已安装列表；POST 安装：L3 自动化门禁 → clearCache → compilePackManifest(packId) → installPack（幂等，已装返回现有记录）。
- `/api/industry-packs/available`——扫描 industry-packs 目录返回可安装包摘要（packId/版本/资产数/兼容 API 版本）。
- `/api/industry-packs/[packId]`、`[packId]/[version]`——查询安装记录（GET，ADMIN）；`[version]` 上 DELETE 走 uninstallPack（优雅废弃，不物理删除）。
- `/api/industry-packs/[packId]/activate|deactivate|rollback|capabilities` 与 `[packId]/workflows/[workflowId]`、`[packId]/agents/[agentId]/harness-proposals/[proposalId]/decide`——启停/回滚/能力与运行期端点。
- `/api/v1/industry/kpi-snapshot`、`/api/v1/industry/knowledge-graph`、`/api/v1/stream/industry-intel`、`/api/industry-intelligence/evidence`——行业情报 v2 接口（大屏页面位于 `(workspace)/industry-intelligence/`，即"行业舆情 2.0 五板块实时情报中枢大屏"）。

关键流程（安装→模块加载→Pack Runtime 上下文）：

1. `POST /api/industry-packs` 校验 L3 自动化门禁与审计；路由层 `compilePackManifest(packId)` 读 manifest.yaml 得到完整资产清单。
2. `installPack`：validateManifest → `validateRuntimeModules`（安装期 fail-fast，不再把缺模块拖到运行期 503）→ 依赖解析（深度上限 5）→ 版本/内核兼容性校验 → workspace 级资产 ID 重写（`toScopedId`）→ capability/agent/workflow/connector/skill 落库并写 IndustryPackInstallation。
3. Phase 2 双轨：`mountPackEffects` 把 runtime effects 挂到进程级 PackRuntimeContext（globalThis Symbol 单例，key 已 workspace-scoped 化），disposer 元数据持久化在 runtimeDisposers；`uninstallPack/rollbackPack/rehydrateWorkspaceRuntime` 走对应卸载/回滚/重启还原。
4. 运行期：路由/服务通过 `loadPackSrcModule`（`pathToFileURL` 绝对路径 import）拉取包 src/ 模块（如 handlers/inquiry-handler.ts）；Growth 域经 pack-modules.ts 懒加载 growth-schemas/logic/content 三模块。

## 9.2 技能体系

### 9.2.1 技能表与绑定治理

`prisma/schema.prisma`：`Skill`（workspace 隔离、@@unique [workspaceId,name]、source 枚举 BUILTIN/CUSTOM/EXTERNAL、automationLevel L1–L4、skillMdContent 原始 SKILL.md、zipPath、scenarios/usedByAgents JSON）；`SkillBinding`（agent↔skill，approvalStatus approved/pending/rejected，version 快照、orderId 调度序、绑定级 automationLevel）；`ProjectSkillBinding`（项目级绑定，同款审批状态机 + deletedAt 软删除）；`LearnedSkillDraft`（见 9.2.3）。

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| apps/web/src/lib/server/skills.ts | Skill 表 CRUD 服务（依赖注入 deps 便于单测）；软删除（status→inactive，被 approved 绑定引用则拒删） | getSkillsWithStats、querySkills、getSkillById、createSkillRecord、updateSkillRecord、deleteSkillRecord、loadSkillForExecution |
| apps/web/src/lib/server/skill-binding-service.ts | 单条 Agent↔Skill 绑定/解绑（含 L4 审批门禁、审计、失败回滚）；以 SkillBinding 表为真源重建 Skill.usedByAgents | SkillBindingService（静态方法 createBinding/deleteBinding）、syncSkillUsedByAgents、L4_AUTOMATION_LEVEL、SKILL_BINDING_APPROVAL_EXPIRY_MS |
| apps/web/src/lib/server/skill-binding-proposal-service.ts | 批量绑定变更 → HarnessProposal + ApprovalCheckpoint + SkillBinding（/api/agents/[id]/skill-bindings PUT 的共享服务） | createSkillBindingProposal |
| apps/web/src/lib/server/vendored-skill-sync.ts | 平台预装技能（.agents/skills/guizang-ppt-skill 等）物化到 Skill 表；category 前缀 vendored:，避免被 clawhub 清扫误伤 | VENDORED_SKILLS、VENDORED_CATEGORY_PREFIX |
| apps/web/src/lib/server/clawhub-sync.ts | OpenClaw Runtime（clawhub/agents-skills/bundled）→ Skill 表幂等同步；并发 2（SQLite 写锁）；不复活软删除、不覆盖用户资产 | CLAWHUB_CATEGORY_PREFIX、installClawhubSkill、uninstallClawhubSkill、syncClawhubSkills（含同步统计） |
| apps/web/src/lib/server/clawhub-market.ts | Clawhub 市场路由服务层（/api/plugins/clawhub 的薄壳业务） | handleClawhubList（Runtime 不可用降级 DB 清单 + degraded）、handleClawhubInstall、handleClawhubUninstall |

技能相关 API：`/api/skills`（CRUD + 统计）、`/api/skills/list`（对话技能选择器）、`/api/skills/install`（zip 上传 → 解压 → SKILL.md frontmatter 校验 → 纯 Skill 落库，source=EXTERNAL，L2 门禁 + 审计）、`/api/skills/sync`、`/api/skills/batch-bindings`、`/api/skills/[id]/file-content`（读 SKILL.md 与附属文件）、`/api/skills/[id]/connectors`、`/api/skills/[id]/test`、`/api/skill-drafts`（下节）。

Seed 意图（prisma/）：`seed-skills.ts` 是现行外贸技能模板种子（读取 `.claude/skills/ft-*/SKILL.md`，YAML frontmatter 解析后幂等 upsert，pnpm seed:skills）；`seed-ft-skills.ts` 已标记弃用（中文 name 与 SDK `^[a-z0-9-]+$` 校验冲突、skillMdContent 语义冲突、prisma-v2 client，执行即告警退出）；另有 `seed-industry-skill-md.ts` 补充 SKILL.md 原文。

### 9.2.2 学习型技能草稿（LearnedSkillDraft）

模型：LearnedSkillDraft（schema 3395 行起）——业务键 `skillDraftId`（前缀 sld-）、sourceWorkflowRunId（调用链追溯）、sourceSkillId（新建为 `__new__`）、proposedBy（user/agent/system）、trigger（如"置信度低于阈值""连续失败"）、draftContent、status（pending_review/approved/rejected，枚举 LearnedSkillDraftStatus）、approvalCheckpointId（复用 acp- 审批体系）、reviewedBy/reviewedAt/rejectedReason。

路由：`/api/skill-drafts`（只读列表，不写库，强制 workspaceId）；`/api/skill-drafts/[id]/approve|reject`（人工审批，写审批闭环字段 + 审计）。该机制让 Agent 在执行反馈（低置信度/连续失败）后自提议升级为正式技能，但必须经人工放行。

### 9.2.3 关键流程

技能安装→绑定→授权审批：

1. 安装/物化：zip（/api/skills/install，source=EXTERNAL）、vendored（.agents/skills 物化）、clawhub（OpenClaw Runtime 同步）三条入口都收敛到 `createSkillRecord/updateSkillRecord`；skillMdContent 保存 SKILL.md 全文，zipPath/文件树供详情面板读取。
2. 绑定：Agent 级走 `SkillBindingService.createBinding`（或批量 `createSkillBindingProposal`），项目级走 ProjectSkillBinding；绑定同时写审计与回滚兜底。
3. 授权审批：skill.automationLevel=L4 时 fail-closed——创建 ApprovalCheckpoint（riskLevel high），SkillBinding.approvalStatus=pending 不可被调度；审批通过后 approved 才可执行（L2/L3 绑默认 approved）。
4. 执行侧：`loadSkillForExecution` 读取技能定义，chat-route-service 把 skillMdContent 全文注入模型上下文（对话技能选择器 / 挂载注入共用同一数据源）。

学习草稿流程：Agent 运行反馈（trigger）→ 生成 LearnedSkillDraft（pending_review）→ 人工在 `/api/skill-drafts` approve/reject → approved 后升级为 Skill 资产（复用 ApprovalCheckpoint 闭环记录）。

## 9.3 工具注册与授权

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| apps/web/src/lib/server/tool-registry.ts | 工具授权签发与校验 | issueToolGrant（scopes 裁剪 + token）、verifyToolToken、GRANT_TTL_MS=900000（15 分钟） |
| prisma/schema.prisma | ToolRegistry（name 唯一、category、scopes JSON、riskLevel low/medium/high）；ToolGrant（短期授权 ≤1h、revoked、高危双审批 approvedBy1/approvedBy2） | model ToolRegistry / ToolGrant |
| prisma/seed-tools.ts | 演示工具幂等注册：email.read/send、crm.read/write、customs.query、fx.rates、payment.charge（high 双审批）、memory.write、email-imap-smtp | pnpm seed:tools |

路由：`/api/tools`（GET 列表 / POST 注册，写审计，高危记 high）、`/api/tools/[id]`（详情/更新/启停）、`/api/tools/grant`（签发 ToolGrant）。设计语义：工具是"注册表 + 短期 token"两层——注册描述能力与风险，授权按 agent 发放短时 scoped token，高危工具要求两个不同 actor 签名（approvedBy1/approvedBy2）后方可发放。

## 9.4 外部技能体系（外部技能 / 浏览器能力）

外部技能采用"技能型注入"决策：只向 Skill 注册表注入提示词/SKILL.md，不建 connector、不声明 runtimeEffects，可插拔可卸载；不走 installPack 全生命周期，不留 IndustryPackInstallation，已安装状态以 Skill 表（source=EXTERNAL，category=`external:<pluginId>`）为真源。精选清单 = `apps/web/src/data/external-plugins.json` seed + DB 覆盖层 CuratedPlugin（@@map "CuratedPlugin"，与仓库迁移前的 @@map 约定一致）。

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| apps/web/src/lib/server/external-plugin-adapter.ts | 市场列表/信任分级/安装卸载/精选管理/入驻审核全业务 | listExternalPlugins、classifyPluginTrust、installExternalPlugin、uninstallExternalPlugin、listInstalledExternal、installPluginFromGitHub、previewPluginFromGitHub（README 风险评估）、upsertCurated、archiveCurated、listCuratedManaged、submitPromotion、reviewPromotion |
| apps/web/src/lib/server/clawhub-market.ts + clawhub-sync.ts | Clawhub（OpenClaw 技能）市场 | 见 9.2.1 |
| apps/web/src/lib/browser/open-live-session.ts | "打开实时浏览器"统一服务层（错误码 NO_PROFILE/UNAUTHORIZED/NOT_FOUND/SERVER/NETWORK，TTL 默认 30 分钟） | openLiveSession 等 |
| apps/web/src/lib/server/browser-screencast-server.ts | CDP Screencast 双向转发 WebSocket 服务器（默认端口 7001，`ws://…?sessionId=`，globalThis 单例，instrumentation.ts 启动；含越权接管校验） | startScreencastServer、registerScreencastSession |
| apps/web/src/lib/server/browser-cookie-crypto.ts | Browser Profile cookie AES-256-GCM 加解密；key=sha256(profile-workspaceId-ownerUserId)，12B IV + 16B authTag，旧密文回退 | 加密/解密函数 |
| apps/web/src/lib/server/browser/ai-bridge.ts | 把 AI BrowserAction 契约桥接到进程内 BrowserSession（goto/click/screenshot…），全部校验 workspaceId 防跨租户，内容自动剥离 HTML | （bridge 工厂） |
| prisma/schema.prisma | BrowserProfile、LiveBrowserSession；市场侧 CuratedPlugin、PluginPromotionApplication（PENDING/APPROVED/REJECTED，reviewedBy/Note） | model 相关 |

路由：`/api/plugins/external`（市场列表 + 已装状态）、`/api/plugins/external/install`、`/api/plugins/external/[id]`（卸载）；`/api/plugins/admin/curated`（管理端精选增改查，requireGlobalAdmin）、`/api/plugins/admin/applications` 与 `[id]/review`（入驻申请审核）、`/api/plugins/admin/installed`；`/api/plugins/clawhub`（list/install/[name]）。

关键流程（外部技能安装）：GitHub repo URL 解析/README 抓取与注入风险评分 → `classifyPluginTrust`（trusted/community）→ `buildSkillMdFromGitHub` 合成 SKILL.md → `createSkillRecord`（source=EXTERNAL，category=`external:<pluginId>`，L2 门禁 + 审计）；卸载 = `deleteSkillRecord`（软删除 + 被绑定校验）。页面入口 `(workspace)/plugins`、`/plugins/external/[id]`、`/plugins/admin`。

## 9.5 增长域（内容工厂，外贸视频/图文营销流水线）

增长域是"workspace 内一次 workflowRun 一条成片"的内容工厂：行业包提供纯逻辑（growth-content 的 `generateIpScript/checkBudget`、growth-logic 的 `validateProspectImport/computeDraftDiff`、growth-schemas 的 `IcpProfileSchema` 等），apps/web 提供编排、审批、资产存储与审计。

### 9.5.1 模型分组（prisma/schema.prisma，4193–4590 行）

- 获客画像与触达：IcpProfile、ComplianceProfile、SequenceTemplate、Prospect、ProspectAssessment、OutreachDraft、PersonaProfile、VoiceProfile。
- 品牌与渲染预算：BrandKit（@@map brand_kits）、RenderProfile（@@map render_profiles；provider/model/unitPrice/maxCostPerRun 成本熔断，ADR-001）。
- 爆款参考与反拆：HotReferenceVideo（platform/videoId 去重、6 维筛选：platform/region/category/hookType/时间窗/热度，engagementRate/trendScore/replicaCount 复刻回填）、ReferenceAnalysis。
- 生产资产：ProductSnapshot、GeneratedImage（@@map generated_images）、VideoScript（@@map video_scripts；storyboard/platformVariants/evidenceRefs）、ShotCandidate/ShotSelection（@@map shot_candidates/shot_selections）、VoiceTrack、MasterVideo（@@map master_videos）、CoverImage（@@map cover_images）、PerformanceSnapshot（@@map performance_snapshots）。

### 9.5.2 服务与纯逻辑文件

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| apps/web/src/lib/growth/factory-const-info.ts | 内容工厂常量配置（v3：四 Agent 全 live；Agent 注册表、视频/图像模型清单、时长/张数档、默认值）；GET /api/growth/factory/config 下发、客户端内嵌离线兜底 | FactoryConstInfo、FactoryAgentMeta、FactoryCategory |
| apps/web/src/lib/growth/factory-budget.ts | 浏览器端成本预估（禁止 import SDK——其 dist 含 fs 会炸客户端构建）；公式与行业包 checkBudget 同源，测试对照 SDK 真实实现 | estimateRunBudget、SECONDS_PER_SHOT=5、CANDIDATES_PER_SHOT=2 |
| lib/server/growth/media-storage.ts | 媒体存储抽象（local/oss 双 provider） | getMediaStorage、MediaStorage 接口 |
| lib/server/growth/asset-cdn.ts | 资产 URL 解析（video/image） | resolveAssetUrl |
| lib/server/growth/script-service.ts | 脚本生成/编辑/storyboard 编辑/审批请求 | generateAndStoreScript、editScript、editStoryboard、requestScriptApproval |
| lib/server/growth/shot-service.ts | 分镜候选生成/选择/失败决策 | generateShotCandidates、selectShots、decideShotFailure、listShotCandidates |
| lib/server/growth/image-gen-service.ts | 批量出图/选图入素材库/列表 | generateImages、selectImage、listImages |
| lib/server/growth/voice-service.ts | 配音轨合成 | synthesizeVoiceTracks |
| lib/server/growth/compose-service.ts | 成片合成 + 封面候选 | composeMaster、generateCoverCandidates、selectCover |
| lib/server/growth/publish-service.ts | 多平台发布 | publishToPlatforms |
| lib/server/growth/feedback-service.ts | 数据反馈→下一轮迭代（evaluate→审批→dispatch） | evaluateAndPropose、requestNextApproval、dispatchNextAfterApproval |
| lib/server/growth/monitor-service.ts | 投放监控概览（平台快照聚合） | getMonitorOverview |
| lib/server/growth/analytics-service.ts | 平台分析数据抓取（fetcher 注入） | fetchAnalytics |
| lib/server/growth/hot-reference-service.ts | 爆款库：入库（MANUAL/SIMULATED/PROVIDER）、热度指标刷新、6 维分页查询、复刻结果回填、删除 | ingestHotReferences、refreshHotReferenceMetrics、listHotReferences、recordReplicaOutcome、deleteHotReference |
| lib/server/growth/video-archive-service.ts | 爆款视频转存 OSS 归档（none/pending/archiving/archived/failed）+ YouTube Shorts 榜单抓取 | archiveHotReference(s)、listPendingArchive、fetchYoutubeShortsTrending |
| lib/server/growth/reference-service.ts | 参考视频手工入库/反拆 | ingestReference、deconstructReference |
| lib/server/growth/product-service.ts | 产品页解析为 ProductSnapshot | parseProductPage |
| lib/server/growth/icp-service.ts | ICP 画像 CRUD（业务校验用行业包 IcpProfileSchema 惰性派生） | listIcpProfiles、createIcpProfile、updateIcpProfile、deleteIcpProfile |
| lib/server/growth/prospect-service.ts | 潜客导入/评分/审批 | importProspects、scoreProspects、requestProspectListApproval |
| lib/server/growth/outreach-service.ts | 开发信草稿生成/编辑/测试发送审批/发送 | generateAndStoreDraft、editDraft、requestTestSendApproval、sendTestEmail |
| lib/server/growth/assets-service.ts + projects-service.ts | 素材总览、成片项目列表与详情（runId 维度聚合多表） | listFactoryAssets、listFactoryProjects、getProjectDetail |
| lib/server/growth/growth-projection.ts | workflowRun 增长投影 | getGrowthRunProjection |
| lib/server/growth/pack-contract-types.ts、pack-modules.ts | 对行业包的类型级引用与运行时懒加载收敛点（见 9.1.2） | loadGrowthSchemas/loadGrowthLogic/loadGrowthContent、GrowthPackUnavailableError |
| lib/server/growth/avatar-service.ts | 数字人形象预设与头像视频合成 | AVATAR_PRESETS、composeAvatarVideo |

页面群（一句话）：`(workspace)/growth/` 下的主工作台（对话式创作）、library（爆款参考库）、assets（素材库）、projects 与 projects/[runId]（成片项目）、monitor（投放监控）等页面构成内容工厂 UI；`/api/growth/**` 提供脚本/分镜/图像/配音/合成/封面/发布/反馈/监控/审批上下文等约 40 个端点（如 `/api/growth/factory/scripts`、`shots/generate`、`images/generate`、`voice/synthesize`、`compose`、`cover/select`、`avatar/compose`、`feedback/dispatch-next`、`monitor/overview`、`approvals/context`、`outbound/prospects/score`、`icp`）。邀请增长另有 `/api/rewards/invite-link|tasks|invites`（对应 RewardLedger/InviteCampaign 模型群）。

### 9.5.3 关键流程（视频成片流水线）

1. 会话生成脚本：`generateAndStoreScript`（脚本 → VideoScript）→ `requestScriptApproval` 人工放行（approvals/context 提供审批上下文）。
2. 分镜与素材：`generateShotCandidates`（每镜 N 候选，成本按 RenderProfile.unitPrice × 张数计入，超 maxCostPerRun 熔断）→ `selectShots` 写入 ShotSelection；图像类别走 `generateImages/selectImage` 入素材库；可选 `synthesizeVoiceTracks` 配音。
3. 合成与发布：`composeMaster`（MasterVideo + variants + ffmpegParams）→ `generateCoverCandidates/selectCover`（CoverImage）→ `publishToPlatforms`（DistributionPlatform/DistributionMode 类型来自行业包 growth-content）。
4. 迭代闭环：发布后 `analytics/fetch` 与 monitor 回填 PerformanceSnapshot → `feedback-service` 评估（evaluateAndPropose）→ 再次审批（requestNextApproval）→ `dispatchNextAfterApproval` 启动下一轮复刻/优化（HotReferenceVideo.replicaSuccessCount 回填）。
5. 预算一致性：浏览器端 `estimateRunBudget`（lib/growth/factory-budget）与服务端行业包 `checkBudget` 同源公式，客户端先展示、服务端强制熔断；配置事实源单一（factory/config）且客户端内嵌兜底。

## 9.6 相关章节

Code Wiki 索引（13 篇）：

- [README.md](./README.md)
- [00-overview.md](./00-overview.md)
- [01-architecture.md](./01-architecture.md)
- [02-monorepo.md](./02-monorepo.md)
- [03-database.md](./03-database.md)
- [04-frontend.md](./04-frontend.md)
- [05-api-server.md](./05-api-server.md)
- [06-agents-governance.md](./06-agents-governance.md)
- [07-chat-search-memory.md](./07-chat-search-memory.md)
- [08-connectors-channels.md](./08-connectors-channels.md)
- [09-growth-packs-plugins.md](./09-growth-packs-plugins.md)
- [10-sidecars.md](./10-sidecars.md)
- [11-run-deploy.md](./11-run-deploy.md)
