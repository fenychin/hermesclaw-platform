"use client";

import { useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { Loader2, Gift } from "lucide-react";

export default function InviteLandingPage() {
  const router = useRouter();
  const params = useParams();
  const code = params?.code as string;

  useEffect(() => {
    if (code) {
      // L-02 修复：改用 sessionStorage —— 邀请码仅在当前会话有效，关闭标签页即失效
      // —— 避免邀请码长期驻留 localStorage 被其他脚本读取或被攻击者利用
      // —— sessionStorage 跨标签页隔离，关闭即清除，符合一次性邀请码的安全语义
      try {
        sessionStorage.setItem("inviteCode", code);
      } catch {
        // 隐私模式或 sessionStorage 被禁用时静默失败，不影响跳转
      }
    }
    // 自动重定向到注册页面
    const timer = setTimeout(() => {
      router.push("/register");
    }, 1500);

    return () => clearTimeout(timer);
  }, [code, router]);

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center font-sans select-none space-y-6">
      <div className="size-16 rounded-full bg-card border border-border flex items-center justify-center text-brand animate-bounce shadow-lg shadow-brand/10">
        <Gift className="size-8 animate-pulse" />
      </div>
      <div className="text-center space-y-2">
        <h1 className="text-lg font-bold text-foreground">接受好友的 ORRIX 邀请</h1>
        <p className="text-xs text-muted-foreground max-w-xs leading-relaxed">
          邀请码已自动激活，正在为您前往注册页面...
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground/60 bg-card border border-border px-3.5 py-1.5 rounded-full font-mono">
        <Loader2 className="size-3.5 text-brand animate-spin" />
        <span>激活码: {code}</span>
      </div>
    </div>
  );
}
