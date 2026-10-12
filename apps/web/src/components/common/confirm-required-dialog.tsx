"use client";

/**
 * 通用二次确认弹框（v3.44.x）
 *
 * 用途：
 *   - 业务：审批、删除、变更等 L3/L4 高危操作要求用户「二次确认」
 *   - 触发：后端返回 409 + `requiresConfirmation: true` 时由 `apiFetch` 转抛 `ConfirmationRequiredError`，
 *     调用方 catch 后打开此弹框；用户点确认 → 携带 `confirm=true` 重试。
 *   - 风格：复用 `apps/web/src/components/ui/alert-dialog`，不新增 UI primitive。
 *
 * 依据：
 *   - CLAUDE.md §14.2：业务语言翻译，正文不暴露内部 ID
 *   - AGENTS.md §3.5：审计命名 `dialog.confidential.leak.blocked` 不适用（这是用户操作类确认）
 */

import { useState } from "react";
import { ShieldAlert, Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export interface ConfirmRequiredDialogProps {
  open: boolean;
  /** 业务动作名（已翻译），如「批准并恢复工作流」 */
  actionName: string;
  /** 风险文案（如「L3 高危，操作将立即生效且无法撤销」） */
  riskHint?: string;
  /** 触发原因（来自后端 message，可选） */
  reason?: string;
  /** 用户点确认后的回调；返回 Promise，父组件负责重发请求 */
  onConfirm: () => Promise<void> | void;
  /** 取消 */
  onCancel: () => void;
}

export function ConfirmRequiredDialog({
  open,
  actionName,
  riskHint,
  reason,
  onConfirm,
  onCancel,
}: ConfirmRequiredDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    try {
      setSubmitting(true);
      await onConfirm();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !submitting && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-danger">
            <ShieldAlert className="size-4" />
            该操作需要二次确认
          </AlertDialogTitle>
          {/* 默认渲染为 <p>，内部含块级 <div> 会导致水合错误，故改渲染为 <div> */}
          <AlertDialogDescription
            render={<div />}
            className="space-y-2 text-sm text-muted-foreground"
          >
            <div>
              你正在执行
              <span className="mx-1 font-semibold text-foreground">{actionName}</span>
              ，属于高风险动作。
            </div>
            {riskHint && (
              <div className="text-foreground/80">{riskHint}</div>
            )}
            {reason && (
              <div className="rounded-md bg-muted/50 px-3 py-2 text-[12px] leading-relaxed">
                系统提示：{reason}
              </div>
            )}
            <div className="text-[12px] text-hint">
              请确认你已了解风险并希望继续。
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting} onClick={onCancel}>
            取消
          </AlertDialogCancel>
          <Button
            size="sm"
            disabled={submitting}
            onClick={handleConfirm}
            className="bg-danger text-destructive-foreground hover:bg-danger/90"
          >
            {submitting ? (
              <>
                <Loader2 className="mr-2 size-3.5 animate-spin" />
                正在执行…
              </>
            ) : (
              "我已了解风险并继续"
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}