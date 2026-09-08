/**
 * 沙盒状态诊断 API（2026-09-08 蓝端修复 — 问题 2"复查"能力）
 *
 * 用途：真实环境中一键验证两条关键链路是否打通：
 * - Hermes 记忆体系：GET /v{version}/health + /memory/read 只读探测
 * - OpenClaw 接入：Gateway TCP 可达性 + `mcp list --json` + `skills list --json`
 *
 * 返回:
 * - GET /api/runtime/sandbox-status
 * - { success, data: { hermes: {ok, latencyMs, version, memoryRead}, openclaw: {ok, latencyMs, mcpServers, skills}, checkedAt } }
 *
 * 治理对齐（AGENTS.md）：
 * - RBAC：withRBAC MEMBER，workspaceId 从 ctx 取（不信任请求参数）
 * - Fail-safe：所有探测内部捕获异常，绝不抛出；仅日志记录
 * - 审计：read-only 诊断不写 AuditLog（无状态变更，与 /api/health 同级）
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { logger } from "@/lib/logger"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { probeSandboxConnectivity } from "@/lib/server/runtime/runtime-heartbeat-emitter"

export const GET = withRBAC(async (_request: Request, _ctx: WorkspaceContext) => {
  try {
    const result = await probeSandboxConnectivity()

    return NextResponse.json({
      success: true,
      data: result,
    })
  } catch (err) {
    // Fail-safe：探测器自身异常（理论上不会发生，防御性兜底）
    logger.error("[GET /api/runtime/sandbox-status] 探测异常", {
      action: "sandbox_status.probe_failed",
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return NextResponse.json(
      { success: false, error: "沙盒状态探测失败" },
      { status: 500 },
    )
  }
}, "MEMBER")
