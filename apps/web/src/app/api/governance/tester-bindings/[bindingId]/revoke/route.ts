/**
 * POST /api/governance/tester-bindings/[bindingId]/revoke
 * 三域归属：Hermes / Governance —— 撤销单个 TesterWorkspaceBinding。RBAC: ADMIN+
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { revokeTesterBinding } from "@/lib/server/invite/revoke-binding"

const RevokeRequestSchema = z.object({ reason: z.string().optional() }).optional()

export const POST = withRBAC(
  async (request: Request, ctx, routeContext: RouteContext<{ bindingId: string }>) => {
    const { bindingId } = await routeContext.params
    const body = await request.json().catch(() => null)
    const parsed = RevokeRequestSchema.safeParse(body)
    const reason = parsed.success ? parsed.data?.reason : undefined

    const result = await revokeTesterBinding({
      bindingId,
      revokedBy: ctx.userId ?? "system",
      reason,
    })

    if (result.kind === "not-found") {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_FOUND", message: "TesterWorkspaceBinding 不存在" },
        { status: 404 },
      )
    }

    if (result.kind === "already-revoked") {
      return NextResponse.json(
        { success: false, error: "BINDING_ALREADY_REVOKED", message: "Binding 已处于 REVOKED 状态" },
        { status: 409 },
      )
    }

    return NextResponse.json({ success: true, bindingId: result.bindingId }, { status: 200 })
  },
  "ADMIN",
)
