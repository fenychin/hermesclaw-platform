"use client";

import { useState, useEffect, useRef } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, Loader2, Lock } from "lucide-react";
import { Turnstile } from "@marsidev/react-turnstile";
import Link from "next/link";

// 邀约注册制：register 页面已废弃
// 新流程：管理员在 /invite-campaigns/applications 审批通过后自动创建账号（统一初始密码）
// 用户用账号 + 初始密码登录后强制改密码完成邀约
// 此页面保留用于展示「邀约注册制」提示，引导用户联系管理员
const registerSchema = z.object({
  email: z.string().email("请输入有效的邮箱地址"),
  password: z.string().min(6, "密码长度不能少于 6 位"),
  confirmPassword: z.string(),
  turnstileToken: z.string().optional(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "两次输入的密码不一致",
  path: ["confirmPassword"],
});

type RegisterFormValues = z.infer<typeof registerSchema>;

export default function RegisterPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [mounted, setMounted] = useState(false);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";
  const prefillEmailRef = useRef<string | null>(null);
  if (typeof window !== "undefined" && prefillEmailRef.current === null) {
    prefillEmailRef.current =
      new URLSearchParams(window.location.search).get("email");
  }

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      email: prefillEmailRef.current ?? "",
      password: "",
      confirmPassword: "",
      turnstileToken: "",
    },
  });

  useEffect(() => {
    setMounted(true);
    if (prefillEmailRef.current) {
      setValue("email", prefillEmailRef.current, { shouldValidate: false });
    }
  }, [setValue]);

  const onSubmit = async (data: RegisterFormValues) => {
    setSubmitError("邀约注册制下，请通过管理员审批获取账号");
  };

  // 邀约注册制提示卡片：URL 缺少 invite 参数时展示
  if (!inviteToken) {
    return (
      <div className="space-y-6">
        <div className="text-center lg:text-left select-none">
          <div className="text-foreground text-2xl font-bold tracking-tight">
            邀约注册制
          </div>
          <div className="text-muted-foreground text-xs mt-1">
            测试阶段暂未开放个人注册
          </div>
        </div>

        <div
          data-testid="register-invite-notice"
          className="rounded-lg text-left border border-brand/35 bg-brand/8 p-5 space-y-3"
        >
          <div className="flex items-center gap-2 text-brand text-[10px] font-bold uppercase tracking-[.12em]">
            <span className="bg-brand rounded-full" style={{ width: 6, height: 6 }} />
            邀约注册制
          </div>
          <p className="text-foreground text-sm font-semibold leading-relaxed">
            测试阶段，暂时不对外开放个人注册，实施邀约注册制，有需要请与管理员联系。
          </p>
          <p className="text-muted-foreground text-xs leading-relaxed">
            受邀用户将通过专属邀约链接完成兑换，自动获得隔离的测试工作区与场景化引导。
          </p>
        </div>

        <div className="text-center text-xs select-none">
          <span className="text-muted-foreground">已有账号？</span>
          <Link href="/login" className="text-brand hover:underline font-semibold ml-1">
            登录
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 标题 */}
      <div className="text-center lg:text-left select-none">
        <div className="text-foreground text-2xl font-bold tracking-tight">
          邀约注册
        </div>
        <div className="text-muted-foreground text-xs mt-1 flex items-center gap-1.5 justify-center lg:justify-start">
          <Lock className="size-3" />
          通过邀约链接创建账户
        </div>
      </div>

      {/* 错误展示 */}
      {submitError && (
        <div className="bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
          {submitError}
        </div>
      )}

      {/* 注册表单（不再提供 Google 注册按钮 — 邀约阶段统一走邮箱注册） */}
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {/* 邮箱 */}
        <div className="flex flex-col gap-1.5">
          <label className="text-foreground text-xs font-semibold select-none">
            邮箱地址
          </label>
          <input
            type="email"
            placeholder="username@email.com"
            {...register("email")}
            className="w-full h-10 px-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          {errors.email && (
            <span className="text-destructive text-xs leading-none mt-0.5">{errors.email.message}</span>
          )}
        </div>

        {/* 密码 */}
        <div className="flex flex-col gap-1.5">
          <label className="text-foreground text-xs font-semibold select-none">
            设置密码
          </label>
          <div className="relative">
            <input
              type={showPassword ? "text" : "password"}
              placeholder="最少 6 位密码"
              {...register("password")}
              className="w-full h-10 pl-3 pr-10 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          {errors.password && (
            <span className="text-destructive text-xs leading-none mt-0.5">{errors.password.message}</span>
          )}
        </div>

        {/* 确认密码 */}
        <div className="flex flex-col gap-1.5">
          <label className="text-foreground text-xs font-semibold select-none">
            确认密码
          </label>
          <div className="relative">
            <input
              type={showConfirmPassword ? "text" : "password"}
              placeholder="请再次输入密码"
              {...register("confirmPassword")}
              className="w-full h-10 pl-3 pr-10 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
            >
              {showConfirmPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          {errors.confirmPassword && (
            <span className="text-destructive text-xs leading-none mt-0.5">{errors.confirmPassword.message}</span>
          )}
        </div>

        {/* Turnstile 验证框 */}
        <div className="bg-card p-3 border border-border rounded-lg flex flex-col items-center justify-center gap-1.5 min-h-[74px]">
          {mounted && (
            <Turnstile
              siteKey={siteKey}
              options={{ theme: "dark" }}
              onSuccess={(token) => setValue("turnstileToken", token, { shouldValidate: true })}
              onError={() => setValue("turnstileToken", "")}
              onExpire={() => setValue("turnstileToken", "")}
            />
          )}
          {process.env.NODE_ENV === "development" && (
            <div className="text-[10px] text-muted-foreground/40 text-center leading-normal select-none">
              本地开发环境下，若验证码加载失败将自动启用免检绕过
            </div>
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
              正在创建账户...
            </>
          ) : (
            "创建账户"
          )}
        </button>
      </form>

      {/* 底部跳转 */}
      <div className="text-center text-xs select-none">
        <span className="text-muted-foreground">已有账号？</span>
        <Link href="/login" className="text-brand hover:underline font-semibold ml-1">
          登录
        </Link>
      </div>

      {/* 服务条款 & 隐私政策 */}
      <div className="text-center text-[10px] text-muted-foreground/40 leading-normal pt-2 select-none">
        注册即表示您同意我们的
        <br />
        <Link href="/terms" className="text-brand/60 hover:text-brand transition-colors">服务条款</Link>
        与
        <Link href="/privacy" className="text-brand/60 hover:text-brand transition-colors ml-1">隐私政策</Link>
      </div>
    </div>
  );
}
