# M1 品牌上下文最小闭环 完成报告（M1-brand-product.md）

> 对应 [docs/content-factory/02-prompt-pack.md](../content-factory/02-prompt-pack.md) §4 Prompt 1；
> 按 [TEMPLATE.md](TEMPLATE.md) 结构填写。红线 R1-R5 与「真实落地」定义见 [docs/content-factory/README.md](../content-factory/README.md) §1.2/§2。

---

## 0. 阶段元信息

| 项 | 值 |
|---|---|
| 阶段 / Prompt | P1 / M1 品牌上下文最小闭环（BrandKit 扩展 + Product Card + Asset 授权硬门禁 + checkBrandCompliance + 页面 + 种子 + E2E） |
| 完成日期 | 2026-09-15 |
| 前序交付物检查 | M0 交接项全部可用：审计桥接（`recordContentFactoryAudit` + 26 枚举 + `inputHash` 列）、`lib/server/content-factory/` 目录骨架、`chromium-content-factory` project、双库纪律（见 [M0-foundation.md](M0-foundation.md) §6） |
| 执行分支 / 提交范围 | 分支 `V3.00.23.00-Beta`；**未提交**（按「未经明确批准不提交」纪律保留）。本阶段相关路径：`prisma/schema.prisma`、`prisma/migrations/20260916000000_brandkit_context_extension/`、`20260916100000_brandkit_id_default_cuid/`、`20260916200000_product_card_model/`、`20260916210000_asset_model/`、`apps/web/src/lib/server/content-factory/`（brand-service / product-service / asset-service / brand-compliance + 各测试）、`apps/web/src/app/api/content-factory/`（brand-kits / products / assets 的 collection + [id] route + 路由测试）、`apps/web/src/app/(workspace)/growth/{brand,products,assets}/`、`prisma/seed-content-factory.ts`、`apps/web/e2e/content-factory/`（fixtures.ts + m1-smoke.spec.ts） |

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 领域模型 / migration（BrandKit） | [schema.prisma](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma) `model BrandKit` + [20260916000000_brandkit_context_extension](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260916000000_brandkit_context_extension/migration.sql) + [20260916100000_brandkit_id_default_cuid](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260916100000_brandkit_id_default_cuid/migration.sql) | **扩展而非新建**：新增 12 列 description / targetMarkets(Json) / toneOfVoice / primaryColor / secondaryColor / logoUrl / disallowedTerms(Json) / sensitiveClaims(Json) / complianceNotes / defaultLocale / version(默认 1) / archivedAt，存量行兼容；原 5 业务字段（subtitleStyle/watermark/intro/outro）原样保留；存量行 id 补 cuid 默认 |
| 领域模型 / migration（Product） | `model Product` + [20260916200000_product_card_model](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260916200000_product_card_model/migration.sql) | 17 列；**brandKitId 必填 + DB 层 FK RESTRICT**——「Product 不能脱离 BrandKit 存在」由数据库兜底（非仅应用层校验）；sellingPoints/targetUsers/useCases JSON 数组（默认 `[]`）为 P3/P4 内容生成的事实主张来源；与 ProductSnapshot 职责区分见 schema 注释 |
| 领域模型 / migration（Asset） | `model Asset` + [20260916210000_asset_model](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260916210000_asset_model/migration.sql) | 16 列；`licenseStatus`（declared / undecided / rejected，默认 undecided）+ `licenseNote` + `source`——「保留来源与授权字段」；brandKitId/productId 可选挂载；存储复用 media-storage（仅存元信息，未新建存储层） |
| 服务层 | [brand-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/brand-service.ts) / [product-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/product-service.ts) / [asset-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/asset-service.ts) / [brand-compliance.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/brand-compliance.ts) | 创建/更新/归档（软删除，DELETE=archive 非物理删除）+ **`assertAssetUsable()`**（undecided/rejected → 400 拒绝，P4/P5 校验链输入）+ **`checkBrandCompliance(text, brandKit)`**（命中 disallowedTerms/sensitiveClaims → blocked+matched，P3/P4 强制调用锚点） |
| 审计 | 沿用 M0 桥接 + [audit-action.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/event-contracts/audit-action.ts) 9 个 GROWTH_* 动作 | `growth.brandkit.{create,update,archive}` / `growth.product.{create,update,archive}` / `growth.asset.`**`upload`**`/update/archive`（Asset 创建动作为 UPLOAD 非 CREATE）；全部经 `recordContentFactoryAudit`（keyInput → inputHash、metadata → contextSnapshot），无并行审计写入 |
| API | [api/content-factory/](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/content-factory) 6 路由 **15 端点**，全部 `withRBAC` | GET/POST `/api/content-factory/brand-kits`；GET/PATCH/DELETE `/api/content-factory/brand-kits/[id]`；products、assets 同构（collection GET/POST + [id] GET/PATCH/DELETE）；zod schema 校验（如 createBrandKitSchema）；写操作角色门禁，MEMBER 只读 403 |
| 前端 | [growth/brand](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/brand/page.tsx) / [growth/products](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/products/page.tsx) / [growth/assets](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/(workspace)/growth/assets/page.tsx) 各 page.tsx + page-client.tsx | 3 页面 6 文件；服务端编排薄壳（client 仅调 `/api/content-factory/*`，无前端生成链编排）；brand/products/assets 为新增路径，与 legacy `/growth/*` 零冲突 |
| 种子 | [seed-content-factory.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/seed-content-factory.ts) | 1 BrandKit（`brandkit-cf-demo-1`「Acme Industrial 出海品牌」，disallowedTerms 中英混合：最便宜/国家级/NO.1/永久保用；sensitiveClaims：医用级/治疗）+ 2 Product（`product-cf-demo-1` IE200 工业内窥镜、`-2` DC150 数显卡尺，均必填挂载 brandKitId）+ 5 Asset（`asset-cf-demo-1~5`：declared×3 / undecided×1 / rejected×1——刻意演示 assertAssetUsable 门禁）；upsert 幂等 |
| E2E | [fixtures.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/fixtures.ts) + [m1-smoke.spec.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/m1-smoke.spec.ts) | 真实全链路（UI → 真实 API → PostgreSQL → 刷新后从 DB 重新加载验证持久化），**无 page.route mock**；独立 E2E 用户（bcrypt + NextAuth csrf/credentials 真实登录）；结束时按设计全量 cleanup（含 AuditLog，见 §5 风险 1） |
| 测试 | lib 5 测试 + API 路由测试 6 文件 | 正常/异常/权限三路径；MEMBER 写 403；双库 FK RESTRICT；软删除三验证；assertAssetUsable 拦截；checkBrandCompliance 中英文三路径（9 用例） |

## 2. 验证记录（命令与结果）

> 全部为 2026-09-15 实际执行记录，禁止「已通过」无证据。

| # | 命令 | 结果 | 备注 |
|---|---|---|---|
| 1 | `pnpm lint` | ✅ exit 0 | 存量 `no-explicit-any` 警告为平台债（M0 §5 风险 6），非本阶段引入 |
| 2 | `pnpm typecheck`（`NODE_OPTIONS=--max-old-space-size=8192`） | ✅ exit 0 | turbo **5/5 successful**；CF-M0-1 未偿还前继续依赖内存参数 |
| 3 | `pnpm test` | ⚠️ **5119 passed / 1 failed** | 433 文件 / 5120 用例；唯一失败 `conversation-area-routing-v2.test.tsx`（CHUNK_LOAD_TIMEOUT）——legacy 聊天区组件，与 content-factory 零依赖，与 M1 中期（m1-5 时点）表现一致，非本阶段引入 |
| 4 | `pnpm build --concurrency=1`（`NODE_OPTIONS=--max-old-space-size=8192`） | ✅ exit 0 | turbo **3/3 successful**；R5 串行纪律 |
| 5 | `prisma migrate deploy`（dev `hermesclaw` / test `hermesclaw_test` 分别执行） | ✅ 两库成功 | M1 共 4 条迁移两库分别部署（brandkit_context_extension / brandkit_id_default_cuid / product_card_model / asset_model）；`prisma generate` 完成（prisma-v3 客户端含 Product/Asset）；FK RESTRICT 行为在测试库实测：删除被挂载 BrandKit 被数据库拒绝 |
| 6 | `pnpm exec playwright test --project=chromium-content-factory` | ✅ **2 passed（27.6s）** | 创建品牌 → 品牌详情内创建商品（BrandKit 输入框 disabled 锁定归属）→ 登记素材（未声明授权徽标可见）→ `page.reload()` 后从 DB 重新加载验证持久化；截图 `apps/web/test-results/content-factory/m1-persisted.png` |
| 7 | seed 脚本（`prisma/seed-content-factory.ts`） | ✅ 成功且重复执行幂等 | 1 BrandKit + 2 Product + 5 Asset；未声明授权素材允许入库但被 assertAssetUsable 拦截于生产引用 |
| 8 | 防线 grep（§4.2） | ✅ 两条均 0 命中 | content-factory/ 未引用万能枚举、未新起并行审计写入 |
| 9 | 软删除三验证（验收增补） | ✅ 测试覆盖 | 归档后列表不可见 / DB 行仍在 / 审计含 GROWTH_*_ARCHIVE——brand/product/asset 三组 service + API 测试各自断言 |
| 10 | 审计样例重放（真实链路补样） | ✅ 真实行落测试库 | 见下方补记与样例 JSON |

### 诊断补记：审计样例三段排查（真实落地证据）

重放前疑点：M1 交付后，dev 库与 test 库的 AuditLog 均查无 9 个 GROWTH_* 动作记录。

1. **dev 库 0 条** → 属预期：E2E spec 与 vitest 均路由 `DATABASE_URL_TEST`（`hermesclaw_test`），本就不写 dev 库（探针实测 dev 库 2026-09-14 之后仅 2 条 auth.signIn）。
2. **test 库也 0 条** → 但 `m1-persisted.png` 证明 E2E 真实走通 → 读 fixtures.ts cleanup：**按设计全量删除**该 workspace 的 AuditLog（注释明示：AuditLog.workspaceId 有 FK，且 app 登录/页面加载也会写审计，必须全量删）。即「审计写了，但被 cleanup 清掉」——**不是 fail-open 吞错**。
3. **真实重放补样**：probe 专属 workspace/user 双库 seed → NextAuth csrf/credentials 真实登录 → 真实 `POST /api/content-factory/brand-kits` → 双库捞取（命中 test 库）→ finally 双库全清理（probe 数据零残留）。

### 审计样例（重放真实行，非构造数据）

```json
{
  "sourceDb": "test",
  "action": "growth.brandkit.create",
  "actor": "probe-audit-replay-user",
  "targetType": "brandKit",
  "targetId": "cmu2r0bsh000da8v0ix6z9fpd",
  "targetIdMatchesBrandKit": true,
  "riskLevel": "low",
  "triggeredBy": "user",
  "status": "success",
  "inputHash": "bd7f0af37087c2aebc585c05d3e1408bd9f0878a9ff89a516f2c969e286a5484",
  "contextSnapshot": { "source": "api", "version": 1 },
  "createdAt": "2026-09-15T06:09:37.476Z"
}
```

字段验证全绿：targetId 与 brand_kits 实际行一致（`targetIdMatchesBrandKit=true`，审计 ↔ 业务实体强关联）；inputHash 64 位 hex 非空（M0 加列生效）；contextSnapshot `{source:"api", version:1}`；riskLevel low / triggeredBy user / status success。

## 3. DoD 8 项自检

| # | DoD 项 | 结果 | 证据位置 |
|---|---|---|---|
| 1 | 领域对象/状态流转/权限规则明确 | ✅ | BrandKit（扩展）/Product/Asset 状态流转：active ↔ archived（archivedAt + version 自增）；权限：写操作 withRBAC 角色门禁、MEMBER 只读 403（API 测试覆盖） |
| 2 | migration+类型+接口契约+错误处理 | ✅ | §1 三模型 + 4 migration + prisma-v3 generate；API 层 zod schema + AppException 错误体系 |
| 3 | 真实页面或 API 入口 | ✅ | `/growth/brand`、`/growth/products`、`/growth/assets` 3 真实页面 + 15 API 端点（E2E 实测走通） |
| 4 | 正常/异常/权限三路径自动化测试 | ✅ | lib 5 测试 + API 路由 6 测试：正常创建/更新、异常（schema 违例 / FK RESTRICT / assertAssetUsable 400）、权限（MEMBER 403） |
| 5 | 可演示种子数据 | ✅ | §1 种子行：1 BrandKit + 2 Product + 5 Asset（幂等） |
| 6 | 审计事件落库可查（含 inputHash） | ✅ | 9 个 GROWTH_* 动作 + §2 审计样例重放真实行（inputHash 非空、targetIdMatches=true） |
| 7 | 验收脚本全部通过 | ✅ | §2 #1/#2/#4/#5/#6/#7/#8/#9/#10 全绿；#3 唯一失败为 legacy 无关项（已诊断） |
| 8 | 复盘写入本报告 | ✅ | 本文档 §7 |

## 4. 红线自检（R1-R5）

### 4.1 逐条确认

| 红线 | 本阶段是否触碰 | 说明/规避方式 |
|---|---|---|
| R1 禁止前端生产编排 | 否 | 3 页面均为服务端编排薄壳（page-client 仅调 `/api/content-factory/*`），无前端生成链编排；M0 projection 负向断言防线保持生效 |
| R2 禁止假实现冒充真实 | 否 | E2E 真实全链路无 page.route mock；`assertAssetUsable` 无授权硬门禁（400）即真实语义约束；本阶段未新增任何 SIMULATED/Mock 实现 |
| R3 禁止万能审计枚举 | 否 | 审计全走唯一真相源 26 枚举中的 9 个 GROWTH_* 动作；grep 防线证明未引用 legacy 万能枚举（§4.2） |
| R4 禁止绕过审批 | 否 | 本阶段无审批路径改动；GROWTH_APPROVAL_REQUEST/DECIDE 未触碰（P6+ 启用） |
| R5 蓝绿纪律 | 本阶段未部署 | 纯代码与文档变更，无生产部署；`pnpm build --concurrency=1` 已按纪律串行执行 |

### 4.2 防线 grep（必做）

```
# 新模块不得引用万能枚举（期望：无输出）
grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/

# 新模块不得新起并行审计写入（期望：仅 audit.ts 桥接调用 writeAuditLog）
grep -rn "prisma.auditLog.create" apps/web/src/lib/server/content-factory/
```

结果：**两条均 0 命中**（ripgrep「No matches found」，exit 1）。

### 4.3 Mock 显式化清单

| Provider / 能力 | 实现名 | Receipt provider 字段 | UI「模拟」标注位置 |
|---|---|---|---|
| （无） | 本阶段未新增任何 Mock/SIMULATED 实现 | — | E2E fixtures 的 pg seed 属测试基座（seed/cleanup），不属 Mock；spec 全程真实 API + 真实 DB |

## 5. 遗留风险与技术债

| # | 风险/债 | 影响 | 缓解/承担人 | 计划消除阶段 |
|---|---|---|---|---|
| 1 | **E2E cleanup 按设计清空 AuditLog**（含 GROWTH_* 审计行） | E2E 结束后测试库无审计痕迹，「审计可查」类验收样例不能取自 E2E 残留 | 审计样例以重放获取（本报告 §2 样例即重放真实行）；方法论：probe 专属 ID + 真实登录 + 真实 API + 双库捞取 + finally 清理；@fenychin | M2 开工前决策：cleanup 保留审计行，或将重放固化为脚本 |
| 2 | **fixtures 连接串 fallback 语义**（fixtures.ts L21-23 fallback 到 dev 库 `hermesclaw`，实际依赖 playwright.config.ts L32 `DATABASE_URL = DATABASE_URL_TEST ?? DATABASE_URL` 重赋值才命中测试库） | 配置链断裂（直接运行 fixtures / config 重构丢失重赋值）时 E2E 静默写 dev 库 | 已登记 [TECH_DEBT.md](TECH_DEBT.md) **CF-M1-1**；@fenychin | M2 开工前 fixtures 直读 DATABASE_URL_TEST 并统一常量 |
| 3 | **3000 端口长跑 dev server 实测连测试库**（重放审计行 sourceDb=test 证实；成因未定位，疑为启动时环境注入） | 「dev server ↔ dev 库」直觉不成立，本地联调易误判数据去向 | 本报告已显式记录；@fenychin | M2 开工前查明成因并固化启动 SOP（连同 CF-M1-1） |
| 4 | typecheck V8 OOM 依赖 `NODE_OPTIONS=8192`（CF-M0-1，M1 复审：全程以该参数跑通 typecheck 5/5 与 build 3/3，脚本固化仍未完成） | 门禁可重复性 | 已登记；复审期限顺延至 M2 开工前 | M2 开工前固化为脚本 |
| 5 | 双库迁移纪律人工执行（CF-M0-2，M1 复审：4 条迁移两库分别 deploy 成功、全程无缺列假失败，纪律遵守；统一脚本仍未落地） | 漏迁移一库 → 假失败 | 已登记；复审期限顺延至 M2 开工前 | M2 开工前落 `db:deploy-all` 检查脚本 |
| 6 | 全量测试 1 failed（legacy `conversation-area-routing-v2` CHUNK_LOAD_TIMEOUT） | 测试基线非 100% 绿 | 与 content-factory 零依赖（legacy 聊天区组件），M1 中期即复现；非本阶段引入 | 平台债，不在 CF 计划内 |
| 7 | lint 存量 `no-explicit-any` 警告 | 警告噪音 | 同 M0 §5 风险 6，新模块保持 0 warning | 不在 CF 计划内（平台级） |

## 6. 下一阶段输入（交接清单）

- **下一阶段**：Prompt 2 / M2 模板合同与行业工作流包（CreativeTemplate + IndustryPack）
- **必须可用的前序交付物**（M2 开工前先阅读 M0/M1 两份报告与 [README.md](../content-factory/README.md)）：
  - **挂载锚点**：BrandKit / Product / Asset 已就位——CreativeTemplate 的品牌上下文引用直接挂 `brandKitId`（必填）/`productId`（可选）；不得修改三模型已冻结语义，如需变化先写 ADR + 兼容迁移
  - **校验锚点**：`checkBrandCompliance(text, brandKit)`（M1 产出，9/9 绿）——P3/P4 内容生成强制调用；`assertAssetUsable(asset)`——P4/P5 素材引用校验链输入
  - **审计重放方法论**：M2 若验收「审计可查」，用 probe 专属 ID（workspace/user）双库 seed → NextAuth credentials 真实登录 → 真实 API → 双库捞取 → finally 清理（本报告 §2 补记）
  - 审计动作续用 `audit-action.ts` 唯一真相源，模板相关新动作须新增 GROWTH_* 枚举
- **注意事项 / 已知坑**：
  1. **双库纪律**：schema 变更后 dev（`hermesclaw`）与 test（`hermesclaw_test`）分别 `migrate deploy` + `prisma generate`（CF-M0-2）
  2. `typecheck` / `build` 需 `NODE_OPTIONS=--max-old-space-size=8192`（CF-M0-1）
  3. 迁移后本地 dev server 需**重启**加载新 Prisma client
  4. **当前 3000 端口长跑 dev server 实测连测试库**（§5 风险 3）——联调写库前先确认数据去向
  5. API 前缀 `/api/content-factory/*`（M1 已落 brand-kits/products/assets）；DELETE 语义 = 归档（软删除），无物理删除端点
  6. E2E（`chromium-content-factory` project）无自动 webServer——由调用方起 server 后跑 `pnpm exec playwright test --project=chromium-content-factory`；结束时 cleanup 清空该 workspace 全部数据（含审计）
  7. 新 ADR 续号从 **ADR-041** 起

## 7. 复盘三分离（强制结构）

### 7.1 可观测事实（有证据：命令输出/测试结果/审计记录）

- 四门禁：lint exit 0；typecheck turbo 5/5（NODE_OPTIONS=8192）；build turbo 3/3（--concurrency=1）；全量测试 433 文件 / 5120 用例 → **5119 passed / 1 failed**（唯一失败为 legacy `conversation-area-routing-v2` CHUNK_LOAD_TIMEOUT，与 CF 零依赖）
- E2E `chromium-content-factory` **2/2 passed（27.6s）**，持久化截图 `apps/web/test-results/content-factory/m1-persisted.png`
- 审计重放真实行落测试库：`growth.brandkit.create`、targetIdMatches=true、inputHash `bd7f0af3…a484`（64 hex）、contextSnapshot `{source:"api", version:1}`、riskLevel low、status success（§2 JSON）
- TDD 轮次记录：BrandKit 28/28 → Product 84/84（含双库 FK RESTRICT）→ Asset 45 新用例 + 相关累计 271/271 → checkBrandCompliance 9/9（中英文三路径）
- 软删除三验证测试覆盖：归档后列表不可见 / DB 行仍在 / 审计含 GROWTH_*_ARCHIVE（三实体各自断言）
- 防线 grep 两条 0 命中（`GROWTH_PROSPECT_SCORE` / `prisma.auditLog.create` 于 content-factory/）
- M1 4 条迁移在 dev/test 两库分别 deploy 成功；种子 1+2+5 幂等
- 审计疑点三段排查闭环：dev 库 0（E2E/单测不连 dev 库）→ test 库 0（cleanup 按设计清空）→ 真实重放补样（§2 补记）

### 7.2 系统推断（由事实推导，标注依据）

- **审计链路可信**：审计行与业务实体强关联（targetIdMatches=true）且内容指纹可追溯（inputHash 非空、同输入同 hash 机制由 M0 7/7 测试保障）（依据：§7.1 重放行 + M0 audit.test）
- **正常路径审计未被 fail-open 吞**（N1-F1 的反向验证）：真实 API 调用后审计行即时可查，说明 M1 全部写路径审计写入成功（依据：§7.1 重放即时捞取成功；N1-F1 本身仍 OPEN，见 [TECH_DEBT.md](TECH_DEBT.md)）
- **Product 不可脱离 BrandKit 为数据库级保证**：应用层校验之外，FK RESTRICT 使孤儿 Product 物理不可能（依据：§7.1 双库 RESTRICT 实测 + schema 定义）
- **E2E 全链路真实**：无 page.route mock + 真实登录 + 刷新后从 DB 重载断言（依据：fixtures.ts/spec 注释与实现 + m1-persisted.png）

### 7.3 待验证假设（未验证，需下一阶段或人工确认）

- **dev server 库指向成因**：3000 端口长跑 dev server 连接 `hermesclaw_test`（sourceDb=test 实测），但启动方式与成因未定位。验证方式：重启 dev server 复现并检查其启动环境；连同 CF-M1-1 在 M2 开工前固化 SOP。
- **E2E cleanup 策略假设**：「cleanup 保留 AuditLog」不影响后续 spec 隔离性（若保留，须按 workspace 精确过滤且不破坏 FK 清理顺序）。验证方式：M2 决策后改造并重跑全量 E2E。
- **审计写入性能假设**：inputHash 计算 + 审计行写入对高频路径延迟影响可忽略（延续 M0 待验证项）。验证方式：P3 首批真实内容生成写入后对比 P99。
- **checkBrandCompliance 边界假设**：disallowedTerms 大小写/全半角变体覆盖面待 P3 实战语料检验（当前中英文三路径 9/9 仅覆盖直接匹配）。
