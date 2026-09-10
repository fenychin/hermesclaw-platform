/**
 * Markdown → 飞书交互卡片（interactive / lark_md）转换器
 *
 * 背景：LLM 回复原生输出 Markdown，而 msg_type=text 会把 **、##、表格源码原样
 * 显示在飞书里。飞书卡片的 lark_md 组件原生渲染粗体/行内代码/链接/列表，
 * 配合 hr 分割线与 note 元素即为用户参考图 1 的版式效果。
 *
 * 设计约束：
 * - 纯函数、零依赖：im 出站链路不引 markdown-it 等重库
 * - 有界输出：块数/字符受 bounds 钳制，超限整体放弃（调用方降级纯文本）
 * - 失败安全：转换抛错由调用方捕获后降级 msg_type=text 原文发送
 * - 语法子集：标题(#~####)、无序/有序列表(2级嵌套)、引用(>)、分割线(---)、
 *   表格(转对齐文本)、代码块(缩进保留)、行内 **bold** / `code` / ~~del~~ /
 *   [link](url)。lark_md 原生支持前四种行内标记，无需转换。
 */

/** 卡片输出边界：超限放弃转换（调用方降级纯文本） */
const CARD_BOUNDS = {
  /** 最大 div 块数 */
  maxBlocks: 60,
  /** 单块 lark_md 最大字符 */
  maxBlockChars: 2600,
  /** 整体序列化后最大字符（飞书卡片消息体上限约 30K，留余量） */
  maxSerializedChars: 24000,
} as const

export interface FeishuCard {
  config?: { wide_screen_mode?: boolean }
  header?: {
    title: { tag: string; content: string }
    template?: string
  }
  elements: Array<Record<string, unknown>>
}

/** 卡片 div 元素（lark_md 文本块） */
interface CardDivElement {
  tag: "div"
  text: { tag: "lark_md"; content: string }
}

/** 把一段 lark_md 文本组装成 div 元素 */
function div(content: string): CardDivElement {
  return { tag: "div", text: { tag: "lark_md", content } }
}

/** div 元素 → 可序列化记录（满足飞书卡片 elements 类型） */
function asElement(el: CardDivElement): Record<string, unknown> {
  return el as unknown as Record<string, unknown>
}

/** 判断 markdown 是否值得走卡片（含任何块级结构或行内标记） */
export function looksLikeMarkdown(text: string): boolean {
  if (/^#{1,4}\s/m.test(text)) return true
  if (/^\s*[-*+]\s+/m.test(text)) return true
  if (/^\s*\d+[.)]\s+/m.test(text)) return true
  if (/^>\s/m.test(text)) return true
  if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/m.test(text)) return true
  if (/^```/m.test(text)) return true
  if (/\*\*[^*\n]+\*\*/.test(text)) return true
  if (/`[^`\n]+`/.test(text)) return true
  if (/\[[^\]]+\]\([^)]+\)/.test(text)) return true
  if (/^\|.+\|\s*$/m.test(text)) return true
  return false
}

/** 从 markdown 首个标题或首行整行粗体提取卡片标题 */
export function extractCardTitle(markdown: string): string | undefined {
  const lines = markdown.split(/\r?\n/)
  for (const raw of lines.slice(0, 12)) {
    const line = raw.trim()
    if (!line) continue
    const h = line.match(/^#{1,4}\s+(.+)$/)
    if (h) return stripInline(h[1]).slice(0, 60)
    const boldOnly = line.match(/^\*\*(.+)\*\*$/)
    if (boldOnly) return stripInline(boldOnly[1]).slice(0, 60)
    return undefined
  }
  return undefined
}

/** 去掉行内标记得到纯文本（用于标题提取） */
function stripInline(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1($2)")
    .trim()
}

/** lark_md 不支持的行内语法清洗：~~del~~ 无对应渲染 → 去标记；图片语法转链接文本 */
function normalizeInline(s: string): string {
  return s
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, "🖼 [$1]($2)")
}

/**
 * markdown → 飞书卡片载荷。
 *
 * options.header：外部指定卡片头（如告警卡片的 green/red 语义色 + headline），
 * 传入时跳过从 markdown 首行提取标题的行为。
 *
 * 返回 null 表示不值得/不适合转换（调用方降级纯文本）。
 */
export function markdownToFeishuCard(
  markdown: string,
  options?: { header?: FeishuCard["header"] }
): FeishuCard | null {
  if (!markdown || !markdown.trim()) return null
  if (!looksLikeMarkdown(markdown)) return null

  const lines = markdown.split(/\r?\n/)
  const elements: Array<Record<string, unknown>> = []
  /** 当前积累的普通段落行（相邻非结构行合并为一块，减少块数） */
  let paraBuf: string[] = []
  let blockCount = 0

  const flushPara = () => {
    if (paraBuf.length === 0) return
    const content = normalizeInline(paraBuf.join("\n")).slice(0, CARD_BOUNDS.maxBlockChars)
    if (content.trim()) {
      elements.push(asElement(div(content)))
      blockCount += 1
    }
    paraBuf = []
  }

  let i = 0
  while (i < lines.length && blockCount < CARD_BOUNDS.maxBlocks) {
    const line = lines[i]
    const t = line.trim()

    // 空行：段落分隔
    if (!t) {
      flushPara()
      i += 1
      continue
    }

    // 分割线
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flushPara()
      elements.push({ tag: "hr" })
      blockCount += 1
      i += 1
      continue
    }

    // 代码块：整块收进一个 div，保留行内容（lark_md 无代码块元素）
    if (/^```/.test(t)) {
      flushPara()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i += 1
      }
      i += 1
      const codeContent = codeLines
        .slice(0, 50)
        .map((cl) => normalizeInline(cl))
        .join("\n")
        .slice(0, CARD_BOUNDS.maxBlockChars)
      if (codeContent.trim()) {
        elements.push(asElement(div(codeContent)))
        blockCount += 1
      }
      continue
    }

    // 标题：lark_md 无 # 标题语法（卡片 v1），用整行粗体模拟（对应图1「必须加收的消息事件：」粗体行）
    const h = t.match(/^#{1,4}\s+(.+)$/)
    if (h) {
      flushPara()
      elements.push(asElement(div(`**${normalizeInline(h[1]).slice(0, CARD_BOUNDS.maxBlockChars - 4)}**`)))
      blockCount += 1
      i += 1
      continue
    }

    // 表格：| a | b | → 「a ｜ b」行（lark_md 无表格）
    if (/^\|.*\|$/.test(t)) {
      flushPara()
      const tableLines: string[] = []
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) {
        tableLines.push(lines[i].trim())
        i += 1
      }
      const rows = tableLines
        .filter((tl) => !/^\|[\s:|-]+\|?$/.test(tl))
        .map((tl) =>
          tl
            .split("|")
            .slice(1, -1)
            .map((c) => normalizeInline(c.trim()))
            .join(" ｜ ")
        )
        .slice(0, 40)
      if (rows.length > 0) {
        elements.push(asElement(div(rows.join("\n").slice(0, CARD_BOUNDS.maxBlockChars))))
        blockCount += 1
      }
      continue
    }

    // 引用：> 行 → ❝ 视觉前缀
    if (/^>\s?/.test(t)) {
      flushPara()
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""))
        i += 1
      }
      const quoteContent = quoteLines
        .map((ql) => `❝ ${normalizeInline(ql)}`)
        .join("\n")
        .slice(0, CARD_BOUNDS.maxBlockChars)
      if (quoteContent.trim()) {
        elements.push(asElement(div(quoteContent)))
        blockCount += 1
      }
      continue
    }

    // 列表（无序/有序，含 2 级缩进）：无序统一 • 符号；有序保留原编号
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      flushPara()
      const listLines: string[] = []
      while (i < lines.length && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]) && listLines.length < 60) {
        const li = lines[i]
        const ulNormalized = li.replace(/^(\s*)[-*+]\s+/, "$1• ")
        // 有序：保留原编号（捕获缩进与编号，仅替换列表标记为 ". "）
        const olNormalized = li.replace(
          /^(\s*)(\d+)[.)]\s+/,
          (_full, indent: string, num: string) => `${indent}${num}. `
        )
        listLines.push(ulNormalized !== li ? ulNormalized : olNormalized)
        i += 1
      }
      const listContent = listLines
        .map((ll) => normalizeInline(ll))
        .join("\n")
        .slice(0, CARD_BOUNDS.maxBlockChars)
      elements.push(asElement(div(listContent)))
      blockCount += 1
      continue
    }

    // 普通文本行：积累
    paraBuf.push(t)
    i += 1
  }
  flushPara()

  if (elements.length === 0 || blockCount > CARD_BOUNDS.maxBlocks) return null

  const card: FeishuCard = { elements }

  const title = options?.header ? undefined : extractCardTitle(markdown)
  const header = options?.header ?? (title ? { title: { tag: "plain_text", content: title } } : undefined)
  if (header) {
    card.header = header
  }

  try {
    const serialized = JSON.stringify(card)
    if (serialized.length > CARD_BOUNDS.maxSerializedChars) return null
  } catch {
    return null
  }

  return card
}
