/**
 * 我的产物 / 个人资产库 —— 交付物抽取与沉淀服务（2026-11-03）
 *
 * 对话框（chat）assistant 回复中带完整 HTML 文档代码围栏（```html ...```）时，
 * 在消息落库后自动抽取并保存为工作空间级 DeliverableArtifact，
 * 供「知识中心 → 我的产物」浏览、预览与下载。
 *
 * 设计约束：
 * - Fail-safe：抽取/落库失败只记日志，绝不阻断消息持久化主链路；
 * - 幂等：同一 messageId 只沉淀一次（以 messageId 唯一判重）；
 * - 只沉淀「完整 HTML 文档」（含 <!DOCTYPE 或 <html 标记的围栏），
 *   避免把普通 html 片段代码块误存为资产；
 * - 截断救捞（2026-11-03）：输出被 max_tokens 截断导致围栏未闭合时，
 *   做最小收尾修复（补 </body></html>、去半标签）后仍沉淀，metadata.repaired 标记。
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

/** 从围栏语言判断产物类型的信号词 */
const PPT_SIGNAL = /ppt|slide|deck|演示|幻灯|guizang/i;
const REPORT_SIGNAL = /report|报告|研究|调研|brief/i;

/** 判定「完整 HTML 文档」的最小标记 */
const HTML_DOC_MARKER = /<!DOCTYPE\s+html|<html[\s>]/i;

/** 闭合围栏（完整输出） */
const CLOSED_FENCE = /```([a-zA-Z0-9]*)\r?\n([\s\S]*?)```/g;
/** 未闭合围栏（输出被 max_tokens 截断：```html 开头直到文本末尾仍无闭合；容许语言标记后尾随空白） */
const OPEN_FENCE_AT_END = /```html[ \t]*\r?\n([\s\S]+)$/i;

function classifyKind(lang: string, body: string): ExtractedDeliverable["kind"] {
  return PPT_SIGNAL.test(body) || PPT_SIGNAL.test(lang)
    ? "ppt"
    : REPORT_SIGNAL.test(body)
      ? "report"
      : "document";
}

/**
 * 截断 HTML 的最小收尾修复（救捞，非重建）：
 * - 去掉末尾被切断的半个标签（最后一个 '<' 之后没有 '>'）；
 * - 补齐缺失的 </body></html> 闭合标签。浏览器对未闭合子标签有自动恢复能力，
 *   修复后文档可正常打开（尾部页可能缺失，主体完整可读）。
 * 不满足「HTML 文档」最小标记时返回 null（不把纯片段误存为资产）。
 */
function salvageTruncatedHtml(raw: string): string | null {
  if (!HTML_DOC_MARKER.test(raw)) return null;
  let s = raw.trimEnd();
  const lastLt = s.lastIndexOf("<");
  if (lastLt > s.lastIndexOf(">")) s = s.slice(0, lastLt);
  if (!/<\/body>/i.test(s)) s += "\n</body>";
  if (!/<\/html>/i.test(s)) s += "\n</html>";
  return s;
}

export interface ExtractedDeliverable {
  /** 围栏内的完整 HTML 文本 */
  content: string;
  kind: "ppt" | "report" | "document";
  title: string;
  /** true = 来自被截断的未闭合围栏，已做最小收尾修复（尾部页缺失，主体可读） */
  repaired?: boolean;
}

/**
 * 从 assistant 回复文本中抽取「完整 HTML 文档」围栏。
 * 只取第一个完整 HTML 文档（一次交付通常只有一份主文档）。
 */
export function extractDeliverableFromAssistantText(
  text: string,
  fallbackTitle: string,
): ExtractedDeliverable | null {
  if (!text || !text.includes("```")) return null;

  // 遍历全部围栏，取第一个「完整 HTML 文档」（回复里可能有普通代码块在前）
  const fence = new RegExp(CLOSED_FENCE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = fence.exec(text)) !== null) {
    const lang = (match[1] || "").toLowerCase();
    const body = match[2].trim();
    if (!body) continue;

    // 只收集完整 HTML 文档（<!DOCTYPE / <html 标记），普通 html 片段不沉淀
    if (!HTML_DOC_MARKER.test(body)) continue;

    return { content: body, kind: classifyKind(lang, body), title: deriveTitle(body, fallbackTitle) };
  }

  // 救捞（2026-11-03）：全部闭合围栏都不是 HTML 文档时，尝试文本末尾的未闭合 ```html
  // 围栏——单份 HTML 演示文稿体量常超模型输出预算被截断，围栏永远写不闭合；
  // 直接丢弃会让本次交付完全丢失，救捞修复后仍可入【我的产物】（尾部页缺失、主体可读）。
  const open = text.match(OPEN_FENCE_AT_END);
  if (open) {
    const salvaged = salvageTruncatedHtml(open[1]);
    if (salvaged) {
      return {
        content: salvaged,
        kind: classifyKind("html", salvaged),
        title: deriveTitle(salvaged, fallbackTitle),
        repaired: true,
      };
    }
  }
  return null;
}

/** 标题优先级：h1/h2/title 标签文本 → 用户输入截断 → 固定兜底 */
function deriveTitle(html: string, fallbackTitle: string): string {
  const heading = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>|<h2[^>]*>([\s\S]*?)<\/h2>|<title[^>]*>([\s\S]*?)<\/title>/i);
  if (heading) {
    const raw = (heading[1] || heading[2] || heading[3] || "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (raw) return raw.slice(0, 120);
  }
  const trimmed = fallbackTitle.trim();
  if (trimmed) return trimmed.slice(0, 120);
  return "未命名交付物";
}

export interface CaptureDeliverableInput {
  workspaceId: string;
  conversationId?: string | null;
  messageId?: string | null;
  assistantContent: string;
  /** 触发生成的用户输入（标题兜底 + 溯源） */
  sourcePrompt?: string | null;
  createdByUserId?: string | null;
}

/**
 * 消息落库后沉淀产物。幂等（messageId 判重）、fail-safe（失败仅告警）。
 */
export async function captureDeliverableArtifact(input: CaptureDeliverableInput): Promise<void> {
  try {
    const { workspaceId, conversationId, messageId, assistantContent, sourcePrompt, createdByUserId } = input;
    if (!workspaceId || !assistantContent) return;

    // 幂等：同一条 assistant 消息只沉淀一次（pending 队列回放 / SSE 重发会重复走落库链）
    if (messageId) {
      const existing = await prisma.deliverableArtifact.findFirst({
        where: { workspaceId, messageId },
        select: { id: true },
      });
      if (existing) return;
    }

    const extracted = extractDeliverableFromAssistantText(
      assistantContent,
      sourcePrompt ?? "",
    );
    if (!extracted) return;

    await prisma.deliverableArtifact.create({
      data: {
        workspaceId,
        conversationId: conversationId ?? null,
        messageId: messageId ?? null,
        kind: extracted.kind,
        format: "html",
        title: extracted.title,
        content: extracted.content,
        sourcePrompt: sourcePrompt?.slice(0, 500) ?? null,
        metadata: { source: "chat-deliverable", ...(extracted.repaired ? { repaired: true } : {}) },
        createdByUserId: createdByUserId ?? null,
      },
    });
  } catch (err) {
    // Fail-safe：沉淀失败不阻断消息持久化主链路
    logger.warn("[deliverable] 产物沉淀失败（非致命）:", {
      error: err instanceof Error ? err.message : String(err),
      workspaceId: input.workspaceId,
      messageId: input.messageId ?? null,
    });
  }
}
