"use client";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ShieldAlert, AlertTriangle } from "lucide-react";

interface RiskConfirmDialogProps {
  open: boolean;
  riskLevel: string;
  automationLevel: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * L3 风险确认弹窗
 *
 * 用于高风险操作（L3 automationLevel）的二次确认。
 * 用户必须显式点击"确认执行"后才能继续 dispatch。
 *
 * AGENTS.md §4.5: 高危操作需二次确认
 */
export function RiskConfirmDialog({
  open,
  riskLevel,
  automationLevel,
  message,
  onConfirm,
  onCancel,
}: RiskConfirmDialogProps) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-warning/10">
              <ShieldAlert className="size-5 text-warning" />
            </div>
            <div className="min-w-0 flex-1">
              <AlertDialogTitle className="text-base">
                高风险操作确认
              </AlertDialogTitle>
              <AlertDialogDescription className="mt-0.5">
                自动化等级:{" "}
                <span className="inline-flex items-center rounded-md border border-warning/20 bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning">
                  {automationLevel}
                </span>
                {" · "}
                风险等级:{" "}
                <span className="inline-flex items-center rounded-md border border-destructive/20 bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
                  {riskLevel}
                </span>
              </AlertDialogDescription>
            </div>
          </div>
        </AlertDialogHeader>

        <div className="rounded-lg border border-warning/20 bg-warning/10 px-3 py-2.5">
          <div className="flex gap-2">
            <AlertTriangle className="size-4 shrink-0 text-warning mt-px" />
            <p className="text-sm text-warning">
              {message}
            </p>
          </div>
        </div>

        <AlertDialogFooter>
          <Button
            variant="ghost"
            size="sm"
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={onConfirm}
          >
            确认执行
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
