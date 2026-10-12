"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, Smartphone } from "lucide-react";
import { QRPlaceholder } from "@/app/(workspace)/workspace/automations/_components/qr-placeholder";
import { completeTicketLogin } from "./finalize-login";

type Phase = "creating" | "ready" | "expired" | "denied" | "error" | "redirecting";

// ============================================================
// 微信扫码登录面板（参考图 2 下部样式）
//
// mock 通道（决策 2A）：面板内渲染本地二维码 + 轮询状态，
//   开发环境提供「模拟扫码确认」按钮推进状态机
// 真实通道：整页跳转 open.weixin.qq.com qrconnect 扫码页，
//   微信回调 /api/auth/wechat/callback 后 302 回本页
//   ?wechat_state=... 恢复轮询（resumeState）
//
// 登录完成：/status 返回 OK（含一次性 otpTicket）→
//   signIn("credentials", { email, otpTicket }) → 统一跳转决策
// ============================================================

export function WechatQrPanel({ resumeState }: { resumeState?: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("creating");
  const [isMock, setIsMock] = useState(true);
  const [qrContent, setQrContent] = useState("");
  const [stateToken, setStateToken] = useState("");
  const [errorText, setErrorText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const pollInFlight = useRef(false);
  const completedRef = useRef(false);

  const stopPolling = useCallback(() => {
    pollInFlight.current = false;
  }, []);

  const finalizeLogin = useCallback(
    async (payload: { user: { email: string }; otpTicket: string; workspaceId?: string; mustChangePassword?: boolean }) => {
      if (completedRef.current) return;
      completedRef.current = true;
      stopPolling();
      try {
        const signInRes = await signIn("credentials", {
          email: payload.user.email,
          otpTicket: payload.otpTicket,
          redirect: false,
        });
        if (signInRes?.error) {
          throw new Error("sync-failed");
        }
        await completeTicketLogin(payload, router);
      } catch {
        completedRef.current = false;
        setErrorText("同步登录会话失败，请重试");
        setPhase("error");
      }
    },
    [router, stopPolling],
  );

  const pollStatus = useCallback(
    async (state: string) => {
      if (pollInFlight.current || completedRef.current) return;
      pollInFlight.current = true;
      try {
        const res = await fetch(`/api/auth/wechat/status?state=${state}`);
        const data = await res.json();
        if (data.status === "OK") {
          await finalizeLogin(data);
          return;
        }
        if (data.status === "PENDING") return;
        // DENIED / EXPIRED / CONSUMED：停止轮询并引导刷新
        stopPolling();
        if (data.status === "DENIED") {
          setErrorText(data.error || "该微信未绑定有效账户");
          setPhase("denied");
        } else {
          setPhase("expired");
        }
      } catch {
        // 网络抖动：保留 PENDING 状态，下个周期重试
      } finally {
        pollInFlight.current = false;
      }
    },
    [finalizeLogin, stopPolling],
  );

  const start = useCallback(
    async (resume?: string) => {
      completedRef.current = false;
      setErrorText("");
      setQrContent("");
      setStateToken("");
      setPhase("creating");
      try {
        if (resume) {
          // 真实通道回调回跳：直接恢复轮询既有 state
          setIsMock(false);
          setStateToken(resume);
          setPhase("ready");
          return;
        }
        const res = await fetch("/api/auth/wechat/qr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "login" }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "二维码生成失败，请稍后重试");
        }
        setIsMock(data.mode === "mock");
        setStateToken(data.state);
        if (data.mode === "mock") {
          setQrContent(data.qrContent);
          setPhase("ready");
        } else {
          // 真实通道：qrconnect 是微信托管页面，整页跳转扫码
          setPhase("redirecting");
          window.location.href = data.qrConnectUrl;
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : "二维码生成失败，请稍后重试");
        setPhase("error");
      }
    },
    [],
  );

  // 挂载：resumeState（真实通道回跳）优先，否则创建新扫码会话
  useEffect(() => {
    // start 在 effect 内同步推进 phase 状态（挂载初始化，属 hydration 边界一次性动作）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    start(resumeState || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeState]);

  // 2s 轮询扫码状态
  useEffect(() => {
    if (phase !== "ready" || !stateToken) return;
    const timer = setInterval(() => pollStatus(stateToken), 2000);
    return () => clearInterval(timer);
  }, [phase, stateToken, pollStatus]);

  const handleMockConfirm = async () => {
    setConfirming(true);
    try {
      const res = await fetch("/api/auth/wechat/mock-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: stateToken }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorText(data.error || "模拟确认失败，请刷新二维码重试");
      }
    } catch {
      setErrorText("模拟确认失败，请刷新二维码重试");
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-4 py-2">
      {phase === "creating" && (
        <div className="flex flex-col items-center gap-3 py-10">
          <Loader2 className="size-6 animate-spin text-brand" />
          <div className="text-muted-foreground text-xs">正在生成登录二维码...</div>
        </div>
      )}

      {phase === "redirecting" && (
        <div className="flex flex-col items-center gap-3 py-10">
          <Loader2 className="size-6 animate-spin text-brand" />
          <div className="text-muted-foreground text-xs">正在跳转微信扫码页...</div>
        </div>
      )}

      {phase === "ready" && isMock && (
        <>
          <div className="relative bg-card border border-border rounded-lg p-4">
            <QRPlaceholder payload={qrContent} size={180} />
            {/* 扫码成功遮罩：CONFIRMED → 登录中过渡 */}
          </div>
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs select-none">
            <Smartphone className="size-3.5" />
            请使用微信扫描二维码登录
          </div>
          {errorText && (
            <div className="w-full bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
              {errorText}
            </div>
          )}
          {/* mock 通道模拟扫码确认（真实通道部署后本按钮随 mock 模式消失） */}
          <button
            type="button"
            onClick={handleMockConfirm}
            disabled={confirming}
            className="px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 disabled:opacity-50 rounded-md transition-colors select-none cursor-pointer flex items-center gap-1.5"
          >
            {confirming && <Loader2 className="size-3.5 animate-spin" />}
            模拟扫码确认（开发环境）
          </button>
        </>
      )}

      {phase === "ready" && !isMock && (
        <div className="flex flex-col items-center gap-3 py-10">
          <Loader2 className="size-6 animate-spin text-brand" />
          <div className="text-muted-foreground text-xs">等待微信扫码确认...</div>
        </div>
      )}

      {phase === "expired" && (
        <div className="relative flex flex-col items-center gap-4 py-6">
          <div className="relative bg-muted/40 border border-border rounded-lg p-4 opacity-40">
            {qrContent ? (
              <QRPlaceholder payload={qrContent} size={180} />
            ) : (
              <div className="size-[180px]" />
            )}
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="bg-background/90 text-foreground text-xs font-medium px-3 py-1.5 rounded-md border border-border">
                二维码已过期
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => start()}
            className="px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 rounded-md transition-colors select-none cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className="size-3.5" />
            刷新二维码
          </button>
        </div>
      )}

      {phase === "denied" && (
        <div className="flex flex-col items-center gap-4 py-6 w-full">
          <div className="w-full bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
            {errorText}
          </div>
          <button
            type="button"
            onClick={() => start()}
            className="px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 rounded-md transition-colors select-none cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className="size-3.5" />
            重新扫码
          </button>
        </div>
      )}

      {phase === "error" && (
        <div className="flex flex-col items-center gap-4 py-6 w-full">
          <div className="w-full bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
            {errorText || "二维码生成失败，请稍后重试"}
          </div>
          <button
            type="button"
            onClick={() => start()}
            className="px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 rounded-md transition-colors select-none cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className="size-3.5" />
            重试
          </button>
        </div>
      )}
    </div>
  );
}
