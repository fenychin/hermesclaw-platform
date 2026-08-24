import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"

/**
 * 内容工厂编排前置依赖：Persona / VoiceProfile / RenderProfile
 *
 * 降门槛设计：GET 时若 workspace 缺任一依赖，自动创建默认项——
 *   - Persona 缺失 → script-service 拒绝生成（无 Persona 拒绝）
 *   - VoiceProfile 缺失 → 默认空 consentRef（voice-service 自动降级通用 TTS，符合「缺则降级 TTS」语义）
 *   - RenderProfile 缺失 → shot-service 拒绝生成（无渲染档位拒绝）
 *
 * v2 架构：支持 ?model=<显示名> 按所选模型路由 RenderProfile（配置即路由）：
 *   显示名 slug 化后匹配 render_profiles.model；匹配不到回退最早一条。
 */
export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const ws = ctx.workspaceId
  const { searchParams } = new URL(_req.url)
  const modelSlug = searchParams.get("model")?.trim().toLowerCase().replace(/\s+/g, "-")
  let personas = await prisma.personaProfile.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: "asc" } })
  let voiceProfile = await prisma.voiceProfile.findFirst({ where: { workspaceId: ws }, orderBy: { createdAt: "asc" } })
  let renderProfile = modelSlug
    ? await prisma.renderProfile.findFirst({ where: { workspaceId: ws, model: modelSlug }, orderBy: { createdAt: "asc" } })
    : null
  if (!renderProfile) {
    renderProfile = await prisma.renderProfile.findFirst({ where: { workspaceId: ws }, orderBy: { createdAt: "asc" } })
  }
  const autoCreated: string[] = []

  if (personas.length === 0) {
    personas = [await prisma.personaProfile.create({
      data: {
        id: `persona-${crypto.randomUUID()}`,
        workspaceId: ws,
        type: "founder",
        name: "外贸主理人",
        styleTags: ["专业口播", "场景切入", "数据冲击"],
      },
    })]
    autoCreated.push("persona")
  }

  if (!voiceProfile) {
    voiceProfile = await prisma.voiceProfile.create({
      data: {
        id: `voice-${crypto.randomUUID()}`,
        workspaceId: ws,
        name: "通用 TTS（未配置声音克隆）",
        // consentRef 留空：checkVoiceConsent 判空 → 自动降级通用 TTS
        consentRef: "",
        licenseStatus: "unverified",
        language: "zh-CN",
        quality: "IVC",
      },
    })
    autoCreated.push("voiceProfile")
  }

  if (!renderProfile) {
    renderProfile = await prisma.renderProfile.create({
      data: {
        id: `render-${crypto.randomUUID()}`,
        workspaceId: ws,
        name: "Seedance 标准档",
        provider: "seedance",
        model: "seedance-2.5",
        fallbackChain: ["seedance", "kenburns"],
        unitPrice: 0.5,
        maxCostPerRun: 20,
      },
    })
    autoCreated.push("renderProfile")
  }

  if (autoCreated.length > 0) {
    await writeAuditLog({
      actor: ctx.userId || "system",
      action: AuditAction.GROWTH_PROSPECT_SCORE,
      targetType: "factory-profiles",
      targetId: ws,
      detail: `内容工厂首次使用引导：自动创建默认 ${autoCreated.join("、")}`,
      riskLevel: "low",
      workspaceId: ws,
    })
  }

  return Response.json({
    success: true,
    data: { personas, voiceProfile, renderProfile, autoCreated },
  })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  if (!body.name || !body.type) {
    return Response.json({ success: false, error: "name 与 type 必填" }, { status: 400 })
  }
  const persona = await prisma.personaProfile.create({
    data: {
      id: `persona-${crypto.randomUUID()}`,
      workspaceId: ctx.workspaceId,
      type: body.type,
      name: body.name,
      avatar: body.avatar ?? null,
      styleTags: body.styleTags ?? [],
    },
  })
  return Response.json({ success: true, data: { persona } }, { status: 201 })
}, "MEMBER")
