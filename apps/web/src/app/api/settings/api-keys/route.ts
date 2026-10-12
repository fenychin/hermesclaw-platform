/**
 * API Keys API — API 密钥管理
 * Phase 2: 真实 crypto.randomUUID + bcrypt hash + Prisma 持久化
 *
 * P0-10 修复：加 withRBAC 包装（MEMBER），确保 workspace 成员身份校验
 */
import { NextResponse } from "next/server";
import { listApiKeys, createApiKey, deleteApiKey } from "@/lib/server/settings-service";
import { writeAuditLog } from "@/lib/server/audit";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";

// P0-10 修复：GET 加 RBAC（VIEWER 可查看自己的密钥）
// P0 修复：listApiKeys 按 ctx.workspaceId 过滤，防止跨工作空间读取
export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  try {
    const keys = await listApiKeys(ctx.userId, ctx.workspaceId);
    return NextResponse.json(keys);
  } catch {
    return NextResponse.json({ error: "获取 API 密钥列表失败" }, { status: 500 });
  }
}, "VIEWER");

// P0-10 修复：POST 加 RBAC（MEMBER 可创建密钥）
// P0 修复：workspaceId 从 ctx 取（之前永远为 NULL，导致归属丢失）
export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const body = await req.json();
    const { name, permission, expiresAt } = body;
    if (!name || !permission) {
      return NextResponse.json({ error: "参数不完整" }, { status: 400 });
    }

    const apiKey = await createApiKey(ctx.userId, {
      name,
      permission,
      expiresAt,
      workspaceId: ctx.workspaceId,
    });

    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "api_key.created",
        targetType: "api_key",
        targetId: apiKey.id,
        detail: `创建 API 密钥: ${name}`,
        workspaceId: ctx.workspaceId,
      });
    } catch { /* 审计非致命 */ }

    const { rawKey, ...apiKeyData } = apiKey;

    return NextResponse.json({
      success: true,
      apiKey: {
        ...apiKeyData,
        createdAt: new Date().toISOString().split("T")[0],
        lastUsedAt: "从未",
        expiresAt: expiresAt || "永久",
      },
      rawKey,
    });
  } catch (error) {
    console.error("Failed to create API key:", error);
    return NextResponse.json({ error: "创建 API 密钥失败" }, { status: 500 });
  }
}, "MEMBER");

// P0-10 修复：DELETE 加 RBAC（MEMBER 可删除自己的密钥）
// P0 修复：deleteApiKey 校验 workspaceId 隔离
export const DELETE = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  if (!ctx.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "缺少密钥 ID" }, { status: 400 });

    await deleteApiKey(ctx.userId, id, ctx.workspaceId);

    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "api_key.deleted",
        targetType: "api_key",
        targetId: id,
        detail: "删除 API 密钥",
        workspaceId: ctx.workspaceId,
      });
    } catch { /* 审计非致命 */ }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to delete API key:", error);
    return NextResponse.json({ error: "删除失败" }, { status: 500 });
  }
}, "MEMBER");
