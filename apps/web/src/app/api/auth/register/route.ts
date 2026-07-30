import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { passwordSchema } from "@/lib/password-policy";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { hashToken, fingerprintEmail } from "@/lib/server/invite/token-hash";
import { normalizeEmail } from "@hermesclaw/event-contracts";
import { AuditAction } from "@hermesclaw/event-contracts";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma-v3/client";

// 邀约注册制：注册 API 强制要求有效邀约 token
//   - inviteToken 必填（raw token，sha256 哈希后比对 tokenHash）
//   - token 必须存在 + status=ISSUED + 未过期
//   - campaign.status=ACTIVE
//   - 注册 email 必须与 token.email 严格一致（normalize 后比较）
//   - 注册 API 不消费 token（不调 redeemTransaction），让用户注册后跳回
//     /invite/redeem?token=xxx 由 redeem API 完成六步事务，避免双重消费
const registerSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
  // P3 N-01 修复：使用 passwordSchema 强制密码强度（8位+大小写+数字+特殊字符）
  // —— 原仅 min(6) 允许弱密码注册，与 reset-password / settings/security 不一致
  password: passwordSchema,
  confirmPassword: z.string(),
  turnstileToken: z.string().optional(),
  inviteToken: z.string().min(20, "邀约 token 无效"),
}).refine((data) => data.password === data.confirmPassword, {
  message: "两次输入的密码不一致",
  path: ["confirmPassword"],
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

/**
 * 邀约 token 前置校验：返回 { ok: true; tokenRow } 或 { ok: false; error }
 * 与 /api/governance/invite-tokens/redeem 校验逻辑一致，但 register 不消费 token。
 */
async function validateInviteToken(rawToken: string, email: string) {
  const tokenHash = hashToken(rawToken);
  const tokenRow = await prisma.inviteToken.findUnique({
    where: { tokenHash },
    include: {
      campaign: {
        select: { campaignId: true, workspaceId: true, status: true, expiresAt: true },
      },
    },
  });

  if (!tokenRow) {
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  if (tokenRow.status !== "ISSUED") {
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  if (tokenRow.expiresAt.getTime() <= Date.now()) {
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  if (tokenRow.campaign.status !== "ACTIVE") {
    // P3 N-05 修复：统一错误消息防 token 枚举（原返回不同消息泄露 token 有效性）
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  if (tokenRow.campaign.expiresAt.getTime() < Date.now()) {
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  if (normalizeEmail(tokenRow.email) !== normalizeEmail(email)) {
    // P3 N-05 修复：email 不匹配也返回统一消息，防止攻击者通过不同错误消息判断 token 有效性
    return { ok: false as const, error: "INVITE_INVALID_OR_EXPIRED", message: "邀约链接无效或已过期" };
  }
  return { ok: true as const, tokenRow };
}

export async function POST(req: NextRequest) {
  try {
    // Rate limit: 每分钟 3 次注册尝试（防批量注册）
    // H-02/H-03 修复：使用 getClientIp 防 IP 伪造 + rateLimitDistributed 支持多实例
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`register:${ip}`, 3, 60_000))) {
      return NextResponse.json({ error: "注册请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();

    // Zod 数据格式校验
    const validation = registerSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { email, password, turnstileToken, inviteToken } = validation.data;

    // 邀约注册制：强制校验邀约 token（在 Turnstile 之前，避免无效邀约消耗人机验证配额）
    const inviteCheck = await validateInviteToken(inviteToken, email);
    if (!inviteCheck.ok) {
      // 审计：邀约校验失败
      try {
        await createAuditEntry({
          workspaceId: "system",
          actor: email,
          action: AuditAction.INVITE_TOKEN_REDEEM,
          targetType: "InviteToken",
          targetId: "register-reject",
          detail: `注册拒绝: reason=${inviteCheck.error}`,
          riskLevel: "medium",
          triggeredBy: "user",
          contextSnapshot: {
            emailFingerprint: fingerprintEmail(email),
            reason: inviteCheck.error,
          },
        });
      } catch {
        // 审计失败不阻断主流程
      }
      return NextResponse.json({ error: inviteCheck.message }, { status: 403 });
    }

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

    // 检查邮箱冲突
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      return NextResponse.json({ error: "该邮箱已被注册" }, { status: 400 });
    }

    // 密码哈希（salt rounds 可通过 BCRYPT_SALT_ROUNDS 环境变量配置，默认 10）
    const saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || "10", 10);
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // 数据隔离修复：每个新用户拥有独立 workspace（不共享 admin 数据）
    //   - 不再 hardcode 加入 "default" workspace（避免新用户看到 admin 全部数据）
    //   - 新用户获得独立 workspace，kind=STANDARD，id 以 ws-user- 前缀标识用户归属
    //   - 作为 OWNER 加入新 workspace（保留原 user.role 字段的语义）
    //   - admin / 老用户的 default workspace 关系由 seed-workspace.ts 独立维护，不动
    const defaultRole = process.env.DEFAULT_USER_ROLE || "member"
    const userWorkspaceKind = "STANDARD"
    let userWorkspaceId = ""

    // 写入数据库（含独立 workspace + workspace member）
    const user = await prisma.$transaction(async (tx) => {
      // 1. 创建用户
      const created = await tx.user.create({
        data: {
          email,
          password: hashedPassword,
          role: defaultRole,
        },
      })

      // 2. 为新用户创建独立 workspace（物理隔离）
      userWorkspaceId = `ws-user-${created.id}`
      try {
        await tx.workspace.create({
          data: {
            id: userWorkspaceId,
            name: `${email} 的个人工作区`,
            plan: "free",
            kind: userWorkspaceKind,
            automationLevel: "L1",
            status: "active",
          },
        })
      } catch (err: any) {
        // 唯一冲突（极小概率，二次注册场景）→ 跳过创建
        if (err?.code !== "P2002") throw err
      }

      // 3. 创建 WorkspaceMember（绑定 userId → 自己的 workspace，不动 default）
      try {
        await tx.workspaceMember.create({
          data: {
            workspaceId: userWorkspaceId,
            userId: created.id,
            role: "OWNER", // 自己是自己 workspace 的 OWNER
          },
        })
      } catch (err: any) {
        // 已存在（unique conflict）→ 跳过；常见的二次注册情况
        if (err?.code !== "P2002") throw err
      }

      // 4. 给新用户 workspace 注入一份最基础的引导包
      try {
        await seedUserOnboardingInTx(tx, userWorkspaceId, created.id, email)
      } catch (seedErr) {
        // seed 失败不应阻断注册主流程
        console.error("[register] seedUserOnboardingInTx failed:", seedErr)
      }

      return created
    })

    // 注册成功审计
    try {
      await createAuditEntry({
        workspaceId: "system",
        actor: email,
        action: AuditAction.INVITE_TOKEN_REDEEM,
        targetType: "InviteToken",
        targetId: inviteCheck.tokenRow.tokenId,
        detail: `邀约注册成功: campaignId=${inviteCheck.tokenRow.campaignId}`,
        riskLevel: "low",
        triggeredBy: "user",
        contextSnapshot: {
          emailFingerprint: fingerprintEmail(email),
          campaignId: inviteCheck.tokenRow.campaignId,
        },
      });
    } catch {
      // 审计失败不阻断主流程
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
      },
      workspaceId: userWorkspaceId,
      // 提示前端：注册成功后跳回 redeem 页完成兑换（前端需保留 inviteToken）
      redeemUrl: `/invite/redeem?token=${encodeURIComponent(inviteToken)}`,
      note: "邀约注册制：注册成功，请继续完成邀约兑换",
    });
  } catch (error) {
    console.error("Register API error:", error);
    return NextResponse.json({ error: "注册失败，请稍后重试" }, { status: 500 });
  }
}

/**
 * 新用户引导包 Seed —— 物理隔离后的新用户不能看到 admin 任何数据，
 * 注入最基础的 1 个示例 Agent + 1 个示例 Workflow 避免空白体验。
 *
 * 三域归属：Hermes / Onboarding（注册流程伴生）
 *
 * 设计原则：
 *   - 不引入 connector（避免新用户消耗 budget 或触发未授权 connector.execute 审计）
 *   - 不引入 scenario / knowledge / market intelligence（避免 industry pack 误注入）
 *   - Agent 标识化来源为 "onboarding"（前端可识别为引导内容，可隐藏或提示删除）
 *   - 全部在调用方的事务 tx 内执行，失败回滚不影响 User/Workspace 已写入
 */
async function seedUserOnboardingInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  email: string,
): Promise<void> {
  // 1. 引导 Agent —— 一个简单问候 agent
  const onboardingAgentId = `agent-onboarding-${userId}`
  try {
    await tx.agent.create({
      data: {
        id: onboardingAgentId,
        workspaceId,
        name: "欢迎助手",
        role: "onboarding",
        description: `新用户引导助手，可与你打个招呼并介绍本工作区是物理隔离的（用户：${email}）。`,
        category: "[]",
        bindSkills: "[]",
        bindConnectors: "[]",
        source: "onboarding",
        memoryPermission: "read",
        harnessVersion: "v1.0.0",
        automationLevel: "L1",
        canDo: '["greet", "introduce_workspace"]',
        cannotDo: '["send_email", "modify_data", "connect_external"]',
        statsJson: "{}",
      },
    })
  } catch (err: any) {
    if (err?.code !== "P2002") throw err
  }

  // 2. 引导 Workflow —— 一个最小可用的问候工作流（不挂任何 connector）
  const onboardingWorkflowId = `workflow-onboarding-${userId}`
  try {
    await tx.workflow.create({
      data: {
        id: onboardingWorkflowId,
        workspaceId,
        name: "新人问候流",
        description: "点击运行即可让「欢迎助手」向你打一个招呼。",
        status: "active",
        nodes: JSON.stringify([
          { id: "start", type: "start", label: "开始" },
          {
            id: "greet",
            type: "agent",
            label: "欢迎助手",
            agentId: onboardingAgentId,
            input: "请用一句话欢迎我加入这个独立工作区。",
          },
          { id: "end", type: "end", label: "结束" },
        ]),
        edges: JSON.stringify([
          { from: "start", to: "greet" },
          { from: "greet", to: "end" },
        ]),
      },
    })
  } catch (err: any) {
    if (err?.code !== "P2002") throw err
  }
}
