import { withRBAC } from "@/lib/server/api-handler"
import { toRegistryErrorResponse } from "@/lib/server/capability-registry/registry-service"
import { resolveCapabilities } from "@/lib/server/capability-registry/registry-query"
import { getWorkspaceActivePolicySnapshotVersion } from "@/lib/server/policy-snapshot-service"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const POST = withRBAC(async (request, ctx) => {
  try {
    const body = await request.json()
    const capabilityId = body?.capabilityId
    if (!capabilityId) {
      return Response.json({ success: false, error: "CAPABILITY_VALIDATION_FAILED", message: "capabilityId 必填" }, { status: 400 })
    }
    const policySnapshotVersion = await getWorkspaceActivePolicySnapshotVersion(ctx.workspaceId)
    const result = await resolveCapabilities(
      {
        workspaceId: ctx.workspaceId,
        policySnapshotVersion,
        actorId: ctx.userId,
        taskId: body?.taskId ?? "",
        traceId: body?.traceId ?? "",
      },
      capabilityId,
      body?.caseType,
      { hints: Array.isArray(body?.hints) ? body.hints : [] },
    )
    return Response.json({ success: true, data: result })
  } catch (e) { return err(e) }
}, "VIEWER")
