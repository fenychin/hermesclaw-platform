import { normalizeAccountId } from "@/lib/account-id";

/**
 * 受限页面访问控制（销售工具机制）
 *
 * 背景：部分独立页面是内部销售工具而非产品功能（首个：诊断罗盘 /diagnosis），
 * 暂不对普通用户开放，仅对指定销售账户（白名单）+ 全局管理员开放。
 *
 * 机制：
 * 1. 注册表：每个受限页面在 RESTRICTED_PAGES 登记（route 前缀匹配，未来页面追加条目即可）。
 * 2. 白名单来源：环境变量 RESTRICTED_PAGE_ACCOUNTS_<KEY 大写>（逗号分隔账户邮箱），
 *    运维侧无需改代码即可增删账户；后续若迁移至 DB 配置，仅需替换 resolveRestrictedPageAllowlist 的实现。
 * 3. 三层落地（新增受限页面时按需接入）：
 *    - 页面守卫：受限页面目录下新增 server layout，调用 getRestrictedPageGate（lib/server/restricted-page-access.ts），
 *      非授权账户渲染锁定屏（参照 plugins/admin/layout.tsx 范式）；
 *    - API 守卫：该页面专属 API 路由入口调用 requireRestrictedPageApiAccess，非授权返回 403；
 *    - 侧栏隐藏：(workspace)/layout.tsx 调用 resolveHiddenNavRoutes 传入 AppShell → Sidebar，非授权账户不可见入口。
 * 4. 全局管理员（session.user.role === "admin"）始终可见全部页面。
 *
 * 安全约定：真正的门禁在服务端（layout + API）；侧栏隐藏仅是 UI 层体验优化，不作为访问控制依据。
 */

/** 单个受限页面定义 */
export interface RestrictedPageDef {
  /** 注册键（用于派生环境变量名） */
  key: string;
  /** 受限路由前缀（页面路径；API 路径会先剥离 /api 前缀再匹配） */
  route: string;
  /** 展示名（锁定屏 / 日志用） */
  label: string;
}

/** 受限页面注册表：新增受限独立页面时在此追加条目 */
export const RESTRICTED_PAGES: readonly RestrictedPageDef[] = [
  {
    key: "diagnosis",
    route: "/diagnosis",
    label: "诊断罗盘",
  },
];

/** 派生某受限页面的白名单环境变量名：RESTRICTED_PAGE_ACCOUNTS_<KEY 大写> */
export function restrictedPageEnvKey(key: string): string {
  return `RESTRICTED_PAGE_ACCOUNTS_${key.toUpperCase()}`;
}

/** 解析白名单环境变量值（逗号分隔账户邮箱 → 规范化数组；空值返回空数组 = 仅管理员可见） */
export function parseRestrictedPageAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => normalizeAccountId(item))
    .filter(Boolean);
}

/** 按注册键解析白名单（当前实现读环境变量；未来迁移 DB 配置仅改此处） */
export function resolveRestrictedPageAllowlist(key: string): string[] {
  return parseRestrictedPageAllowlist(process.env[restrictedPageEnvKey(key)]);
}

/** 按路由前缀匹配受限页面定义（pathname 为页面路径，不含 /api 前缀） */
export function matchRestrictedPage(pathname: string): RestrictedPageDef | null {
  return (
    RESTRICTED_PAGES.find(
      (page) => pathname === page.route || pathname.startsWith(`${page.route}/`),
    ) ?? null
  );
}

/** 受限页面访问判定输入 */
export interface RestrictedPageAccessInput {
  /** 全局系统角色（session.user.role："admin" = 全局管理员，恒可见） */
  role?: string | null;
  /** 当前登录账户邮箱（大小写不敏感，入库前已 normalizeAccountId 规范化比对） */
  email?: string | null;
  /** 该页面的白名单（resolveRestrictedPageAllowlist 产出） */
  allowlist: readonly string[];
}

/** 判定当前账户是否可访问指定受限页面：全局管理员恒通过；否则邮箱命中白名单才通过 */
export function hasRestrictedPageAccess(pathname: string, input: RestrictedPageAccessInput): boolean {
  if (input.role === "admin") return true;
  const page = matchRestrictedPage(pathname);
  if (!page) return true; // 非受限页面默认放行（门禁语义由调用方保证）
  const email = input.email ? normalizeAccountId(input.email) : null;
  return !!email && input.allowlist.includes(email);
}

/** 判定某导航项是否应因受限页面机制而对当前用户隐藏（hiddenRoutes 为该用户不可见的路由前缀集合） */
export function isNavRouteHidden(href: string, hiddenRoutes: readonly string[]): boolean {
  return hiddenRoutes.some((route) => href === route || href.startsWith(`${route}/`));
}
