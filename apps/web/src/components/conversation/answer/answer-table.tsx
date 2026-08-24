/**
 * AnswerTable — 结构化表格
 *
 * 只渲染 answer.tables，不从 Markdown body 中识别表格。
 * 使用语义 table/caption/thead/tbody/scope=col。
 * 宽表可横向滚动。防御性限制 12 列 100 行。
 * rows 与 columns 不匹配时不崩溃，显示安全降级行。
 */
import { memo } from "react"
import { cn } from "@/lib/utils"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface AnswerTableProps {
  table: AnswerViewModel["tables"][number]
  className?: string
}

/** 防御性限制 */
const MAX_COLUMNS = 12
const MAX_ROWS = 100

export const AnswerTable = memo(function AnswerTable({
  table,
  className,
}: AnswerTableProps) {
  const columns = table.columns.slice(0, MAX_COLUMNS)
  const rows = table.rows.slice(0, MAX_ROWS)
  const columnCount = columns.length

  return (
    <div
      className={cn("overflow-x-auto rounded-md border border-border", className)}
      role="region"
      aria-label={table.title ?? "回答数据表"}
    >
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">
          {table.title ?? "回答数据表"}
        </caption>
        <thead>
          <tr className="border-b border-border bg-muted/30">
            {columns.map((col, idx) => (
              <th
                key={`col-${idx}`}
                scope="col"
                className="whitespace-nowrap px-3 py-2 text-left font-medium text-foreground"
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
                    return (
                      <td
                        key={`cell-${rowIdx}-${colIdx}`}
                        className="whitespace-nowrap px-3 py-2 text-foreground/90"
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
    </div>
  )
})
