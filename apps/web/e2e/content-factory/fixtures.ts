/**
 * Content Factory E2E fixtures（M1 品牌上下文层）
 *
 * 与 e2e/fixtures/browser-e2e-fixtures.ts 同模式：
 * - pg 直连 PostgreSQL 做 seed + cleanup（绕过 Prisma TS 编译）
 * - 测试 DB 由 playwright.config.ts 加载 .env.test.local → DATABASE_URL_TEST
 *
 * 与 dynamic-browser fixtures 的关键差异：
 * - 不用 page.route mock——M1 spec 要求真实全链路（UI → API → DB → 刷新持久）
 * - 页面层 (workspace)/layout.tsx 需要 NextAuth session（无 dev bypass），
 *   因此 seed 一个带 bcrypt 密码的独立 E2E 用户，spec 内通过
 *   /api/auth/csrf + /api/auth/callback/credentials 真实登录拿 cookie
 * - User.role=admin 满足 growth/layout.tsx 全局管理员路由守卫
 *   （非 admin 访问会被"正在优化中"锁定屏拦截）
 * - WorkspaceMember.role=ADMIN 满足写操作 RBAC（VIEWER/MEMBER 只读）
 */

import { Pool } from "pg"
import bcrypt from "bcryptjs"

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw"

// Playwright 单 worker 串行运行 spec；lazy getter + ended 标记防止
// "Cannot use a pool after calling end on the pool"（与 projection-fixtures 同修复）
let pool: Pool = new Pool({ connectionString, max: 5 })
let poolEnded = false

function getPool(): Pool {
  if (poolEnded) {
    pool = new Pool({ connectionString, max: 5 })
    poolEnded = false
  }
  return pool
}

/** M6 spec 数据层自检用（pg 直查 E2E 库；连接池生命周期仍由本模块管理） */
export function getM6Pool(): Pool {
  return getPool()
}

// ============================================================
// 测试常量
// ============================================================

export const TEST_WORKSPACE_ID = "ws-playwright-content-factory"

/** 独立 E2E 用户（不复用 dev-bypass-user，避免与其他 spec 的 seed/cleanup 互踩） */
export const E2E_USER_ID = "ws-cf-e2e-user"
export const E2E_EMAIL = "e2e-content-factory@test.local"
export const E2E_PASSWORD = "cf-e2e-password-2026"

// ── M2-A 模板绑定校验 fixtures（固定 id：幂等 upsert 依赖；pack 为全局共享表）──
export const M2A_PACK_ID = "pack-e2e-m2a"
export const M2A_BRAND_KIT_ID = "bk-e2e-m2a"
export const M2A_PRODUCT_ID = "pd-e2e-m2a"
export const M2A_BRAND_NAME = "E2E品牌M2A"
export const M2A_PRODUCT_NAME = "E2E商品M2A"
export const M2A_PACK_NAME = "E2E 行业包 M2A"

// ── M4 发布审批链 fixtures ──
// 第二审批人（ADMIN）：PUBLISH_REVIEW 审批点发起人不得自审（decide 路由 403），
// 必须由异人决策 → E2E 需要 requester 之外的第二用户
export const E2E_APPROVER_USER_ID = "ws-cf-e2e-approver"
export const E2E_APPROVER_EMAIL = "e2e-cf-approver@test.local"
export const E2E_APPROVER_PASSWORD = "cf-e2e-approver-2026"

// 只读用户（WorkspaceMember=VIEWER）：RBAC 权限矩阵断言（GET 200 / 写 403）
export const E2E_VIEWER_USER_ID = "ws-cf-e2e-viewer"
export const E2E_VIEWER_EMAIL = "e2e-cf-viewer@test.local"
export const E2E_VIEWER_PASSWORD = "cf-e2e-viewer-2026"

// M4 BrandKit：logoUrl/toneOfVoice/targetMarkets 齐备（runPublishGate brand-info 门禁必填项）
export const M4_BRAND_KIT_ID = "bk-e2e-m4"
// M4 残缺 BrandKit：toneOfVoice 为 NULL → brand-info 门禁必拦（PUBLISH_GATE_BLOCKED 负测）
export const M4_BAD_BRAND_KIT_ID = "bk-e2e-m4-bad"
// M4 素材：licenseStatus='declared'（过 asset-license 门禁）+ 真实文件落盘（export 打包可读）
export const M4_ASSET_ID = "asset-e2e-m4"
export const M4_ASSET_FILE_URL = "/uploads/assets/e2e-m4-sample.png"

// M5 数据回流 fixtures：published CreativeTemplate——briefs/generate 传 templateId
// 后 brief.templateId/templateVersion 回填 → 归因链 brief→template 环补全
// → PerformanceMetric.attribution.chainComplete=true。
// strategy-service 仅校验「存在 + published」，合同 JSON 不做 Zod 复验（直接 pg seed 合法即可）。
export const M5_TEMPLATE_ID = "tpl-e2e-m5"
export const M5_TEMPLATE_CODE = "e2e-m5-template"
export const M5_TEMPLATE_NAME = "E2E M5 数据回流模板"

// ── M6 外贸终验 fixtures（Prompt 8 注入③：e2e 入 CI）──
// 外贸语义独立 id（与 M2A/M4/M5 互不干扰）；BrandKit 挂 M6 multiLanguageRules
// （en-US ×2 + zh-CN ×1）+ 发布门禁三必填齐备 + 五禁基线 complianceNotes；
// 模板 policy.compliance.prohibitedFabrications 五禁逐字对齐
// template-pack-seeds.test.ts 的统一文案（虚构红线）。
export const M6_PACK_ID = "pack-e2e-m6-ft"
export const M6_PACK_CODE = "e2e-m6-ft"
export const M6_PACK_NAME = "E2E 外贸行业包 M6"
export const M6_BRAND_KIT_ID = "bk-e2e-m6-ft"
export const M6_BRAND_NAME = "E2E 外贸品牌 M6"
export const M6_PRODUCT_ID = "pd-e2e-m6-ft"
export const M6_PRODUCT_NAME = "E2E 外贸产品 M6（气动蝶阀）"
export const M6_TEMPLATE_ID = "tpl-e2e-m6-ft"
export const M6_TEMPLATE_CODE = "e2e-m6-ft-hero"
export const M6_TEMPLATE_NAME = "E2E 外贸产品 Hero 模板 M6"

/** M6 多语言规则（spec 断言与种子共用同一份，避免漂移） */
export const M6_LANGUAGE_RULES = {
  "en-US": [
    "Always address buyers as 'you' and keep sentences short and direct.",
    "End every piece with an inquiry-focused CTA.",
  ],
  "zh-CN": ["面向海外买家的中文内部文案统一使用第二人称，语气克制不夸大。"],
} as const

/** M6 五禁清单（逐字对齐 template-pack-seeds.test.ts fiveProhibitions） */
export const M6_FIVE_PROHIBITIONS = [
  "认证资质（ISO/CE/FDA 等未持有的认证）",
  "客户案例与合作伙伴背书",
  "产能数据",
  "物流时效承诺",
  "产品功效与检测数据",
] as const

// ============================================================
// seed / cleanup
// ============================================================

/**
 * seed：User ×3（bcrypt 密码，可真实登录）+ Workspace + WorkspaceMember
 * （requester=ADMIN / approver=ADMIN / viewer=VIEWER）
 * 幂等：ON CONFLICT DO NOTHING / DO UPDATE
 */
export async function seedContentFactoryE2EFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    const passwordHash = await bcrypt.hash(E2E_PASSWORD, 10)

    // 1. User（role=admin：过 growth/layout.tsx 路由守卫；
    //    status=ACTIVE + mustChangePassword=false：登录闭环无阻断）
    await client.query(
      `INSERT INTO "User" (id, name, email, role, status, "mustChangePassword", password, "createdAt")
       VALUES ($1, $2, $3, 'admin', 'ACTIVE', false, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET role = 'admin', password = $4, status = 'ACTIVE', "mustChangePassword" = false`,
      [E2E_USER_ID, "Content Factory E2E", E2E_EMAIL, passwordHash],
    )
    // 2. Workspace
    await client.query(
      `INSERT INTO "Workspace" (id, name, plan, "createdAt", "automationLevel", status, kind, "memoryPolicy")
       VALUES ($1, $2, $3, NOW(), 'L2', 'active', 'STANDARD', NULL)
       ON CONFLICT (id) DO NOTHING`,
      [TEST_WORKSPACE_ID, "Content Factory E2E", "free"],
    )
    // 3. WorkspaceMember —— role=ADMIN：可写（spec 权限要求：仅编辑权限者可修改）
    await client.query(
      `INSERT INTO "WorkspaceMember" (id, "workspaceId", "userId", role, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'ADMIN', NOW())
       ON CONFLICT ("workspaceId", "userId") DO UPDATE SET role = 'ADMIN'`,
      [TEST_WORKSPACE_ID, E2E_USER_ID],
    )
    // 4. M4 第二审批人（ADMIN）：自审隔离强制异人决策（可访问页面便于排查）
    const approverHash = await bcrypt.hash(E2E_APPROVER_PASSWORD, 10)
    await client.query(
      `INSERT INTO "User" (id, name, email, role, status, "mustChangePassword", password, "createdAt")
       VALUES ($1, $2, $3, 'admin', 'ACTIVE', false, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET role = 'admin', password = $4, status = 'ACTIVE', "mustChangePassword" = false`,
      [E2E_APPROVER_USER_ID, "Content Factory E2E Approver", E2E_APPROVER_EMAIL, approverHash],
    )
    await client.query(
      `INSERT INTO "WorkspaceMember" (id, "workspaceId", "userId", role, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'ADMIN', NOW())
       ON CONFLICT ("workspaceId", "userId") DO UPDATE SET role = 'ADMIN'`,
      [TEST_WORKSPACE_ID, E2E_APPROVER_USER_ID],
    )
    // 5. M4 只读用户（VIEWER）：RBAC 矩阵断言（仅 API 登录，role=member 即可）
    const viewerHash = await bcrypt.hash(E2E_VIEWER_PASSWORD, 10)
    await client.query(
      `INSERT INTO "User" (id, name, email, role, status, "mustChangePassword", password, "createdAt")
       VALUES ($1, $2, $3, 'member', 'ACTIVE', false, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET role = 'member', password = $4, status = 'ACTIVE', "mustChangePassword" = false`,
      [E2E_VIEWER_USER_ID, "Content Factory E2E Viewer", E2E_VIEWER_EMAIL, viewerHash],
    )
    await client.query(
      `INSERT INTO "WorkspaceMember" (id, "workspaceId", "userId", role, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'VIEWER', NOW())
       ON CONFLICT ("workspaceId", "userId") DO UPDATE SET role = 'VIEWER'`,
      [TEST_WORKSPACE_ID, E2E_VIEWER_USER_ID],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * M2-A fixtures：IndustryPack（全局共享表，固定 id 供 createTemplate 引用）+
 * BrandKit/Product（槽位源字段全部留空：toneOfVoice/defaultLocale/cta 为 NULL、
 * sellingPoints/targetUsers/useCases 为 []、且无 declared Asset →
 * validateTemplateBinding 六个 auto 槽全部 missing，供 E2E 断言缺失提示）。
 * 幂等：ON CONFLICT DO UPDATE，重跑会重置槽位源为空（保证断言可重复）。
 * 注意：updatedAt 无 DB 默认值（@updatedAt 是 Prisma 客户端行为），SQL 必须显式给。
 */
export async function seedM2ATemplateFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    await client.query(
      `INSERT INTO "industry_packs" (id, code, name, description, "targetIndustry", status, version, "createdAt", "updatedAt")
       VALUES ($1, 'e2e-m2a', $2, 'Playwright E2E 专用行业包', 'cross-border', 'active', '1.0.0', NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET status = 'active', "updatedAt" = NOW()`,
      [M2A_PACK_ID, M2A_PACK_NAME],
    )
    // disallowedTerms：M3-A 合规链（checkBrandCompliance）注入禁用词样例；
    // 仅命中 E2E 显式构造的违规文本（mock Provider 输出会被 avoidTerms 规避，不误杀正路径）
    await client.query(
      `INSERT INTO "brand_kits" (id, "workspaceId", name, "subtitleStyle", "disallowedTerms", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, '{}'::json, $4::json, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET name = $3, "toneOfVoice" = NULL, "defaultLocale" = NULL, "archivedAt" = NULL, "disallowedTerms" = $4::json, "updatedAt" = NOW()`,
      [M2A_BRAND_KIT_ID, TEST_WORKSPACE_ID, M2A_BRAND_NAME, JSON.stringify(["E2E禁用词"])],
    )
    await client.query(
      `INSERT INTO "products" (id, "workspaceId", "brandKitId", name, "sellingPoints", "targetUsers", "useCases", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, '[]'::json, '[]'::json, '[]'::json, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET name = $4, "brandKitId" = $3, "sellingPoints" = '[]'::json, "targetUsers" = '[]'::json, "useCases" = '[]'::json, cta = NULL, "archivedAt" = NULL, "updatedAt" = NOW()`,
      [M2A_PRODUCT_ID, TEST_WORKSPACE_ID, M2A_BRAND_KIT_ID, M2A_PRODUCT_NAME],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * M2-B fixtures：IndustryPackInstallation（status='installed'）——
 * /api/industry-packs?status=installed（listInstalledPacks 查安装表而非主表）
 * 是战役创建表单「行业包」下拉的唯一数据源；IndustryPack 主表 / BrandKit /
 * Product 复用 seedM2ATemplateFixtures。幂等：ON CONFLICT (workspaceId, packId, packVersion)。
 * 注意 manifest 为 Json 必填无 DB 默认值，SQL 必须显式给。
 */
export async function seedM2BCampaignFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    await client.query(
      `INSERT INTO "IndustryPackInstallation"
         (id, "installationId", "workspaceId", "packId", "packName", "packVersion",
          status, "installedCapabilities", "resolvedDependencies", manifest,
          "installedAt", "installedBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, '1.0.0', 'installed', '[]', '[]', $6::json, NOW(), 'e2e', NOW(), NOW())
       ON CONFLICT ("workspaceId", "packId", "packVersion")
       DO UPDATE SET status = 'installed', "packName" = $5, "updatedAt" = NOW()`,
      [
        "inst-e2e-m2a",
        "install-e2e-m2a",
        TEST_WORKSPACE_ID,
        M2A_PACK_ID,
        M2A_PACK_NAME,
        JSON.stringify({ code: "e2e-m2a", name: M2A_PACK_NAME, version: "1.0.0" }),
      ],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * cleanup：按 FK 反向删除（video_scripts → ApprovalCheckpoint →
 * creative_briefs → campaigns → IndustryPackInstallation → creative_templates →
 * assets → products → brand_kits → AuditLog → Session → WorkspaceMember →
 * Workspace → User）。
 * 注意：BrandKit/Product/Asset 经 @@map 实际表名为 brand_kits/products/assets，
 * VideoScript 经 @@map 实际表名为 video_scripts，而 AuditLog/Session/Workspace/
 * WorkspaceMember/User/ApprovalCheckpoint 无 @@map（保持 PascalCase）。
 * video_scripts（M3-A 起）有 FK 指向 campaigns/creative_briefs/brand_kits/
 * products/creative_templates，必须最先删除；ApprovalCheckpoint 仅 workspaceId
 * FK，置于 Workspace 之前任意位置。AuditLog.workspaceId 有 FK，必须先于
 * Workspace 删除——app 登录/页面加载时也会写审计（targetType 不止
 * brandkit/product/asset），必须全量删。
 * creative_templates（M2-A 起）虽当前无 DB 级 FK，仍按依赖序最先删除（防将来加外键）。
 * M5 起：performance_metrics / experiments（均无 DB FK，variants 内嵌 JSON 无独立
 * 变体表）逻辑依赖 publish_tasks，先于其删除，保证 M4/M5 spec 可重复执行。
 */
export async function cleanupContentFactoryE2EFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    // M5 起：performance_metrics / experiments 同属本 fixture 工作区（均无 DB FK，
    // 按 workspaceId 直接清；逻辑依赖发布任务与归因快照，先于 publish_tasks 删）
    await client.query(
      `DELETE FROM "performance_metrics" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "experiments" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    // M4 起：export_packages / publish_tasks 同属本 fixture 工作区（均无 DB FK，
    // 按 workspaceId 直接清；export_packages 逻辑依赖 publish_tasks，先删）
    await client.query(
      `DELETE FROM "export_packages" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "publish_tasks" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    // M3-B 起：generation_jobs / ActionReceipt（taskId=GenerationJob.id）同属本
    // fixture 工作区；两表均为无 FK 独立表，按 workspaceId 直接清（video_scripts 之前）
    await client.query(
      `DELETE FROM "generation_jobs" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "ActionReceipt" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    // M3-A 起：video_scripts 有 FK 指向 campaigns/creative_briefs/brand_kits/
    // products/creative_templates，必须最先删；ApprovalCheckpoint（脚本裁决审批点）
    // 仅 workspaceId FK，一并清理
    await client.query(
      `DELETE FROM "video_scripts" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "ApprovalCheckpoint" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    // M2-B 起：creative_briefs / campaigns / IndustryPackInstallation 同属本 fixture 工作区
    //（creative_briefs 有 campaignId FK，必须先于 campaigns 删）
    await client.query(
      `DELETE FROM "creative_briefs" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "campaigns" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "IndustryPackInstallation" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "creative_templates" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "assets" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "products" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "brand_kits" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "AuditLog" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "WorkspaceMember" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(`DELETE FROM "Workspace" WHERE id = $1`, [
      TEST_WORKSPACE_ID,
    ])
    // Session 显式清理（schema 有 onDelete: Cascade 兜底，显式删更稳；M4 起共 3 个 E2E 用户）
    for (const userId of [E2E_USER_ID, E2E_APPROVER_USER_ID, E2E_VIEWER_USER_ID]) {
      await client.query(`DELETE FROM "Session" WHERE "userId" = $1`, [userId])
      await client.query(`DELETE FROM "User" WHERE id = $1`, [userId])
    }
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * M4 fixtures：发布审批链被测对象。
 * - 齐备 BrandKit（logoUrl/toneOfVoice/targetMarkets 非空）→ 过 runPublishGate
 *   brand-info 门禁（PUBLISH_BRAND_REQUIRED_FIELDS 三字段全非 NULL）
 * - 残缺 BrandKit（toneOfVoice NULL）→ brand-info 门禁必拦（PUBLISH_GATE_BLOCKED 负测）
 * - 素材 Asset：licenseStatus='declared'（assertAssetUsable 只拦 undecided/rejected/
 *   archivedAt）+ 真实 1x1 PNG 落盘 public/uploads/assets/——export 打包
 *   readAssetBuffer 经 resolveStorageKey 把 /uploads/ 前缀映射回 storage key 读
 *   process.cwd()/public/uploads/<key>（Playwright worker 与 next start 的 cwd 均为 apps/web）
 * 幂等：ON CONFLICT DO UPDATE（残缺 Kit 重跑显式重置 toneOfVoice=NULL，保证负测可重复）。
 * 注意：updatedAt 无 DB 默认值（@updatedAt 是 Prisma 客户端行为），SQL 必须显式给。
 */
export async function seedM4PublishFixtures(): Promise<void> {
  // 预置真实 PNG 文件（Next.js prod 静态服务 + export 打包双消费）
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  )
  const { mkdir, writeFile } = await import("fs/promises")
  const { dirname, join } = await import("path")
  const absPath = join(process.cwd(), "public", M4_ASSET_FILE_URL)
  await mkdir(dirname(absPath), { recursive: true })
  await writeFile(absPath, png)

  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    // 齐备 BrandKit（三字段非空 → 过 brand-info 门禁；disallowedTerms 与 M2A 同款，caption 避开即可）
    await client.query(
      `INSERT INTO "brand_kits" (id, "workspaceId", name, "subtitleStyle", "disallowedTerms", "logoUrl", "toneOfVoice", "targetMarkets", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, '{}'::json, $4::json, $5, $6, $7::json, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET name = $3, "logoUrl" = $5, "toneOfVoice" = $6, "targetMarkets" = $7::json, "disallowedTerms" = $4::json, "archivedAt" = NULL, "updatedAt" = NOW()`,
      [
        M4_BRAND_KIT_ID,
        TEST_WORKSPACE_ID,
        "E2E品牌M4",
        JSON.stringify(["E2E禁用词"]),
        "https://example.com/e2e-m4-logo.png",
        "E2E 专业友好口吻",
        JSON.stringify(["US", "DE"]),
      ],
    )
    // 残缺 BrandKit（toneOfVoice NULL → brand-info 门禁必拦）
    await client.query(
      `INSERT INTO "brand_kits" (id, "workspaceId", name, "subtitleStyle", "logoUrl", "targetMarkets", "toneOfVoice", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, '{}'::json, $4, $5::json, NULL, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET name = $3, "logoUrl" = $4, "targetMarkets" = $5::json, "toneOfVoice" = NULL, "archivedAt" = NULL, "updatedAt" = NOW()`,
      [
        M4_BAD_BRAND_KIT_ID,
        TEST_WORKSPACE_ID,
        "E2E品牌M4残缺",
        "https://example.com/e2e-m4-logo.png",
        JSON.stringify(["US"]),
      ],
    )
    // 素材（licenseStatus='declared' → 过 asset-license 门禁）
    await client.query(
      `INSERT INTO "assets" (id, "workspaceId", "fileName", "fileType", "fileSize", "fileUrl", purpose, source, "licenseStatus", "createdAt", "updatedAt")
       VALUES ($1, $2, 'e2e-m4-sample.png', 'image/png', $3, $4, 'content', 'e2e', 'declared', NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET "fileSize" = $3, "fileUrl" = $4, "licenseStatus" = 'declared', "archivedAt" = NULL, "updatedAt" = NOW()`,
      [M4_ASSET_ID, TEST_WORKSPACE_ID, png.byteLength, M4_ASSET_FILE_URL],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * M5 fixtures：published CreativeTemplate（数据回流归因链补全被测对象）。
 * briefs/generate 传 templateId 挂载本模板 → brief.templateId/templateVersion 回填
 * → 指标导入时 resolveAttributionForPublishTask 沿 script→brief→template 链解析
 * → chainComplete=true（否则 template 环 missing，六维对比缺 template 维度取值）。
 * industryPackId 复用 M2A_PACK_ID（industry_packs 全局表无 workspace FK，由
 * seedM2ATemplateFixtures 负责）。四列合同（requiredSlots/optionalSlots/
 * outputContract/policy）必须满足 templateContractSchema：script 显式
 * templateId 生成路径会做聚合 Zod 复验（不合法 → TEMPLATE_CONTRACT_INVALID 400）。
 * 幂等：ON CONFLICT (id) DO UPDATE（重跑重置回 published，防止上次 spec 归档干扰）。
 * 注意：updatedAt 无 DB 默认值（@updatedAt 是 Prisma 客户端行为），SQL 必须显式给。
 */
export async function seedM5AnalyticsFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    await client.query(
      `INSERT INTO "creative_templates"
         (id, "workspaceId", "industryPackId", code, name, category, objective,
          channels, "aspectRatio", "durationSec", "requiredSlots", "optionalSlots",
          "outputContract", policy, version, status, "isSystemTemplate",
          "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'ugc_video', 'awareness', '[]'::json, '9:16', 30,
          '[{"key":"hook","label":"开场钩子","description":"3 秒抓住目标受众注意力"}]'::json, '[]'::json, $6::json, $7::json, 1, 'published', false, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = $5, status = 'published', version = 1, "archivedAt" = NULL,
         "updatedAt" = NOW()`,
      [
        M5_TEMPLATE_ID,
        TEST_WORKSPACE_ID,
        M2A_PACK_ID,
        M5_TEMPLATE_CODE,
        M5_TEMPLATE_NAME,
        JSON.stringify({
          deliverables: ["video_mp4"],
          resolution: "1080x1920",
          subtitle: "required",
        }),
        JSON.stringify({
          copyright: {
            noReferenceReplication: true,
            notes: "E2E 测试模板：素材需可商用，不复刻参考画面/人物/品牌/音乐",
          },
          brandPresence: { brand_logo_visible: true },
          humanReviewRequired: true,
        }),
      ],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * M6 外贸终验 fixtures（Prompt 8 注入②③被测数据）。
 * - IndustryPack（全局表）+ IndustryPackInstallation（campaign 创建校验安装态）
 * - BrandKit：multiLanguageRules（locale 键控规则，script-factory pickBrandKitLanguageRules
 *   按 campaign.locale 选取）+ logoUrl/toneOfVoice/targetMarkets 三门禁齐备 + 五禁基线
 * - Product：实测口径卖点（五禁红线外的合规表述）
 * - CreativeTemplate：published + policy.compliance.prohibitedFabrications 五禁逐字声明
 *   （generateScript 传 templateId 后 mockPromptCompiler 编译 generationPrompt 的前提）
 * 幂等：ON CONFLICT DO UPDATE 全量重置（重复跑断言可重复）。
 * 注意：updatedAt 无 DB 默认值（@updatedAt 是 Prisma 客户端行为），SQL 必须显式给。
 */
export async function seedM6ForeignTradeFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    // 1. IndustryPack（全局共享表，无 workspace FK）
    await client.query(
      `INSERT INTO "industry_packs" (id, code, name, description, "targetIndustry", status, version, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, 'M6 外贸终验 E2E 专用行业包', 'foreign-trade', 'active', '1.0.0', NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET status = 'active', name = $3, "updatedAt" = NOW()`,
      [M6_PACK_ID, M6_PACK_CODE, M6_PACK_NAME],
    )
    // 2. IndustryPackInstallation（installed：campaign 创建/下拉数据源）
    await client.query(
      `INSERT INTO "IndustryPackInstallation"
         (id, "installationId", "workspaceId", "packId", "packName", "packVersion",
          status, "installedCapabilities", "resolvedDependencies", manifest,
          "installedAt", "installedBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, '1.0.0', 'installed', '[]', '[]', $6::json, NOW(), 'e2e', NOW(), NOW())
       ON CONFLICT ("workspaceId", "packId", "packVersion")
       DO UPDATE SET status = 'installed', "packName" = $5, "updatedAt" = NOW()`,
      [
        "inst-e2e-m6-ft",
        "install-e2e-m6-ft",
        TEST_WORKSPACE_ID,
        M6_PACK_ID,
        M6_PACK_NAME,
        JSON.stringify({ code: M6_PACK_CODE, name: M6_PACK_NAME, version: "1.0.0" }),
      ],
    )
    // 3. BrandKit（multiLanguageRules + 发布门禁三必填 + 五禁基线）
    await client.query(
      `INSERT INTO "brand_kits"
         (id, "workspaceId", name, "subtitleStyle",
          "multiLanguageRules", "disallowedTerms", "sensitiveClaims", "complianceNotes", "defaultLocale",
          "logoUrl", "toneOfVoice", "targetMarkets", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, '{}'::json, $4::json, $5::json, $6::json, $7, $8, $9, $10, $11::json, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = $3, "multiLanguageRules" = $4::json, "disallowedTerms" = $5::json,
         "sensitiveClaims" = $6::json, "complianceNotes" = $7, "defaultLocale" = $8,
         "logoUrl" = $9, "toneOfVoice" = $10, "targetMarkets" = $11::json,
         "archivedAt" = NULL, "updatedAt" = NOW()`,
      [
        M6_BRAND_KIT_ID,
        TEST_WORKSPACE_ID,
        M6_BRAND_NAME,
        JSON.stringify(M6_LANGUAGE_RULES),
        JSON.stringify(["E2E最便宜", "E2E世界第一"]),
        JSON.stringify(["E2E医用级"]),
        "M6 E2E 五禁基线：不虚构认证资质/客户案例/产能数据/物流时效承诺/产品功效检测数据；能力表述以自有实测口径为准。",
        "en-US",
        "https://example.com/e2e-m6-logo.png",
        "professional",
        JSON.stringify(["US", "DE"]),
      ],
    )
    // 4. Product（实测口径卖点）
    await client.query(
      `INSERT INTO "products" (id, "workspaceId", "brandKitId", name, "sellingPoints", "targetUsers", "useCases", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::json, $6::json, $7::json, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET name = $4, "brandKitId" = $3, "sellingPoints" = $5::json, "targetUsers" = $6::json, "useCases" = $7::json, "archivedAt" = NULL, "updatedAt" = NOW()`,
      [
        M6_PRODUCT_ID,
        TEST_WORKSPACE_ID,
        M6_BRAND_KIT_ID,
        M6_PRODUCT_NAME,
        JSON.stringify(["0.2 秒快速切断，自有台架 50 万次循环实测", "PN16 压力等级，DN50-DN200 全口径覆盖"]),
        JSON.stringify(["北美工业采购工程师", "欧洲工厂设备维护负责人"]),
        JSON.stringify(["产线流体切断", "工艺段压力隔离"]),
      ],
    )
    // 5. CreativeTemplate（published + policy.compliance 五禁逐字声明）
    await client.query(
      `INSERT INTO "creative_templates"
         (id, "workspaceId", "industryPackId", code, name, category, objective,
          channels, "aspectRatio", "durationSec", "requiredSlots", "optionalSlots",
          "outputContract", policy, version, status, "isSystemTemplate",
          "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'ugc_video', 'lead_generation', '[]'::json, '9:16', 30,
          '[{"key":"hook","label":"开场钩子","description":"3 秒内抓住采购决策人注意力"},{"key":"product_benefit","label":"核心卖点","description":"仅限实测口径卖点，禁止虚构"},{"key":"cta","label":"行动号召","description":"询盘引导 CTA"}]'::json, '[]'::json, $6::json, $7::json, 1, 'published', false, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = $5, status = 'published', version = 1, "archivedAt" = NULL,
         "updatedAt" = NOW()`,
      [
        M6_TEMPLATE_ID,
        TEST_WORKSPACE_ID,
        M6_PACK_ID,
        M6_TEMPLATE_CODE,
        M6_TEMPLATE_NAME,
        JSON.stringify({
          deliverables: ["video_mp4"],
          resolution: "1080x1920",
          subtitle: "required",
        }),
        JSON.stringify({
          copyright: {
            noReferenceReplication: true,
            notes: "E2E 测试模板：素材需可商用，不复刻参考画面/人物/品牌/音乐",
          },
          brandPresence: { product_logo_visible: true },
          humanReviewRequired: true,
          compliance: {
            prohibitedFabrications: M6_FIVE_PROHIBITIONS,
            notes: "E2E：能力表述仅限自有实测口径，禁止虚构五禁清单所列声明类型。",
          },
        }),
      ],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * 参数化登录（M4 起：requester / approver / viewer 多身份）。
 * target 可为 Page（用其 context 的共享 cookie jar）或独立 APIRequestContext
 * （M4 多身份 API 调用互不覆盖 session；context 需自带 Origin 头绕 P1-6 CSRF）。
 */
type LoginTarget =
  | import("@playwright/test").Page
  | import("@playwright/test").APIRequestContext

export async function loginViaNextAuthAs(
  target: LoginTarget,
  email: string,
  password: string,
): Promise<void> {
  const request = "request" in target ? target.request : target
  const baseURL = process.env.BASE_URL ?? "http://localhost:3000"
  const csrfRes = await request.get(`${baseURL}/api/auth/csrf`)
  if (!csrfRes.ok()) {
    throw new Error(`获取 csrf token 失败：HTTP ${csrfRes.status()}`)
  }
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }

  const loginRes = await request.post(
    `${baseURL}/api/auth/callback/credentials`,
    {
      form: { csrfToken, email, password },
      maxRedirects: 0,
    },
  )
  // NextAuth credentials 成功 → 302 redirect；401 = authorize 返回 null（凭证错）
  if (loginRes.status() !== 302) {
    throw new Error(
      `NextAuth 登录失败：HTTP ${loginRes.status()}（期待 302）`,
    )
  }
}

/** requester 默认登录（保持 M1-M3 spec 兼容签名） */
export async function loginViaNextAuth(page: import("@playwright/test").Page): Promise<void> {
  await loginViaNextAuthAs(page, E2E_EMAIL, E2E_PASSWORD)
}

// ============================================================
// 收尾
// ============================================================

export async function closeContentFactoryE2EPool(): Promise<void> {
  await pool.end()
  poolEnded = true
}
