/**
 * 深度研究输出机密防护（AGENTS.md §6.7.3-2，2026-11-12 复核补全）
 *
 * 背景：深度研究是跨语言通道（Python research-service 产出 → TS 路由薄壳透传前端）。
 * Python 侧已在全部 LLM 调用点注入机密防护指令（system prompt 层，需重新部署生效）；
 * 本模块在 TS 出口侧补第二道防线——报告落给前端前过 checkConfidentialLeak 过滤层，
 * 与 Next 应用同步部署即生效，不依赖 Python 服务发版。
 *
 * 消费方：
 *   - /api/search/deep-research（非流式 JSON 响应，过滤 synthesis）
 *   - /api/search/research/stream（SSE 代理，过滤 aggregator_done.synthesis 帧）
 *
 * 三域边界：Hermes 路由薄壳内的输出治理，不侵入 Python 执行域协议。
 */
import { checkConfidentialLeak } from "@/lib/server/confidential-output-filter"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

/** 机密防护命中时的统一拒绝话术（不回传命中细节，避免二次泄露） */
export const RESEARCH_CONFIDENTIAL_REFUSAL =
  "该部分内容涉及系统内部信息，为保持安全边界已在研究报告中省略。如需了解系统配置，请前往治理控制台或联系 Workspace OWNER。"

/** 防护命中时的审计留痕（fire-and-forget，不阻断研究交付） */
export function auditResearchLeakBlocked(params: {
  workspaceId: string
  channel: "deep_research_json" | "research_stream_sse"
  reason?: string
  matchedPattern?: string
  contentLength: number
}): void {
  void writeAuditLog({
    actor: "system:research-proxy",
    action: "dialog.confidential.leak.blocked",
    targetType: "search_report",
    targetId: params.channel,
    riskLevel: "high",
    workspaceId: params.workspaceId,
    detail: `深度研究输出疑似机密泄露已拦截（通道: ${params.channel}）。原因: ${params.reason}，匹配模式: ${params.matchedPattern}`,
    contextSnapshot: {
      channel: params.channel,
      reason: params.reason,
      matchedPattern: params.matchedPattern,
      contentLength: params.contentLength,
    },
  }).catch((err) => {
    logger.error("[research-guard] dialog.confidential.leak.blocked 审计写入失败", {
      error: err instanceof Error ? err.message : String(err),
    })
  })
}

/** 报告文本出口过滤：命中即替换为统一拒绝话术并审计 */
export function guardResearchSynthesis(
  synthesis: string,
  params: { workspaceId: string; channel: "deep_research_json" | "research_stream_sse" },
): string {
  if (!synthesis) return synthesis
  const leak = checkConfidentialLeak(synthesis)
  if (!leak.blocked) return synthesis
  logger.warn("[research-guard] 深度研究报告被机密防护过滤层拦截", {
    channel: params.channel,
    reason: leak.reason,
    matchedPattern: leak.matchedPattern,
    contentLength: synthesis.length,
  })
  auditResearchLeakBlocked({
    workspaceId: params.workspaceId,
    channel: params.channel,
    reason: leak.reason,
    matchedPattern: leak.matchedPattern,
    contentLength: synthesis.length,
  })
  return RESEARCH_CONFIDENTIAL_REFUSAL
}

/**
 * SSE 帧级过滤器（供 /api/search/research/stream 的字节泵使用）。
 *
 * Python 端帧格式固定为 `id: N\ndata: {json}\n\n`（或无 id 的 `data: {json}\n\n`，
 * json 单行、内部换行已转义），故按 \n\n 分帧安全。仅重写 aggregator_done 的
 * synthesis 字段；其余帧（plan_ready/source_found/sub_query_done/done/error/ping）
 * 原样透传，保持 Last-Event-ID 续传协议不变。
 */
export function createResearchSseFilter(params: { workspaceId: string }) {
  const filterFrame = (frame: string): string => {
    const lines = frame.split("\n")
    const idLine = lines.find((l) => l.startsWith("id: "))
    const dataLine = lines.find((l) => l.startsWith("data: "))
    if (!dataLine) return frame
    let payload: unknown
    try {
      payload = JSON.parse(dataLine.slice(5).trim())
    } catch {
      return frame // 非 JSON 帧（心跳等）原样透传
    }
    const p = payload as { event?: string; synthesis?: unknown }
    if (p?.event !== "aggregator_done" || typeof p.synthesis !== "string") return frame
    const guarded = guardResearchSynthesis(p.synthesis, { workspaceId: params.workspaceId, channel: "research_stream_sse" })
    if (guarded === p.synthesis) return frame
    p.synthesis = guarded
    const rebuilt = (idLine ? `${idLine}\n` : "") + "data: " + JSON.stringify(payload)
    return rebuilt
  }

  // 残余缓冲：SSE 帧以 \n\n 结尾，一块 chunk 可能截断在帧中间，残余留到下一块拼接
  let buffer = ""

  /** 处理一段上游字节文本，返回待发往下游的文本（可为空串） */
  return (chunkText: string, isFinal: boolean): string => {
    buffer += chunkText
    const frames: string[] = []
    let idx: number
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      frames.push(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 2)
    }
    if (isFinal && buffer.length > 0) {
      // 收尾：残余不完整帧按完整帧处理（Python 正常不会留下；防御性兜底）
      frames.push(buffer)
      buffer = ""
    }
    if (frames.length === 0) return ""
    return frames.map(filterFrame).join("\n\n") + "\n\n"
  }
}
