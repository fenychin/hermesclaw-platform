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
      allowDangerousEmailAccountLinking: true, // 允许自动关联：相同邮箱的 Google 登录将与现有凭证账户合并
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  /** 集成 PrismaAdapter 以持久化 OAuth 用户 */
  adapter: PrismaAdapter(prisma),
  /** 信任请求中的 Host 头（本地开发/反向代理环境必需） */
  trustHost: true,
  secret: resolveAuthSecret(),
  providers,
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/login",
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
        } catch {
          // 数据库查询失败时放行，避免阻断正常请求
        }
      }
      return token;
    },
    /** 将自定义字段从 JWT 同步到 session */
    async session({ session, token }) {
      // 如果 token 为空（账户已禁用），返回空 session
      if (!token.id) {
        return null as any;
      }
      session.user.id = token.id as string;
      session.user.role = (token as any).role ?? "member";
      return session;
    },
  },
});

