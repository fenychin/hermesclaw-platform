/**
 * ExecutionProposalCancelDialog — 取消确认弹窗
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 人工控制点。
 *
 * 显示取消提示："已取消，不保证已撤销既有副作用"。
 * 确认按钮文案只能是"确认取消"。
 * 支持 Escape 关闭、focus trap（由 Dialog 组件提供）。
 *
 * 禁止：暗示取消等同于回滚或副作用已撤销。
 */
"use client"

import { AlertTriangle } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"

export interface ExecutionProposalCancelDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 确认取消回调（请求取消，非保证取消成功） */
  onConfirmCancel: () => void
  /** 提案标题（可选，用于上下文展示） */
  proposalTitle?: string
}

export function ExecutionProposalCancelDialog({
  open,
  onOpenChange,
  onConfirmCancel,
  proposalTitle,
}: ExecutionProposalCancelDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>请求取消执行</DialogTitle>
          <DialogDescription>
            取消请求将提交给 ORRIX Core 处理，不保证立即生效。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-400"
            aria-hidden="true"
          />
          <div className="min-w-0 space-y-1 text-xs">
            {proposalTitle && (
              <p className="text-muted-foreground">
                提案：{proposalTitle}
              </p>
            )}
            <p className="text-amber-400">
              已取消，不保证已撤销既有副作用
            </p>
            <p className="text-muted-foreground">
              如需撤销既有副作用，请在执行结束后发起受控回滚。
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            再想想
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              onConfirmCancel()
              onOpenChange(false)
            }}
            aria-label="确认取消执行"
          >
            确认取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
