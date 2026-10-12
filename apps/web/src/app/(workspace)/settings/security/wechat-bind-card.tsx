"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, MessageCircle, RefreshCw, Smartphone, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QRPlaceholder } from "@/app/(workspace)/workspace/automations/_components/qr-placeholder";

// ============================================================
// 微信扫码绑定卡片（安全设置页）
//
// 流程（mock 通道，决策 2A）：
//   绑定按钮 → POST /api/auth/wechat/qr {mode:"bind"} 建会话 →
//   内联渲染二维码 → 「模拟扫码确认」POST /mock-confirm 推进 →
//   POST /api/auth/wechat/bind {state} 落库绑定
// 真实通道：整页跳转 qrconnect，回调 302 回 /settings/security
//   ?wechat_state=... → 挂载时自动 POST /bind 完成绑定
//
// 解绑：POST /api/auth/wechat/unbind（服务端校验必须已设密码，
// 避免留下无登录凭据的账户）
// ============================================================

type BindPhase = "idle" | "creating" | "ready" | "error";

// 2026-09-04 起：微信登录入口暂未开放（登录页同步关闭）。
// 置为 true 即恢复「绑定/解绑」能力；组件逻辑保留供后续开放。
const WECHAT_LOGIN_OPEN = false;

/** 外壳：按开关渲染占位提示或完整绑定面板 */
export function WechatBindCard() {
  return WECHAT_LOGIN_OPEN ? <WechatBindPanel /> : <WechatBindClosedNotice />;
}

/** 暂未开放占位提示 */
function WechatBindClosedNotice() {
  return (
    <div className="bg-card border border-border rounded-lg p-5 space-y-2">
      <div className="text-foreground text-sm font-semibold select-none flex items-center gap-1.5">
        <MessageCircle className="size-4 text-brand" />
        微信登录
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed max-w-lg select-none">
        邀请测试中，暂不开放个人注册登录，敬请期待。
      </p>
    </div>
  );
}

/** 完整绑定/解绑面板（微信登录开放后启用） */
function WechatBindPanel() {
  const [bound, setBound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [phase, setPhase] = useState<BindPhase>("idle");
  const [qrContent, setQrContent] = useState("");
  const [stateToken, setStateToken] = useState("");
  const [binding, setBinding] = useState(false);
  const [unbinding, setUnbinding] = useState(false);
  const [errorText, setErrorText] = useState("");
  const resumeHandled = useRef(false);

  const doBind = useCallback(async (state: string) => {
    const res = await fetch("/api/auth/wechat/bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "绑定失败，请重试");
    }
    return data;
  }, []);

  // 挂载：真实通道 bind 回调回跳 → 自动完成绑定；并查询绑定状态
  useEffect(() => {
    async function init() {
      try {
        if (typeof window !== "undefined" && !resumeHandled.current) {
          const params = new URLSearchParams(window.location.search);
          const resumeState = params.get("wechat_state");
          if (resumeState) {
            resumeHandled.current = true;
            window.history.replaceState({}, "", window.location.pathname);
            try {
              await doBind(resumeState);
              setBound(true);
              toast.success("微信绑定成功");
              return;
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "微信绑定失败，请重新扫码");
            }
          }
        }
        const res = await fetch("/api/auth/wechat/bind");
        const data = await res.json();
        if (res.ok) setBound(!!data.bound);
      } catch {
        toast.error("获取微信绑定状态失败");
      } finally {
        setLoading(false);
      }
    }
    init();
  }, [doBind]);

  const handleStartBind = async () => {
    setErrorText("");
    setPhase("creating");
    try {
      const res = await fetch("/api/auth/wechat/qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "bind" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "二维码生成失败，请稍后重试");
      setStateToken(data.state);
      if (data.mode === "mock") {
        setQrContent(data.qrContent);
        setPhase("ready");
      } else {
        // 真实通道：整页跳转微信扫码页，回调回设置页完成绑定
        window.location.href = data.qrConnectUrl;
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "二维码生成失败，请稍后重试");
      setPhase("error");
    }
  };

  const handleMockConfirm = async () => {
    setBinding(true);
    setErrorText("");
    try {
      const confirmRes = await fetch("/api/auth/wechat/mock-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: stateToken }),
      });
      const confirmData = await confirmRes.json();
      if (!confirmRes.ok) throw new Error(confirmData.error || "模拟确认失败，请刷新二维码重试");
      // mock-confirm 已同步置 CONFIRMED → 直接落库绑定
      await doBind(stateToken);
      setBound(true);
      setPhase("idle");
      toast.success("微信绑定成功");
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "绑定失败，请重试");
      setPhase("error");
    } finally {
      setBinding(false);
    }
  };

  const handleUnbind = async () => {
    setUnbinding(true);
    try {
      const res = await fetch("/api/auth/wechat/unbind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "解绑失败，请重试");
      setBound(false);
      toast.success("已解除微信绑定");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解绑失败，请重试");
    } finally {
      setUnbinding(false);
    }
  };

  const reset = () => {
    setPhase("idle");
    setErrorText("");
    setQrContent("");
    setStateToken("");
  };

  return (
    <div className="bg-card border border-border rounded-lg p-5 space-y-4">
      <div className="text-foreground text-sm font-semibold select-none flex items-center gap-1.5">
        <MessageCircle className="size-4 text-brand" />
        微信登录
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed max-w-lg">
        绑定微信后，可在登录页使用「微信登录」扫码免密登录。
        {!bound && "绑定微信需先完成扫码确认；解绑需账户已设置密码，否则将导致无法登录。"}
      </p>

      {loading ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs select-none">
          <Loader2 className="size-3.5 animate-spin" />
          正在加载绑定状态...
        </div>
      ) : (
        <div className="space-y-4">
          {bound ? (
            <div className="flex flex-wrap items-center gap-3 select-none">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-success/10 text-success border-success/20">
                已绑定
              </span>
              <Button
                variant="outline"
                className="h-9 rounded-lg text-xs text-destructive border border-destructive/30 bg-transparent hover:bg-destructive hover:text-destructive-foreground transition-all font-semibold flex items-center gap-1"
                onClick={handleUnbind}
                disabled={unbinding}
              >
                {unbinding ? <Loader2 className="size-3 animate-spin" /> : <Unlink className="size-3" />}
                解除绑定
              </Button>
            </div>
          ) : phase === "idle" ? (
            <Button
              className="h-9 rounded-lg text-xs bg-brand hover:bg-brand-muted text-brand-foreground font-semibold flex items-center gap-1"
              onClick={handleStartBind}
            >
              <Smartphone className="size-3" />
              绑定微信
            </Button>
          ) : phase === "creating" ? (
            <div className="flex items-center gap-2 text-muted-foreground text-xs select-none">
              <Loader2 className="size-3.5 animate-spin" />
              正在生成绑定二维码...
            </div>
          ) : phase === "error" ? (
            <div className="flex flex-col items-start gap-3">
              <div className="w-full bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
                {errorText || "二维码生成失败，请稍后重试"}
              </div>
              <Button
                variant="outline"
                className="h-9 rounded-lg text-xs border-border bg-transparent text-muted-foreground hover:bg-card flex items-center gap-1"
                onClick={reset}
              >
                <RefreshCw className="size-3" />
                返回
              </Button>
            </div>
          ) : (
            /* phase === "ready"：mock 通道内联二维码 */
            <div className="flex flex-col items-start gap-3">
              <div className="bg-card border border-border rounded-lg p-4 ">
                <QRPlaceholder payload={qrContent} size={160} />
              </div>
              <div className="flex items-center gap-1.5 text-muted-foreground text-xs select-none">
                <Smartphone className="size-3.5" />
                请使用微信扫描二维码绑定
              </div>
              {errorText && (
                <div className="w-full bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
                  {errorText}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleMockConfirm}
                  disabled={binding}
                  className="px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 disabled:opacity-50 rounded-md transition-colors select-none cursor-pointer flex items-center gap-1.5"
                >
                  {binding && <Loader2 className="size-3.5 animate-spin" />}
                  模拟扫码确认（开发环境）
                </button>
                <Button
                  variant="ghost"
                  className="h-9 rounded-lg text-xs text-muted-foreground hover:bg-card"
                  onClick={reset}
                  disabled={binding}
                >
                  取消
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
