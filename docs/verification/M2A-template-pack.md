# M2-A 完成报告：模板合同与行业工作流包

## 0. 阶段元信息

| 项 | 值 |
|---|---|
| 阶段 | M2-A（模板合同与行业工作流包） |
| 对应 Prompt | [02-prompt-pack.md §5 Prompt 2](../content-factory/02-prompt-pack.md) |
| 完成日期 | 2026-09-16 |
| 分支 | `V3.00.23.00-Beta`（未提交：用户批准前不执行 commit） |
| 前置阅读 | M0 报告、[M1-brand-product.md](M1-brand-product.md)、[README.md](../content-factory/README.md) |
| 产出契约文档 | [template-contract.md](../content-factory/template-contract.md)（11 章，与本报告同批交付） |
| 复核 | @fenychin |

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 数据模型 | `apps/web/prisma/schema.prisma` L4421 `IndustryPack` | 行业包（code/name/description/targetIndustry/status/version），系统行 |
| 数据模型 | 同上 L4441 `CreativeTemplate` | 创意模板（合同四列 + 九槽 + 版本/状态/isSystemTemplate/workspaceId） |
| 数据模型 | 同上 L2662 `IndustryPackInstallation` | 安装记录（M2-A 仅保留模型，安装流 UI 不在本阶段） |
| 迁移 | `apps/web/prisma/migrations/20260916220000_template_contract_models` | M2 唯一迁移，dev/test 双库 deploy |
| 合同层 | `apps/web/src/lib/server/content-factory/template-contract.ts` | 词表冻结（九槽/四类别/十渠道 `as const` + `z.enum`，渠道 `.max(10)`）+ 合同四列 schema + policy 三基线 + `parseTemplateContract`（fail-fast） |
| 加载器 | `apps/web/src/lib/server/content-factory/template-pack-loader.ts` | `loadPackManifest`（磁盘 YAML → Zod 校验）/ `clearTemplatePackCache` / `assertSafePackId` / `TemplatePackError`；不破坏 scenario-pack-loader 契约 |
| 服务层 | `apps/web/src/lib/server/content-factory/template-service.ts` | create/update/publish/archive/list/get/listIndustryPacks/validateTemplateBinding + 12 枚 `AppException` 错误码 |
| API 路由 | `apps/web/src/app/api/content-factory/templates/route.ts` | GET 列表（VIEWER）/ POST 创建（ADMIN，合同校验 + `GROWTH_TEMPLATE_CREATE` 审计） |
| API 路由 | `.../templates/[id]/route.ts` | GET / PATCH（仅 draft）/ DELETE=归档（软删除） |
| API 路由 | `.../templates/[id]/publish/route.ts` | POST 发布：`expectedVersion` 乐观锁（409）+ 发布前库内合同终校验 + 版本递增 + `GROWTH_TEMPLATE_PUBLISH`（riskLevel=medium） |
| API 路由 | `.../templates/validate/route.ts` | POST 草稿合同校验（不入库、不审计） |
| API 路由 | `.../templates/[id]/validate-binding/route.ts` | POST 槽位绑定校验（ready = `missingRequired.length === 0`，不审计） |
| API 路由 | `.../packs/route.ts` | GET 行业包列表（VIEWER 只读；Pack 为系统行，MVP 无创建/编辑入口） |
| 前端 | `apps/web/src/app/growth/templates/page.tsx` + `page-client.tsx` | 薄壳服务端编排；三筛选（行业包/类别/渠道）+ 模板卡片 + Dialog 详情（封面/使用目标/所需输入/输出规格/可替换槽位/policy 规则）+ 绑定校验 UI（六槽缺失提示 + 人工补齐引导） |
| 前端 | `apps/web/src/app/growth/page.tsx` | 首页快捷入口新增模板库 |
| 模板源 | `industry-packs/foreign-trade/templates/ft-*.yaml` ×6 | hero-01 / scene-02 / detail-03 / video-04（产品展示 4）+ inquiry-hook-05 / inquiry-cta-06（询盘获客 2） |
| 模板源 | `industry-packs/ecommerce-performance/templates/ec-*.yaml` ×6 | ugc-unbox-01 / ugc-review-02 / ugc-lifestyle-03（UGC 3）+ ad-promo-01 / ad-feature-02（广告图 2）+ founder-ip-01（IP 1） |
| 种子 | `apps/web/prisma/content-factory/seed-content-factory-templates.ts` | YAML → `parseTemplateContract` → DB 镜像（`isSystemTemplate=true`，upsert 幂等） |
| 种子挂载 | `apps/web/prisma/seed.ts` L412-413 | 动态 import + try/catch，模板种子失败不阻断主 seed |
| 测试 | `template-contract.test.ts` 16 用例 | Zod 往返（空/完整/非法槽位类型）+ policy 三基线存在性 |
| 测试 | `template-service.test.ts` 42 用例 | 创建 11（含必填槽位缺失/非法渠道/无授权 Asset/code 冲突 409/cover 404 等）+ 更新 6（含错误版本 409）+ 发布 5（终校验/乐观锁/重复发布/归档态）+ 归档 2 + 列表 2（Json `array_contains`）+ 读取 2 + 包列表 1 + 绑定校验 14 |
| 测试 | `template-pack-loader.test.ts` 16 用例 | manifest 校验 / 路径安全（`assertSafePackId`）/ 缓存清理 |
| 测试 | `template-pack-seeds.test.ts` 7 用例 | 12 种子全量 policy 三基线断言 + 幂等 |
| E2E | `apps/web/e2e/content-factory/m2a-template-binding.spec.ts` | 创建/发布模板 → UI 选择 → 绑定 Product → 校验缺失槽位提示（161 行，无 mock，时间戳 code 防残留） |
| E2E 证据 | `apps/web/test-results/content-factory/m2a-binding-report.png` | 绑定校验报告截图（含 `m1-persisted.png` 同批回归） |
| 契约文档 | [template-contract.md](../content-factory/template-contract.md) | 词表/合同四列/policy 三基线/YAML 结构/绑定校验/加载器/错误码/镜像/API 面/扩展纪律（§1-§11） |

## 2. 验证记录

| # | 命令 | 结果 | 备注 |
|---|---|---|---|
| 1 | `pnpm lint` | exit 0，0 错误 | 新模块 0 warning |
| 2 | `$env:NODE_OPTIONS='--max-old-space-size=8192'; pnpm typecheck` | turbo 5/5 绿 | CF-M0-1 参数依赖仍未固化（§5） |
| 3 | `$env:NODE_OPTIONS='--max-old-space-size=8192'; pnpm build --concurrency=1` | **turbo 3 successful / 3 total，Time 5m48.826s**（Next.js 16.2.12 Turbopack，✓ Compiled successfully in 2.5min） | M2 收尾补跑（M1 四门禁之一），2026-09-16 实跑 |
| 4 | `pnpm test`（apps/web） | **203/203 全绿（15 文件）** | content-factory 全量：lib 9 + API 路由 6；template 四文件 81/81（contract 16 + service 42 + loader 16 + seeds 7） |
| 5 | `prisma migrate deploy`（dev + test 两库） | `20260916220000_template_contract_models` 双库成功 | 203/203 无缺列假失败 |
| 6 | `db seed` 实跑两遍 | 幂等：终验 **Pack 2 / Template 12（全 published）** | upsert 幂等 + seed.ts 挂载不阻断 |
| 7 | `pnpm exec playwright test --project=chromium-content-factory` | **3 passed (1.5m)**：M1 未登录 13.7s / M1 持久化 22.7s / **M2-A 绑定 44.3s** | 详见下方诊断补记 |
| 8 | 防线 grep ×2（§4.2 原文） | **两条均 0 命中** | 2026-09-16 实跑 |
| 9 | `pnpm test:kernel` | **@orrix/agent-os 97 文件 / 1779 用例全绿，28.81s，exit 0** | 验收增补第 3 条「加载器回归」：`audit-action.ts` 位于 `packages/agent-os/src/event-contracts/`，新增 4 枚枚举后内核零破坏 |

### 诊断补记：陈旧 dev server 事件（E2E 前置故障）

- **现象**：E2E 首轮 templates POST 全量 API 500，单测与服务层均绿，疑似代码缺陷。
- **排查**：3000 端口长跑 dev server（PID 5552）启动于迁移 `20260916220000` 之前，持有**旧 Prisma client**（无新模型）→ 所有 CreativeTemplate 查询直接 500。
- **处置**：kill 5552 → 重启 dev server（**Ready 782ms**）→ E2E **3 passed**。
- **结论**：Next.js 16 同一项目存在**单 dev server 锁**——残留 server 不随迁移重载 client。「迁移后必须重启 dev server」（M1 §6 注意事项 3）由猜测升级为**实证**。已登记 [TECH_DEBT.md](TECH_DEBT.md) CF-M1-1 M2 收尾复审。

### 审计接线说明（非运行时样例）

E2E cleanup 按设计清空测试库 AuditLog（M1 §5 风险 1 沿用，cleanup 保留决策仍开放），故本报告不放运行时审计样例。接线事实以代码与测试为证：4 枚新枚举 `GROWTH_TEMPLATE_CREATE / UPDATE / PUBLISH / ARCHIVE` 落 [audit-action.ts](../../packages/agent-os/src/event-contracts/audit-action.ts) 唯一真相源；写入统一走 `recordContentFactoryAudit`（路由层，fail-open 债 N1-F1 不变）；PUBLISH 是全族唯一 `riskLevel="medium"`；两个 validate 端点按设计不产生审计。

## 3. DoD 8 项自检

| # | DoD 项 | 结果 | 证据位置 |
|---|---|---|---|
| 1 | IndustryPack + CreativeTemplate 数据模型落地（关联/版本/审计基础） | ✅ | §1 模型 + 迁移双库 deploy（§2 #5） |
| 2 | 词表冻结 + 合同四列结构化（禁自由文本 Prompt） | ✅ | 九槽/四类别/十渠道 `as const` + `z.enum`；[template-contract.md §2/§3](../content-factory/template-contract.md) |
| 3 | policy 三基线（版权/品牌露出/人工审批）不可关闭 | ✅ | `copyright.noReferenceReplication` 与 `humanReviewRequired` `literal(true)` 类型层只可加严；`brandPresence` refine ≥1；12 种子全量断言（seeds 7/7） |
| 4 | coverAsset 占位并标注来源 | ✅ | `cover.source` literal `"placeholder"` + `note` 1-500 必填；真实 AI 封面属 P9-2 |
| 5 | 版本与审计：仅 draft 可改/发布 + `expectedVersion` 乐观锁 + 发布递增版本 + 4 枚审计枚举 | ✅ | service 42 用例（更新错误版本 409 / 重复发布 409 / 归档态拒绝）+ §2 审计接线说明 |
| 6 | 12 种子模板（4+2+3+2+1）双 Pack 挂载幂等 | ✅ | §2 #6：Pack 2 / Template 12 published；YAML 12 文件实存（§1） |
| 7 | 浏览页三筛选 + 详情（可替换槽位/policy 规则）+ 绑定校验缺失提示 | ✅ | E2E m2a 44.3s：断言「未就绪：6 个必填槽位缺失」+ 六槽名 + BrandKit 名 + 「人工补齐」+ 就绪态 0；截图 `m2a-binding-report.png` |
| 8 | 三条验证全绿 + 验收增补三条（Zod 往返 / policy 断言 / 加载器回归） | ✅ | §2 #4（203/203，含 contract 16 往返）+ #6（policy 7/7）+ #9（test:kernel 1779 全绿）；双文档输出 = 本文 + template-contract.md |

## 4. 红线自检（R1-R5）

### 4.1 逐条确认

| 红线 | 本阶段是否触碰 | 说明/规避方式 |
|---|---|---|
| R1 禁止前端生产编排 | 否 | templates/page-client 仅调 `/api/content-factory/*`；模板阶段无生成链编排（生成属 Prompt 3+）；M0 projection 负向断言防线保持生效 |
| R2 禁止假实现冒充真实 | 否 | E2E 无 page.route mock，真实登录 + 真实 API + 真实 DB 断言；12 错误码为真实语义约束（404/409/400）；`cover.source="placeholder"` 是 Prompt 2 注入条 3 **明示的 MVP 占位**且强制 note 标注，非假实现 |
| R3 禁止万能审计枚举 | 否 | 新增 4 枚 `GROWTH_TEMPLATE_*` 落 audit-action.ts 唯一真相源；防线 grep 0 命中（§4.2） |
| R4 禁止绕过审批 | 否 | `humanReviewRequired` `literal(true)` 类型层不可关闭只能加严，12 种子全量断言；PUBLISH 唯一 riskLevel medium；审批流本体 P6+ 启用，本阶段未触碰 |
| R5 蓝绿纪律 | 本阶段未部署 | 纯代码与文档变更；`pnpm build --concurrency=1` 按纪律串行执行（§2 #3） |

### 4.2 防线 grep（必做）

```
# 新模块不得引用万能枚举（期望：无输出）
grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/

# 新模块不得新起并行审计写入（期望：仅 audit.ts 桥接调用 writeAuditLog）
grep -rn "prisma.auditLog.create" apps/web/src/lib/server/content-factory/
```

结果：**两条均 0 命中**（2026-09-16 实跑）。

### 4.3 Mock 显式化清单

| Provider / 能力 | 实现名 | Receipt provider 字段 | UI「模拟」标注位置 |
|---|---|---|---|
| （无） | 本阶段未新增任何 Mock/SIMULATED 实现 | — | E2E fixtures 的 pg seed 属测试基座（seed/cleanup），不属 Mock；占位封面为 Prompt 2 注入条 3 的显式 MVP 决策（P9-2 接入真实生成） |

## 5. 遗留风险与技术债

| # | 风险/债 | 影响 | 缓解/承担人 | 计划消除阶段 |
|---|---|---|---|---|
| 1 | **packId 偏差**：Prompt 2 原文 MVP 两 Pack 为 `foreign-trade-growth` / `ecommerce-performance`，实现复用既有 `foreign-trade` 包（行业包体系已有系统行）+ 新增 `ecommerce-performance`，未新建 `foreign-trade-growth` | 语义等价（外贸增长场景由 ft-* 6 模板全覆盖），但与 spec 文字不一致；若后续需独立运营维度需拆包 | 已在本文档与 [template-contract.md §9](../content-factory/template-contract.md) 显式记录偏差原因；@fenychin 确认是否接受复用决策 | P9（真实能力接入）或市场开放前裁决 |
| 2 | **coverAsset 全量占位**（`source="placeholder"` + note） | 模板库视觉表现弱，封面不反映真实创意形态 | Prompt 2 注入条 3 显式 MVP 决策；note 强制标注来源 | P9-2 真实封面 AI 生成 |
| 3 | **陈旧 dev server 事件**（Next 16 单 dev server 锁 + 长跑 server 持旧 Prisma client） | 迁移后不重启 server → API 500，易误判为代码缺陷（本次已实际发生） | kill + 重启即恢复（Ready 782ms）；SOP 强化：**迁移后必须重启 dev server**；已登记 CF-M1-1 M2 收尾复审 | M3 开工前（随 CF-M1-1 一并固化启动 SOP） |
| 4 | **TECH_DEBT 三债顺延**（CF-M0-1 NODE_OPTIONS 固化 / CF-M0-2 db:deploy-all / CF-M1-1 fixtures 直读 + cleanup 审计保留决策） | 门禁可重复性 / 漏迁移假失败 / E2E 隔离语义 | 三债均已完成 **M2 收尾复审**并写入 [TECH_DEBT.md](TECH_DEBT.md)（复审记录含本阶段新证据：build 3/3、新迁移双库成功、Next 16 单锁实证） | M3 开工前 |
| 5 | **M2 零路由层测试**（templates 族 6 路由文件无 lib 层自动化断言；M1 有 6 个路由测试文件，不对称） | 路由层 RBAC 门禁与审计接线无自动化回归（仅 E2E 未登录路径 + 服务层 42 用例覆盖业务语义） | E2E 覆盖真实 HTTP 面；路由逻辑薄（校验委托服务层） | M3 补 templates 族路由测试文件 |

### 5.1 30-50 扩充模板 backlog（P8 后执行）

> 来源：Prompt 2 注入条 5 + [01-execution-plan §8 原案](../content-factory/01-execution-plan.md)（「种子 30-50 个：外贸10/UGC12/广告图10/IP8/SaaS5」；v2.0 裁决「MVP 12 个，30-50 转 backlog」）。以下 45 条为 M2-A 按原案分布具体化；**全部未实现**，执行时严格走 [template-contract.md §11 扩展纪律](../content-factory/template-contract.md)（YAML → Zod → seeds 测试 → DB 镜像，policy 三基线 + placeholder 封面同样强制）。

**外贸产品与询盘扩充（10 条，product_shot 为主，挂 `foreign-trade`）**

| # | code（建议） | 名称 | 类别 | 主渠道 | 一句话定位 |
|---|---|---|---|---|---|
| 1 | ft-bom-explode-07 | 产品爆炸图拆解 | product_shot | google_search | BOM 结构可视化，突出工艺 |
| 2 | ft-factory-tour-08 | 工厂实拍巡礼 | product_shot | youtube | 产线实拍建立信任 |
| 3 | ft-cert-wall-09 | 认证墙背书 | product_shot | website | CE/FDA 等证书集中展示 |
| 4 | ft-before-after-10 | 改造前后对比 | product_shot | facebook | 客户案例可视化 |
| 5 | ft-spec-table-11 | 规格参数对比卡 | product_shot | website | 与竞品参数对照 |
| 6 | ft-packing-solution-12 | 包装方案场景 | product_shot | linkedin | 出口包装/OEM 定制 |
| 7 | ft-oem-case-13 | OEM 代工案例 | product_shot | linkedin | 代工能力展示 |
| 8 | ft-season-catalog-14 | 季节选品目录 | product_shot | email | 季节性选品推荐 |
| 9 | ft-inquiry-faq-15 | 询盘高频问答钩子 | product_shot | facebook | 以问答形式钓询盘 |
| 10 | ft-quote-teaser-16 | 报价 teaser 引流 | product_shot | email | 区间报价引导询盘 |

**UGC 视频扩充（12 条，ugc_video，挂 `ecommerce-performance`）**

| # | code（建议） | 名称 | 类别 | 主渠道 | 一句话定位 |
|---|---|---|---|---|---|
| 1 | ec-ugc-day-use-04 | 一日使用 vlog | ugc_video | tiktok | 全天场景植入 |
| 2 | ec-ugc-family-05 | 亲子开箱 | ugc_video | tiktok | 家庭决策场景 |
| 3 | ec-ugc-office-06 | 办公室测评 | ugc_video | instagram | 职场人群 |
| 4 | ec-ugc-outdoor-07 | 户外实测 | ugc_video | youtube | 极限环境可信度 |
| 5 | ec-ugc-gifting-08 | 送礼场景 | ugc_video | instagram | 节日礼物决策 |
| 6 | ec-ugc-asmr-09 | ASMR 质感 | ugc_video | tiktok | 材质/声音卖点 |
| 7 | ec-ugc-first-person-10 | 第一视角体验 | ugc_video | tiktok | 沉浸式使用 |
| 8 | ec-ugc-compare-11 | 同类对比实测 | ugc_video | youtube | 横评种草 |
| 9 | ec-ugc-restock-12 | 回购理由 | ugc_video | instagram | 复购信任 |
| 10 | ec-ugc-pet-13 | 宠物互动 | ugc_video | tiktok | 宠物家庭场景 |
| 11 | ec-ugc-small-space-14 | 小空间收纳 | ugc_video | instagram | 出租屋/宿舍人群 |
| 12 | ec-ugc-senior-15 | 银发友好实测 | ugc_video | facebook | 适老卖点 |

**广告图扩充（10 条，ad_image，挂 `ecommerce-performance`）**

| # | code（建议） | 名称 | 类别 | 主渠道 | 一句话定位 |
|---|---|---|---|---|---|
| 1 | ec-ad-festival-03 | 大促节日主视觉 | ad_image | meta_ads | 618/黑五节日版面 |
| 2 | ec-ad-countdown-04 | 倒计时闪促 | ad_image | meta_ads | 紧迫感构图 |
| 3 | ec-ad-bundle-05 | 组合套装 | ad_image | meta_ads | 客单价提升 |
| 4 | ec-ad-coupon-06 | 券后价专版 | ad_image | meta_ads | 优惠可感知 |
| 5 | ec-ad-newuser-07 | 新客专享 | ad_image | meta_ads | 拉新钩子 |
| 6 | ec-ad-flash-08 | 秒杀专场 | ad_image | meta_ads | 单品爆破 |
| 7 | ec-ad-benefit-grid-09 | 卖点九宫格 | ad_image | google_display | 卖点密集型版面 |
| 8 | ec-ad-testimonial-10 | 好评墙 | ad_image | meta_ads | UGC 佐证信任 |
| 9 | ec-ad-livestream-11 | 直播预告 | ad_image | meta_ads | 直播间引流 |
| 10 | ec-ad-retarget-12 | 再营销提醒 | ad_image | meta_ads | 加购未付召回 |

**创始人/IP 扩充（8 条，founder_ip，挂 `ecommerce-performance`）**

| # | code（建议） | 名称 | 类别 | 主渠道 | 一句话定位 |
|---|---|---|---|---|---|
| 1 | ec-ip-methodology-02 | 方法论输出 | founder_ip | linkedin | 专业知识人设 |
| 2 | ec-ip-industry-view-03 | 行业观点 | founder_ip | linkedin | 趋势判断 |
| 3 | ec-ip-story-04 | 创业故事 | founder_ip | instagram | 品牌叙事 |
| 4 | ec-ip-qna-05 | 创始人答问 | founder_ip | tiktok | 评论区问题回应 |
| 5 | ec-ip-behind-06 | 幕后日常 | founder_ip | instagram | 团队/工厂幕后 |
| 6 | ec-ip-milestone-07 | 里程碑复盘 | founder_ip | linkedin | 增长数据透明化 |
| 7 | ec-ip-debate-08 | 观点交锋 | founder_ip | linkedin | 争议话题站位 |
| 8 | ec-ip-vision-09 | 愿景宣言 | founder_ip | website | 品牌长期主义 |

**SaaS 场景（5 条，需新建第三 Pack `industry-packs/saas-growth/`，manifest 对齐既有结构）**

| # | code（建议） | 名称 | 类别 | 主渠道 | 一句话定位 |
|---|---|---|---|---|---|
| 1 | saas-demo-walkthrough-01 | 产品走查 demo | product_shot | youtube | 功能界面走查 |
| 2 | saas-pain-solution-02 | 痛点方案图 | ad_image | linkedin | 痛点→方案对比 |
| 3 | saas-metrics-03 | 数据指标卡 | ad_image | linkedin | ROI/效率数字 |
| 4 | saas-integration-04 | 集成生态图 | product_shot | website | 生态兼容性 |
| 5 | saas-founder-tutorial-05 | 创始人教程 | founder_ip | youtube | 创始人亲授用法 |

## 6. 下一阶段输入（交接清单）

- **下一阶段**：Prompt 3 / 内容战役与策略编排（Campaign + CreativeBrief + 脚本链路；开工前先阅读 M0/M1/本报告三份 verification 与 [template-contract.md](../content-factory/template-contract.md)）
- **必须可用的前序交付物**：
  - **模板池**：12 个 `published` 系统模板（Pack 2）可直接经 `GET /api/content-factory/templates?status=published` 消费；战役绑定模板时**必须**复用 `validateTemplateBinding`（六槽校验），不得在战役侧重写槽位判断
  - **合同层**：`parseTemplateContract` / 词表冻结枚举——战役侧引用模板字段一律走合同层类型，禁止绕过 Zod 直读 DB Json 列
  - **品牌合规链**：`checkBrandCompliance(text, brandKit)`（M1 产出）——Prompt 3 起进入 LLM 生成，Brief/脚本产出**强制调用**；`policy.humanReviewRequired=true` 沿模板带入战役审批语义
  - **错误与审计**：12 枚错误码语义续用；审计枚举在 `packages/agent-os/src/event-contracts/audit-action.ts` 扩展（战役新动作新增 `GROWTH_CAMPAIGN_*` 等）
  - **E2E 基座**：fixtures + `chromium-content-factory` project 模式可直接复刻（无自动 webServer，调用方起 server）
- **注意事项 / 已知坑**：
  1. **迁移后必须重启 dev server**（§2 诊断补记：Next 16 单 dev server 锁实证）
  2. 双库纪律：schema 变更后 dev/test 分别 `migrate deploy` + `prisma generate`（CF-M0-2）
  3. `typecheck` / `build` 需 `NODE_OPTIONS=--max-old-space-size=8192`（CF-M0-1）
  4. DELETE 语义 = 归档（软删除），模板无物理删除端点；`status=published` 模板**只读**（仅 draft 可改）
  5. M2 路由层零测试（§5 风险 5）——Prompt 3 若新增路由，建议与 templates 族路由测试一并补齐
  6. 新 ADR 续号从 **ADR-042** 起（M2-A 未触发 ADR：未改动 BrandKit/Product/Asset 语义）

## 7. 复盘三分离（强制结构）

### 7.1 可观测事实（有证据：命令输出/测试结果/记录）

- 四门禁：lint 0 错误；typecheck turbo 5/5（NODE_OPTIONS=8192）；build turbo 3/3、5m48.826s（--concurrency=1，M2 收尾补跑）；CF 范围测试 **203/203（15 文件）**，template 四文件 81/81
- E2E `chromium-content-factory` **3/3 passed（1.5m）**：M1 两支既有 spec 回归绿 + M2-A 绑定 spec 44.3s；截图 `m2a-binding-report.png` 落盘
- test:kernel **97 文件 / 1779 用例全绿（28.81s）**——加载器回归 + 审计枚举扩展未破坏内核
- 防线 grep 两条 0 命中（2026-09-16 实跑）
- 种子幂等实跑两遍，终验 Pack 2 / Template 12 published；YAML 12 文件实存于两包 templates/ 目录
- M2 唯一迁移 `20260916220000_template_contract_models` 双库 deploy 成功，203/203 无缺列假失败
- 陈旧 dev server 事件闭环：API 500 → 定位 PID 5552 旧 Prisma client → kill + 重启（Ready 782ms）→ 3 passed

### 7.2 系统推断（由事实推导，标注依据）

- **policy 三基线具备类型级保证**：`literal(true)` 使「关闭人工审批/放开版权约束」在编译期即不可能，运行期加严自由——合同不可逆退化（依据：contract schema 定义 + seeds 7/7 全量断言 + 42 用例中的非法输入拒绝路径）
- **双层事实源一致性可持续**：磁盘 YAML 是唯一编辑入口，DB 仅为镜像；upsert 幂等 + seeds 测试 + 挂载 try/catch 保证重放安全（依据：§7.1 种子两遍实跑 + loader 16 用例）
- **packId 复用为语义等价决策**：spec 要求的「外贸增长」场景被 foreign-trade 包 ft-* 6 模板全覆盖，新建 foreign-trade-growth 会产生重复系统行（依据：§7.1 YAML 清单 + Prompt 2 执行正文第 5 条 12 模板分布全部落位）
- **E2E 500 根因为环境态而非代码缺陷**：单测/服务层全绿 + kill 旧 server 后即刻 3 passed，构成「旧 client」假设的充分性证据（依据：§7.1 事件时序；机制推断为 Next 16 单 dev server 锁，已登记 CF-M1-1）

### 7.3 待验证假设（未验证，需下一阶段或人工确认）

- **六槽缺失提示的 UX 假设**：用户能在无文档辅助下理解「未就绪：6 个必填槽位缺失」并经「人工补齐」达到就绪态。验证方式：Prompt 3 战役绑定真实使用 + 首批用户反馈。
- **placeholder 封面可接受度假设**：占位封面不会显著降低模板选择意愿（至 P9-2 前）。验证方式：Prompt 3 演示环节观察。
- **12 模板池充分性假设**：12 个 published 模板足以支撑 Prompt 3 战役编排的端到端演示（3-5 角度 × 模板分配）。验证方式：Prompt 3 验收实测；不足则从 §5.1 backlog 提前抽取。
- **packId 拆包必要性假设**：`foreign-trade` 复用决策长期成立，无需拆出 `foreign-trade-growth`。验证方式：P9 真实接入前由 @fenychin 裁决。
- **审计 fail-open 不吞模板发布记录假设**：N1-F1 未偿还期间，PUBLISH（medium）审计写入成功率待真实使用验证。验证方式：Prompt 3 首次战役流程后 probe 重放（M1 §2 方法论）。
