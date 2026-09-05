"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { completeTicketLogin } from "./finalize-login";

// Turnstile 懒加载（与 /login 密码表单同一模式）
const Turnstile = dynamic(
  () => import("@marsidev/react-turnstile").then((mod) => mod.Turnstile),
  { ssr: false, loading: () => <div className="h-[65px] bg-card border border-border rounded-lg animate-pulse" /> }
);

const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const CODE_PATTERN = /^\d{6}$/;

// ============================================================
// 手机验证码登录表单（参考图 2 中部样式）
// 流程：发码（60s 倒计时）→ 验码登录（API 返回一次性 otpTicket）
//       → signIn("credentials", { email, otpTicket }) 建立会话
// ============================================================

export function SmsLoginForm() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [codeError, setCodeError] = useState("");
  const [formError, setFormError] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // Turnstile 仅客户端渲染；SSR 时挂载态置位属同步外部系统（hydration 边界）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setInterval(() => setCountdown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [countdown]);

  const resolveTurnstileToken = (): string | null => {
    if (turnstileToken) return turnstileToken;
    // 无 siteKey = 未配置自动跳过；或 NEXT_PUBLIC_DISABLE_TURNSTILE=true 显式禁用
    if (!siteKey || process.env.NEXT_PUBLIC_DISABLE_TURNSTILE === "true") return "dev-skip";
    return null;
  };

  const handleSendCode = async () => {
    setFormError("");
    setInfoMessage("");
    if (!PHONE_PATTERN.test(phone)) {
      setPhoneError("请输入有效的中国大陆手机号");
      return;
    }
    setPhoneError("");
    const token = resolveTurnstileToken();
    if (!token) {
      setFormError("请完成人机验证挑战");
      return;
    }
    setSending(true);
    try {
      const res = await fetch("/api/auth/sms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, turnstileToken: token }),
      });
      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || "验证码发送失败，请稍后重试");
      }
      // 统一防枚举文案：不泄露号码是否受邀
      setInfoMessage(result.message || "验证码已发送，5 分钟内有效");
      setCountdown(60);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "验证码发送失败，请稍后重试");
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setInfoMessage("");
    if (!PHONE_PATTERN.test(phone)) {
      setPhoneError("请输入有效的中国大陆手机号");
      return;
    }
    if (!CODE_PATTERN.test(code)) {
      setCodeError("请输入 6 位数字验证码");
      return;
    }
    const token = resolveTurnstileToken();
    if (!token) {
      setFormError("请完成人机验证挑战");
      return;
    }
    setPhoneError("");
    setCodeError("");
    setSubmitting(true);
    try {
      // 1. 验码登录：服务端完成校验/锁定检查/workspace 供给，签发 otpTicket
      const res = await fetch("/api/auth/sms/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code, turnstileToken: token }),
      });
      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || "登录失败，请稍后重试");
      }

      // 2. 一次性票据换取 JWT 会话（票据 60s TTL、单次有效）
      const signInRes = await signIn("credentials", {
        email: result.user.email,
        otpTicket: result.otpTicket,
        redirect: false,
      });
      if (signInRes?.error) {
        throw new Error("同步登录会话失败，请重试");
      }

      // 3. 跳转决策与密码登录一致（强制改密/callbackUrl/默认工作台）
      await completeTicketLogin(result, router);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "登录失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* 错误 / 提示展示 */}
      {formError && (
        <div className="bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
          {formError}
        </div>
      )}
      {infoMessage && !formError && (
        <div className="bg-brand/5 border border-brand/20 text-foreground rounded-lg p-3 text-xs leading-relaxed">
          {infoMessage}
        </div>
      )}

      {/* 手机号（+86 前缀，参考图 2） */}
      <div className="flex flex-col gap-1.5">
        <label className="text-foreground text-xs font-semibold select-none">
          手机号
        </label>
        <div className="flex h-10 rounded-md border border-input overflow-hidden transition-all focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
          <span className="flex items-center px-3 text-sm text-muted-foreground bg-muted/40 border-r border-border select-none">
            +86
          </span>
          <input
            type="tel"
            inputMode="numeric"
            maxLength={11}
            autoComplete="tel"
            placeholder="请输入手机号"
            value={phone}
            onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
            className="flex-1 px-3 text-sm bg-transparent text-foreground placeholder:text-muted-foreground outline-none min-w-0"
          />
        </div>
        {phoneError && (
          <span className="text-destructive text-xs leading-none mt-0.5">{phoneError}</span>
        )}
      </div>

      {/* 验证码 + 获取按钮（60s 倒计时） */}
      <div className="flex flex-col gap-1.5">
        <label className="text-foreground text-xs font-semibold select-none">
          验证码
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
            placeholder="6 位数字验证码"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="flex-1 h-10 px-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 min-w-0"
          />
          <button
            type="button"
            onClick={handleSendCode}
            disabled={sending || countdown > 0}
            className="h-10 px-3 shrink-0 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors select-none cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {sending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : countdown > 0 ? (
              `${countdown}s 后重发`
            ) : (
              "获取验证码"
            )}
          </button>
        </div>
        {codeError && (
          <span className="text-destructive text-xs leading-none mt-0.5">{codeError}</span>
        )}
      </div>

      {/* Turnstile 验证框 */}
      {siteKey ? (
        <div className="bg-card p-3 border border-border rounded-lg flex flex-col items-center justify-center gap-1.5 min-h-[74px]">
          {mounted && (
            <Turnstile
              siteKey={siteKey}
              options={{ theme: "dark" }}
              onSuccess={(token) => setTurnstileToken(token)}
              onError={() => setTurnstileToken("")}
              onExpire={() => setTurnstileToken("")}
            />
          )}
        </div>
      ) : (
        <div className="text-[10px] text-muted-foreground/40 text-center leading-normal select-none py-2">
          人机验证已禁用（开发模式）
        </div>
      )}

      {/* CTA 按钮 */}
      <button
        type="submit"
        disabled={submitting}
        className="w-full h-11 bg-brand text-brand-foreground hover:bg-brand-muted disabled:bg-brand/50 rounded-lg flex items-center justify-center font-semibold text-sm transition-all select-none cursor-pointer"
      >
        {submitting ? (
          <>
            <Loader2 className="mr-2 size-4 animate-spin" />
            正在登录...
          </>
        ) : (
          "立即登录"
        )}
      </button>
    </form>
  );
}
