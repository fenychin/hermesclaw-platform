"use client";

import { AlertTriangle, Shield } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 行业包二次确认弹窗（P3 修复：从主页与设置页抽取共享组件）
 *
 * 用于安装/激活/停用/回滚/卸载等高危操作的二次确认。
 * 视觉规范：fixed inset-0、bg-black/60 backdrop-blur、Shield/AlertTriangle 图标。
 */
export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-card border border-border/80 rounded-lg p-6 max-w-md w-full mx-4 shadow-lg flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "size-10 rounded-full flex items-center justify-center shrink-0",
              danger ? "bg-destructive/10 text-destructive" : "bg-brand/10 text-brand"
            )}
          >
            {danger ? (
              <AlertTriangle className="size-5" />
            ) : (
              <Shield className="size-5" />
            )}
          </div>
          <h3 className="text-foreground font-bold text-base">{title}</h3>
        </div>
        <p className="text-muted-foreground text-sm leading-relaxed">{message}</p>
        <div className="flex gap-3 mt-1">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-lg text-sm font-medium text-muted-foreground hover:bg-accent transition-colors border border-border"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={cn(
              "flex-1 py-2.5 rounded-md text-sm font-semibold transition-colors",
              danger
                ? "bg-destructive hover:bg-destructive text-destructive-foreground shadow-lg shadow-destructive/20"
                : "bg-brand hover:bg-brand/90 text-brand-foreground shadow-lg shadow-brand/20"
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
