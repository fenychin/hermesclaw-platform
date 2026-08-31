"use client"

/**
 * 深度研究报告「折叠卡片」消息载荷
 *
 * 背景（2026-08-30 持久化修复）：
 * 深研右栏 HTML 报告只存内存，刷新/重新打开对话后消失。为让报告"可找回"，
 * 在推送到对话的报告消息里嵌入一个特殊 fenced code block（language=research-report-card），
 * 内容为 base64 编码的 JSON 载荷，包含恢复报告所需的全部元数据。
 * 渲染端（streamdown-renderer）识别到该代码块时改为渲染 <ResearchReportCard />，
 * 点击卡片即可调用 store.restoreFromReport() 重建会话并再次打开右栏报告。
 *
 * 选 base64 而非裸 JSON：markdown synthesis 含换行/反引号/引号，直接塞进
 * ``` 代码块会破坏围栏或 JSON 结构；base64 是纯 ASCII，无歧义、可安全往返。
 */

export const REPORT_CARD_LANG = "research-report-card"

export interface ResearchReportCardPayload {
  topic: string
  language?: string
  industryId?: string
  model?: string
  sourceUrls: string[]
  synthesis: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function encodeReportPayload(payload: ResearchReportCardPayload): string {
  const json = JSON.stringify(payload)
  return bytesToBase64(new TextEncoder().encode(json))
}

export function decodeReportPayload(b64: string): ResearchReportCardPayload | null {
  try {
    const json = new TextDecoder().decode(base64ToBytes(b64))
    const parsed = JSON.parse(json) as Record<string, unknown>
    if (
      !parsed ||
      typeof parsed.topic !== "string" ||
      typeof parsed.synthesis !== "string" ||
      !Array.isArray(parsed.sourceUrls)
    ) {
      return null
    }
    return {
      topic: parsed.topic,
      language: typeof parsed.language === "string" ? parsed.language : undefined,
      industryId: typeof parsed.industryId === "string" ? parsed.industryId : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
      sourceUrls: parsed.sourceUrls.filter((u): u is string => typeof u === "string"),
      synthesis: parsed.synthesis,
    }
  } catch {
    return null
  }
}

/** 返回可用于推送到对话消息的完整卡片代码块（追加在报告末尾/开头） */
export function buildReportCardBlock(payload: ResearchReportCardPayload): string {
  return "```" + REPORT_CARD_LANG + "\n" + encodeReportPayload(payload) + "\n```"
}
