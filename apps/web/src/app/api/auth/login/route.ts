import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { invalidateWorkspaceCache } from "@/lib/workspace";

// ─── 账户锁定配置 ───────────────────────────────────────────────────────
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 分钟

const loginSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
  password: z.string().min(1, "密码不能为空"),
  turnstileToken: z.string().optional(),
});

async function validateTurnstile(token: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === "development") return true; // 开发环境免检
    throw new Error("TURNSTILE_SECRET_KEY is required");
  }
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `secret=${encodeURIComponent(secret)}&response=${encodeURIComponent(token)}`,
    });
    const data = await res.json();
    return !!data.success;
  } catch (err) {
    console.error("Cloudflare Turnstile verification failed:", err);
    return false;
  }
}

/** 记录登录尝试（成功/失败） */
async function recordLoginAttempt(
  email: string,
  success: boolean,
  ip: string,
  userAgent?: string,
): Promise<void> {
  await prisma.loginAttempt.create({
    data: { email, success, ip, userAgent },
  })
}

/** 检查账户是否因连续失败而锁定 */
async function isAccountLocked(email: string): Promise<boolean> {
  const windowStart = new Date(Date.now() - LOCKOUT_WINDOW_MS);
  const recentAttempts = await prisma.loginAttempt.findMany({
    where: {
      email,
      success: false,
      createdAt: { gte: windowStart },
    },
    orderBy: { createdAt: "desc" },
    take: MAX_FAILED_ATTEMPTS,
  });
  if (recentAttempts.length < MAX_FAILED_ATTEMPTS) return false;
  // 检查最近 MAX_FAILED_ATTEMPTS 次是否全部失败
  return recentAttempts.every((a) => a.success === false);
}

export async function POST(req: NextRequest) {
  try {
    // Rate limit: 每分钟 5 次登录尝试（防暴力破解）
    const ip = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "127.0.0.1";
    if (!rateLimit(`login:${ip}`, 5, 60_000)) {
      return NextResponse.json({ error: "登录尝试过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();

    // Zod 数据格式校验
    const validation = loginSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { email, password, turnstileToken } = validation.data;

    // Turnstile 验证：生产环境强制验证；开发/测试环境可通过 DISABLE_TURNSTILE=true 跳过
    let isTurnstileValid = false;
    if (process.env.NODE_ENV === "development" && process.env.DISABLE_TURNSTILE === "true") {
      isTurnstileValid = true;
    } else if (turnstileToken) {
      isTurnstileValid = await validateTurnstile(turnstileToken);
    }

    if (!isTurnstileValid) {
      return NextResponse.json({ error: "人机验证失败，请重新验证" }, { status: 400 });
    }

    // 查找用户
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.password) {
      await recordLoginAttempt(email, false, ip, req.headers.get("user-agent") ?? undefined);
      return NextResponse.json({ error: "邮箱或密码错误" }, { status: 400 });
    }

    // 账户锁定检查：最近 15 分钟内连续 5 次失败即锁定
    if (await isAccountLocked(email)) {
      return NextResponse.json(
        { error: "账户已被临时锁定，请 15 分钟后再试" },
        { status: 429 },
      );
    }

    // 比对密码
    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      await recordLoginAttempt(email, false, ip, req.headers.get("user-agent") ?? undefined);
      return NextResponse.json({ error: "邮箱或密码错误" }, { status: 400 });
    }

    // 账户状态检查：DISABLED 的账户不允许登录
    if (user.status === "DISABLED") {
      return NextResponse.json(
        { error: "您的账户已被禁用，请升级套餐以恢复使用" },
        { status: 403 },
      );
    }

    await recordLoginAttempt(email, true, ip, req.headers.get("user-agent") ?? undefined);

    // P1 MVP 修复：登录后确保用户有 WorkspaceMember 绑定
    //   解决"跨 workspace 数据访问被拒绝"问题
    //   旧账户可能因注册流程早期没有自动绑定 WorkspaceMember
    //
    // v3.44.x 修复（RBAC 缓存污染根治 + 行业包安装 403 修复）：
    //   原逻辑用 create + P2002 静默忽略，导致已存在的 VIEWER 角色永远不会被升级，
    //   用户登录后仍然被 requireWritable 拒绝写操作（chat 持久化等基础功能不可用）。
    //   新逻辑（默认工作空间内，让 MVP 用户能完整使用所有功能）：
    //     1. 记录不存在 → 创建 ADMIN（默认工作空间内让用户能安装行业包等高权限操作）
    //     2. 记录已存在且角色为 VIEWER/MEMBER → 升级为 ADMIN（让被降级的用户重新获得完整权限）
    //     3. 记录已存在且角色为 OWNER/ADMIN → 保持不变（已经是高权限）
    //   登录成功后清除该用户的 workspaceCtxCache，防止 5 分钟 TTL 内残留旧角色。
    //
    // 安全考量：
    //   - 仅对 default workspace 生效；多租户工作空间仍需管理员显式授权
    //   - MVP 阶段 default workspace 为单人开发场景，ADMIN 权限合理
    //   - 生产环境多租户应通过团队管理页面显式控制角色
    const defaultWorkspaceId = "default"
    const existingMember = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: defaultWorkspaceId,
          userId: user.id,
        },
      },
      select: { role: true },
    })
    if (!existingMember) {
      await prisma.workspaceMember.create({
        data: {
          workspaceId: defaultWorkspaceId,
          userId: user.id,
          role: "ADMIN",
        },
      })
    } else if (existingMember.role === "VIEWER" || existingMember.role === "MEMBER") {
      // VIEWER/MEMBER → ADMIN 升级：让被降级的用户重新获得完整权限
      // —— 解决行业包安装 403、chat 持久化被拒等问题
      await prisma.workspaceMember.update({
        where: {
          workspaceId_userId: {
            workspaceId: defaultWorkspaceId,
            userId: user.id,
          },
        },
        data: { role: "ADMIN" },
      })
    }
    // OWNER/ADMIN 保持不变

    // 根治 RBAC 缓存污染：清除该用户的所有 WorkspaceContext 缓存条目
    // —— 防止 DB 重播种 / 角色变更后，5 分钟 TTL 内仍持有旧 VIEWER 角色导致写操作被拒
    invalidateWorkspaceCache(user.id)

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
      },
      workspaceId: defaultWorkspaceId,
      note: "MVP: 已自动绑定到 default workspace",
    });
  } catch (error) {
    console.error("Login API error:", error);
    return NextResponse.json({ error: "登录失败，请稍后重试" }, { status: 500 });
  }
}
