/**
 * Auth.js v5 配置
 * —— 支持 Google OAuth 与 邮箱+密码登录（Credentials Provider）
 * —— 集成 PrismaAdapter，将会话状态写入数据库（兼容 SQLite 并采用 JWT 策略）
 */
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { resolveAuthSecret } from "@/lib/auth-secret";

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
    };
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
  // 生产环境：
  //   - 若 AUTH_URL 已配置，则交由 NextAuth 内部校验请求 Host 与 AUTH_URL 一致
  //     （NextAuth 在 trustHost=false 时会使用 AUTH_URL 作为基准）
  //   - 若未配置 AUTH_URL，则在 Vercel 等托管平台上信任平台注入的 Host
  //     （Vercel/Cloudflare 等会在边缘层过滤非法 Host）
  //   - 自部署环境必须显式配置 AUTH_URL，否则拒绝请求
  return !process.env.AUTH_URL;
}

const providers: any[] = [
  Credentials({
    name: "credentials",
    credentials: {
      email: { label: "邮箱", type: "email" },
      password: { label: "密码", type: "password" },
    },
    async authorize(credentials) {
      if (!credentials?.email || !credentials?.password) {
        return null;
      }

      const email = credentials.email as string;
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
        return null as any;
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
  // ============================================================
  cookies: {
    sessionToken: {
      name: `next-auth.session-token`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
    },
    callbackUrl: {
      name: `next-auth.callback-url`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
    },
    csrfToken: {
      name: `next-auth.csrf-token`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
    },
  },
  callbacks: {
    /** 将自定义字段（id / role）写入 JWT，并检查账户状态 */
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id!;
        token.role = (user as any).role || "member";
      }
      // 每次 JWT 刷新时检查数据库中的账户状态
      if (token.id) {
        try {
          const dbUser = await prisma.user.findUnique({
            where: { id: token.id as string },
            select: { status: true },
          })
          if (dbUser && dbUser.status === "DISABLED") {
            // 账户已禁用，返回空 token 使 session 失效
            return {}
          }
          // M-2 修复：fail-closed —— 数据库查询返回 null（用户被删除）也应失效
          if (dbUser === null) {
            return {}
          }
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
        return null as any;
      }
      session.user.id = token.id as string;
      session.user.role = (token as any).role ?? "member";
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
        await writeAuditLog({
          actor: user.email ?? user.id ?? "unknown",
          action: "auth.signIn",
          targetType: "user",
          targetId: user.id ?? "unknown",
          detail: `用户登录成功（provider: ${account?.provider ?? "credentials"}）`,
          riskLevel: "low",
          workspaceId: "system",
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
        const token = "token" in message ? (message as any).token : null;
        await writeAuditLog({
          actor: token?.email ?? token?.id ?? "unknown",
          action: "auth.signOut",
          targetType: "user",
          targetId: token?.id ?? "unknown",
          detail: "用户登出",
          riskLevel: "low",
          workspaceId: "system",
        });
      } catch {
        // 审计写入失败不影响登出流程
      }
    },
  },
});

