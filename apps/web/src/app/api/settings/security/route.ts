/**
 * Security API — 密码修改 / 设备管理
 * Phase 2: 真实 Prisma 实现（替换旧 mock）
 *
 * H-05 修复：
 *   - 添加 CSRF Origin 校验（change-password / logout-device / logout-all-others 均为写操作）
 *   - 添加速率限制（每用户每分钟 5 次，防暴力枚举 currentPassword）
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { writeAuditLog } from "@/lib/server/audit";
import { buildWorkspaceContext } from "@/lib/workspace";
import { getDefaultInvitePassword } from "@/lib/server/invite/default-password";
import { checkOriginForCsrf } from "@/lib/server/api-handler";
import { rateLimitDistributed } from "@/lib/rate-limit";
import { passwordSchema, validatePasswordStrength } from "@/lib/password-policy";
import { normalizeEmail } from "@orrix/agent-os/event-contracts";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    // 获取活跃的 session 列表（作为设备列表的近似）
    // P3 N-13 修复：移除 sessionToken select —— 敏感字段无意义加载，仅需 id + expires
    const sessions = await prisma.session.findMany({
      where: { userId: session.user.id },
      orderBy: { expires: "desc" },
      select: {
        id: true,
        expires: true,
      },
    });

    const now = new Date();
    const devices = sessions.map((s, i) => {
      const expired = s.expires < now;
      const hoursUntilExpiry = Math.max(0, Math.round((s.expires.getTime() - now.getTime()) / 3600000));
      return {
        id: s.id,
        name: expired ? "已过期设备" : `设备 ${i + 1}`,
        lastActive: expired ? "已过期" : hoursUntilExpiry <= 1 ? "刚刚" : `${hoursUntilExpiry}小时前`,
        current: i === 0,
        expired,
      };
    });

    return NextResponse.json({
      twoFactorEnabled: false, // TODO: 后续接入真实 2FA
      devices: devices.length > 0 ? devices : [{ id: "1", name: "当前设备", lastActive: "刚刚", current: true, expired: false }],
    });
  } catch (error) {
    console.error("Failed to get security info:", error);
    return NextResponse.json({ error: "获取安全信息失败" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  // H-05 修复：CSRF Origin 校验（写操作必须）
  const csrfError = checkOriginForCsrf(req);
  if (csrfError) return csrfError;

  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  // H-05 修复：速率限制（每用户每分钟 5 次，防暴力枚举 currentPassword）
  if (!(await rateLimitDistributed(`security-action:${session.user.id}`, 5, 60_000))) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  try {
    const body = await req.json();
    const { action } = body;

    const ctx = await buildWorkspaceContext(req);

    if (action === "change-password") {
      const { currentPassword, newPassword } = body;
      if (!currentPassword || !newPassword) {
        return NextResponse.json({ error: "请输入当前密码和新密码" }, { status: 400 });
      }
      // H-06 修复：使用统一密码强度校验（至少 8 位 + 大小写字母 + 数字 + 特殊字符）
      const passwordError = validatePasswordStrength(newPassword);
      if (passwordError) {
        return NextResponse.json({ error: passwordError }, { status: 400 });
      }

      // 验证当前密码
      const user = await prisma.user.findUnique({ where: { id: session.user.id } });
      if (!user?.password) {
        return NextResponse.json({ error: "该账户未设置密码" }, { status: 400 });
      }
      const isValid = await bcrypt.compare(currentPassword, user.password);
      if (!isValid) {
        return NextResponse.json({ error: "当前密码不正确" }, { status: 400 });
      }

      // 更新密码 + 清除 mustChangePassword 标志（邀约闭环：首次改密码后解除强制）
      // P3 N-14 修复：统一 bcrypt salt rounds 从环境变量读取（与 register 一致）
      const saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || "10", 10);
      const hashedPassword = await bcrypt.hash(newPassword, saltRounds);
      // C-01 修复：移除 || "orrix123456" 硬编码兜底，仅依赖环境变量 + mustChangePassword 字段
      // 检测是否为初始密码改密：
      //   1. 优先用 mustChangePassword 字段（C-04 后端拦截后此字段必为 true）
      //   2. 回退：环境变量配置了默认密码 且 user.password 仍是默认密码的哈希
      //      （currentPassword 已通过 bcrypt 校验，所以只需确认 user.password == hash(envDefault)）
      const envDefaultPassword = getDefaultInvitePassword();
      const wasUsingDefaultPassword =
        typeof (user as any).mustChangePassword === "boolean"
          ? (user as any).mustChangePassword === true
          : envDefaultPassword
            ? await bcrypt.compare(envDefaultPassword, user.password)
            : false;

      // 尝试清除 mustChangePassword 字段（如 Prisma Client 已更新支持）
      // 否则忽略该字段，仅更新 password
      try {
        await prisma.user.update({
          where: { id: session.user.id },
          data: {
            password: hashedPassword,
            ...(typeof (user as any).mustChangePassword === "boolean"
              ? { mustChangePassword: false }
              : {}),
          },
        });
      } catch {
        // 回退：仅更新 password（Prisma Client 不支持 mustChangePassword 字段）
        await prisma.user.update({
          where: { id: session.user.id },
          data: { password: hashedPassword },
        });
      }

      // 审计留痕
      await writeAuditLog({
        actor: session.user.email || session.user.id,
        action: "password.changed",
        targetType: "user",
        targetId: session.user.id,
        detail: wasUsingDefaultPassword
          ? "邀约用户首次登录后修改初始密码"
          : "用户修改密码",
        workspaceId: ctx.workspaceId,
        riskLevel: "medium",
      });

      // C-02 修复：改密码后失效所有旧 Session（OWASP 推荐）
      // —— 防止旧 session 被劫持继续访问，强制用户用新密码重新登录
      // —— 特别重要：从初始密码改密时，初始密码可能已被多人知晓
      //    必须确保所有已签发的 session 立即失效
      try {
        const deletedSessions = await prisma.session.deleteMany({
          where: { userId: session.user.id },
        });
        if (deletedSessions.count > 0) {
          await writeAuditLog({
            actor: session.user.email || session.user.id,
            action: "user.session.invalidated_after_password_change",
            targetType: "Session",
            targetId: session.user.id,
            detail: `密码变更后失效 ${deletedSessions.count} 个旧 session`,
            workspaceId: ctx.workspaceId,
            riskLevel: "medium",
            contextSnapshot: {
              deletedCount: deletedSessions.count,
              wasUsingDefaultPassword,
            },
          });
        }
      } catch (sessionErr) {
        console.error("[security] 失效旧 session 失败（不阻塞改密码）:", sessionErr);
      }

      // 邀约闭环数据链修复：首次改密码后，更新对应的 InviteToken 状态为 REDEEMED
      // M-08 修复：改用条件 updateMany，原子操作 + 覆盖所有 ISSUED token（非仅最新一个）
      // —— 避免并发改密码重复更新 + 避免遗漏多个 ISSUED token
      if (wasUsingDefaultPassword) {
        try {
          // normalizeEmail 确保与 token.email（已 normalize）一致
          const normalizedEmail = normalizeEmail(user.email);
          const result = await prisma.inviteToken.updateMany({
            where: { email: normalizedEmail, status: "ISSUED" },
            data: {
              status: "REDEEMED",
              redeemedAt: new Date(),
              redeemedByUserId: session.user.id,
            },
          });
          if (result.count > 0) {
            console.info(`[security] 已将 ${result.count} 个 InviteToken 标记为 REDEEMED`);
          }
        } catch (tokenErr) {
          console.error("[security] 更新 InviteToken 状态失败（不阻塞改密码）:", tokenErr);
        }
      }

      return NextResponse.json({
        success: true,
        message: "密码更新成功",
        // C-02 修复：后端已删除所有旧 session，必须重新登录
        // —— 无论是否为初始密码改密，都强制重新登录（OWASP 推荐）
        mustRelogin: true,
      });
    }

    if (action === "logout-device") {
      const { deviceId } = body;
      if (!deviceId) {
        return NextResponse.json({ error: "请指定设备" }, { status: 400 });
      }
      // 删除指定 session
      const deleted = await prisma.session.deleteMany({
        where: { id: deviceId, userId: session.user.id },
      });
      // P0-H3 修复：强制登出他人 session 是安全敏感写操作，必须写审计
      if (deleted.count > 0) {
        await writeAuditLog({
          actor: session.user.email || session.user.id,
          action: "user.session.logout_device",
          targetType: "Session",
          targetId: deviceId,
          detail: `强制登出设备: ${deviceId}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
          contextSnapshot: { deviceId, deletedCount: deleted.count },
        });
      }
      return NextResponse.json({ success: true, message: "设备已被成功强制登出" });
    }

    if (action === "logout-all-others") {
      // P3 N-12 修复：校验 currentDeviceId 必须存在
      // —— 原逻辑 body.currentDeviceId 为 undefined 时，NOT 子句退化为空
      // —— 导致 deleteMany 删除所有 session（含当前），用户立即被登出（自我 DoS）
      if (!body.currentDeviceId) {
        return NextResponse.json({ error: "请指定当前设备 ID" }, { status: 400 });
      }
      // 删除除当前外的所有 session
      const deleted = await prisma.session.deleteMany({
        where: {
          userId: session.user.id,
          NOT: { id: body.currentDeviceId },
        },
      });
      // P0-H3 修复：批量强制登出是安全敏感写操作，必须写审计
      if (deleted.count > 0) {
        await writeAuditLog({
          actor: session.user.email || session.user.id,
          action: "user.session.logout_all_others",
          targetType: "Session",
          targetId: session.user.id,
          detail: `强制登出所有其他设备: ${deleted.count} 个 session`,
          workspaceId: ctx.workspaceId,
          riskLevel: "high",
          contextSnapshot: { deletedCount: deleted.count, currentDeviceId: body.currentDeviceId },
        });
      }
      return NextResponse.json({ success: true, message: "已成功登出所有其他设备" });
    }

    return NextResponse.json({ error: "未知操作" }, { status: 400 });
  } catch (error) {
    console.error("Security action failed:", error);
    return NextResponse.json({ error: "操作失败，请重试" }, { status: 500 });
  }
}
