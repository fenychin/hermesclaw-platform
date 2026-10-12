"use client";

import { useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { Loader2, Gift } from "lucide-react";

// I-P0-4 修复：邀约落地页跳转目标由 /register 改为 /login
//
// 原问题：
//   跳转到 /register，但 /register 已改造为邀约注册制提示页（不再有表单），
//   用户从邀约链接进入后会看到提示页而非任何可继续的流程，邀约闭环在此断裂。
//
// 新逻辑：
//   邀约注册制下账户由管理员审批通过后自动创建（统一初始密码），
//   邀约链接的实际作用是引导用户到登录页使用已创建的账户。
//   - 邀请码仍写入 sessionStorage 供后续场景使用（保留 L-02 修复的安全语义）
//   - 自动跳转到 /login 并携带 callbackUrl，用户登录后强制改密码完成邀约
//
// 兼容性：
//   - 用户已通过审批获得账户 → 直接登录 → 改密码 → 邀约闭环完成
//   - 用户尚未通过审批 → 登录失败提示"账户不存在"→ 联系管理员（与邀约注册制提示一致）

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
    // I-P0-4 修复：跳转到 /login（携带 callbackUrl 回到工作区）
    // —— 原跳转 /register 已废弃为提示页，邀约闭环在此断裂
    const timer = setTimeout(() => {
      router.push("/login?callbackUrl=/workspace");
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
          邀请码已自动激活，正在为您前往登录页面...
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground/60 bg-card border border-border px-3.5 py-1.5 rounded-full font-mono">
        <Loader2 className="size-3.5 text-brand animate-spin" />
        <span>激活码: {code}</span>
      </div>
    </div>
  );
}
