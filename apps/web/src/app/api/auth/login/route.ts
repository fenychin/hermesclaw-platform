import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { invalidateWorkspaceCache } from "@/lib/workspace";
import { emailOrPhoneSchema, normalizeAccountId } from "@/lib/account-id";

// ─── 账户锁定配置 ───────────────────────────────────────────────────────
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 分钟

const loginSchema = z.object({
  // 兼容邮箱或手机号（手机号作为账号标识登录，后期落地真实手机验证码登录）
  email: emailOrPhoneSchema("请输入有效的邮箱或手机号"),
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
  // P3 N-02 修复：移除 where 中的 success: false 过滤
  // —— 原查询仅返回失败记录，导致 every(success===false) 恒为 true
  // —— 用户失败 5 次后即使成功登录，下次仍被锁定（自我 DoS）
  // —— 修复后查询最近 5 次（含成功），仅当全部失败才锁定
  const recentAttempts = await prisma.loginAttempt.findMany({
    where: {
      email,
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

    const { email: rawEmail, password, turnstileToken } = validation.data;

    // 账号归一化：与 waitlist/approve 持久化一致（trim + toLowerCase），
    // 否则手机号/邮箱带空格时 findUnique 查不到用户（报"邮箱或密码错误"）
    const email = normalizeAccountId(rawEmail);

    // H-10 修复：基于 email 的速率限制（独立于 IP，防账户锁定 DoS）
    // —— 攻击者可伪造不同 IP 对同一 email 发起 5 次失败登录触发锁定，
    //    增加 email 维度限流（15 分钟内最多 5 次）可减缓此攻击
    if (!(await rateLimitDistributed(`login:email:${email}`, 5, 15 * 60_000))) {
      return NextResponse.json(
        { error: "该账户登录尝试过多，请 15 分钟后再试" },
        { status: 429 },
      );
    }

    // Turnstile 验证：可通过 DISABLE_TURNSTILE=true 跳过
    // S-R3 修复：bypass 增加 NODE_ENV 防线 —— 生产环境一律强制人机验证，
    // 防止误配 DISABLE_TURNSTILE=true 到生产导致 fail-open
    let isTurnstileValid = false;
    if (
      process.env.DISABLE_TURNSTILE === "true" &&
      process.env.NODE_ENV !== "production"
    ) {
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

    // H-12 修复：用户枚举计时旁路防护
    // —— 用户不存在时执行一次 dummy bcrypt 比对，均衡响应时间
    // —— 固定假 hash（bcrypt cost=10 的 "password" 哈希），仅用于消耗时间
    const DUMMY_HASH = "$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy"
    if (!user || !user.password) {
      await bcrypt.compare(password, DUMMY_HASH) // 均衡计时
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

    // P3 N-04 修复：DISABLED 状态检查移到密码比对之前
    // —— 原顺序：密码比对 → DISABLED 检查，导致密码正确/错误返回不同响应
    // —— 攻击者可对禁用账户进行密码枚举（密码正确返回403，错误返回400）
    // —— 修复后无论密码是否正确，DISABLED 账户都返回统一禁用错误
    if (user.status === "DISABLED") {
      // 仍记录失败尝试以维持锁定逻辑一致性
      await recordLoginAttempt(email, false, ip, req.headers.get("user-agent") ?? undefined);
      // 2026-11-06 ADMIN 反馈：邀约已关闭/过期的账户与「其他来源禁用」返回
      // 同一通用文案，用户误以为是平台 bug —— 判定邀约治理痕迹后返回专属
      // 错误码 ACCOUNT_EXPIRED + 专属文案（前端登录页同步弹窗告示）。
      // 判定在 DISABLED 分支内执行且与密码无关，维持 P3 N-04 约束不变。
      const { isInviteExpiredAccount } = await import(
        "@/lib/server/invite/disabled-account-reason"
      );
      const inviteExpired = await isInviteExpiredAccount(user.id).catch(() => false);
      return NextResponse.json(
        {
          error: inviteExpired ? "账户已过期，请联系管理员" : "账户已被禁用，请联系管理员",
          ...(inviteExpired ? { code: "ACCOUNT_EXPIRED" as const } : {}),
        },
        { status: 403 },
      );
    }

    // 比对密码
    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      await recordLoginAttempt(email, false, ip, req.headers.get("user-agent") ?? undefined);
      return NextResponse.json({ error: "邮箱或密码错误" }, { status: 400 });
    }

    // 邀约闭环：检测是否使用统一初始密码（未改密码）
    // I-P1-4 修复：移除环境变量回退路径，仅依赖 user.mustChangePassword 字段
    // —— 原回退 `password === envDefaultPassword` 在 INVITE_DEFAULT_PASSWORD 泄露后
    //    可登录任意账户并绕过改密码强制，构成提权风险
    // —— Prisma Client 已支持字段，回退已无必要
    const mustChangePassword = user.mustChangePassword === true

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

    // 2026-08-10 租户隔离修复：优先使用用户已拥有的独立 workspace（审批建号时创建
    // `ws-user-*` 且角色 OWNER），禁止每次登录把用户强制塞进共享 "default" workspace。
    // 原实现无条件 upsert default 成员，导致：
    //   - 审批流程为新用户创建的独立 workspace 完全失效（成员表里同时存在 default + ws-user-*）
    //   - buildWorkspaceContext 按 workspaceId 升序 findFirst → "default" 排最前 → 新用户
    //     永远被路由到共享 default workspace，看到管理员 seed 的全部数据（记忆/智能体/技能）
    //   - 用户无法通过 onboarding 创建独立 workspace（防重入判断 workspaceMemberships>0 恒为真）
    //
    // 现在改为：先查询用户全部成员关系；仅当用户没有任何 workspace 时（历史遗留/MVP 单人场景）
    // 才回退绑定 default。已有独立 workspace 的用户登录后落回自己的 workspace。
    const existingMemberships = await prisma.workspaceMember.findMany({
      where: { userId: user.id },
      select: { workspaceId: true, role: true },
    })
    // 零成员关系用户的供给：
    // - 默认（多用户安全模式）：创建个人独立沙箱 workspace（ws-user-{uuid}, OWNER），
    //   与邀约审批 / 兑换码流程保持同一供给模型，保证每个账户独立数据隔离。
    //   此前实现把零成员关系用户绑进共享 "default" workspace（MEMBER）——与管理员
    //   同处一个租户，可直接读写管理员 seed 的全部数据，构成跨账户泄露通道。
    // 2026-09-03 default workspace 退役：移除 MVP_DEFAULT_WORKSPACE_ROLE=ADMIN 的
    // 共享 default 绑定 opt-in——default Workspace 行已删除，任何绑定都会违反外键；
    // 单人 MVP 场景统一走个人沙箱（隔离语义一致，无共享租户）。
    let provisionedWorkspaceId: string | undefined
    if (existingMemberships.length === 0) {
      const personalWorkspaceId = `ws-user-${crypto.randomUUID()}`
      await prisma.$transaction([
        prisma.workspace.create({
          data: {
            id: personalWorkspaceId,
            name: `${user.email} 的个人工作区`,
            plan: "free",
            status: "active",
          },
        }),
        prisma.workspaceMember.create({
          data: { workspaceId: personalWorkspaceId, userId: user.id, role: "OWNER" },
        }),
      ])
      provisionedWorkspaceId = personalWorkspaceId
    }
    // 已有独立 workspace（或已有 default 成员）的用户：保持不变，登录后由
    // buildWorkspaceContext 从成员表解析真实 workspaceId，不再强制归入 default。

    // 根治 RBAC 缓存污染：清除该用户的所有 WorkspaceContext 缓存条目
    // —— 防止 DB 重播种 / 角色变更后，5 分钟 TTL 内仍持有旧角色导致写操作被拒
    invalidateWorkspaceCache(user.id)

    // 返回当前用户实际解析到的 workspaceId（优先非共享 workspace）
    // —— 与 buildWorkspaceContext 的解析一致，供前端会话持久化使用
    const resolvedWorkspaceId =
      existingMemberships.find((m) => m.workspaceId !== "default")?.workspaceId
      ?? existingMemberships[0]?.workspaceId
      ?? provisionedWorkspaceId
    if (!resolvedWorkspaceId) {
      // 理论不可达：零成员用户必已在上方供给个人沙箱
      throw new Error("登录供给失败：未能解析用户 workspace")
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
      },
      workspaceId: resolvedWorkspaceId,
      // 邀约闭环：审批通过创建的账号必须改密码才能继续使用
      // 前端检测到此标志后强制跳转 /settings/security?force=1
      mustChangePassword,
      note: existingMemberships.length > 0
        ? `已登录到 workspace ${resolvedWorkspaceId}（角色由 DB 现状决定，不再自动升级）`
        : "已创建个人独立沙箱工作区（数据完全隔离），角色 OWNER",
    });
  } catch (error) {
    console.error("Login API error:", error);
    return NextResponse.json({ error: "登录失败，请稍后重试" }, { status: 500 });
  }
}
