const CODE_FENCE_PATTERN = /^\s*(`{3,}|~{3,})/
const TABLE_ROW_PATTERN = /^\s*\|.*$/
const TABLE_SEPARATOR_PATTERN = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/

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
 * Make an in-progress Markdown stream safe for repeated parsing.
 *
 * The final persisted content is never rewritten. During streaming we close
 * incomplete inline containers and defer incomplete tables so react-markdown
 * does not turn a transient fragment into a different final DOM structure.
 */
export function repairStreamingMarkdown(content: string): string {
  if (!content) return content

  const lines = content.split("\n")
  let inCodeBlock = false

  for (const line of lines) {
    if (isCodeFence(line)) inCodeBlock = !inCodeBlock
  }

  if (inCodeBlock) {
    return `${content}\n\`\`\``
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

  let result = repaired
  if (mathFenceCount % 2 === 1) result += "\n$$"
  if (boldCount % 2 === 1) result += "**"
  if (inlineCodeCount % 2 === 1) result += "`"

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
