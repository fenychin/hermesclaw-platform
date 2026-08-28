/**
 * AnswerTable — 结构化表格
 *
 * 只渲染 answer.tables，不从 Markdown body 中识别表格。
 * 使用语义 table/caption/thead/tbody/scope=col。
 * 宽表可横向滚动。防御性限制 12 列 100 行。
 * rows 与 columns 不匹配时不崩溃，显示安全降级行。
 */
import { memo, useEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface AnswerTableProps {
  table: AnswerViewModel["tables"][number]
  className?: string
}

/** 防御性限制 */
const MAX_COLUMNS = 12
const MAX_ROWS = 100

/** Columns whose domain is naturally short can stay on one line. */
const COMPACT_COLUMN_NAME = /(status|level|type|score|risk|count|date|time|priority|状态|等级|级别|类型|评分|分数|风险|数量|日期|时间|优先级)/i
const COMPACT_VALUE_LENGTH = 24

export function isCompactTableColumn(
  column: string,
  rows: AnswerViewModel["tables"][number]["rows"],
  columnIndex: number,
): boolean {
  if (COMPACT_COLUMN_NAME.test(column)) return true

  const values = rows
    .map((row) => row[columnIndex])
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .slice(0, 20)

  if (values.length === 0) return column.length <= COMPACT_VALUE_LENGTH

  return values.every(
    (value) =>
      value.length <= COMPACT_VALUE_LENGTH &&
      !value.includes("\n") &&
      !value.startsWith("http://") &&
      !value.startsWith("https://"),
  )
}

export const AnswerTable = memo(function AnswerTable({
  table,
  className,
}: AnswerTableProps) {
  const columns = table.columns.slice(0, MAX_COLUMNS)
  const rows = table.rows.slice(0, MAX_ROWS)
  const columnCount = columns.length
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tableRef = useRef<HTMLTableElement | null>(null)
  const [isScrollable, setIsScrollable] = useState(false)

  useEffect(() => {
    const container = containerRef.current
    const table = tableRef.current
    if (!container) return

    const update = () => {
      setIsScrollable(container.scrollWidth > container.clientWidth + 1)
    }
    update()

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null
    observer?.observe(container)
    if (table) observer?.observe(table)
    window.addEventListener("resize", update)

    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", update)
    }
  }, [table])

  return (
    <div
      ref={containerRef}
      data-testid="answer-table-scroll"
      className={cn("max-w-full overflow-x-auto rounded-md border border-border", className)}
      role="region"
      aria-label={table.title ?? "回答数据表"}
    >
      <table ref={tableRef} className="w-full min-w-full border-collapse text-sm align-top">
        <caption className="sr-only">
          {table.title ?? "回答数据表"}
        </caption>
        <thead>
          <tr className="border-b border-border bg-muted/30">
            {columns.map((col, idx) => (
              <th
                key={`col-${idx}`}
                scope="col"
                className={cn(
                  "px-3 py-2 text-left align-top font-medium break-words text-foreground",
                  isCompactTableColumn(col, rows, idx) && "whitespace-nowrap",
                )}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={columnCount}
                className="px-3 py-4 text-center text-xs text-muted-foreground"
              >
                无数据行
              </td>
            </tr>
          ) : (
            rows.map((row, rowIdx) => {
              // 行列不匹配时安全降级
              const isMismatch = row.length !== columnCount

              if (isMismatch && process.env.NODE_ENV === "development") {
                console.warn(
                  `[AnswerTable] 行 ${rowIdx} 列数 ${row.length} 与表头列数 ${columnCount} 不一致`,
                  { tableId: table.tableId },
                )
              }

              return (
                <tr
                  key={`row-${rowIdx}`}
                  className="border-b border-border/50 last:border-0"
                >
                  {columns.map((_, colIdx) => {
                    const cell = row[colIdx]
                    const compact = isCompactTableColumn(columns[colIdx], rows, colIdx)
                    return (
                      <td
                        key={`cell-${rowIdx}-${colIdx}`}
                        className={cn(
                          "px-3 py-2 align-top text-foreground/90 break-words",
                          compact ? "whitespace-nowrap" : "whitespace-pre-wrap",
                        )}
                      >
                        {cell !== undefined ? (
                          String(cell)
                        ) : (
                          <span className="text-xs text-muted-foreground/50">
                            —
                          </span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })
          )}
        </tbody>
      </table>
      {isScrollable && (
        <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          表格较宽，可左右滑动查看
        </p>
      )}
    </div>
  )
})
