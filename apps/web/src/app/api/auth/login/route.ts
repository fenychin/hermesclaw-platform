import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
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
    // P1-10 修复：使用分布式限流（生产环境多实例下，单进程内存限流会被轮询绕过）
    // M-5 修复：使用 getClientIp 替代直接读取 x-forwarded-for，根据 TRUSTED_PROXY_HOPS
    //   提取不可伪造位置的 IP，防止攻击者伪造 x-forwarded-for 头绕过 IP 限流/锁定
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`login:ip:${ip}`, 5, 60_000))) {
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

    // P1-5 修复：移除登录自动 ADMIN 升级（RBAC 失效修复）
    //
    // 原逻辑（v3.44.x）问题：
    //   1. 不存在 WorkspaceMember → 创建 ADMIN
    //   2. 已存在 VIEWER/MEMBER → 升级为 ADMIN
    //   攻击者只要能登录（如低权限账户）即可通过登录动作获得 ADMIN，使 RBAC 完全失效。
    //
    // 新逻辑（安全默认 + 显式 env 开关）：
    //   1. 不存在 WorkspaceMember → 创建 MEMBER（默认）
    //      - 单人开发/MVP 场景可设 MVP_DEFAULT_WORKSPACE_ROLE=ADMIN 显式开启
    //      - 生产环境必须保持 MEMBER 默认，ADMIN 由管理员通过团队管理页面显式授权
    //   2. 已存在 WorkspaceMember（VIEWER/MEMBER/ADMIN/OWNER）→ 保持不变
    //      - 不再有"登录即升级"路径
    //
    // 影响范围：仅 default workspace；多租户工作空间不受影响。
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
      // 显式 env 开关：仅当 MVP_DEFAULT_WORKSPACE_ROLE=ADMIN 时才创建 ADMIN
      // —— 生产环境默认创建 MEMBER，避免登录即获 ADMIN 的提权路径
      const defaultRole = process.env.MVP_DEFAULT_WORKSPACE_ROLE === "ADMIN" ? "ADMIN" : "MEMBER"
      await prisma.workspaceMember.create({
        data: {
          workspaceId: defaultWorkspaceId,
          userId: user.id,
          role: defaultRole,
        },
      })
    }
    // 已存在成员：保持现有角色不变（不再有 VIEWER/MEMBER → ADMIN 自动升级）

    // 根治 RBAC 缓存污染：清除该用户的所有 WorkspaceContext 缓存条目
    // —— 防止 DB 重播种 / 角色变更后，5 分钟 TTL 内仍持有旧角色导致写操作被拒
    invalidateWorkspaceCache(user.id)

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
      },
      workspaceId: defaultWorkspaceId,
      note: "MVP: 已绑定到 default workspace（角色由 DB 现状决定，不再自动升级）",
    });
  } catch (error) {
    console.error("Login API error:", error);
    return NextResponse.json({ error: "登录失败，请稍后重试" }, { status: 500 });
  }
}
