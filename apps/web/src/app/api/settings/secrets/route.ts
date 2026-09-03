/**
 * Secrets API — 加密密钥管理
 * Phase 2: 真实 AES-256-GCM 加密 + Prisma 持久化
 *
 * P0-10 修复：加 withRBAC 包装（GET=VIEWER，POST/DELETE=MEMBER），确保 workspace 成员身份校验
 */
import { NextResponse } from "next/server";
import { listSecrets, createSecret, deleteSecret } from "@/lib/server/settings-service";
import { writeAuditLog } from "@/lib/server/audit";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";

// P0-10 修复：GET 加 RBAC（VIEWER 可查看自己的密钥）
// P0 修复：listSecrets 按 ctx.workspaceId 过滤，防止跨工作空间读取
export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  try {
    const secrets = await listSecrets(ctx.userId, ctx.workspaceId);
    return NextResponse.json(secrets);
  } catch {
    return NextResponse.json({ error: "获取密钥列表失败" }, { status: 500 });
  }
}, "VIEWER");

// P0-10 修复：POST 加 RBAC（MEMBER 可创建密钥）
// P0 修复：workspaceId 从 ctx 取，禁止来自 body（防跨工作空间污名化）
export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const body = await req.json();
    const { name, type, value, scope } = body;
    if (!name || !type || !value) {
      return NextResponse.json({ error: "参数不完整" }, { status: 400 });
    }

    const secret = await createSecret(ctx.userId, {
      name,
      type,
      value,
      scope,
      workspaceId: ctx.workspaceId,
    });

    // 审计留痕
    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "secret.created",
        targetType: "secret",
        targetId: secret.id,
        detail: `创建密钥: ${name}`,
        workspaceId: ctx.workspaceId,
      });
    } catch { /* 审计非致命 */ }

    return NextResponse.json({ success: true, secret });
  } catch (error) {
    console.error("Failed to create secret:", error);
    return NextResponse.json({ error: "创建密钥失败" }, { status: 500 });
  }
}, "ADMIN");

// P0-10 修复：DELETE 加 RBAC；P1 安全修复（2026-09-03）：密钥属治理资产，写入/删除提权为 ADMIN
// P0 修复：deleteSecret 校验 workspaceId 隔离
export const DELETE = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "缺少密钥 ID" }, { status: 400 });

    await deleteSecret(ctx.userId, id, ctx.workspaceId);

    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "secret.deleted",
        targetType: "secret",
        targetId: id,
        detail: "删除密钥",
        workspaceId: ctx.workspaceId,
      });
    } catch { /* 审计非致命 */ }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to delete secret:", error);
    return NextResponse.json({ error: "删除失败" }, { status: 500 });
  }
}, "ADMIN");
