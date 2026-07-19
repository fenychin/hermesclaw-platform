"use client";

import { useState, type ReactNode } from "react";
import { ExternalLink, ShieldAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { verifyLink } from "@/hooks/use-link-verification";

export interface ExternalLinkGuardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  url: string;
}

/**
 * Streamdown linkSafety renderModal 兼容的弹窗组件。
 *
 * 方案 A：前端轻量验证。
 * - 安全链接：显示 URL + 提示「如页面无法访问，请检查网络或联系管理员」，点击「打开」调用 onConfirm。
 * - 危险/无效链接：显示拦截原因，不显示「打开」按钮。
 */
export function ExternalLinkGuardModal({
  isOpen,
  onClose,
  onConfirm,
  url,
}: ExternalLinkGuardModalProps) {
  const result = verifyLink(url);
  const isSafe = result.ok;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isSafe ? (
              <ExternalLink className="h-4 w-4 text-primary" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
            )}
            {isSafe ? "即将访问外部链接" : "链接已被拦截"}
          </DialogTitle>
        </DialogHeader>

        <DialogDescription>
          {isSafe ? (
            <>
              <span className="block break-all rounded-md bg-muted p-2 font-mono text-[11px] text-foreground/90">
                {url}
              </span>
              <span className="mt-2 block">
                如页面无法访问，请检查网络或联系管理员。
              </span>
            </>
          ) : (
            <>
              <span className="block break-all rounded-md bg-muted p-2 font-mono text-[11px] text-foreground/90">
                {url}
              </span>
              <span className="mt-2 block text-destructive">
                {result.reason === "invalid-protocol"
                  ? "检测到不安全的链接协议（如 javascript: / data: / file:），已阻止打开。"
                  : "无法解析该链接，已阻止打开。"}
              </span>
            </>
          )}
        </DialogDescription>

        <DialogFooter className="gap-2">
          <DialogClose
            render={
              <Button type="button" variant="outline">
                取消
              </Button>
            }
          />
          {isSafe && (
            <Button
              type="button"
              onClick={onConfirm}
              className="gap-1"
              data-testid="external-link-guard-confirm"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              打开
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface SafeExternalLinkProps {
  url: string;
  className?: string;
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * 非 Streamdown 场景（研究报告来源、搜索结果、证据 URI 等）的安全外链按钮。
 *
 * 外观与行为类似 `<a>`，但点击后先弹出验证窗，确认后再在新标签页打开。
 */
export function SafeExternalLink({
  url,
  className,
  children,
  "data-testid": testId,
}: SafeExternalLinkProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          "inline cursor-pointer text-start text-primary underline-offset-4 hover:underline",
          className,
        )}
        data-testid={testId}
      >
        {children}
      </button>
      <ExternalLinkGuardModal
        isOpen={open}
        onClose={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          window.open(url, "_blank", "noopener,noreferrer");
        }}
        url={url}
      />
    </>
  );
}
