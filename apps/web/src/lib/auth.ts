/**
 * Auth.js v5 配置
 * —— 支持 Google OAuth 与 邮箱+密码登录（Credentials Provider）
 * —— 集成 PrismaAdapter，将会话状态写入数据库（兼容 SQLite 并采用 JWT 策略）
 */
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import type { Provider } from "next-auth/providers";
import type { JWT } from "next-auth/jwt";
import { PrismaAdapter } from "@auth/prisma-adapter";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { resolveAuthSecret } from "@/lib/auth-secret";
import { normalizeAccountId } from "@/lib/account-id";

// ============================================================
// 扩展 Session 类型，加入自定义字段（id / role）
// ============================================================
declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      role: string;
      // C-04 修复：暴露 mustChangePassword 到 session，供前端 + withRBAC 后端拦截
      mustChangePassword?: boolean;
    };
  }

  interface User {
    /** 登录角色（credentials authorize 返回体写入 JWT） */
    role?: string;
    mustChangePassword?: boolean;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    role?: string;
    mustChangePassword?: boolean;
  }
}

// P1 修复：仅当 GOOGLE_CLIENT_ID 与 SECRET 都存在且非占位时才注册 Google provider
//   避免 "google-oauth-not-configured" 占位字符串导致 OAuth 流程死循环
const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
const googleConfigured =
  !!googleClientId &&
  !!googleClientSecret &&
  googleClientId !== "google-oauth-not-configured" &&
  googleClientSecret !== "google-oauth-not-configured" &&
  googleClientId.length > 0 &&
  googleClientSecret.length > 0;

// ============================================================
// M-4 修复：trustHost 在生产环境校验 AUTH_URL 与请求 Host 一致
// —— 防止 Host Header 攻击（攻击者伪造 Host 绕过回调 URL 校验）
// ============================================================
function resolveTrustHost(): boolean {
  // 开发/测试环境始终信任 Host（本地反向代理场景必需）
  if (process.env.NODE_ENV !== "production") return true;
  // 显式 AUTH_TRUST_HOST=true：反向代理场景（如宝塔 Nginx 改写 Host 头绕过备案拦截）
  // 必须配合 X-Forwarded-Host 传递原始域名，NextAuth 会优先读取该头
  if (process.env.AUTH_TRUST_HOST === "true") return true;
  // 生产环境：
  //   - 若 AUTH_URL 已配置，则交由 NextAuth 内部校验请求 Host 与 AUTH_URL 一致
  //     （NextAuth 在 trustHost=false 时会使用 AUTH_URL 作为基准）
  //   - 若未配置 AUTH_URL，则在 Vercel 等托管平台上信任平台注入的 Host
  //     （Vercel/Cloudflare 等会在边缘层过滤非法 Host）
  //   - 自部署环境必须显式配置 AUTH_URL，否则拒绝请求
  return !process.env.AUTH_URL;
}

const providers: Provider[] = [
  Credentials({
    name: "credentials",
    credentials: {
      email: { label: "邮箱", type: "email" },
      password: { label: "密码", type: "password" },
      // 手机验证码登录 / 微信扫码登录通道：
      // /api/auth/sms/login 或微信状态轮询完成身份校验后签发一次性
      // otpTicket（HMAC 签名 + 60s 有效 + 绑定 userId），凭 ticket 建立会话
      otpTicket: { label: "OTP Ticket", type: "text" },
    },
    async authorize(credentials) {
      if (!credentials?.email) {
        return null;
      }

      const email = normalizeAccountId(credentials.email as string);

      // ── 验证码/微信通道：凭服务端签发的一次性 otpTicket 建立会话 ──
      // 不经过密码；ticket 本身即身份证明（不可伪造 + 短时效 + 绑定用户）
      const otpTicket = credentials.otpTicket as string | undefined;
      if (otpTicket) {
        const { verifyOtpTicket } = await import("@/lib/server/otp-ticket");
        const user = await prisma.user.findUnique({
          where: { email },
        });
        if (!user || user.status === "DISABLED") {
          return null;
        }
        if (!verifyOtpTicket(user.id, otpTicket)) {
          return null;
        }
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          role: user.role,
        };
      }

      if (!credentials?.password) {
        return null;
      }

      const password = credentials.password as string;

      const user = await prisma.user.findUnique({
        where: { email },
      });

      if (!user || !user.password) {
        return null;
      }

      // 检查账户状态：DISABLED 的账户不允许登录
      if (user.status === "DISABLED") {
        // 返回特殊标记，让前端识别为"账户已禁用"
        return null;
      }

      const isValid = await bcrypt.compare(password, user.password);
      if (!isValid) {
        return null;
      }

      return {
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
        role: user.role,
      };
    },
  }),
];

if (googleConfigured) {
  providers.push(
    Google({
      clientId: googleClientId!,
      clientSecret: googleClientSecret!,
      // P1-4 修复：禁用自动账户合并，防止攻击者通过注册相同邮箱的 OAuth 账户
      // 劫持已存在的凭证账户（账户合并攻击）
      allowDangerousEmailAccountLinking: false,
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  /** 集成 PrismaAdapter 以持久化 OAuth 用户 */
  adapter: PrismaAdapter(prisma),
  /** M-4 修复：根据环境动态决定是否信任 Host 头 */
  trustHost: resolveTrustHost(),
  secret: resolveAuthSecret(),
  providers,
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/login",
  },
  // ============================================================
  // M-1 修复：显式配置 Cookie 安全属性
  // —— NextAuth 默认 httpOnly=true / sameSite=lax 已满足基本要求，
  //    此处显式声明以防止未来 NextAuth 版本变更默认值导致回退。
  //    生产环境强制 secure=true（仅 HTTPS 传输）。
  //    AUTH_COOKIE_SECURE=false 可覆盖：HTTP 反代部署（无 SSL）时必需，
  //    否则浏览器拒绝保存 Secure cookie → CSRF token 丢失 → 登录失败。
  // ============================================================
  cookies: {
    sessionToken: {
      name: `${process.env.AUTH_COOKIE_PREFIX ?? ""}next-auth.session-token`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.AUTH_COOKIE_SECURE === "false" ? false : process.env.NODE_ENV === "production",
      },
    },
    callbackUrl: {
      name: `${process.env.AUTH_COOKIE_PREFIX ?? ""}next-auth.callback-url`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.AUTH_COOKIE_SECURE === "false" ? false : process.env.NODE_ENV === "production",
      },
    },
    csrfToken: {
      name: `${process.env.AUTH_COOKIE_PREFIX ?? ""}next-auth.csrf-token`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.AUTH_COOKIE_SECURE === "false" ? false : process.env.NODE_ENV === "production",
      },
    },
  },
  callbacks: {
    /**
     * 邀约注册制：Google OAuth 仅允许已存在账户登录，拒绝新账户自动创建。
     * - 已存在 User → 允许登录
     * - 不存在 User → 拒绝（返回 /register?error=oauth-invite-only 引导走邀约流程）
     *
     * 注意：PrismaAdapter 的 createUser 钩子会先于 signIn 触发，
     * 但 signIn 返回 false 会回滚 OAuth session，因此即使 adapter 已写入 User,
     * 我们也在 signIn 中 fail-closed 校验，避免任何路径绕过邀约。
     *
     * 安全约束：开发环境通过 DEV_BYPASS_INVITE_AUTH=true 可放宽（仅用于本地测试）。
     */
    async signIn({ user, account }) {
      // 仅拦截 OAuth provider（credentials 已在 /api/auth/login 完成密码校验）
      if (account?.provider === "google") {
        if (process.env.NODE_ENV === "development" && process.env.DEV_BYPASS_INVITE_AUTH === "true") {
          return true;
        }
        if (!user?.email) {
          return "/login?error=oauth-no-email";
        }
        const existing = await prisma.user.findUnique({
          where: { email: user.email },
          select: { id: true },
        });
        if (!existing) {
          // 拒绝新账户创建，引导走邀约注册流程
          return "/login?error=oauth-invite-only";
        }
      }
      return true;
    },
    /** 将自定义字段（id / role / mustChangePassword）写入 JWT，并检查账户状态 */
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role || "member";
      }
      // 每次 JWT 刷新时检查数据库中的账户状态 + mustChangePassword 标志
      if (token.id) {
        try {
          const dbUser = await prisma.user.findUnique({
            where: { id: token.id as string },
            select: { status: true, mustChangePassword: true },
          })
          if (dbUser && dbUser.status === "DISABLED") {
            // 账户已禁用，返回空 token 使 session 失效
            return {}
          }
          // M-2 修复：fail-closed —— 数据库查询返回 null（用户被删除）也应失效
          if (dbUser === null) {
            return {}
          }
          // C-04 修复：同步 mustChangePassword 到 token（改密码后清除标志会立即反映）
          token.mustChangePassword = dbUser.mustChangePassword
        } catch {
          // M-2 修复：fail-closed —— 数据库异常时使会话失效
          // 原实现（fail-open）会在数据库异常时放行，攻击者可通过对数据库
          // 发起 DoS 让 DISABLED 检查失效，绕过账户禁用门禁。
          // 新实现：异常时返回 {} 让会话失效，要求用户重新登录。
          return {}
        }
      }
      return token;
    },
    /** 将自定义字段从 JWT 同步到 session */
    async session({ session, token }) {
      // 如果 token 为空（账户已禁用 / 数据库异常 fail-closed），返回空 session
      if (!token.id) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Auth.js session 回调签名不允许返回 null，但 fail-closed 会话失效必须返回 falsy 值
        return null as any;
      }
      session.user.id = token.id as string;
      session.user.role = token.role ?? "member";
      // C-04 修复：暴露 mustChangePassword 到 session，供 withRBAC 后端拦截 + 前端强制跳转
      session.user.mustChangePassword = token.mustChangePassword === true
      return session;
    },
  },
  // ============================================================
  // L-5 修复：events 钩子记录登录/登出审计
  // —— NextAuth events 在认证事件发生后触发，不影响认证流程本身
  //    （即使审计写入失败，登录/登出仍正常完成）
  // ============================================================
  events: {
    async signIn({ user, account }) {
      // L-5：登录成功审计
      try {
        const { writeAuditLog } = await import("@/lib/server/audit");
        // 2026-09-03 default workspace 退役：审计挂载到用户实际 workspace（首个成员关系）；
        // 无 workspace 的用户跳过审计（不阻断登录）
        const member = await prisma.workspaceMember.findFirst({
          where: { userId: user.id ?? "" },
          select: { workspaceId: true },
        });
        if (!member) return;
        await writeAuditLog({
          actor: user.email ?? user.id ?? "unknown",
          action: "auth.signIn",
          targetType: "user",
          targetId: user.id ?? "unknown",
          detail: `用户登录成功（provider: ${account?.provider ?? "credentials"}）`,
          riskLevel: "low",
          workspaceId: member.workspaceId,
          contextSnapshot: {
            provider: account?.provider ?? "credentials",
            userId: user.id,
            email: user.email,
          },
        });
      } catch {
        // 审计写入失败不影响登录流程
      }
    },
    async signOut(message) {
      // L-5：登出审计
      // message 类型为联合类型：JWT 策略下含 token，database 策略下含 session
      try {
        const { writeAuditLog } = await import("@/lib/server/audit");
        // message 类型为联合类型：JWT 策略下含 token，database 策略下含 session
        const token = "token" in message ? (message as { token?: JWT }).token : null;
        // 2026-09-03 default workspace 退役：审计挂载到用户实际 workspace（首个成员关系）
        const member = await prisma.workspaceMember.findFirst({
          where: { userId: token?.id ?? "" },
          select: { workspaceId: true },
        });
        if (!member) return;
        await writeAuditLog({
          actor: token?.email ?? token?.id ?? "unknown",
          action: "auth.signOut",
          targetType: "user",
          targetId: token?.id ?? "unknown",
          detail: "用户登出",
          riskLevel: "low",
          workspaceId: member.workspaceId,
        });
      } catch {
        // 审计写入失败不影响登出流程
      }
    },
  },
});

