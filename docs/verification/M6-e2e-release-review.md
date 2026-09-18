# M6 阶段验证报告：外贸行业工作流包与端到端验收（Prompt 8）

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段 | Prompt 8 / M6 外贸行业工作流包与端到端验收 |
| 执行日期 | 2026-09-18 |
| 目标（正文原文） | "交付第一个可对外演示、可复盘、可扩展的 Industry Pack：foreign-trade-growth" |
| 数据库迁移 | `prisma/migrations/20260917200000_brandkit_multilanguage_rules/migration.sql`（BrandKit.multiLanguageRules additive 新列） |
| 服务层触碰面 | `brand-service.ts`（schema 校验 / `pickBrandKitLanguageRules` / 落库）+ `script-factory-service.ts`（`language_rule:` 注入 + 模板合同四列解析加固）（均在 `apps/web/src/lib/server/content-factory/`） |
| 行业包触碰面 | `industry-packs/foreign-trade/templates/` 6 模板 YAML 精化（英文 locale 写作规则 + 合规基线注入） |
| E2E 触碰面 | `e2e/content-factory/m6-foreign-trade.spec.ts`（S1-S13）+ `e2e/content-factory/fixtures.ts`（`seedM6ForeignTradeFixtures`）+ `ci.yml`（+91 行 e2e job）+ `package.json`（`e2e:content-factory` script） |
| 文档交付 | `docs/content-factory/demo-runbook.md`（本报告 §3 验收增补②） |
| 单测终态 | brand-service 22/22（M6 新增 10）/ script-factory-service 56/56（M6 新增 2 + mock 形状修复）✅；**W6 全量复跑 5685/5685 全绿（exit 0，449.8s）** |
| 四门禁终态 | typecheck exit 0 ✅ / lint 0 errors（触碰面 0 warnings）✅ / vitest 定向全绿 + 全量复跑 5685/5685 ✅ / build 成功（`NODE_OPTIONS=--max-old-space-size=8192`，已知环境债）✅ |
| E2E 终态 | content-factory project 全量 **9/9 passed（58.6s，exit 0）**——M1 冒烟 ×2 + M2A/M2B/M3A/M3B/M4/M5/M6 各 1（M6 spec 内 S1-S13 断言全过） |
| staging 结论 | **允许进入 staging**（无 BLOCKED 项；§13.5 checklist 核对见 §7，实际部署动作在 P10） |

## §1 交付物清单

| # | 交付物 | 位置 | 说明 |
| --- | --- | --- | --- |
| 1 | BrandKit.multiLanguageRules | `prisma/schema.prisma` + `20260917200000_brandkit_multilanguage_rules` | locale 键控规则清单 Json 列（additive 可选；非法形态拒绝入库） |
| 2 | 语言规则服务面 | `brand-service.ts` | `brandMultiLanguageRulesSchema`（locale 键控对象，数组/空清单拒绝）+ `pickBrandKitLanguageRules(kit, locale)`（精确键命中/剔除空白项/容错返回空数组）+ create/update 落库与 version 递增 |
| 3 | language_rule 注入 | `script-factory-service.ts` | Provider prompt 上下文按 campaign.locale 注入 `language_rule: <规则>` 行（mock provider 阶段即验证参数贯通，真实 LLM 在 P9） |
| 4 | 外贸 6 模板精化 | `industry-packs/foreign-trade/templates/`（ft-product-hero-01 / ft-product-scene-02 / ft-product-detail-03 / ft-product-video-04 / ft-inquiry-hook-05 / ft-inquiry-cta-06） | 注入①：P2 已有 6 模板不重复造，本阶段精化英文写作规则 + `compliance.prohibitedFabrications` 合规基线 |
| 5 | 五禁合规合同 | `fixtures.ts`（E2E 种子）+ 6 模板 YAML | 五禁逐字：①认证资质（ISO/CE/FDA 等未持有的认证）②客户案例与合作伙伴背书 ③产能数据 ④物流时效承诺 ⑤产品功效与检测数据——声明即 `TEMPLATE_CONTRACT_INVALID` |
| 6 | E2E 种子 | `e2e/content-factory/fixtures.ts` `seedM6ForeignTradeFixtures` | Pack（渠道：linkedin/tiktok/instagram/shopify）→ Installation → BrandKit（multiLanguageRules：en-US ×2 + zh-CN ×1）→ Product（实测卖点）→ Template（五禁合同）三必填链 |
| 7 | M6 E2E spec | `e2e/content-factory/m6-foreign-trade.spec.ts`（S1-S13） | 1 用例全链路：种子→数据层自检→种子幂等二跑→en-US 建战役→模板五禁可见→3 角度生成→批准流转→locale 贯通脚本生成（`language_rule:` 逐字断言）→审批链→发布链→CSV 导入归因链 1/1→RBAC→UI 截图 |
| 8 | CI e2e job（注入③） | `.github/workflows/ci.yml`（+91 行）+ `apps/web/package.json` | `e2e-content-factory` job：Playwright `--project=chromium-content-factory` 全链路 + `e2e:content-factory` script |
| 9 | Demo Runbook | `docs/content-factory/demo-runbook.md` | §0 前置 → §1 `cf-ft-demo-*` 演示资产速查 → §2 UI 走查 A1-A8 → §3 API 全链路 → 失败恢复 → 业务验收问题清单 |
| 10 | 模板合同解析加固（产品级 bug 修复） | `script-factory-service.ts` | 显式 templateId 路径必须传四列聚合（requiredSlots/optionalSlots/outputContract/policy）给 `parseTemplateContract`，修复前单列传参必 400（§2-3） |
| 11 | 单测增量 12 用例 | `brand-service.test.ts`（10）+ `script-factory-service.test.ts`（2） | 落库 3 / schema 3 / `pickBrandKitLanguageRules` 4；M6 locale 贯通注入 1 + 缺失不注入 1 |

## §2 验证过程与结果

### §2-1 四门禁（报告落盘前终态）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| typecheck | `pnpm typecheck` | **exit 0**（5/5 turbo tasks，13.6s） |
| lint | `pnpm lint` | **exit 0，0 errors / 1861 warnings**；M6 触碰面（m6-foreign-trade.spec.ts / script-factory-service.test.ts / brand-service.ts / script-factory-service.ts）**0 warnings**（§2-4） |
| 定向单测 | `npx vitest run src/lib/server/content-factory/__tests__/script-factory-service.test.ts` | **56/56 全绿**（含 M6 locale 2 用例 + 模板门禁 3 用例）；brand-service.test.ts **22/22**（全量跑日志证实） |
| 全量单测 | `pnpm test` | 首跑 **5681 passed / 4 failed（5685）**：3 个为 script-factory mock 形状残缺（已修复并定向验证，§2-5）+ 1 个为 conversation-area-routing-v2 偶发超时（与 M6 无关）→ **W6 复跑 5685/5685 全绿（exit 0，469 文件，449.8s）**，超时未复现（§8-1 闭环） |
| build | `pnpm build`（`NODE_OPTIONS=--max-old-space-size=8192`） | **成功**（3 successful / 3 total，5m44s）——TypeScript 检查阶段默认堆不足 OOM 为已知环境债（M5 报告 §5-4 已登记） |
| E2E | `BASE_URL=http://localhost:3010 npx playwright test --project=chromium-content-factory` | **9/9 passed（58.6s，exit 0）**，本地 prod server + `hermesclaw_test` 库（§2-2 Run 5） |

### §2-2 E2E 本地实跑五轮全史

| Run | 阶段 | 结果与发现 |
| --- | --- | --- |
| 1 | W5.2 spec 初跑 | 暴露 2 个 blocker：种子 BrandKit 缺 `logoUrl`（BrandKit 必填面）+ Demo Runbook §2 A1 页面路径与实际路由不符 → 修复落库/改文档（w5-fix-blockers） |
| 2-3 | 修复后重跑 | 暴露**产品级合同 bug**：显式 templateId 生成脚本必 400 `TEMPLATE_CONTRACT_INVALID`（§2-3）→ 服务端修复 + rebuild |
| 4 | rebuild 后重跑 | 首轮 build 在 TypeScript 检查阶段 OOM（exit 134）→ 加 `--max-old-space-size=8192` 重跑成功 → prod server 重启（PORT=3010，`hermesclaw_test`，DEV_BYPASS_AUTH=false） |
| **5** | **终验跑** | **9/9 passed（58.6s，exit 0）**——M6 全链路绿 + M1-M5 既有 spec 零回归（可回归性终验） |

E2E 环境纪律（与 M3-A/M4/M5 同）：完整 env 覆盖（DATABASE_URL=hermesclaw_test / DEV_BYPASS_AUTH=false / INVITE_DEFAULT_PASSWORD / AUTH_COOKIE_SECURE=false / AUTH_TRUST_HOST=true / PORT=3010）。

### §2-3 产品级合同 bug 修复记录（本阶段最重要交付之一）

- **现象**：E2E 走到「显式 templateId 生成脚本」步骤稳定 400 `TEMPLATE_CONTRACT_INVALID`；不传 templateId 的默认路径不受影响。
- **根因**：`script-factory-service.ts` 显式 templateId 路径只把 `row.outputContract` 单列传给 `parseTemplateContract`，而合同 schema 是四列联合校验（requiredSlots ≥1 / outputContract.deliverables ≥1 / policy 三基线 literal true）——单列输入缺 requiredSlots 与 policy，必 400。
- **修复**：显式 templateId 路径传四列聚合 `{ requiredSlots: row.requiredSlots, optionalSlots: row.optionalSlots, outputContract: row.outputContract, policy: row.policy }`。
- **回归验证**：rebuild 后 E2E Run 5 全绿；script-factory 定向单测 56/56；`it.each` 模板门禁 3 用例（TEMPLATE_NOT_FOUND / TEMPLATE_NOT_PUBLISHED / TEMPLATE_CONTRACT_INVALID）继续全过。
- **连带修复**：该文件单测 `TEMPLATE_ROW` mock 为单列旧形状，全量单测 3 用例连带失败 → mock 改为四列平铺真实 DB 行形状后 56/56（§2-5）。

### §2-4 lint 触碰面收敛

- M6 触碰面 0 errors 0 warnings（修复前 spec 2 条新增 warning：未使用 import `M2A_PACK_ID` / 未使用 helper `expectAppErrorCode`，连同级联的 `APIResponse` 类型导入一并清理）。
- 存量 1861 warnings 为历史总量，M6 不越界清理（M5 纪律：触碰面零，存量不动）。

### §2-5 全量单测回归与修复记录

全量首跑 4 failed，处置如下：

| 失败 | 归因 | 处置 |
| --- | --- | --- |
| script-factory M6 locale 贯通 ×2 + 同文件第 3 处（vitest 详情块未展开） | `TEMPLATE_ROW` mock 把四列合同打包进 `outputContract` 单列（旧形状），W2 合同解析加固后显式 templateId 路径必 400 | mock 改四列平铺（真实 DB 行形状）→ 定向 56/56 ✅ |
| conversation-area-routing-v2「V2 marker 命中」30s 超时 ×1 | 与 M6 无关（PR-1 V2 路由组件测试）；全量跑 590s 高负载下的疑似偶发超时 | **W6 全量复跑未复现**，确认为偶发非代码缺陷（§8-1 已闭环） |

### §2-6 E2E 场景断言要点（S1-S13）

| 场景 | 断言要点 | 结果 |
| --- | --- | --- |
| S1 | beforeAll 六连 seed（基础/M2A/M2B/M4/M5/M6）+ 三身份（approver / viewer + Origin 头过 CSRF） | ✅ |
| S2 | 数据层自检：seedM6ForeignTradeFixtures 落库行数与字段（Pack/Installation/BrandKit/Product/Template） | ✅ |
| S3 | 种子幂等二跑：重复 seed 不产生重复行（可重复运行性） | ✅ |
| S4 | campaigns POST（en-US，M6 Pack + BrandKit + Product）→ 201 | ✅ |
| S5 | 模板 GET：五禁 `prohibitedFabrications` 逐字可见（五项清单原文） | ✅ |
| S6 | briefs/generate 显式 templateId → 3 角度确定性生成 | ✅ |
| S7 | 批准流转：角度批准 → PLANNED → IN_PRODUCTION | ✅ |
| S8 | **locale 贯通**：脚本 storyboard `generationPrompt` 含 `language_rule: Always address buyers as 'you'...` 与 `End every piece with an inquiry-focused CTA.` 逐字；不含 zh-CN 规则（按 campaign.locale=en-US 精确选取） | ✅ |
| S9 | 审批链（storyboard 补提示词→逐镜批准→整体 approval）不破坏编译产物 | ✅ |
| S10 | 发布链：publish → mock 渠道回执 → PUBLISHED | ✅ |
| S11 | CSV 导入 1 行控数 → imported:1 → overview 归因链 chainComplete 1/1（campaign→brief→template + task→script + task→assets 五环完整） | ✅ |
| S12 | RBAC：viewer 读 overview 200 / 写 import 403 RBAC_DENIED | ✅ |
| S13 | UI 探针截图（/growth/campaigns 会话健康存证） | ✅ |

## §3 DoD 自检

### §3-1 正文 6 条

| # | 要求 | 落地面 | 结论 |
| --- | --- | --- | --- |
| 1 | 行业包配置（目标/渠道/语言/合规） | Pack：海外询盘、品牌信任、产品展示；渠道 linkedin/tiktok/instagram/shopify；en-US 优先（multiLanguageRules 预留多语言）；五禁合规合同（fixtures + 6 模板 YAML） | ✅ |
| 2 | 内置工作流 | 产品资料→英文战役→3 角度→脚本分镜→生成→审批→发布包→Mock 指标→复盘：E2E S4-S11 全链路实证 | ✅ |
| 3 | ≥6 个外贸模板 | 注入①：P2 六模板对齐种子精化（产品主视觉/应用场景/细节工艺/视频/采购疑问 hook/询盘 CTA），英文规则+合规基线注入 | ✅ |
| 4 | 演示 Workspace 种子 | Runbook `cf-ft-demo-*` 资产 + `seed-content-factory-demo.ts`；E2E 种子另走 fixtures（隔离幂等） | ✅ |
| 5 | Demo Runbook | `docs/content-factory/demo-runbook.md`：前置→资产速查→UI A1-A8→API 全链路→失败恢复→业务验收清单 | ✅ |
| 6 | 最终质量审查 9 项 | §4 逐项 | ✅ |

### §3-2 注入 6 条

| # | 注入 | 落地面 | 结论 |
| --- | --- | --- | --- |
| ① | 6 模板对齐 P2 种子精化 | §1-4/§1-5 | ✅ |
| ② | multiLanguageRules locale 贯通 | schema+迁移 / `pickBrandKitLanguageRules` / `language_rule:` 注入 / 单测 12 用例 / E2E S8 逐字断言 | ✅ |
| ③ | e2e 入 CI | `ci.yml` e2e-content-factory job + `e2e:content-factory` script | ✅ |
| ④ | BLOCKED 语义 + §13.5 前置 | 本报告 §7 checklist 核对 + §9 结论（实际部署在 P10） | ✅ |
| ⑤ | legacy 共存验证 | 旧 /growth 首页照常 + 新 /growth/campaigns 等并存；E2E project 全量 9/9（M1-M5 spec 零回归）实证互不干扰（§4-9） | ✅ |
| ⑥ | D1-D5 终验勾销 | §5 逐项勾销 | ✅ |

### §3-3 验收增补 3 条

| # | 增补 | 结论 |
| --- | --- | --- |
| ① | §14 最终验收清单全项核查表 | §6（14 域全 PASS，无 FAIL/BLOCKED） |
| ② | Demo Runbook 按模板写入 | `docs/content-factory/demo-runbook.md` ✅ |
| ③ | 完整证据链演示记录 | E2E S11 归因链五环 1/1 断言（campaign→brief→template / task→script / task→assets）+ Runbook `cf-ft-demo-*` 逐环资产 + 审计动作贯穿（growth.script.generate 等，M0 起 AuditEvent 全覆盖） |

## §4 最终质量审查（9 项）

| # | 审查项 | 证据 | 结论 |
| --- | --- | --- | --- |
| 1 | 租户隔离 | 全服务查询带 `workspaceId` 过滤；E2E 种子/查询均在 TEST_WORKSPACE_ID 内；M1-M5 既有隔离测试零回归 | PASS |
| 2 | 权限 | `withRBAC` 全覆盖（读 VIEWER/写 MEMBER）；E2E S12 viewer 200/403 矩阵 | PASS |
| 3 | 状态机 | Campaign PLANNED→IN_PRODUCTION→（归档）；Brief draft→approved；Script generated→approved；PublishTask→PUBLISHED——E2E S4/S7/S9/S10 全链 | PASS |
| 4 | 审批拦截 | R4 审批前置 + M4 checkpoint；S9 审批链全走 + script-factory `assertScriptGeneratable` 门禁（56 用例含全门禁矩阵） | PASS |
| 5 | 审计证据 | AuditEvent 全动作覆盖（M0 契约）；本阶段修复未触碰审计面；M1-M5 审计测试零回归 | PASS |
| 6 | 生成回执 | GenerationReceipt/Provider Receipt 契约（M3-B/P9）；M6 未改回执面，M3B spec 回归绿 | PASS |
| 7 | 指标回流 | CSV 导入→归因五环→overview；S11 imported:1 + chainComplete 1/1；M5 spec 回归绿 | PASS |
| 8 | 可重复运行性 | 种子幂等二跑（S3）；E2E 五轮迭代重跑一致；单测全隔离（vi.mock，无共享状态） | PASS |
| 9 | 旧链路共存（注入⑤） | 旧 /growth 首页（use-content-factory.ts 编排）未删未改入口；新 /growth/campaigns 并存；content-factory project 全量 9/9（M1-M5 spec 零回归）；退役留待 P10 独立批准 | PASS |

## §5 D1-D5 终验勾销表（注入⑥）

| 缺陷 | 处置路径 | 终验证据 | 勾销 |
| --- | --- | --- | --- |
| D1 deconstruct 伪造透传 | 修复（伪造透传移除） | 3 个单测锚定（REFERENCE_REPLICATION_REQUESTED 路径）；deconstruct 路由 M6 未触碰 | ✅ 勾销 |
| D2 legacy 旧枚举共存 | 防线（新模块禁用旧枚举，legacy 不改） | 新模块（content-factory/）全量 import 零旧枚举；legacy 共存验证 §4-9；根除留 P10 退役 PR | ✅ 勾销（防线形态） |
| D3 演示数据未标注 | 修复（Mock 显式命名） | DeterministicMock* 前缀命名 + providerVersion 区分（M5 契约延续，M6 未混算） | ✅ 勾销 |
| D4 伪造指标链路 | P7 替代（attribution-resolver 归因链） | S11 归因链 1/1 实证替代生效 | ✅ 勾销（已替代） |
| D5 前端假 Job 假完成 | P5 根除（服务端 GenerationJob + reap cron） | generation-jobs-reap cron 路由在册；M3B spec 回归绿 | ✅ 勾销（已根除） |

## §6 §14 最终验收清单核查表（P8 全项核查）

| 验收域 | 结论 | 证据 |
| --- | --- | --- |
| 品牌私有上下文 | PASS | workspaceId 全链过滤；M1 隔离测试零回归 |
| 品牌一致性 | PASS | BrandKit tone/disallowedTerms/语言规则注入（S8 逐字）+ 审计证据 |
| 模板合同 | PASS | 四列聚合 schema（加固后）+ 五禁 compliance 基线；非法合同 400 |
| 策略能力 | PASS | 3 角度确定性生成（S6）+ brief 可编辑可追溯 |
| 合规解析 | PASS | analyzeReference 复刻请求 400（单测锚定）；五禁合同逐字 |
| 生产可控性 | PASS | Receipt/Provider/模板版本/资产引用全链可追溯（S11 五环） |
| 审批治理 | PASS | S9 审批链 + generatable 门禁矩阵（56 用例） |
| 发布安全 | PASS | S10 发布包 + mock 回执；M4 spec 回归绿 |
| 数据闭环 | PASS | S11 imported:1 + chainComplete 1/1 |
| 复盘质量 | PASS | M5 三分离复盘 spec 回归绿（M6 未触碰复盘面） |
| 审计能力 | PASS | AuditEvent M0-M6 全覆盖；M1-M5 审计测试零回归 |
| 可回归性 | PASS | 单测 5685 + E2E project 9 用例全自动化；五轮重跑一致 |
| （增）旧链路共存 | PASS | §4-9 |
| （增）Mock 显式性 | PASS | providerVersion 区分不混算；Mock 命名显式 |
| （增）部署纪律 | PASS（前置核对） | §7 §13.5 checklist；实际蓝绿在 P10 |
| （增）存量缺陷闭环 | PASS | §5 D1-D5 逐项勾销 |

## §7 §13.5 部署前检查清单核对（staging 准入前置，注入④）

> 本阶段为**核对**而非执行：11 条均为 P10 蓝绿上线时的服务器侧动作，M6 交付物与其中 2 条（迁移 additive only / compose 同步）已具备前置条件。

| # | 检查项 | M6 阶段状态 |
| --- | --- | --- |
| 1 | 已阅读 §13 与 blue-green-deploy-design | 待 P10 执行时核对 |
| 2 | 不用 CI 构建镜像（服务器本地 worktree 构建） | 待 P10（注意 §8-2 内存参数） |
| 3 | 活跃色与 Nginx upstream 一致 | 待 P10 |
| 4 | 容器只绑 loopback + 三切流点指向目标色 | 待 P10 |
| 5 | 目标色 /api/health = healthy | 待 P10 |
| 6 | 本机双端口返回目标 SHA | 待 P10 |
| 7 | 公网 /api/version 返回目标 SHA | 待 P10 |
| 8 | sidecar --force-recreate + ACTIVE_APP_HOST | 待 P10 |
| 9 | 旧色保留回滚安全网 | 待 P10 |
| 10 | **迁移 additive only（只加不删）** | ✅ M6 迁移 `20260917200000` 仅新增 BrandKit 列，additive；M0-M6 全部 12 个迁移均 additive |
| 11 | 本地与服务器 compose 无版本漂移 | 待 P10 |

## §8 遗留风险与修复建议

| # | 风险 | 等级 | 说明与建议 |
| --- | --- | --- | --- |
| 1 | conversation-area-routing-v2 用例 30s 超时 | 低（已闭环） | 与 M6 无关（V2 报告路由组件）。**W6 全量复跑（5685/5685 全绿，449.8s）未复现**，确认为全量高负载下的偶发超时，非代码缺陷。**建议**：CI 首跑后如再现再独立排查 |
| 2 | build OOM 环境债 | 中 | TypeScript 检查阶段默认堆不足（exit 134），必须 `NODE_OPTIONS=--max-old-space-size=8192`；AGENTS.md §13.3 服务器 7.3G 内存教训已要求串行构建。**建议**：P10 部署脚本固化该参数；长期收敛 TS 项目引用拆分 |
| 3 | lint 存量 1861 warnings | 低 | 触碰面 0 warning 纪律已保持；存量不阻塞。**建议**：独立技术债窗口分批收敛 |
| 4 | 语言规则为参数贯通验证（mock provider） | 低 | mock 阶段验证的是 locale→prompt 上下文参数贯通（`language_rule:` 行注入与精确选取）；真实 LLM 的执行效果在 P9 接入后验证。**建议**：P9 后补真实 provider 的语言规则遵从抽样评审 |
| 5 | CI e2e job 依赖 Postgres 服务容器与种子时序 | 低 | ci.yml job 已建；首跑需确认 CI 环境 Postgres 健康/迁移/种子顺序。**建议**：W6 后首次 push 观察 job 结果，失败按日志修 workflow |
| 6 | 单测 mock 形状与真实 DB 行的漂移 | 低 | 本次 3 用例失败根因是 mock 单列旧形状（TEMPLATE_ROW）。**建议**：新用例一律以真实 DB 行形状（四列平铺）构造 mock，避免合同面二度漂移 |

## §9 staging 结论（BLOCKED 语义判定）

- **关键安全项**：租户隔离 / RBAC / 审批拦截 / 审计证据 / 合规合同（五禁+复刻防御）——**全部 PASS**（§4/§6）。
- **关键审计项**：AuditEvent 全链覆盖、归因五环 1/1——**PASS**。
- **门禁**：typecheck ✅ / lint（0 errors，触碰面 0）✅ / 单测（定向 56/56 + brand 22/22 + **全量复跑 5685/5685 全绿**）✅ / build ✅ / E2E project 全量 9/9 ✅。
- **结论：允许进入 staging**（未触发 BLOCKED——无任何关键安全或审计项未通过）。
- 附带条件：§7 checklist 11 条中 9 条为 P10 部署时逐条核对项；本报告不构成"已上线"声明——上线动作（蓝绿/promote/放量）全部在 P10 且需管理员显式批准。

## §10 下一阶段交接（P10 门面、旧链路退役与蓝绿上线）

1. **P10-1 首页 Command Bar**：任务式标题 + 六任务 chips + Command Bar（R1 无前端编排）；feature flag 控制新旧首页切换。
2. **P10-2 legacy 退役 PR**：计划先行，执行需用户单独批准（删除 use-content-factory.ts 编排与旧 4-Agent 专属路由；保留 hot-reference / media-storage / assets 兼容）；退役后全量回归。
3. **P10-3 蓝绿部署**：串行构建（--concurrency=1 + §8-2 内存参数）；§13.8 公网候选预览（X-Hermes-Preview）验收；§13.7 promote 管理员批准；三切流点完整检查；旧色回滚安全网。
4. **P10-4 放量纪律**：admin 全量验收后才放量普通用户；验收后关闭 preview 头。
5. **交接物**：本报告 + demo-runbook.md + content-factory project 9 用例 E2E（回归基线）+ 12 个 additive 迁移 + CI e2e job。

## §11 复盘三分离

- **事实**：M6 交付 11 项（§1）；E2E 五轮迭代（Run 5 全量 9/9）；产品级合同 bug 1 个（§2-3）+ 单测 mock 形状连带失败 3 用例（§2-5），均修复并复验；全量单测 W6 复跑 **5685/5685 全绿**（conv-area 偶发超时未复现）。
- **推断**：合同解析加固后，"模板合同四列完整性"已是显式 templateId 路径的硬门禁——后续任何模板入库/生成路径变更都必须以四列平铺形状为契约（§8-6）；E2E 五轮迭代的主要耗时来自环境（OOM/rebuild），而非业务逻辑缺陷。
- **待验证假设**：①CI 环境中 e2e job 能否稳定通过（Postgres 服务容器 + 种子时序）；③真实 LLM（P9）对 `language_rule:` 的遵从率。（②conversation-area 超时已在 W6 复跑验证不复现，移出待验证清单）
