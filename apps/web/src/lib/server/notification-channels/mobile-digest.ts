import "server-only";

export type DigestStatus = "success" | "failed" | "info";

export interface MobileDigestInput {
  taskName: string;
  status: DigestStatus;
  output?: string | null;
  errorMessage?: string | null;
  timestamp?: Date;
  detailUrl?: string | null;
  footerNote?: string | null;
}

export interface FeishuCard {
  // 索引签名使 FeishuCard 可直接赋给 Record<string, unknown>（sendFeishuBotCard/IM API 参数）
  [key: string]: unknown;
  config: { wide_screen_mode: boolean };
  header: { template: string; title: { tag: "plain_text"; content: string } };
  elements: Record<string, unknown>[];
}

export interface MobileDigest {
  status: DigestStatus;
  statusLabel: string;
  headline: string;
  summary: string;
  points: string[];
  timeLabel: string;
  detailUrl: string | null;
  plainText: string;
  wecomMarkdown: string;
  feishuCard: FeishuCard;
}

const STATUS_META: Record<
  DigestStatus,
  { label: string; emoji: string; feishuTemplate: string; wecomColor: string }
> = {
  success: { label: "任务完成", emoji: "✅", feishuTemplate: "green", wecomColor: "info" },
  failed: { label: "执行失败", emoji: "❌", feishuTemplate: "red", wecomColor: "warning" },
  info: { label: "任务通知", emoji: "🔔", feishuTemplate: "blue", wecomColor: "comment" },
};

const SUMMARY_MAX = 110;
const POINT_MAX = 70;
const POINTS_MAX = 5;
const TASK_NAME_MAX = 30;
const PLAIN_TEXT_MAX = 800;
const WECOM_MD_MAX = 900;

const KEY_SECTION_RE = /(摘要|总结|概览|要点|核心|结论|TL;?DR|关键)/i;

interface MdBlock {
  kind: "h" | "p" | "li" | "quote";
  level: number;
  text: string;
}

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function truncate(s: string, max: number): string {
  const t = squash(s);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function stripInline(s: string, opts: { keepLinks?: boolean } = {}): string {
  const linkRe = /!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const withoutLinks = opts.keepLinks
    ? s.replace(linkRe, (_m, label: string, url: string) =>
        label.trim() ? `[${label}](${url})` : url,
      )
    : s.replace(linkRe, (_m, label: string) => label);
  return withoutLinks
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

function parseBlocks(md: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let inCode = false;
  for (const rawLine of md.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!line) continue;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    // 跳过表格行（含列表前缀的表格行,如 "- | a | b |",避免管道符泄漏到移动端）
    if (/^\|.*\|?$/.test(line) || /^(?:[-*+]|\d+[.、)])\s+\|.*\|?$/.test(line)) continue;
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      blocks.push({ kind: "h", level: h[1].length, text: h[2].trim() });
      continue;
    }
    const li = line.match(/^(?:[-*+]|\d+[.、)])\s+(.+)$/);
    if (li) {
      blocks.push({ kind: "li", level: 0, text: li[1].trim() });
      continue;
    }
    const q = line.match(/^>\s?(.*)$/);
    if (q) {
      blocks.push({ kind: "quote", level: 0, text: q[1].trim() });
      continue;
    }
    blocks.push({ kind: "p", level: 0, text: line });
  }
  return blocks;
}

function firstSentence(text: string, max: number): string {
  const t = squash(text);
  if (!t) return "";
  const m = t.match(/^[^。！？!?；;]{1,60}[。！？!?；;]/);
  if (m) return m[0].length > max ? `${m[0].slice(0, max - 1)}…` : m[0];
  return truncate(t, max);
}

function formatCnTime(d: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export function buildMobileDigest(input: MobileDigestInput): MobileDigest {
  const meta = STATUS_META[input.status] ?? STATUS_META.info;
  const isFailed = input.status === "failed";
  const raw = (isFailed ? input.errorMessage : input.output) ?? "";
  const blocks = raw.trim() ? parseBlocks(raw) : [];
  const taskName = truncate(input.taskName || "自动化任务", TASK_NAME_MAX);

  let summaryBlock: MdBlock | undefined;
  let summary = "";
  let points: string[] = [];

  if (blocks.length > 0) {
    const keyIdx = blocks.findIndex(
      (b) => b.kind === "h" && KEY_SECTION_RE.test(stripInline(b.text)),
    );
    let keyEnd = blocks.length;
    if (keyIdx >= 0) {
      for (let i = keyIdx + 1; i < blocks.length; i++) {
        if (blocks[i].kind === "h") {
          keyEnd = i;
          break;
        }
      }
    }
    const keySection = keyIdx >= 0 ? blocks.slice(keyIdx + 1, keyEnd) : [];

    const paraBlocks = blocks.filter((b) => b.kind === "p" || b.kind === "quote");
    const keyParas = keySection.filter((b) => b.kind === "p" || b.kind === "quote");

    summaryBlock = keyParas[0] ?? paraBlocks[0];
    if (summaryBlock) summary = truncate(stripInline(summaryBlock.text), SUMMARY_MAX);

    const liSource = keySection.some((b) => b.kind === "li") ? keySection : blocks;
    points = liSource
      .filter((b) => b.kind === "li")
      .map((b) => truncate(stripInline(b.text, { keepLinks: true }), POINT_MAX))
      .filter(Boolean)
      .slice(0, POINTS_MAX);

    if (points.length === 0) {
      points = paraBlocks
        .filter((b) => b !== summaryBlock)
        .map((b) => firstSentence(stripInline(b.text, { keepLinks: true }), POINT_MAX))
        .filter(Boolean)
        .slice(0, 4);
    }
  }

  if (!summary) {
    summary = isFailed ? "任务执行失败，请查看控制台日志" : "本次执行未返回输出内容";
  }

  const timeLabel = formatCnTime(input.timestamp ?? new Date());
  const headline = `${meta.emoji} ${meta.label}｜${taskName}`;
  const noteParts = ["ORRIX 自动化", timeLabel];
  if (input.footerNote) noteParts.push(input.footerNote);
  const noteText = noteParts.join(" · ");
  const detailUrl = input.detailUrl?.trim() || null;

  const buildPlainText = (pts: string[]) => {
    const parts: string[] = [headline];
    if (summary) parts.push(`📌 ${summary}`);
    if (pts.length > 0) parts.push(pts.map((p) => `🔹 ${p}`).join("\n"));
    parts.push(`⏰ ${noteText}`);
    if (detailUrl) parts.push(`🔗 ${detailUrl}`);
    return parts.join("\n\n");
  };

  const buildWecomMd = (pts: string[]) => {
    const parts: string[] = [
      `<font color="${meta.wecomColor}">${meta.emoji} ${meta.label}</font> **${taskName}**`,
    ];
    if (summary) parts.push(`**📌 摘要**\n${summary}`);
    if (pts.length > 0) parts.push(`**🔑 关键要点**\n${pts.map((p) => `• ${p}`).join("\n")}`);
    const tail: string[] = [noteText];
    if (detailUrl) tail.push(`[查看完整报告](${detailUrl})`);
    parts.push(tail.join("\n"));
    return parts.join("\n\n");
  };

  while (buildPlainText(points).length > PLAIN_TEXT_MAX && points.length > 1) {
    points = points.slice(0, -1);
  }
  while (buildWecomMd(points).length > WECOM_MD_MAX && points.length > 1) {
    points = points.slice(0, -1);
  }

  const cardElements: Record<string, unknown>[] = [];
  if (summary) {
    cardElements.push({ tag: "div", text: { tag: "lark_md", content: `**📌 摘要**\n${summary}` } });
  }
  if (points.length > 0) {
    cardElements.push({
      tag: "div",
      text: { tag: "lark_md", content: `**🔑 关键要点**\n${points.map((p) => `🔹 ${p}`).join("\n")}` },
    });
  }
  if (cardElements.length === 0) {
    cardElements.push({ tag: "div", text: { tag: "lark_md", content: summary } });
  }
  cardElements.push({ tag: "hr" });
  cardElements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: noteText }],
  });
  // 2026-09-09：移除「查看完整报告」action 按钮 —— 跳转目标（列表页/登录页）
  // 与用户期望（直接查看本次推送的详细内容）不符，且卡片已含完整摘要与要点，
  // 无需再引导跳转。detailUrl 仍保留，仅用于纯文本/企微 markdown 的附加链接。
  if (detailUrl) {
    cardElements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: `🔗 ${detailUrl}` }],
    });
  }

  return {
    status: input.status,
    statusLabel: meta.label,
    headline,
    summary,
    points,
    timeLabel,
    detailUrl,
    plainText: buildPlainText(points),
    wecomMarkdown: buildWecomMd(points),
    feishuCard: {
      config: { wide_screen_mode: true },
      header: {
        template: meta.feishuTemplate,
        title: { tag: "plain_text", content: truncate(headline, 28) },
      },
      elements: cardElements,
    },
  };
}
