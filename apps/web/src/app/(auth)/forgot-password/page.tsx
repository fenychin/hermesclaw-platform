"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Mail, ArrowLeft, Loader2, CheckCircle2 } from "lucide-react";
import Link from "next/link";

const forgotPasswordSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
});

type ForgotPasswordFormValues = z.infer<typeof forgotPasswordSchema>;

export default function ForgotPasswordPage() {
  const [isSent, setIsSent] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  });

  const onSubmit = async (data: ForgotPasswordFormValues) => {
    setSubmitError("");
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.email }),
      });

      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || "发送重置链接失败");
      }

      setIsSent(true);
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : "请求失败，请稍后重试");
    }
  };

  // 成功状态卡片
  if (isSent) {
    return (
      <div className="space-y-6 text-center select-none">
        <div className="flex flex-col items-center justify-center p-6 bg-card border border-border rounded-lg space-y-4">
          <div className="flex size-14 items-center justify-center rounded-full bg-brand/10 border border-brand/20 text-brand animate-bounce">
            <CheckCircle2 className="size-8" />
          </div>
          <div className="space-y-1">
            <div className="text-foreground text-lg font-bold">邮件已发送，请查收</div>
            <p className="text-muted-foreground text-xs max-w-[280px] leading-relaxed mx-auto">
              重置密码链接已经发送到您的邮箱，请在 24 小时内点击链接完成重置。
            </p>
          </div>
        </div>

        <Link
          href="/login"
          className="w-full h-11 bg-brand text-brand-foreground hover:bg-brand-muted rounded-lg flex items-center justify-center font-semibold text-sm transition-all cursor-pointer"
        >
          返回登录
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 标题 */}
      <div className="text-center lg:text-left select-none">
        <div className="text-foreground text-2xl font-bold tracking-tight">
          忘记密码
        </div>
        <div className="text-muted-foreground text-xs mt-1">
          请输入您的邮箱以获取密码重置链接
        </div>
      </div>

      {/* 错误展示 */}
      {submitError && (
        <div className="bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
          {submitError}
        </div>
      )}

      {/* 表单 */}
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
        <div className="flex flex-col gap-1.5">
          <label className="text-foreground text-xs font-semibold select-none">
            注册邮箱
          </label>
          <div className="relative">
            <input
              type="email"
              placeholder="username@email.com"
              {...register("email")}
              className="w-full h-10 pl-10 pr-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          </div>
          {errors.email && (
            <span className="text-destructive text-xs leading-none mt-0.5">{errors.email.message}</span>
          )}
        </div>

        {/* CTA 按钮 */}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full h-11 bg-brand text-brand-foreground hover:bg-brand-muted disabled:bg-brand/50 rounded-lg flex items-center justify-center font-semibold text-sm transition-all select-none cursor-pointer"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" />
              正在发送...
            </>
          ) : (
            "发送重置链接"
          )}
        </button>
      </form>

      {/* 底部返回链接 */}
      <div className="flex justify-center select-none pt-2">
        <Link
          href="/login"
          className="flex items-center gap-1.5 text-muted-foreground hover:text-brand text-xs transition-colors font-medium"
        >
          <ArrowLeft className="size-3.5" />
          返回登录
        </Link>
      </div>
    </div>
  );
}
