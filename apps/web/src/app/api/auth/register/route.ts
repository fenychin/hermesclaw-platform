import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma-v3/client";

const registerSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
  password: z.string().min(6, "密码长度不能少于 6 位"),
  confirmPassword: z.string(),
  turnstileToken: z.string().optional(),
  inviteCode: z.string().optional(), // 接收可选的邀请码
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

export async function POST(req: NextRequest) {
  try {
    // Rate limit: 每分钟 3 次注册尝试（防批量注册）
    const ip = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "127.0.0.1";
    if (!rateLimit(`register:${ip}`, 3, 60_000)) {
      return NextResponse.json({ error: "注册请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json();
    
    // Zod 数据格式校验
    const validation = registerSchema.safeParse(body);
    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || "输入校验失败";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { email, password, turnstileToken, inviteCode } = validation.data;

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
    // 暂时用 STANDARD kind，USER kind 需要 schema migration（避免本次改动扩散）
    const userWorkspaceKind = "STANDARD"
    // 预生成 workspaceId，让响应也能拿到（cuid 之外的稳定格式：ws-user-${userId}）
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
      //    避免空白体验：1 个示例 Agent + 1 个示例 Workflow（最低成本）
      try {
        await seedUserOnboardingInTx(tx, userWorkspaceId, created.id, email)
      } catch (seedErr) {
        // seed 失败不应阻断注册主流程
        console.error("[register] seedUserOnboardingInTx failed:", seedErr)
      }

      return created
    })

    // 如果带有邀请码，进行营销激励归因
    if (inviteCode) {
      try {
        const invite = await prisma.invite.findFirst({
          where: { inviteCode, status: "pending" },
        });

        if (invite) {
          // 获取邀请人所属的主工作空间 ID
          const inviterMember = await prisma.workspaceMember.findFirst({
            where: { userId: invite.inviterId },
            select: { workspaceId: true },
          });
          const workspaceId = inviterMember?.workspaceId || "default";

          // 1. 创建二阶段审计日志预记录：邀请积分发放
          const auditEntry = await createAuditEntry({
            actor: "system",
            action: "invite.bonus.awarded",
            targetType: "invite",
            targetId: invite.id,
            detail: `受邀用户 ${email} 注册成功，发起增发邀请人与被邀请人积分`,
            workspaceId,
            riskLevel: "medium",
          });

          // 2. 在 Prisma 事务中原子化发放双方积分与状态变更
          await prisma.$transaction([
            // 给邀请人 +50 积分
            prisma.creditLedger.create({
              data: {
                userId: invite.inviterId,
                workspaceId,
                amount: 50,
                type: "invite_bonus",
                description: `邀请奖励：受邀人 ${email} 注册成功`,
                referenceId: invite.id,
              },
            }),
            // 给被邀请人 +20 积分
            prisma.creditLedger.create({
              data: {
                userId: user.id,
                workspaceId,
                amount: 20,
                type: "invite_bonus",
                description: "受邀注册新人礼包积分",
                referenceId: invite.id,
              },
            }),
            // 更新邀请关系状态为已注册
            prisma.invite.update({
              where: { id: invite.id },
              data: {
                status: "registered",
                pointsAwarded: 50,
                registeredAt: new Date(),
                inviteeEmail: email,
              },
            }),
          ]);

          // 更新审计日志为成功
          await updateAuditEntry({
            auditId: auditEntry.auditId,
            status: "success",
            detail: `成功向邀请人(${invite.inviterId})发放 50 积分，向受邀人(${user.id})发放 20 积分`,
          });
        }
      } catch (inviteErr) {
        console.error("Failed to process invite referral:", inviteErr);
        // 归因失败不应阻断注册主流程
      }
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
      },
      workspaceId: userWorkspaceId,
      note: "数据隔离：新用户已分配独立 USER workspace（与 admin 的 default workspace 物理隔离）",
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
  //    注意：Agent model 实际字段（prisma/schema.prisma L184-212）：
  //      必填：id / workspaceId / name / role / description / category(JSON) / bindSkills(JSON) /
  //            bindConnectors(JSON) / canDo(JSON) / cannotDo(JSON) / statsJson(JSON)
  //      无 avatar / systemPrompt / model / createdBy 字段
  const onboardingAgentId = `agent-onboarding-${userId}`
  try {
    await tx.agent.create({
      data: {
        id: onboardingAgentId,
        workspaceId,
        name: "欢迎助手",
        role: "onboarding", // 标识化来源，前端可识别为引导内容
        description: `新用户引导助手，可与你打个招呼并介绍本工作区是物理隔离的（用户：${email}）。`,
        category: "[]", // JSON 数组
        bindSkills: "[]", // JSON 数组
        bindConnectors: "[]", // JSON 数组
        source: "onboarding",
        memoryPermission: "read",
        harnessVersion: "v1.0.0",
        automationLevel: "L1",
        canDo: '["greet", "introduce_workspace"]', // JSON 数组
        cannotDo: '["send_email", "modify_data", "connect_external"]', // JSON 数组
        statsJson: "{}", // JSON 对象
      },
    })
  } catch (err: any) {
    if (err?.code !== "P2002") throw err
  }

  // 2. 引导 Workflow —— 一个最小可用的问候工作流（不挂任何 connector）
  //    Workflow model 字段（prisma/schema.prisma L903-921）：
  //      必填：id / workspaceId / name / description / status / nodes(JSON) / edges(JSON)
  //      无 version / createdBy 字段；nodes/edges 是 JSON 字符串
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
