# 模板合同说明（template-contract.md）

> Prompt 2 验收第 3 条交付物（[02-prompt-pack.md](02-prompt-pack.md) §5）。
> 事实源：[template-contract.ts](../../apps/web/src/lib/server/content-factory/template-contract.ts)、[template-pack-loader.ts](../../apps/web/src/lib/server/content-factory/template-pack-loader.ts)、[template-service.ts](../../apps/web/src/lib/server/content-factory/template-service.ts)、[schema.prisma](../../prisma/schema.prisma)。
> 阶段完成报告：[M2A-template-pack.md](../verification/M2A-template-pack.md)（2026-09-16）。

---

## 1. 定位：模板 = 可执行创意合同

模板从「视觉封面 + 自由文本 Prompt」升级为**结构化、可校验的创意合同**。三条硬边界（Prompt 2 限制条款）：

1. **不能只存自由文本 Prompt**——合同四列（requiredSlots / optionalSlots / outputContract / policy）全部为结构化 JSON（DB Json 列）或 YAML（作者侧磁盘事实源），槽位 / 类别 / 渠道均为 zod 冻结枚举，词表外值拒绝入库；
2. **不接真实模型**（P9 门控）；
3. **不做开放模板市场**——模板来源仅两处：内置行业包种子（isSystemTemplate=true）与工作区自建（走同套合同校验）。

### 双层事实源

```
industry-packs/<packId>/templates/*.yaml         ← 作者侧事实源（磁盘 YAML）
        │  loadTemplatePackFiles：zod safeParse，任一文件非法整体抛错（fail-fast）
        ▼  prisma/seed-content-factory-templates.ts：upsert（幂等）
IndustryPack / CreativeTemplate（DB 镜像，isSystemTemplate = true，status = published）
        │  工作区 CRUD（createTemplate / updateTemplate / publish / archive）
        ▼
工作区自建模板（isSystemTemplate = false，draft → published → archived）
```

---

## 2. 词表（冻结枚举，扩展走 schema 版本演进）

### 2.1 槽位九字段（TEMPLATE_SLOT_KEYS）

| key | 语义 | 绑定校验自动补全来源 |
|---|---|---|
| `product_asset` | 产品主视觉素材（图/视频） | Product 挂载的已授权 Asset（licenseStatus=declared、未归档） |
| `product_benefit` | 产品卖点主张 | `Product.sellingPoints` |
| `target_audience` | 目标受众 | `Product.targetUsers` |
| `hook` | 开头钩子（前 3 秒 / 首屏抓取） | 无 auto 源（manual 槽） |
| `cta` | 行动号召 | `Product.cta` |
| `brand_voice` | 品牌语气 | `BrandKit.toneOfVoice` |
| `locale` | 语言/地区 | `BrandKit.defaultLocale` |
| `persona` | 出镜人设 / IP 形象 | 无 auto 源（manual 槽） |
| `reference_style` | 参考风格（**只拆结构不复刻**，见 MVP 边界卡） | 无 auto 源（manual 槽） |

### 2.2 类别四值（TEMPLATE_CATEGORY_KEYS）

`ugc_video`（UGC 视频）/ `product_shot`（产品展示）/ `ad_image`（广告图）/ `founder_ip`（创始人 IP）

### 2.3 投放渠道十值（TEMPLATE_CHANNEL_KEYS，单模板 ≤10）

| 分组 | 值 |
|---|---|
| B2B 平台 | `alibaba` / `made-in-china` / `website` |
| 社交内容 | `linkedin` / `tiktok` / `instagram` / `youtube` |
| 效果广告 | `meta_ads` / `google_ads` |
| 独立站 | `shopify` |

渠道为 `z.enum` 数组校验（`templateChannelsSchema`，`.max(10)`）；「非法渠道」为 Prompt 2 必测项（`TEMPLATE_CHANNELS_INVALID` 400）。

---

## 3. 合同四列 schema

| 列 | 约束 |
|---|---|
| `requiredSlots` | 1–12 条槽位定义；每条 `{ key ∈ 九槽, label 1–120 非空, description ≤500 可选 }`；**key 在数组内唯一** |
| `optionalSlots` | 0–12 条，默认 `[]`；**key 不得与 requiredSlots 重叠** |
| `outputContract` | `deliverables` 1–10 项（每项 1–64 字符，如 `video_mp4` / `image_jpg`，至少声明一种）；`resolution` ≤32 可选（如 `1080x1080`）；`subtitle` `none \| optional \| required` 可选 |
| `policy` | 三基线，见 §4 |

交叉校验由 `refineSlotCrossValidity`（superRefine）执行：required 内 key 重复、required/optional 重叠均拒绝。Json 列透传前的统一解析入口为 `parseTemplateContract`（非法模板拒绝入库）；发布前还有一次**库内 JSON 终校验**（`publishTemplate`，缺槽位 400 拒绝发布）。

---

## 4. policy 三基线（不可关闭，与红线 R4 对齐）

| 基线 | 字段 | 强制语义 |
|---|---|---|
| 版权 | `copyright.noReferenceReplication` | `z.literal(true)`——**必须为 true，合同层面无 opt-out**：不复刻参考内容画面/人物/品牌/音乐；补充说明写 `notes`（≤2000） |
| 品牌露出 | `brandPresence` | `Record<key 1–64, boolean>`，**至少声明一条规则**（如 `product_logo_visible: true`） |
| 人工审批 | `humanReviewRequired` | `z.literal(true)`——生成结果必须经人工审批（对齐 R4「禁止绕过审批」） |

「`literal(true)` 而非 `boolean`」是刻意设计：基线在类型层面不可关闭；个别模板只能**加严**（notes / 更多 brandPresence 规则），不能放松。12 个种子模板由 [template-pack-seeds.test.ts](../../apps/web/src/lib/server/content-factory/__tests__/template-pack-seeds.test.ts) 直读真实磁盘 YAML 全量断言三条基线存在。

---

## 5. 模板 YAML 文件结构

单文件 = **meta 列 + 合同四列** 平铺，经 `templatePackFileSchema`（meta shape + contract shape + superRefine）校验：

| meta 字段 | 约束 |
|---|---|
| `code` | `^[a-z0-9][a-z0-9-]*$`（小写字母/数字/连字符） |
| `name` | 1–120 |
| `category` | 四类别之一 |
| `objective` | ≤500 可选（使用目标） |
| `channels` | 渠道数组，默认 `[]` |
| `aspectRatio` | ≤16 可选 |
| `durationSec` | 正整数 ≤600 可选 |
| `cover` | 可选；`{ source: "placeholder"（literal）, note: 1–500 必填 }` |

`cover.source` 冻结为 `placeholder`：**MVP 只允许占位封面，且必须用 note 标注来源**（真实 AI 封面生成属 P9-2）——不存在「假装已生成」的封面。

示例（[ft-product-hero-01.yaml](../../industry-packs/foreign-trade/templates/ft-product-hero-01.yaml) 结构节选，label 文案以源文件为准）：

```yaml
code: ft-product-hero-01
name: 外贸产品主图 Hero
category: product_shot
channels: [alibaba, made-in-china, website]
aspectRatio: "1:1"
cover:
  source: placeholder
  note: MVP 占位封面，真实 AI 生成属 P9-2
requiredSlots:
  - key: product_asset
    label: ……
  - key: product_benefit
    label: ……
optionalSlots:
  - key: target_audience
    ……
outputContract:
  deliverables: [image_jpg, image_png]
  resolution: 1080x1080
policy:
  copyright:
    noReferenceReplication: true
  brandPresence:
    product_logo_visible: true
  humanReviewRequired: true
```

---

## 6. 槽位绑定校验（validateTemplateBinding）

输入：`templateId` + `productId`（BrandKit 经 `Product.brandKitId` 解析，Product 不可脱离 BrandKit 存在）。无副作用、不落库、不审计，VIEWER 可调用；返回报告：

```ts
{ template, product, brandKit, slots[], missingRequired[], missingOptional[], ready }
```

逐槽判定规则（evaluateSlot）：

1. **manual 槽**（hook / persona / reference_style）：无 auto 源，记 `status: "manual"` 后直接通过——**永不进入 missing，永不阻塞**；
2. **auto 槽且源数据就绪**（reason = null）→ satisfied；
3. **auto 槽且源缺失** → missing；required 槽推入 `missingRequired`，optional 槽推入 `missingOptional`，并给出人话 reason。

**ready = missingRequired.length === 0**——optional 缺失只提示不阻塞。

六槽 auto 源与缺失提示（template-service.ts autoSources）：

| key | 源 | 缺失提示 |
|---|---|---|
| `product_asset` | Product 挂载 Asset | 未找到已授权素材（需挂在该 Product 下、未归档、licenseStatus=declared） |
| `product_benefit` | `Product.sellingPoints` | Product.sellingPoints 为空 |
| `target_audience` | `Product.targetUsers` | Product.targetUsers 为空 |
| `cta` | `Product.cta` | Product.cta 为空 |
| `brand_voice` | `BrandKit.toneOfVoice` | BrandKit.toneOfVoice 为空 |
| `locale` | `BrandKit.defaultLocale` | BrandKit.defaultLocale 为空 |

归档拦截：模板 / Product / BrandKit 任一已归档 → 409（`TEMPLATE_ARCHIVED` / `PRODUCT_ARCHIVED` / `BRANDKIT_ARCHIVED`）。

---

## 7. 加载器范式（template-pack-loader.ts）

对齐 [scenario-pack-loader](../../packages/agent-os/src/sdk/scenario-pack-loader.ts) 与 pack-module-loader 的既有范式：

1. **路径穿越防护**：`assertSafePackId`（`^[a-zA-Z0-9_-]+$`），packId 用于拼目录前必校验；
2. **根目录定位**：`resolvePacksDir` cwd 三候选（`./industry-packs` → `../industry-packs` → `../../industry-packs`），与 pack-module-loader 同源；
3. **fail-fast**：任一 YAML 解析或 zod 校验失败 → `TemplatePackError` 整体抛错，**禁止带病模板进入工作区**；
4. **manifest 校验**：`loadPackManifest`（packId / name / version / industry / description 五字段）保证 DB IndustryPack 行与 manifest 作者侧事实源一致；
5. **进程级缓存**：`packCache` + `manifestCache`（Map，按 `baseDir::packId` 键）——pack 不在运行时变更，首次加载后零 I/O 热路径；`clearTemplatePackCache(packId?)` 供测试与显式失效；
6. **探测不抛错**：`hasTemplatePack(packId)` 非法 packId 直接返回 false。

---

## 8. 错误码清单（12 枚 AppException，template-service.ts）

| 错误码 | HTTP | 触发场景 |
|---|---|---|
| `TEMPLATE_CONTRACT_INVALID` | 400 | 合同四列 schema 校验失败（创建/更新/校验） |
| `TEMPLATE_CHANNELS_INVALID` | 400 | channels 含词表外渠道 |
| `INDUSTRY_PACK_INVALID` | 400 | industryPackId 不存在或已归档 |
| `TEMPLATE_NOT_FOUND` | 404 | 模板不存在或无权访问（workspace 隔离） |
| `ASSET_NOT_FOUND` | 404 | 封面 coverAssetId 无效 |
| `BRANDKIT_NOT_FOUND` | 404 | 绑定校验时 BrandKit 缺失 |
| `TEMPLATE_CODE_CONFLICT` | 409 | 同 workspace 下 code 重复（`@@unique([workspaceId, code])`） |
| `TEMPLATE_ARCHIVED` | 409 | 归档模板禁止编辑/发布/校验 |
| `TEMPLATE_VERSION_CONFLICT` | 409 | `expectedVersion` 乐观锁失败 |
| `TEMPLATE_ALREADY_PUBLISHED` | 409 | 重复发布 |
| `PRODUCT_ARCHIVED` | 409 | 绑定校验时 Product 已归档 |
| `BRANDKIT_ARCHIVED` | 409 | 绑定校验时 BrandKit 已归档 |

---

## 9. 数据库镜像与种子同步

### 模型（迁移 `20260916220000_template_contract_models`）

- **IndustryPack**（`@@map("industry_packs")`）：`code @unique`、name、description?、targetIndustry、status（默认 active）、version（默认 1.0.0）。系统行，MVP 无创建/编辑入口（审计动作为 0——无 mutation 入口即无审计语义）。
- **CreativeTemplate**（18 列，`@@map("creative_templates")`）：workspaceId、industryPackId?（FK）、code、name、category、objective?、channels Json、aspectRatio?、durationSec?、coverAssetId?、**合同四列 Json**（requiredSlots / optionalSlots / outputContract / policy）、version（Int，默认 1，更新/发布递增）、status（默认 draft：draft/published/archived）、isSystemTemplate（默认 false）、archivedAt?、createdAt/updatedAt。`@@unique([workspaceId, code])` + 三索引（workspaceId / industryPackId / status）。

### 种子同步（prisma/seed-content-factory-templates.ts）

`SYSTEM_PACK_CODES` 循环 → `loadPackManifest` + `loadTemplatePackFiles`（fail-fast）→ industryPack upsert + creativeTemplate upsert（`isSystemTemplate: true`、`status: "published"`），**重复执行幂等**；挂载于 [seed.ts](../../prisma/seed.ts) 内容工厂段（日志：IndustryPack 2 / CreativeTemplate 12）。

内置 12 模板（对照 Prompt 2 注入 5 的分布要求 4+2+3+2+1）：

| Pack | 模板 code |
|---|---|
| `foreign-trade`（外贸产品展示 ×4） | ft-product-hero-01 / ft-product-scene-02 / ft-product-detail-03 / ft-product-video-04 |
| `foreign-trade`（外贸询盘获客 ×2） | ft-inquiry-hook-05 / ft-inquiry-cta-06 |
| `ecommerce-performance`（电商 UGC ×3） | ec-ugc-unbox-01 / ec-ugc-review-02 / ec-ugc-lifestyle-03 |
| `ecommerce-performance`（电商广告图 ×2） | ec-ad-promo-01 / ec-ad-feature-02 |
| `ecommerce-performance`（创始人 IP ×1） | ec-founder-ip-01 |

审计：模板 create/update/publish/archive 各 1 枚动作（`GROWTH_TEMPLATE_*`，[audit-action.ts](../../packages/agent-os/src/event-contracts/audit-action.ts) 唯一真相源），由 **API 路由层** `recordContentFactoryAudit` 接线（PUBLISH riskLevel=medium）。

---

## 10. API 面与前端入口

| 端点 | 方法 | 角色 | 说明 |
|---|---|---|---|
| `/api/content-factory/templates` | GET | VIEWER | 列表；筛选 `packId` / `category` / `channel`（Json array_contains）/ `status` / `includeArchived`（默认只返回未归档） |
| `/api/content-factory/templates` | POST | ADMIN | 创建；zod 合同校验（非法拒绝入库）；`GROWTH_TEMPLATE_CREATE` 审计 |
| `/api/content-factory/templates/[id]` | GET | VIEWER | 详情（id + workspaceId 双重隔离） |
| `/api/content-factory/templates/[id]` | PATCH | ADMIN | 更新；**仅 draft 可改**（published 后 409）；`expectedVersion` 乐观锁；`GROWTH_TEMPLATE_UPDATE` 审计 |
| `/api/content-factory/templates/[id]` | DELETE | ADMIN | 软删除 = 只写 archivedAt，幂等；`GROWTH_TEMPLATE_ARCHIVE` 审计 |
| `/api/content-factory/templates/[id]/publish` | POST | ADMIN | draft → published；发布前库内合同终校验（缺槽位 400）；版本随发布递增；`GROWTH_TEMPLATE_PUBLISH` 审计 |
| `/api/content-factory/templates/validate` | POST | VIEWER | 无副作用合同校验 `{ valid, issues[] }`（表单实时提示；不落库/不审计） |
| `/api/content-factory/templates/[id]/validate-binding` | POST | VIEWER | 槽位绑定校验报告（§6；body `{ productId }`） |
| `/api/content-factory/packs` | GET | VIEWER | 行业包列表（active 行） |

前端：`/growth/templates` 薄壳 + page-client（行业包/类别/渠道三筛选 + 模板卡片 + Dialog 详情：可替换槽位、输出规格、品牌/合规规则、绑定校验报告）+ growth 首页快捷入口；client 仅调 `/api/content-factory/*`，无前端编排（R1）。

---

## 11. 扩展纪律

1. **词表冻结**：新增槽位/类别/渠道必须改 [template-contract.ts](../../apps/web/src/lib/server/content-factory/template-contract.ts) 枚举 + schema 版本演进 + 回归 contract/seeds 测试；**禁止**在业务代码里绕过枚举塞自由文本。
2. **新增种子模板**：YAML 放 `<pack>/templates/`（meta + 合同四列 + 三基线 policy 缺一不可）→ 跑 seed 即幂等 upsert；合同不合法会被 loader fail-fast 拦在库外。
3. **30–50 扩充 backlog**（Prompt 2 注入 5 原文，P8 后执行）：外贸 10 / UGC 12 / 广告 10 / IP 8 / SaaS 5——12 个种子为下限，不是终态；原案见 [01-execution-plan.md](01-execution-plan.md)（「模板做 30-50 个高质量企业场景，不做海量泛模板」）。
4. **改动 BrandKit/Product/Asset 语义**：先写 ADR-041+ 并附兼容迁移（M2 未触发）。
