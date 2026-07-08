/**
 * POST /api/harness/proposals/[id]/rollback — 已禁用
 *
 * 该端点已临时禁用，统一迁移至 /api/rollbacks。
 * 所有回滚操作必须通过 /api/rollbacks 走 manual-rollback-service，
 * 确保 writeAuditLog、ApprovalCheckpoint 与 executeRollback 治理链路完整。
 *
 * 参见 AGENTS.md §4.5.1 与 C.11.4 需立即关闭的功能开关/路由。
 */
import { NextResponse } from "next/server";

export async function POST(): Promise<Response> {
  return NextResponse.json(
    {
      success: false,
      error: "该端点已禁用，请使用 POST /api/rollbacks 并传入 canaryId、reason、confirm=true",
    },
    { status: 410 },
  );
}
