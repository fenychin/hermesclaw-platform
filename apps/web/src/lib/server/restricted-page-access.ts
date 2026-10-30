import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { safeAuth } from "@/lib/server/auth-safe";
import {
  matchRestrictedPage,
  resolveRestrictedPageAllowlist,
  hasRestrictedPageAccess,
  RESTRICTED_PAGES,
  type RestrictedPageDef,
} from "@/lib/restricted-pages";

/**
 * 受限页面服务端守卫（与 lib/restricted-pages.ts 纯函数注册表配套）
 *
 * 两个入口：
 * 1. getRestrictedPageGate(pathname) —— 页面 server layout 用：返回是否放行，
 *    非授权渲染锁定屏（参照 plugins/admin/layout.tsx 范式）。
 * 2. requireRestrictedPageApiAccess(request) —— 页面专属 API 路由用：
 *    /api/diagnosis/* 剥离 /api 前缀后匹配注册表；未授权返回 403 NextResponse，放行返回 null。
 *
 * 授权判定：全局管理员（session.user.role === "admin"）恒通过；
 * 其余账户按 DB 实时邮箱（不信 JWT 内嵌邮箱，防 token 陈旧）比对白名单。
 * 拒绝属 fail-closed 的无状态拦截（无数据变更），不写 AuditLog，仅 logger 记录。
 */

/** 页面锁定屏判定结果 */
export interface RestrictedPageGate {
  /** 命中的受限页面（null = 非受限页面，恒放行） */
  page: RestrictedPageDef | null;
  /** 是否放行渲染 */
  allowed: boolean;
}

/** 查询当前账户在指定页面路径上的访问资格（session 缺失按未授权处理，由调用方决定渲染兜底） */
export async function getRestrictedPageGate(pathname: string): Promise<RestrictedPageGate> {
  const page = matchRestrictedPage(pathname);
  if (!page) return { page: null, allowed: true };

  const session = await safeAuth();
  if (!session?.user?.id) return { page, allowed: false };

  if (session.user.role === "admin") return { page, allowed: true };

  const email = await currentUserEmail(session.user.id);
  const allowlist = resolveRestrictedPageAllowlist(page.key);
  return {
    page,
    allowed: hasRestrictedPageAccess(pathname, { role: session.user.role, email, allowlist }),
  };
}

/**
 * API 路由守卫：命中受限页面的专属 API 时校验访问资格
 * @returns 放行返回 null；拒绝返回待响应的 NextResponse（401 / 403）
 */
export async function requireRestrictedPageApiAccess(request: Request): Promise<NextResponse | null> {
  const pathname = new URL(request.url).pathname;
  // /api/diagnosis/* → /diagnosis/*（页面注册表 route 不含 /api 前缀）
  const pagePath = pathname.replace(/^\/api(?=\/)/, "");
  const page = matchRestrictedPage(pagePath);
  if (!page) return null;

  const session = await safeAuth();
  if (!session?.user?.id) {
    return NextResponse.json(
      { success: false, error: "未登录，该接口需要认证" },
      { status: 401 },
    );
  }
  if (session.user.role === "admin") return null;

  const email = await currentUserEmail(session.user.id);
  const allowlist = resolveRestrictedPageAllowlist(page.key);
  if (hasRestrictedPageAccess(pagePath, { role: session.user.role, email, allowlist })) {
    return null;
  }
  return NextResponse.json(
    { success: false, error: `「${page.label}」为内部销售工具，仅对指定销售账户开放` },
    { status: 403 },
  );
}

/**
 * 当前用户不可见的受限导航路由前缀集合（(workspace)/layout.tsx → AppShell → Sidebar 消费）
 * 未登录（dev bypass / 会话失效）按 fail-closed 全部隐藏；全局管理员返回空集合。
 */
export async function resolveHiddenNavRoutes(): Promise<string[]> {
  const session = await safeAuth();
  if (!session?.user?.id) return RESTRICTED_PAGES.map((page) => page.route);
  if (session.user.role === "admin") return [];

  const email = await currentUserEmail(session.user.id);
  return RESTRICTED_PAGES.filter((page) => {
    const allowlist = resolveRestrictedPageAllowlist(page.key);
    return !hasRestrictedPageAccess(page.route, { role: session.user.role, email, allowlist });
  }).map((page) => page.route);
}

/** 按会话用户 id 实时查邮箱（DB 不可用时返回 null，fail-closed 走未授权） */
async function currentUserEmail(userId: string): Promise<string | null> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    return user?.email ?? null;
  } catch {
    return null;
  }
}
