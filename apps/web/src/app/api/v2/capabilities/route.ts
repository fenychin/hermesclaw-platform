import { withRBAC } from "@/lib/server/api-handler"
import {
  registerContract,
  registerImplementation,
  buildGovernanceContext,
  toRegistryErrorResponse,
} from "@/lib/server/capability-registry/registry-service"
import { listCapabilities } from "@/lib/server/capability-registry/registry-query"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

export const GET = withRBAC(async (request, ctx) => {
  try {
    const q = new URL(request.url).searchParams
    return Response.json({
      success: true,
      data: await listCapabilities(
        { workspaceId: ctx.workspaceId, policySnapshotVersion: "" },
        {
          domain: q.get("domain") || undefined,
          intentTag: q.get("intentTag") || undefined,
          caseType: q.get("caseType") || undefined,
          lifecycle: q.get("lifecycle") || undefined,
          capabilityId: q.get("capabilityId") || undefined,
        },
      ),
    })
  } catch (e) { return err(e) }
}, "VIEWER")

export const POST = withRBAC(async (request, ctx) => {
  try {
    const body = await request.json()
    if (body?.kind !== "contract" && body?.kind !== "implementation") {
      return Response.json({ success: false, error: "CAPABILITY_VALIDATION_FAILED", message: "kind 必须为 contract 或 implementation" }, { status: 400 })
    }
    const { kind, ...payload } = body
    const gctx = await buildGovernanceContext({ workspaceId: ctx.workspaceId, actorId: ctx.userId, role: ctx.role })
    const result = kind === "contract" ? await registerContract(gctx, payload) : await registerImplementation(gctx, payload)
    return Response.json({ success: true, data: result })
  } catch (e) { return err(e) }
}, "ADMIN")
