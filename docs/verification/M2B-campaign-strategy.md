# M2-B 完成报告：内容战役与策略编排

## 0. 阶段元信息

| 项 | 值 |
|---|---|
| 阶段 | M2-B（内容战役与策略编排） |
| 对应 Prompt | [02-prompt-pack.md §6 Prompt 3](../content-factory/02-prompt-pack.md) |
| 完成日期 | 2026-09-16 |
| 分支 | `V3.00.23.00-Beta`（未提交：用户批准前不执行 commit） |
| 前置阅读 | M0 报告、[M1-brand-product.md](M1-brand-product.md)、[M2A-template-pack.md](M2A-template-pack.md)、[template-contract.md](../content-factory/template-contract.md) |
| 新增迁移 | `20260916230000_campaign_brief_models` + `20260916231000_campaign_product_ids`（dev/test 双库 deploy） |
| 复核 | @fenychin |

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 数据模型 | `prisma/schema.prisma` L4478 `Campaign` | 9 态状态机（status 默认 DRAFT）+ businessGoal 四目标 + `productIds`/`channels` Json（服务层/合同层校验，无 FK）+ version + archivedAt |
| 数据模型 | 同上 L4519 `CreativeBrief` | 策略九要素平铺（hook/keyMessage/proof/cta/riskNotes/channelSpec）+ `strategyOutput` 完整快照 + 追溯链四版本（inputProductVersion/inputBrandKitVersion/templateVersion/strategyProviderVersion）+ status 四态（draft/approved/rejected/failed，小写对齐审批语义）+ complianceResult 留痕 + `@@unique([campaignId, briefNo])` |
| 迁移 | `prisma/migrations/20260916230000_campaign_brief_models`<br>`prisma/migrations/20260916231000_campaign_product_ids` | M2-B 两笔迁移，dev/test 双库 deploy |
| 状态机 | `apps/web/src/lib/server/content-factory/campaign-state.ts` | 9 态线性主链 `ALLOWED_TRANSITIONS`（每态仅前进一格，ARCHIVED 终态）+ `assertTransition`（非法跳转 400 + details{from,to}）——服务层唯一写入口（R1） |
| 策略契约 | 同上 `strategy-provider.ts` | `StrategyProvider` 接口（name + providerVersion + generateDrafts）+ `StrategyInput`（campaign/brandKit/products/hotSummary/avoidTerms）+ `StrategyDraft` 九要素；接口按可替换设计（P9-1 接 callLlmJson） |
| 策略实现 | 同上 `strategy-service.ts` | `generateBriefs`：组装配料 → provider 产出 3 草案 → 逐条 `checkBrandCompliance`（命中禁用词重试一次，仍命中 status=failed + 留痕 + 审计）→ 落库 + 追溯链四版本快照 |
| 服务层 | 同上 `campaign-service.ts` | create/list/get/transition + `transitionCampaign`（assertTransition + **非法跳转先记审计 riskLevel=medium 再 rethrow** + version 递增 + ARCHIVED 写 archivedAt）+ 挂载 Product 校验（存在且未归档） |
| 服务层 | 同上 `brief-service.ts` | getBrief/listBriefs（workspaceId 隔离 + 归档 Campaign 只读门禁） |
| 服务层 | 同上 `brief-approval-service.ts` | `createBriefDecisionCheckpoint`（checkpointId=`acp-brief-{briefId}` 幂等 + draft 门禁 409）+ `decideBriefViaApproval`（**ensure-then-decide**，见 §2 诊断补记） |
| API 路由 | `apps/web/src/app/api/growth/campaigns/route.ts` | GET 列表 / POST 创建（createCampaignSchema + `GROWTH_CAMPAIGN_CREATE` 审计，201 DRAFT） |
| API 路由 | `.../campaigns/[id]/route.ts` | GET 详情 |
| API 路由 | `.../campaigns/[id]/transition/route.ts` | POST 状态流转（transitionCampaignSchema + MEMBER） |
| API 路由 | `.../campaigns/[id]/briefs/route.ts` | GET 简报列表 |
| API 路由 | `.../campaigns/[id]/briefs/generate/route.ts` | POST 一键生成 3 角度（仅 GENERATABLE_STATUSES + `GROWTH_BRIEF_GENERATE` 审计） |
| API 路由 | `.../briefs/[id]/route.ts` | GET 简报详情 |
| API 路由 | `.../briefs/[id]/approval/route.ts` | POST 发起裁决审批点（`createBriefDecisionCheckpoint`） |
| API 路由 | `.../briefs/[id]/decision/route.ts` | POST 人工裁决（approved/rejected；ensure-then-decide；审批联动 rejected → `syncBriefDecisionByApproval`） |
| 前端 | `apps/web/src/app/(workspace)/growth/campaigns/page.tsx` + `page-client.tsx` | 战役工作台：创建 Dialog（BrandKit/Product/行业包/目标/渠道/语言/预算/截止）+ 列表卡片 + 详情 Dialog（状态徽章 + 3 简报卡片 #1/#2/#3 + 保留/驳回 + 流转按钮组）+ IN_PRODUCTION 生成窗口关闭（按钮卸载） |
| 测试 | `content-factory/__tests__/` 6 文件 71 用例 | campaign-state 6（线性流转表 + 终态）+ campaign-service 20（**9×9 非法跳转矩阵全 400+审计** + 挂载校验 + 归档门禁）+ brief-service 14 + brief-approval-service 13（**ensure-then-decide 补建重试 + 并发竞态 409 映射 + 零补偿**）+ strategy-service 10（**禁用词命中→重试→FAILED 链路**）+ strategy-provider 8（**确定性：同输入两次输出完全一致**） |
| 测试 | `api/growth/campaigns|briefs/**/__tests__/route.test.ts` 8 文件 30 用例 | 路由层 RBAC + 契约校验 + 错误码映射（**M2A §5 风险 5「路由零测试」在 campaigns/briefs 族偿还**） |
| E2E | `apps/web/e2e/content-factory/m2b-campaign-strategy.spec.ts` | 真实全链路无 API mock（166 行）：登录 → API 创建 201 DRAFT → UI 详情「草案」→ confirm accept 一键生成 3 简报 → 保留（approved/「已保留」）→ DRAFT→PLANNED→IN_PRODUCTION → 生成按钮卸载断言 → API 复核 DB IN_PRODUCTION |
| E2E 证据 | `apps/web/test-results/content-factory/m2b-briefs-generated.png`<br>`.../m2b-campaign-strategy.png` | 3 简报生成后 + IN_PRODUCTION 终态两张全页截图 |
| 审计枚举 | `packages/agent-os/src/event-contracts/audit-action.ts` L566-572 | 新增 4 枚：`GROWTH_CAMPAIGN_CREATE` / `GROWTH_CAMPAIGN_UPDATE`（含非法跳转 rejected 留痕）/ `GROWTH_BRIEF_GENERATE` / `GROWTH_BRIEF_UPDATE` |
| 错误码 | campaign/brief 族 8 枚 | CAMPAIGN_NOT_FOUND(404) / CAMPAIGN_NAME_REQUIRED(400) / CAMPAIGN_ARCHIVED(409) / CAMPAIGN_INVALID_TRANSITION(400+details) / CAMPAIGN_INPUT_INVALID(400) / BRIEF_NOT_FOUND(404) / BRIEF_ALREADY_DECIDED(409) / BRIEF_APPROVAL_EXPIRED(409)；BRIEF_APPROVAL_NOT_FOUND 已被 ensure-then-decide 消除对外暴露（§2） |

## 2. 验证记录

| # | 命令 | 结果 | 备注 |
|---|---|---|---|
| 1 | `pnpm lint` | exit 0，0 错误，2m35.778s | 全仓 |
| 2 | `$env:NODE_OPTIONS='--max-old-space-size=8192'; pnpm typecheck` | turbo 5/5 绿，12.102s | TS18048 修复后复跑（§2 诊断补记二） |
| 3 | `$env:NODE_OPTIONS='--max-old-space-size=8192'; pnpm build --concurrency=1` | **turbo 3 successful / 3 total，Time 6m32.909s**（Next.js 16.2.12 Turbopack，✓ Compiled successfully in 3.0min） | 2026-09-16 实跑 |
| 4 | `pnpm vitest run src/lib/server/content-factory src/app/api/growth/campaigns src/app/api/growth/briefs`（apps/web） | **23 文件 / 250 用例全绿，39.59s** | CF-M2 范围：服务层 15 文件 220 + campaigns/briefs 路由 8 文件 30 |
| 5 | `pnpm test`（全仓） | **452 文件全绿**（日志留证 `vitest-full-m2b.log`） | 首跑 5307/5308（1 失败 +7 errors），与 typecheck 并行疑资源争抢；相关子集 253/253 绿 → 独立全量重跑全绿，**确认 flake** |
| 6 | `pnpm test:kernel` | **97 文件 / 1779 用例全绿，25.15s，exit 0** | 4 枚审计枚举扩展未破坏内核 |
| 7 | `prisma migrate deploy`（dev + test 两库） | `20260916230000` + `20260916231000` 双库成功 | E2E 无缺列假失败 |
| 8 | `npx playwright test m2b-campaign-strategy --project=chromium-content-factory` | **1 passed（清理后 17.2s；首跑 38.5s 含调试）** | 详见下方诊断补记一/二 |
| 9 | `npx playwright test --project=chromium-content-factory`（全 project 回归） | 4 tests：**3 passed + 1 failed（m1-smoke:47 未登录跳转）→ m1-smoke 单跑复验 2 passed（22.6s）** | 失败鉴别为 flake（§5 风险 3）：4 spec 并发时序抖动，单跑立即恢复 |
| 10 | 防线 grep ×2（§4.2 原文） | **两条均 0 命中** | 2026-09-16 实跑 |

### 诊断补记一：CreativeBrief 裁决 404 链路断层（本阶段核心修复）

- **现象**：E2E「保留」裁决 POST `/api/growth/briefs/[id]/decision` 稳定 404（BRIEF_APPROVAL_NOT_FOUND），单测全绿，疑似数据问题。
- **排查**：grep `createBriefDecisionCheckpoint` 生产调用点——仅 `/approval` 路由一处；`generateBriefs` 不创建审批点。UI「保留」按钮直接 POST `/decision`，**审批点从未创建** → 这是链路设计断层，非数据缺失。
- **修复**：**ensure-then-decide**——`decideBriefViaApproval` 落决遇 `ApprovalNotFoundError` 时，按确定性 ID `acp-brief-{briefId}` 调 `createBriefDecisionCheckpoint` 幂等补建后重试落决（[brief-approval-service.ts](../../apps/web/src/lib/server/content-factory/brief-approval-service.ts) `decideWithEnsure`）；重试仍失败经 `mapApprovalDecisionError` 映射（并发同向竞态 → 409 BRIEF_ALREADY_DECIDED，过期 → 409 BRIEF_APPROVAL_EXPIRED）。审批点语义从「裁决前置门禁」校正为「裁决留痕载体」，与 Prompt 注入条 4「复用 ApprovalCheckpoint」对齐。
- **测试先行收益实证**：中间重构（闭包提为模块级函数规避 TS18048）曾丢失重试路径错误映射，并发竞态用例（补建后重试遇 ApprovalAlreadyDecidedError）立即抓住 → 补 `mapApprovalDecisionError(retryErr)` → 13/13 + tsc 0 错误。
- **验证**：brief-approval-service 13/13 + E2E 保留路径全绿。

### 诊断补记二：E2E 首跑三事件（环境态故障链）

1. **双库分裂**：Playwright fixtures seed 与 dev server 曾连接不同库 → E2E 查无数据。修复：seed/清理统一 test 库 `DATABASE_URL`（fixtures 单一连接池收口）。
2. **Turbopack 持久缓存路由清单陈旧**：新增 `/decision` 等路由后长跑 dev server 404，`rm -rf .next` 重启即恢复。**新 SOP：新增路由后必须清 `.next` 重启 dev server**（与 M2-A「迁移后必须重启」并列）。
3. **window.confirm 默认 dismiss 卡死链路**：Playwright 对 `window.confirm` 默认 dismiss → 客户端 `confirm()` 返回 false 直接 return，mutation 从未发出、按钮停留 disabled。修复：点击前 `page.once("dialog", d => void d.accept())` 挂 accept handler（spec L104-105 留痕）；调试用 `page.waitForResponse` 捕获响应结构保留，临时 throw 清理为 `expect(status()).toBe(...)`。

## 3. DoD 自检（Prompt 3 执行正文 6 条 + 验证三条 + 验收增补三条）

| # | DoD 项 | 结果 | 证据位置 |
|---|---|---|---|
| 1 | Campaign：BrandKit/多 Product/IndustryPack 关联 + businessGoal 四目标 + targetAudience/channels/locale/budgetRange/deadline/status | ✅ | §1 Campaign 模型 + createCampaignSchema；productIds 挂载校验（存在且未归档 409） |
| 2 | CreativeBrief：campaignId/templateId/creativeAngle/hook/keyMessage/proof/CTA/riskNotes/channelSpec/status | ✅ | §1 CreativeBrief 模型（九要素平铺 + `@@unique([campaignId, briefNo])`） |
| 3 | 策略编排：输入 BrandKit+Product+目标+可选热点，输出 3 草案；Mock 可替换、接口支持未来 LLM | ✅ | StrategyProvider 接口（providerVersion 追溯）+ mockStrategyProvider 确定性实现；P9-1 接 callLlmJson；热点入参 hotSummary 预留（来源 HotReferenceVideo 元数据属 P4 深化） |
| 4 | 工作台：创建/选商品行业包目标渠道语言/一键生成 3 角度/人工编辑保留驳回/从 Brief 进入后续生产 | ✅ | E2E 全链路 17.2s：创建→生成 #1/#2/#3→保留→DRAFT→PLANNED→IN_PRODUCTION（后续 Script 生产入口 = M3-A 输入，§6） |
| 5 | 每角度可追溯输入 Product/BrandKit/Template 版本与策略提供者版本 | ✅ | 追溯链四版本快照落库（inputProductVersion/inputBrandKitVersion/templateVersion/strategyProviderVersion）+ strategyOutput 完整快照 |
| 6 | 状态机 + 非法跳转拒绝并记录审计 | ✅ | `ALLOWED_TRANSITIONS` 严格线性 + `assertTransition` 400 + `transitionCampaign` catch 记审计（metadata.rejected=true，riskLevel=medium）再 rethrow；9×9 矩阵测试全 400+审计 |
| 7 | 单测：状态机/权限/输入校验/三角度结构完整性 | ✅ | §2 #4：250/250（state 6 + service 20 + strategy 18 结构断言 + 路由 30 RBAC/契约） |
| 8 | E2E：创建→生成 3 Brief→人工保留→IN_PRODUCTION | ✅ | §2 #8（1 passed 17.2s）+ 两张截图 |
| 9 | 输出本报告，写明 Mock 与真实模型接入边界 | ✅ | 本文 §4.3 |
| 10 | 确定性 Mock 测试（同输入两次输出完全一致） | ✅ | strategy-provider 8 用例含确定性断言 |
| 11 | 禁用词拦截链路单测（disallowedTerms 命中 → FAILED） | ✅ | strategy-service 10 用例：命中→重试一次→仍命中 failed + complianceResult 留痕 + 审计 |
| 12 | 状态机全非法跳转矩阵测试（9×9 非 400+审计） | ✅ | campaign-service 20 用例含矩阵遍历断言 |
| 13 | 策略输出九要素（内容目标/受众/Hook/卖点/证据/CTA/渠道规格/风险/推荐模板） | ✅ | `StrategyDraft` 九字段；**推荐模板偏差**：Mock 置 `recommendedTemplateId=null`（模板选择权留人工）+ `recommendedTemplateNote` 说明，P9-1 真实 Provider 由 LLM 给出（§5 风险 2） |

## 4. 红线自检（R1-R5）

### 4.1 逐条确认

| 红线 | 本阶段是否触碰 | 说明/规避方式 |
|---|---|---|
| R1 禁止前端生产编排 | 否 | page-client 仅调 `/api/growth/*`；状态只读（流转经 transition 路由，服务端 assertTransition 唯一写入口）；状态派生服务端计算留 P5，M2-B 由显式 transition 驱动 |
| R2 禁止假实现冒充真实 | 否 | E2E 无 page.route mock（真实登录 + 真实 API + 真实 DB 复核）；mockStrategyProvider 为 Prompt 3 正文第 3 条**明示的 MVP 决策**（「MVP 可通过可替换的 Mock Strategy Provider 实现」）且带 providerVersion 追溯，非假实现；详见 §4.3 |
| R3 禁止万能审计枚举 | 否 | 新增 4 枚语义化 `GROWTH_CAMPAIGN_*` / `GROWTH_BRIEF_*` 落 audit-action.ts 唯一真相源；非法跳转复用 CAMPAIGN_UPDATE + metadata.rejected 标注，未新造枚举；防线 grep 0 命中 |
| R4 禁止绕过审批 | 否 | Brief 裁决经 ApprovalCheckpoint（targetKind=brief）留痕；生成强制 `checkBrandCompliance`（禁用词→重试→failed，AI 不绕过品牌规则）；审批联动 rejected 分支 `syncBriefDecisionByApproval` 接线（approval.ts L456） |
| R5 蓝绿纪律 | 本阶段未部署 | 纯代码与文档变更；build `--concurrency=1` 串行执行（§2 #3） |

### 4.2 防线 grep（必做）

```
# 新模块不得引用万能枚举（期望：无输出）
grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/

# 新模块不得新起并行审计写入（期望：仅 audit.ts 桥接调用 writeAuditLog）
grep -rn "prisma.auditLog.create" apps/web/src/lib/server/content-factory/
```

结果：**两条均 0 命中**（2026-09-16 实跑）。

### 4.3 Mock 显式化清单（本阶段核心边界）

| Provider / 能力 | 实现名 | 追溯字段落库 | 边界说明 |
|---|---|---|---|
| 策略编排（九要素 → 3 草案） | `mockStrategyProvider`（确定性词典 + BUSINESS_GOAL_PLAYBOOK） | `strategyProvider="mockStrategyProvider"` + `strategyProviderVersion` | **真实接入点：P9-1 `callLlmJson`**。接口签名 `StrategyProvider.generateDrafts(input)` 按可替换设计，切换无需改 strategy-service 调用方；确定性保证（同输入同输出）使单测/E2E 可重复 |
| 推荐模板要素 | `recommendedTemplateId` 恒 `null` | strategyOutput 快照 | Mock 不推荐具体模板（选择权留人工），`recommendedTemplateNote` 兜底说明；真实 Provider 由 LLM 输出 |
| 品牌合规 | `checkBrandCompliance`（M1 真实实现，**非 Mock**） | `complianceResult`（matched/matchedSensitiveClaims/attempt） | 命中禁用词重试一次 → 仍命中 status=failed + 审计 |
| 热点参考 | `hotSummary` 入参透传（结构化摘要） | strategyOutput | 只取 HotReferenceVideo 元数据（hookType/trendScore），不取画面；自动采集属 P4 ReferenceAnalysis |

## 5. 遗留风险与技术债

| # | 风险/债 | 影响 | 缓解/承担人 | 计划消除阶段 |
|---|---|---|---|---|
| 1 | **mockStrategyProvider 创意质量为词典级**（非 LLM 语义生成） | 演示效果与真实生成有差距；同行业输入产出同质化角度 | Prompt 3 正文明示 MVP 决策 + providerVersion 追溯 + 确定性测试锁定行为 | P9-1 接 callLlmJson（接口已就绪） |
| 2 | **推荐模板要素空值偏差**（Mock 九要素之九恒 null） | 与 Prompt 正文「输出必须包含推荐模板」字面不完全一致 | `recommendedTemplateNote` 显式说明 + 本文 §3 #13 记录偏差；模板绑定仍强制走 M2-A `validateTemplateBinding` | P9-1 |
| 3 | **m1-smoke 并发 flake**（全 project 回归未登录跳转偶发失败，单跑 22.6s 恢复） | CI 全量并发时可能误报 | 候选根因：4 spec 并发时 dev server 首访路由 lazy-compile 时序抖动；Playwright `retries: 1` 或 CI 分 project 串行可消 | M3 开工前（E2E 稳定性专项） |
| 4 | **新 SOP 未固化进启动脚本**：「新增路由后清 .next 重启 dev server」（§2 补记二） | 遗忘则新路由 404，易误判代码缺陷 | 已写入本报告 §6 注意事项；与 CF-M1-1（迁移重启 SOP）合并固化 | M3 开工前（随 CF-M1-1 启动脚本化） |
| 5 | **TECH_DEBT 三债顺延**（CF-M0-1 NODE_OPTIONS / CF-M0-2 db:deploy-all / CF-M1-1） | 门禁可重复性 | 本阶段实测数据续证（typecheck/build 均需 NODE_OPTIONS=8192；双迁移双库 deploy 成功） | M3 开工前 |
| 6 | **templates 族路由测试仍缺**（M2A 风险 5 部分偿还：campaigns/briefs 族 8 文件 30 用例已补，templates 6 路由仍未补） | 不对称覆盖 | 路由逻辑薄（委托服务层）+ E2E 覆盖真实 HTTP 面 | M3 与新路由测试一并补 |

## 6. 下一阶段输入（交接清单）

- **下一阶段**：Prompt 4 / M3-A 脚本、分镜与参考内容合规解析（Script + Storyboard + Mock Provider + Reference Analysis；开工前先阅读 M0/M1/M2-A/本报告四份 verification）
- **必须可用的前序交付物**：
  - **战役管线**：Campaign 9 态线性状态机（`assertTransition` 唯一写入口）；M3-A 脚本生成的战役门禁 = IN_PRODUCTION 及之后状态（E2E 已验证生成按钮在 IN_PRODUCTION 卸载——M3 的 Script 生成入口从 approved Brief 出发）
  - **Brief 裁决语义**：status 四态（draft/approved/rejected/failed）；**M3-A 只消费 approved Brief**；审批点 `acp-brief-{briefId}` 幂等 + decide 同向幂等/异向 409；`BRIEF_DECISION_CHECKPOINT_EXPIRY_MS = 7 天`
  - **追溯链**：四版本快照 + strategyOutput 快照——Script 生成 Receipt（P5）直接续链（inputBriefVersion 待 M3 新增）
  - **合同层**：Script/Storyboard 输出必须符合模板 `outputContract`（复用 parseTemplateContract，禁绕过 Zod 直读 Json 列）
  - **合规链**：`checkBrandCompliance` 强制接入（Script 口播/字幕/发布文案逐段校验）
- **注意事项 / 已知坑**：
  1. **新增路由后必须 `rm -rf .next` 重启 dev server**（Turbopack 持久缓存路由清单陈旧，本阶段实证）
  2. **迁移后必须重启 dev server**（M2-A 实证：Next 16 单 dev server 锁 + 旧 Prisma client）
  3. 双库纪律：schema 变更后 dev/test 分别 `migrate deploy` + `prisma generate`（CF-M0-2）
  4. `typecheck` / `build` 需 `NODE_OPTIONS=--max-old-space-size=8192`（CF-M0-1）
  5. Playwright 对 `window.confirm` 默认 dismiss——UI 流转按钮需先挂 accept handler（spec L104-105 模式）
  6. m1-smoke 并发 flake 已知（§5 风险 3）：全 project 回归失败先单跑复验再定性
  7. 新 ADR 续号从 **ADR-042** 起（M2-B 未触发 ADR：ensure-then-decide 为服务层语义校正，未改审批域模型）

## 7. 复盘三分离（强制结构）

### 7.1 可观测事实（有证据：命令输出/测试结果/记录）

- 四门禁：lint 0 错误（2m35.778s）；typecheck turbo 5/5（12.102s，NODE_OPTIONS=8192）；build turbo 3/3（6m32.909s，--concurrency=1，Turbopack Compiled successfully in 3.0min）；CF-M2 范围测试 **250/250（23 文件）** + 全仓 452 文件全绿 + test:kernel 1779 用例全绿（25.15s）
- E2E：m2b 全链路 1 passed（清理后 17.2s，首跑 38.5s 含调试）；全 project 回归 3/4 + m1-smoke 单跑复验 2/2（22.6s）；截图 ×2 落盘
- 防线 grep ×2 均 0 命中（2026-09-16 实跑）
- 两笔迁移（`20260916230000` + `20260916231000`）dev/test 双库 deploy 成功
- M2-B 新增测试 **14 文件 / 101 用例**（服务层 6 文件 71 + 路由 8 文件 30）；brief-approval-service 13/13 含 ensure-then-decide 补建重试 + 并发竞态 409 映射
- decision 404 事件闭环：grep 证实 `createBriefDecisionCheckpoint` 生产调用点仅 `/approval` 路由 → 确认链路断层 → ensure-then-decide 修复 → E2E 贯通
- TS18048 → 模块级重构 → 重试映射丢失被并发竞态测试即时抓住 → 补 map → 13/13 + tsc 0 错误（测试先行价值实证）
- 全仓 vitest 首跑 1 失败鉴别为 flake：并行 typecheck 疑资源争抢 → 子集 253/253 绿 → 独立全量重跑全绿（`vitest-full-m2b.log` 留证）

### 7.2 系统推断（由事实推导，标注依据）

- **ensure-then-decide 消除 404 死路面**：UI 直接裁决（不经 `/approval` 发起）成为一等路径——审批点按确定性 ID 幂等补建，同向重复裁决幂等成功，异向/过期才 409（依据：E2E 保留路径不经 approval 直接成功 + 13/13 单测覆盖补建/竞态/过期三路）
- **审批点「留痕载体」语义可持续**：ApprovalCheckpoint 从「前置门禁」校正为「裁决留痕 + rejected 联动」，与注入条 4「复用审批流」语义等价且更简单（依据：decide 同向幂等 approval.ts L361-367 + syncBriefDecisionByApproval L456 联动测试）
- **确定性 Mock 是测试资产而非妥协**：同输入同输出使 3 草案结构断言、禁用词链路、E2E 定位器（#1/#2/#3）全部可重复（依据：strategy-provider 8 用例 + E2E 两次全绿）
- **m1-smoke 失败为环境时序而非回归**：单跑 22.6s 立即恢复 + 历史全绿 + 本阶段未改 middleware/auth 域（依据：§7.1 复跑数据 + 变更范围隔离）

### 7.3 待验证假设（未验证，需下一阶段或人工确认）

- **确定性 Mock 输出的演示充分性**：词典级创意角度在 P9-1 前对内演示是否可接受。验证方式：M3-A 演示环节观察。
- **9 态线性主链无回退边假设**：生产后状态（PUBLISHED→MEASURING 等）不需回退。验证方式：M4 数据反馈链实测；若需回退属 ADR 变更。
- **非法跳转审计复用 CAMPAIGN_UPDATE + metadata.rejected 足够**：无需专用枚举即可满足审计检索。验证方式：M3 首次审计 probe 重放（M1 §2 方法论）。
- **7 天审批点过期窗口合理**：人工裁决周期假设 ≤7 天。验证方式：真实使用数据；过期即 409 BRIEF_APPROVAL_EXPIRED 可重发。
- **E2E 并发 flake 可由 retries=1 消除**：§5 风险 3 的候选根因（lazy-compile 抖动）未直接证实。验证方式：M3 E2E 专项加 retries 后观察是否清零。
