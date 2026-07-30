"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { validatePasswordStrength } from "@/lib/password-policy";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const email = searchParams.get("email");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!token || !email) {
      setError("无效的重置链接，请重新申请密码重置");
    }
  }, [token, email]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }

    // I-P0-1 修复：前端密码校验对齐后端 passwordSchema（8 位+大小写+数字+特殊字符）
    // —— 原校验 min(6) 与后端不一致，用户可能设置弱密码被前端通过但后端拒绝
    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, email, password, confirmPassword }),
      });

      const data = await res.json();
      if (!data.success) {
        setError(data.error || "重置失败");
        return;
      }

      setSuccess("密码重置成功！即将跳转到登录页...");
      setTimeout(() => router.push("/login"), 2000);
    } catch {
      setError("请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-md space-y-6 bg-card border border-border rounded-lg p-8">
        <div className="text-center space-y-2">
          <h1 className="text-xl font-bold text-foreground">重置密码</h1>
          <p className="text-sm text-muted-foreground">请输入新密码</p>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-sm">
            {error}
          </div>
        )}

        {success ? (
          <div className="p-3 rounded-lg bg-success/10 border border-success/20 text-success text-sm">
            {success}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-muted-foreground mb-1.5">新密码</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="w-full h-10 px-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                placeholder="至少 8 位，含大小写字母、数字和特殊字符"
              />
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1.5">确认新密码</label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
                className="w-full h-10 px-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                placeholder="再次输入新密码"
              />
            </div>

            <button
              type="submit"
              disabled={loading || !token}
              className="w-full h-11 bg-brand text-brand-foreground hover:bg-brand-muted disabled:opacity-50 rounded-lg font-semibold text-sm transition-colors flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="size-4 animate-spin" />}
              重置密码
            </button>

            <div className="text-center">
              <Link href="/login" className="text-xs text-brand hover:underline">
                返回登录
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="size-8 text-brand animate-spin" />
      </div>
    }>
      <ResetPasswordForm />
    </Suspense>
  );
}
