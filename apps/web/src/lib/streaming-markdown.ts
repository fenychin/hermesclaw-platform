const CODE_FENCE_PATTERN = /^\s*(`{3,}|~{3,})/
const TABLE_ROW_PATTERN = /^\s*\|.*$/
const TABLE_SEPARATOR_PATTERN = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/
const LIST_ITEM_PATTERN = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s/
const BLOCKQUOTE_PATTERN = /^\s{0,3}>/
const INDENTED_CONTINUATION_PATTERN = /^\s{2,}\S/

function isCodeFence(line: string): boolean {
  return CODE_FENCE_PATTERN.test(line)
}

function looksLikeTableRow(line: string): boolean {
  return TABLE_ROW_PATTERN.test(line)
}

function isTableSeparator(line: string): boolean {
  return TABLE_SEPARATOR_PATTERN.test(line)
}

function countOutsideCodeBlocks(content: string, token: string): number {
  let count = 0
  let inCodeBlock = false

  for (const line of content.split("\n")) {
    if (isCodeFence(line)) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue
    count += (line.match(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length
  }

  return count
}

type StrikethroughHit = { lineIndex: number; columnIndex: number }

/**
 * Locate every "~~" that remark-gfm can actually parse as a strikethrough
 * delimiter: outside fenced code blocks AND outside inline code spans
 * (remark never resolves delimiters inside code spans, so pairing decisions
 * must exclude them or a literal `~~` inside `code` would corrupt the count).
 *
 * Inline code is masked with same-length spaces instead of being removed so
 * hit column indexes stay aligned with the original line.
 */
function findStrikethroughHitsOutsideCode(content: string): StrikethroughHit[] {
  const hits: StrikethroughHit[] = []
  let inCodeBlock = false

  content.split("\n").forEach((line, lineIndex) => {
    if (isCodeFence(line)) {
      inCodeBlock = !inCodeBlock
      return
    }
    if (inCodeBlock) return

    const masked = line
      .split(/(`[^`]*`|`[^`]*$)/g)
      .map((segment) => (segment.startsWith("`") ? " ".repeat(segment.length) : segment))
      .join("")

    const pattern = /~~/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(masked)) !== null) {
      hits.push({ lineIndex, columnIndex: match.index })
    }
  })

  return hits
}

function findTrailingTableBlock(lines: string[]): number {
  let start = -1

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (!line) break
    if (!looksLikeTableRow(lines[index])) break
    start = index
  }

  return start
}

/**
 * Neutralize stray "~" characters so remark-gfm cannot reinterpret them as
 * strikethrough markers (GFM treats both "~text~" and "~~text~~" as <del>).
 *
 * LLM output frequently contains tildes in numeric/technical contexts such as
 * "7~10°C" or "1~12 小时"; two single tildes in the same paragraph get paired
 * into strikethrough. Policy outside fenced/inline code:
 * - runs of exactly 2 ("~~") are kept as canonical strikethrough delimiters
 * - single tildes and runs of 3+ are escaped ("\~") and render literally
 * Already-escaped "\~" is left as-is, so the pass is idempotent.
 */
export function neutralizeStrayTildes(content: string): string {
  if (!content || !content.includes("~")) return content

  let inCodeBlock = false
  const lines = content.split("\n").map((line) => {
    if (isCodeFence(line)) {
      inCodeBlock = !inCodeBlock
      return line
    }
    if (inCodeBlock) return line

    return line
      .split(/(`[^`]*`|`[^`]*$)/g)
      .map((segment) => {
        if (segment.startsWith("`")) return segment
        return segment.replace(/\\~|~+/g, (match) => {
          if (match.startsWith("\\")) return match
          if (match.length === 2) return match
          return "\\~".repeat(match.length)
        })
      })
      .join("")
  })

  return lines.join("\n")
}

/**
 * Make an in-progress Markdown stream safe for repeated parsing.
 *
 * The final persisted content is never rewritten. During streaming we close
 * incomplete inline containers and defer incomplete tables so react-markdown
 * does not turn a transient fragment into a different final DOM structure.
 */
export function repairStreamingMarkdown(content: string): string {
  if (!content) return content

  // 先转义孤立 ~（幂等），避免 remark-gfm 把 "7~10°C" 类正文误判为删除线；
  // 转义后剩余的 "~~" 都是有意的删除线，参与下方奇偶闭合
  const lines = neutralizeStrayTildes(content).split("\n")
  let inCodeBlock = false

  for (const line of lines) {
    if (isCodeFence(line)) inCodeBlock = !inCodeBlock
  }

  if (inCodeBlock) {
    return `${lines.join("\n")}\n\`\`\``
  }

  const tableStart = findTrailingTableBlock(lines)
  let outputLines = lines
  let tablePending = false

  if (tableStart >= 0) {
    const tableLines = lines.slice(tableStart).map((line) => line.trimEnd())
    const hasSeparator = tableLines.some(isTableSeparator)
    const hasCompleteLastRow = tableLines[tableLines.length - 1].trimEnd().endsWith("|")
    const allRowsComplete = tableLines.every((line) => line.trimEnd().endsWith("|"))

    if (!hasSeparator || !hasCompleteLastRow || !allRowsComplete) {
      outputLines = lines.slice(0, tableStart)
      tablePending = true
    }
  }

  const repaired = outputLines.join("\n")
  const mathFenceCount = countOutsideCodeBlocks(repaired, "$$")
  const boldCount = countOutsideCodeBlocks(repaired, "**")
  const inlineCodeCount = countOutsideCodeBlocks(repaired, "`")
  // "~~" 删除线：上游 neutralizeStrayTildes 已把孤立 ~ 转义，剩下的成对 "~~"
  // 都是有意的删除线；配对统计与 remark-gfm 实际解析范围对齐（围栏外 + 行内代码外）
  const strikethroughHits = findStrikethroughHitsOutsideCode(repaired)

  let result = repaired
  if (mathFenceCount % 2 === 1) result += "\n$$"
  if (boldCount % 2 === 1) result += "**"
  if (inlineCodeCount % 2 === 1) result += "`"
  if (strikethroughHits.length % 2 === 1) {
    // 奇数说明存在未配对的 "~~"。不能在文末追加 "~~" 闭合：那会让 remark-gfm
    // 把它与最前面的 opener 配对，删除线从 opener 一路划到流末尾，形成跨行/
    // 跨段长删除线（模型思考中自我否定"~~这个方案不行"未写完、或"~约5%"打字
    // 习惯叠加成"~~"时必然触发）。改为转义最后一个未配对定界符为字面波浪线：
    // 若模型随后补上闭合符，此处自然恢复为正常删除线；若模型输出孤立 "~~"，
    // 它永久按字面显示，与完成态 remark 对无 closer 定界符的解析行为一致
    const { lineIndex, columnIndex } = strikethroughHits[strikethroughHits.length - 1]
    const resultLines = result.split("\n")
    const target = resultLines[lineIndex]
    resultLines[lineIndex] = `${target.slice(0, columnIndex)}\\~\\~${target.slice(columnIndex + 2)}`
    result = resultLines.join("\n")
  }

  if (tablePending) {
    result += "\n\n*表格正在生成，完成后自动显示...*"
  }

  return result
}

/**
 * Keep a streaming preview bounded without cutting through visible Markdown.
 * The cutoff prefers a line boundary; closing transient fences is handled by
 * the normal streaming repair pass.
 */
export function truncateStreamingPreview(content: string, maxLength = 4_000): string {
  if (content.length <= maxLength) return content

  const lineBoundary = content.lastIndexOf("\n", maxLength)
  const cutoff = lineBoundary > Math.floor(maxLength * 0.5) ? lineBoundary : maxLength
  return repairStreamingMarkdown(content.slice(0, cutoff))
}

/**
 * Split streaming Markdown into stable segments plus the live tail.
 *
 * Streaming re-parses the whole document on every RAF frame, so render cost
 * grows with the message and frame rate decays as output gets longer. Cutting
 * on blank-line boundaries lets every completed paragraph render from a cached
 * result; only the tail segment is re-parsed per frame.
 *
 * Blank lines are NOT safe boundaries inside:
 * - fenced code blocks (a blank line is literal content)
 * - $$ math blocks (same)
 * - loose lists (splitting would restart ordered numbering / bullet markers)
 * - blockquotes (blank "> " lines keep the quote open; a bare blank line ends it)
 * - tables (a blank line ends the table, which is a boundary, but rows must
 *   stay together — handled naturally since rows have no blank lines between)
 */
export function splitStableSegments(content: string): string[] {
  if (!content) return []

  const lines = content.split("\n")
  const segments: string[] = []
  let current: string[] = []
  let fence: string | null = null // active fence marker ("```" / "$$" style)
  let inLooseList = false
  let inBlockquote = false

  const flush = () => {
    if (current.length === 0) return
    // Skip segments that are only blank lines
    if (current.every((line) => line.trim() === "")) {
      current = []
      return
    }
    segments.push(current.join("\n"))
    current = []
  }

  const isBlank = (line: string) => line.trim() === ""

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    if (fence) {
      current.push(line)
      if (fence === "$$") {
        if (line.trim() === "$$") fence = null
      } else {
        // 闭合围栏必须与开启围栏同字符（CommonMark 规则），
        // 防止 ``` 块内的 ~~~ 行被误判为闭合
        const openChar = fence.trim()[0]
        if (isCodeFence(line) && line.trim()[0] === openChar) fence = null
      }
      continue
    }

    const trimmed = line.trim()
    if (isCodeFence(line) || trimmed === "$$") {
      if (!isBlank(line)) flush()
      current.push(line)
      fence = trimmed === "$$" ? "$$" : line
      continue
    }

    if (isBlank(line)) {
      const next = lines[i + 1]
      const nextIsList = next !== undefined && LIST_ITEM_PATTERN.test(next)
      const nextIsBlockquote = next !== undefined && BLOCKQUOTE_PATTERN.test(next)
      // 空行后接缩进行：松散列表/引用的续行，属于段内空行，不可切分
      if (inLooseList && (nextIsList || INDENTED_CONTINUATION_PATTERN.test(next ?? ""))) {
        current.push(line)
        continue
      }
      if (inBlockquote && nextIsBlockquote) {
        current.push(line)
        continue
      }
      // 边界空行：结束当前段即丢弃，不带入下一段。
      // 各段独立渲染为单独容器，段间距由 CSS margin 控制，空行无渲染意义
      flush()
      inLooseList = nextIsList
      inBlockquote = nextIsBlockquote
      continue
    }

    if (LIST_ITEM_PATTERN.test(line)) {
      if (!inLooseList && current.some((l) => l.trim() !== "")) flush()
      inLooseList = true
      current.push(line)
      continue
    }

    if (BLOCKQUOTE_PATTERN.test(line)) {
      if (!inBlockquote && current.some((l) => l.trim() !== "")) flush()
      inBlockquote = true
      current.push(line)
      continue
    }

    if (isTableSeparator(line) || looksLikeTableRow(line)) {
      // 表格行：非空行下永不切分（空行走上方分支）
      current.push(line)
      continue
    }

    current.push(line)
  }

  flush()
  return segments
}
