import { withRBAC } from "@/lib/server/api-handler"
import { deconstructReference } from "@/lib/server/growth/reference-service"
import { type DeconstructResult } from "@/lib/server/growth/pack-contract-types"

/**
 * SIMULATED 反拆产物（ADR-001 D6：开发环境回执 simulated=true）。
 * 真实环境由 OpenClaw FFmpeg/STT/多模态 LLM 产出后经 body.deconstruct 传入（CC-12）；
 * 此 fallback 仅保证编排链路在无 OpenClaw 时可端到端跑通（结构合法、transcript 非空）。
 */
function buildSimulatedDeconstruct(sourceUrl: string): DeconstructResult {
  const seed = sourceUrl.length
  return {
    hookTypes: ["反常识开场", "数据冲击", "场景切入"],
    shotRhythm: [2, 3, 4, 3, 2].map((n) => n + (seed % 3)),
    subtitleStyle: "大字居中+关键词高亮",
    bgmEmotion: "轻快节奏",
    ctaPattern: "评论区置顶+主页链接",
    coverElements: ["产品特写", "利益点大字", "对比箭头"],
    transcript: [
      { start: 0, end: 2, text: "钩子：把最常见的误区抛出来" },
      { start: 2, end: 5, text: "痛点场景：用户真实困扰" },
      { start: 5, end: 9, text: "产品方案：一图看懂用法" },
      { start: 9, end: 12, text: "证据：前后对比与数据" },
      { start: 12, end: 15, text: "CTA：点击评论区了解同款" },
    ],
  }
}

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await deconstructReference(ctx.workspaceId, ctx.userId || "system", {
    sourceUrl: body.sourceUrl,
    licenseNote: body.licenseNote ?? "",
    deconstruct: body.deconstruct ?? buildSimulatedDeconstruct(body.sourceUrl ?? "simulated"),
    workflowRunId: body.workflowRunId ?? null,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
