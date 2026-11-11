// PERF: DB 查询合并 — 3次串行查询 → 最多1次（缓存未命中时）+ 启动时1次默认workspace校验

/**
 * 多租户 Workspace 工具集
 * —— 提供 workspaceId 解析、RBAC 门禁、权限判定
 * —— 在 Prisma 查询层强制数据隔离，不依赖应用层过滤
 *
 * ⚠️ 本文件导入 prisma / auth / logger，仅限服务端使用。
 *    客户端组件如需使用角色/权限判定（isAdmin / WorkspaceRole 等），
 *    请从 @/lib/workspace-roles 导入（纯函数，零服务端依赖）。
 */

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

// 本地引用 + 向外部重导出（保持向后兼容：其他模块仍可从 @/lib/workspace 导入这些）
import {
  WORKSPACE_ROLES,
  isWritable,
  canApproveL3,
  canModifyHarness,
  isAdmin,
  hasMinRole,
} from "@/lib/workspace-roles";
import type { WorkspaceRole } from "@/lib/workspace-roles";

export {
  WORKSPACE_ROLES,
  isWritable,
  canApproveL3,
  canModifyHarness,
  isAdmin,
  hasMinRole,
};
export type { WorkspaceRole };

// ==============================
// 会话解析（内部函数，复用 session）
// ==============================

interface ResolvedSession {
  userId: string;
  role: string;
  // C-04 修复：携带 mustChangePassword 标志，供 withRBAC 后端拦截
  mustChangePassword?: boolean;
}

async function resolveSession(): Promise<ResolvedSession | null> {
  try {
    const session = await auth();
    if (!session?.user?.id) return null;
    return {
      userId: session.user.id,
      role: session.user.role,
      mustChangePassword: session.user.mustChangePassword,
    };
  } catch (err) {
    logger.warn("[workspace] auth() 解析失败，回退为未登录状态", {
      error: err instanceof Error ? err.message : "未知错误",
    });
    return null;
  }
}

function isDevAuthBypassEnabled(): boolean {
  // P0-001: 严格等价于 NODE_ENV === "development" && DEV_BYPASS_AUTH === "true"
  // L-6 修复：增加 VERCEL_ENV 双重校验，防止生产环境误开
  //   - Vercel 部署时 VERCEL_ENV 可能是 "production" / "preview" / "development"
  //   - 即使 NODE_ENV 被误配为 "development"，只要 VERCEL_ENV=production 也拒绝 bypass
  //   - 非 Vercel 环境（自部署/Docker）无 VERCEL_ENV，仅依赖 NODE_ENV 校验
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv === "production" || vercelEnv === "preview") {
    // Vercel 生产/预览环境一律禁用 auth bypass，无论 NODE_ENV/DEV_BYPASS_AUTH 如何设置
    return false;
  }
  // P0-M1 修复（2026-07-30）：增加 NODE_ENV=production 硬断言
  //   —— 自部署/Docker 环境无 VERCEL_ENV，仅靠 NODE_ENV 校验；
  //   此前若运维误配 NODE_ENV=development 到生产容器，且 DEV_BYPASS_AUTH=true，
  //   bypass 会开启，任何匿名请求都会获得 OWNER 角色 + header workspaceId。
  //   现加 NODE_ENV=production 兜底：即使 NODE_ENV 同时被配成 development + production，
  //   也以 production 优先（保守拒绝 bypass）。
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  return (
    process.env.NODE_ENV === "development" &&
    process.env.DEV_BYPASS_AUTH === "true"
  )
}

// ==============================
// 合并查询：单次 DB 同时取 workspaceId + role
// ==============================

/**
 * 单次 DB 查询同时获取 workspaceId + role，替代原先两次串行查询。
 *
 * - 有 headerWorkspaceId：`findUnique` 精确匹配（已知 workspaceId，O(1) 主键查找）
 * - 无 headerWorkspaceId：`findFirst` 按 userId 找第一条成员记录，同时获取 workspaceId
 *
 * 返回 null 表示无有效成员关系：主上下文路径 fail-closed 抛 ForbiddenError（2026-09-03
 * default workspace 退役，绝不回退共享 workspace）；仅角色查询路径降级为 VIEWER。
 */
async function resolveWorkspaceMembershipFull(
  session: ResolvedSession,
  headerWorkspaceId?: string,
): Promise<{ workspaceId: string; role: WorkspaceRole } | null> {
  try {
    if (headerWorkspaceId) {
      // 已知 workspaceId → findUnique（主键，最快路径）
      const membership = await prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: headerWorkspaceId,
            userId: session.userId,
          },
        },
      });
      if (membership) {
        // 2026-08-10 租户隔离修复：header == "default" 时，若用户有独立 workspace 则拒绝
        // default 路由——优先返回用户的独立 ws-user-* workspace。
        // 客户端 store 初始值为 ""（空），WorkspaceProvider mount 后才会同步真实值，
        // 但 login 成功后 setWorkspaceId 会先一步覆盖。若仍有 race 导致 header=default，
        // 这里做最后一道防线。
        if (headerWorkspaceId !== "default") {
          return { workspaceId: headerWorkspaceId, role: membership.role as WorkspaceRole };
        }
        // header=default：检查是否有独立 workspace，有则优先使用
        const nonDefaultMembership = await prisma.workspaceMember.findFirst({
          where: { userId: session.userId, workspaceId: { not: "default" } },
          orderBy: { createdAt: "desc" },
        });
        if (nonDefaultMembership) {
          return { workspaceId: nonDefaultMembership.workspaceId, role: nonDefaultMembership.role as WorkspaceRole };
        }
        return { workspaceId: headerWorkspaceId, role: membership.role as WorkspaceRole };
      }
      // v3.44.x 修复：header 与 DB 不一致时回退 findFirst
      // —— 防止前端 store 是初始值 "default" 或过期值时，后端直接返回 null
      //   导致 workspaceId 保持 "default" + role=VIEWER，引发死亡螺旋
      // 2026-08-10 租户隔离修复：fallback 也优先非 "default" 的独立 workspace，
      // 避免同时持有 default + ws-user-* memberships 的用户被路由到共享 default。
      const fallback = await prisma.workspaceMember.findMany({
        where: { userId: session.userId },
        orderBy: { createdAt: "desc" },
      });
      const chosen =
        fallback.find((m) => m.workspaceId !== "default")
        ?? fallback[0]
        ?? null;
      return chosen
        ? { workspaceId: chosen.workspaceId, role: chosen.role as WorkspaceRole }
        : null;
    } else {
      // 未知 workspaceId → findFirst，同时取回 workspaceId 和 role（原来两次查询合并为一次）
      const memberships = await prisma.workspaceMember.findMany({
        where: { userId: session.userId },
        orderBy: { createdAt: "desc" },
      });
      const membership =
        memberships.find((m) => m.workspaceId !== "default")
        ?? memberships[0]
        ?? null;
      return membership
        ? { workspaceId: membership.workspaceId, role: membership.role as WorkspaceRole }
        : null;
    }
  } catch (err) {
    // P0 沙箱隔离修复（2026-09-03）：DB 异常时返回 null → 调用方 fail-closed 抛 403，
    // 不再回退共享 "default"（fail-closed：故障时拒绝服务优于静默跨租户暴露）
    logger.warn("[workspace] 查询 WorkspaceMember 失败，fail-closed 拒绝本次请求", {
      error: err instanceof Error ? err.message : "未知错误",
      userId: session.userId,
    });
    return null;
  }
}

// ==============================
// 公共 API
// ==============================

/** 获取当前用户在当前 workspace 中的角色 */
export async function getCurrentRole(request?: Request): Promise<WorkspaceRole> {
  const session = await resolveSession();
  if (!session) return "VIEWER";

  const headerWorkspaceId = request?.headers.get("x-workspace-id") ?? undefined;
  const membership = await resolveWorkspaceMembershipFull(session, headerWorkspaceId);
  return membership?.role ?? "VIEWER";
}

// ==============================
// 请求上下文缓存（减少 SQLite 串行查询）
// ==============================

/**
 * 主缓存：key = `userId::workspaceId`，value = WorkspaceContext + expiresAt
 * —— 缓存命中路径：auth() 一次 → 二级索引重建 key → 命中 → 0 次 DB 查询
 */
interface CachedCtx {
  ctx: WorkspaceContext;
  expiresAt: number;
}

const workspaceCtxCache = new Map<string, CachedCtx>();
// dev 模式下缩短缓存 TTL 到 10 秒，避免 DB 重播种 / 角色变更后 5 分钟内仍持有旧角色
// 导致 403 缓存污染（开发调试时频繁切换角色，5 分钟 TTL 过长）
const WORKSPACE_CTX_CACHE_TTL =
  process.env.NODE_ENV === "development" ? 10_000 : 300_000;

/**
 * 二级索引：userId → { workspaceId, expiresAt }
 *
 * 作用：当请求不带 x-workspace-id header 时，无需 DB 查询即可重建主缓存的 key。
 * 写入时与主缓存同步更新，TTL 保持一致。
 */
const userWorkspaceIndex = new Map<string, { workspaceId: string; expiresAt: number }>();

/**
 * 在主缓存中查找 WorkspaceContext。
 * 若无 headerWorkspaceId，先通过二级索引推导 workspaceId，再查主缓存。
 * 完全不触发任何 DB 查询。
 */
function tryGetCachedCtx(
  userId: string,
  headerWorkspaceId?: string,
): WorkspaceContext | undefined {
  // 确定 cache key 所需的 workspaceId
  let wsId: string | undefined = headerWorkspaceId;

  if (!wsId) {
    // 无 header → 通过二级索引还原用户上次使用的 workspaceId
    const idx = userWorkspaceIndex.get(userId);
    if (idx && idx.expiresAt > Date.now()) {
      wsId = idx.workspaceId;
    }
  }

  if (!wsId) return undefined; // 二级索引也未命中（首次请求），需要走 DB

  const key = `${userId}::${wsId}`;
  const cached = workspaceCtxCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.ctx;
  }
  // 过期清理
  workspaceCtxCache.delete(key);
  return undefined;
}

/**
 * 写入主缓存 + 同步更新二级索引。
 */
function putCachedCtx(
  userId: string,
  workspaceId: string,
  ctx: WorkspaceContext,
): void {
  const key = `${userId}::${workspaceId}`;
  const expiresAt = Date.now() + WORKSPACE_CTX_CACHE_TTL;
  workspaceCtxCache.set(key, { ctx, expiresAt });
  // 二级索引：记录该用户最近一次使用的 workspaceId
  userWorkspaceIndex.set(userId, { workspaceId, expiresAt });
}

/**
 * 失效指定用户的所有 WorkspaceContext 缓存条目。
 *
 * 使用场景（根治 RBAC 缓存污染）：
 *   1. 用户登录成功后 — 清除登录前可能缓存的 VIEWER 角色（如 DB 重播种后旧 JWT 持有的角色）
 *   2. 用户登出后 — 防止下一次同 userId 登录前残留缓存
 *   3. WorkspaceMember 角色变更后 — 管理员调整成员角色时立即生效
 *   4. 数据库 seed 后 — 通过登录路径或显式调用清除（避免 5 分钟 TTL 内的角色不一致窗口）
 *
 * 安全保障：
 *   - 仅清除缓存，不影响 DB 中真实角色；下一次请求会从 DB 重新查询并填充缓存
 *   - 时间复杂度 O(N)（N = workspaceCtxCache.size），但登录路径调用频率极低，可接受
 *
 * @param userId 目标用户 ID；未提供时清除整个缓存（用于全局重置如 seed 后）
 */
export function invalidateWorkspaceCache(userId?: string): void {
  if (!userId) {
    workspaceCtxCache.clear();
    userWorkspaceIndex.clear();
    return;
  }
  // 清除二级索引
  userWorkspaceIndex.delete(userId);
  // 清除主缓存中所有该 userId 的条目（key 格式: `${userId}::${workspaceId}`）
  const prefix = `${userId}::`;
  for (const key of workspaceCtxCache.keys()) {
    if (key.startsWith(prefix)) {
      workspaceCtxCache.delete(key);
    }
  }
}

// ==============================
// 请求上下文（Route Handler 使用）
// ==============================

export interface WorkspaceContext {
  workspaceId: string;
  role: WorkspaceRole;
  userId?: string;
  /** 行业包 ID（从 WorkspaceSettings 推导，供 kernel 传入，禁止硬编码） */
  industryId?: string;
  /**
   * C-04 修复：是否必须修改密码（邀约用户首次登录后强制）
   * —— withRBAC 据此拦截非安全路径的写操作，防止未改密码用户绕过前端跳转
   */
  mustChangePassword?: boolean;
}

/**
 * 从请求构建 workspace 上下文（供 Route Handler 使用）
 *
 * 查询路径（性能优化后）：
 *   缓存命中：auth() × 1 → 二级索引重建 key → 主缓存命中 → 返回（DB 查询 = 0）
 *   缓存未命中：auth() × 1 → resolveWorkspaceMembershipFull × 1（DB 查询 ≤ 1）
 *
 * default workspace 存在性校验已移至 prisma.ts 启动时执行，不再每次请求重复校验。
 */
export async function buildWorkspaceContext(
  request: Request,
  options: { allowAnonymous?: boolean } = {},
): Promise<WorkspaceContext> {
  const session = await resolveSession();
  const headerWorkspaceId = request.headers.get("x-workspace-id") ?? undefined;

  // ── 开发 bypass（无 session 时快速返回）────────────────────────
  if (!session && isDevAuthBypassEnabled()) {
    // 2026-09-05 guest 500 修复：header workspaceId 必须在 DB 中存在。
    // 2026-09-03 default workspace 退役：无 header 时解析 DB 首个 workspace，
    // 不再回退共享 "default"（该 Workspace 行已删除）。
    // 此前 header 值被直接透传（如历史遗留的字面量 "__dev_bypass__"），
    // conversation.create 等写操作会因外键违反抛 500；现校验不存在则回退
    // DB 首个 workspace（与无 header 行为对齐），仍保持 OWNER 语义。
    //
    // 2026-11-03 PPT 插件挂载修复：回退优先取 DEV_BYPASS_WORKSPACE_ID（与
    // workspace/layout.tsx 注入逻辑对齐）。诊断/压测工作空间创建早于业务工作空间时，
    // 盲取「首个 workspace」会把 bypass 流量路由到空工作空间（0 技能 0 插件），
    // 插件挂载/技能列表等全链路空态。
    let devWorkspaceId: string | undefined;
    if (headerWorkspaceId) {
      const headerWs = await prisma.workspace.findUnique({
        where: { id: headerWorkspaceId },
        select: { id: true },
      });
      devWorkspaceId = headerWs?.id;
    }
    if (!devWorkspaceId) {
      const bypassTarget = process.env.DEV_BYPASS_WORKSPACE_ID?.trim();
      if (bypassTarget) {
        const target = await prisma.workspace.findFirst({
          where: { id: bypassTarget },
          select: { id: true },
        });
        devWorkspaceId = target?.id;
      }
    }
    if (!devWorkspaceId) {
      const firstWs = await prisma.workspace.findFirst({
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      devWorkspaceId = firstWs?.id;
    }
    if (!devWorkspaceId) {
      throw new UnauthorizedError(
        "DEV_BYPASS_AUTH 已启用但数据库无任何 Workspace，请先运行 prisma db seed",
      );
    }
    return {
      workspaceId: devWorkspaceId,
      role: "OWNER",
      userId: "dev-bypass-user",
      // DEV_BYPASS_AUTH 路径无 DB 查询，使用 MVP 默认行业包（与 seed.ts 中沙箱的安装记录一致）
      industryId: "foreign-trade",
      // dev bypass 不强制改密码
      mustChangePassword: false,
    };
  }

  // ── P0 安全修复（2026-09-03）：无会话一律 fail-closed ──────────────
  // 此前匿名请求会落到 workspaceId=header ?? "default" + VIEWER，
  // x-workspace-id 头成为匿名租户切换器。现在默认抛 401 语义错误；
  // 显式声明 allowAnonymous 的公共端点才允许匿名继续（role 恒为 VIEWER）。
  if (!session) {
    if (options.allowAnonymous) {
      // 2026-09-03 default workspace 退役：匿名请求必须显式携带 x-workspace-id
      // 声明目标租户；未声明时无法确定租户 → 401，不再回退共享 "default"。
      if (!headerWorkspaceId) {
        throw new UnauthorizedError("匿名访问必须通过 x-workspace-id 指定目标工作区");
      }
      return {
        workspaceId: headerWorkspaceId,
        role: "VIEWER",
        userId: undefined,
        industryId: undefined,
        mustChangePassword: false,
      };
    }
    throw new UnauthorizedError();
  }

  // ── 缓存命中：完全跳过所有 DB 查询 ──────────────────────────────
  if (session) {
    const cached = tryGetCachedCtx(session.userId, headerWorkspaceId);
    if (cached) {
      // C-04 修复：mustChangePassword 是动态字段（改密码后会变化），
      // 不能使用缓存值，必须用当前 session 的实时值覆盖
      return { ...cached, mustChangePassword: session.mustChangePassword === true };
    }
  }

  // ── 缓存未命中：单次合并 DB 查询 ────────────────────────────────
  // S-C1 修复（2026-08-29）：x-workspace-id 是客户端可控输入，禁止作为信任源。
  // 2026-09-03 default workspace 退役：移除 `workspaceId="default"` 初始兜底——
  // membership 必须由 DB 解析成功，无成员关系一律 fail-closed（下方 ForbiddenError）。
  const membership = await resolveWorkspaceMembershipFull(session, headerWorkspaceId);
  if (!membership) {
    // P0 沙箱隔离修复（2026-09-03）：无 membership 一律 fail-closed，绝不回退共享 workspace。
    // 此前回退到 default + VIEWER，任何丢失成员关系的用户都能读取共享 workspace
    // 的全部数据（含管理员 seed 的 143 条记忆），构成跨租户读取通道；
    // 且 resolveWorkspaceMembershipFull 内部 DB 异常时也返回 null，同样落入回退，
    // 连数据库故障都会把用户路由进管理员数据区。现在改为抛 ForbiddenError（403）。
    // 正常情况下不会触发（审批/兑换/登录均会供给独立 workspace），
    // 若出现此日志说明存在历史遗留用户或供给流程异常。
    logger.warn("[workspace] 用户无 workspace 成员关系，fail-closed 拒绝访问", {
      userId: session.userId,
      headerWorkspaceId,
    })
    throw new ForbiddenError(
      "该账户未绑定任何工作区，无法访问数据，请联系管理员完成开通",
    );
  }
  const workspaceId: string = membership.workspaceId;
  const role: WorkspaceRole = membership.role;

  // ── 开发环境 bypass（仅 DEV_BYPASS_AUTH=true 时激活）──────────
  // P0-001: 移除 VIEWER→OWNER 自动提升（安全漏洞：任何环境都不应自动提权）
  // 已登录但无成员记录的用户保持 VIEWER 角色，需在 seed 中正确创建成员关系

  // 从 IndustryPackInstallation 推导 industryId（取当前 workspace 最近一次 installed 的 packId）
  // 与 seed.ts 中 default workspace 的初始安装记录配合，确保 hermes.md / skills / workflows 能正确加载
  let industryId: string | undefined;
  try {
    const installedPack = await prisma.industryPackInstallation.findFirst({
      where: { workspaceId, status: "installed" },
      orderBy: { installedAt: "desc" },
      select: { packId: true },
    });
    industryId = installedPack?.packId ?? undefined;
  } catch (err) {
    // 表不存在或查询失败时降级为 undefined（loadIndustryPrompt 会落到 "default" 并返回 null，由 systemPrompt 兜底）
    logger.warn("[workspace] industryId 推导失败，降级为 undefined", { error: err instanceof Error ? err.message : String(err), workspaceId });
    industryId = undefined;
  }

  const ctx: WorkspaceContext = {
    workspaceId,
    role,
    userId: session?.userId,
    industryId,
    // C-04 修复：携带 mustChangePassword 标志，供 withRBAC 后端拦截
    mustChangePassword: session?.mustChangePassword === true,
  };

  // 写入主缓存 + 二级索引
  // 2026-09-03 default workspace 退役：移除原"不缓存 workspaceId=default"特判——
  // 此处 workspaceId 必然来自 DB 验证过的 membership，可安全缓存。
  if (session) {
    putCachedCtx(session.userId, workspaceId, ctx);
  }

  return ctx;
}

// ==============================
// Prisma 查询过滤辅助
// ==============================

/** 返回 Prisma where 条件中的 workspaceId 过滤 */
export function workspaceWhere(workspaceId: string): { workspaceId: string } {
  return { workspaceId };
}

// ==============================
// RBAC 门禁
// ==============================

export class ForbiddenError extends Error {
  constructor(message = "权限不足") {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * 未认证（无有效会话且非开发 bypass）时抛出。
 * P0 安全修复：此前 buildWorkspaceContext 对匿名请求静默返回
 * workspaceId=x-workspace-id header / "default" + VIEWER 角色，
 * 导致 x-workspace-id 头成为匿名租户切换器（跨租户读取）。
 * 现在默认 fail-closed 抛出 401 语义错误；确需匿名访问的公共端点
 * 必须显式传 { allowAnonymous: true } 走白名单路径。
 */
export class UnauthorizedError extends Error {
  constructor(message = "未登录或会话已过期") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/**
 * 断言当前用户满足最低角色要求，否则抛 ForbiddenError。
 */
export function requireRole(role: WorkspaceRole, minRole: WorkspaceRole): void {
  if (!hasMinRole(role, minRole)) {
    throw new ForbiddenError(
      `需要 ${minRole} 或更高权限，当前角色为 ${role}`,
    );
  }
}

/** 断言可写（非 VIEWER） */
export function requireWritable(role: WorkspaceRole): void {
  if (!isWritable(role)) {
    throw new ForbiddenError("VIEWER 角色不可执行写操作");
  }
}

/** 断言可修改 Harness（仅 ADMIN/OWNER） */
export function requireHarnessAdmin(role: WorkspaceRole): void {
  if (!canModifyHarness(role)) {
    throw new ForbiddenError("仅 ADMIN 或 OWNER 可修改 Harness 配置");
  }
}

/**
 * RBAC 门禁便捷封装：检查角色 → 不满足则返回 403 Response，满足返回 null。
 * 消除重复的 try { requireRole } catch { return errorResponse } 模式。
 */
export function guardRole(
  role: WorkspaceRole,
  minRole: WorkspaceRole,
  message?: string,
): Response | null {
  if (!hasMinRole(role, minRole)) {
    return Response.json(
      { success: false, error: message ?? `需要 ${minRole} 或更高权限` },
      { status: 403 },
    );
  }
  return null;
}

/**
 * 全局管理员门禁：检查 User.role（全局角色）=== "admin"，否则返回 403 Response。
 * —— 用于订阅管理 / 模型路由等基础设施类路由，防止用户借个人 workspace（ws-user-*）
 *    的 OWNER 角色绕过 per-workspace 检查（与 withRBAC 的 requireGlobalAdmin 同一判定）。
 */
export async function guardGlobalAdmin(): Promise<Response | null> {
  const session = await auth();
  const globalRole = (session?.user as { role?: string } | undefined)?.role;
  if (globalRole === "admin") return null;
  return Response.json(
    { success: false, error: "RBAC_DENIED", message: "权限不足，需要全局管理员权限" },
    { status: 403 },
  );
}
