"use client";

import { useState, useEffect } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, Loader2, Smartphone, MessageCircle } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { emailOrPhoneSchema } from "@/lib/account-id";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// PERF: Turnstile 懒加载 (12MB main-app.js 的显著贡献者)
// Cloudflare Turnstile 脚本在浏览器端加载，SSR 时不需要
const Turnstile = dynamic(
  () => import("@marsidev/react-turnstile").then((mod) => mod.Turnstile),
  { ssr: false, loading: () => <div className="h-[65px] bg-card border border-border rounded-lg animate-pulse" /> }
);

const loginSchema = z.object({
  // 兼容邮箱或手机号
  email: emailOrPhoneSchema("请输入有效的邮箱或手机号"),
  password: z.string().min(1, "密码不能为空"),
  rememberMe: z.boolean().optional(),
  turnstileToken: z.string().optional(),
});

type LoginFormValues = z.infer<typeof loginSchema>;

// 微信回调回跳错误码（/api/auth/wechat/callback 302 产出）
const WECHAT_ERROR_TEXT: Record<string, string> = {
  "wechat-callback": "微信登录回调校验失败，请重新扫码",
  "wechat-expired": "微信登录会话已过期，请重新扫码",
};

export default function LoginPage() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState("");
  // 2026-11-06 ADMIN 反馈：邀约已关闭/过期的账户登录时弹窗告示，避免用户
  // 把「邀约到期」误解为平台 bug（API 返回 code=ACCOUNT_EXPIRED 时触发）
  const [expiredNoticeOpen, setExpiredNoticeOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [activeTab, setActiveTab] = useState("password");

  useEffect(() => {
    // Turnstile 仅客户端渲染；SSR 时挂载态置位属同步外部系统（hydration 边界）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const errorParam = params.get("error");
      if (errorParam) {
        if (errorParam === "OAuthAccountNotLinked") {
          setSubmitError("该邮箱已通过密码注册。为了安全关联您的 Google 账号，请先输入密码登录您的账户。");
        } else if (errorParam === "oauth-invite-only") {
          setSubmitError("测试阶段暂未开放 Google 注册，请通过邀约链接注册或使用邮箱密码登录。");
        } else if (errorParam === "oauth-no-email") {
          setSubmitError("Google 账户未返回邮箱，无法登录。");
        } else if (WECHAT_ERROR_TEXT[errorParam]) {
          // 微信回调错误：自动切到扫码 Tab 并透传提示
          setActiveTab("wechat");
          setSubmitError(WECHAT_ERROR_TEXT[errorParam]);
        } else {
          setSubmitError("同步登录会话失败，请重试");
        }
        // 清除 URL 中的 error 标志，防止干扰后续的 credentials 登录请求
        // 但保留 callbackUrl 参数（邀约 redeem 回跳需要）
        const callbackUrl = params.get("callbackUrl");
        const newUrl = callbackUrl
          ? `${window.location.pathname}?callbackUrl=${encodeURIComponent(callbackUrl)}`
          : window.location.pathname;
        window.history.replaceState({}, "", newUrl);
      }
    }
  }, []);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
      rememberMe: false,
      turnstileToken: "",
    },
  });

  const onSubmit = async (data: LoginFormValues) => {
    setSubmitError("");
    try {
      let token = data.turnstileToken;
      if (!token) {
        // 无 Turnstile siteKey = 未配置 = 自动跳过
        // 或 NEXT_PUBLIC_DISABLE_TURNSTILE=true = 显式禁用
        if (
          !siteKey || process.env.NEXT_PUBLIC_DISABLE_TURNSTILE === "true"
        ) {
          token = "dev-skip";
        } else {
          setSubmitError("请完成人机验证挑战");
          return;
        }
      }

      // 1. 调用本地登录 API 路由（执行 Turnstile 校验与密码比对）
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: data.email,
          password: data.password,
          turnstileToken: token,
        }),
      });

      const result = await res.json();
      if (!res.ok) {
        // 邀约已关闭/过期：以弹窗为主告示（不走通用横幅），明确告知是邀约到期
        if (result.code === "ACCOUNT_EXPIRED") {
          setSubmitError("");
          setExpiredNoticeOpen(true);
          return;
        }
        throw new Error(result.error || "登录校验失败");
      }

      // 2. 校验成功，在 next-auth 中登录并写入 session cookie
      //   2026-08-10 租户隔离修复：在此步骤前先同步 workspaceId 到 Zustand store，
      //   消除 useUser store 默认值 "" 到 WorkspaceProvider mount 之间的 race window。
      //   login API 返回的 workspaceId 与 buildWorkspaceContext 解析一致（优先非 default）。
      if (result.workspaceId) {
        try {
          const { useUser } = await import("@/hooks/use-user")
          useUser.getState().setWorkspaceId(result.workspaceId)
        } catch {}
      }

      const signInRes = await signIn("credentials", {
        email: data.email,
        password: data.password,
        redirect: false,
      });

      if (signInRes?.error) {
        throw new Error("同步登录会话失败，请重试");
      }

      // 3. 跳转决策：
      //   - mustChangePassword=true → 强制跳转 /settings/security?force=1 改密码
      //     （邀约审批账号使用统一初始密码，必须改密码才能继续使用系统）
      //   - 有 callbackUrl → 回跳（如邀约 redeem 流程）
      //   - 默认 → /workspace/chat
      const params = new URLSearchParams(window.location.search);
      const callbackUrl = params.get("callbackUrl");
      // 开放重定向防护：仅允许站内相对路径回跳（禁止外部 URL 与协议相对 //evil.com）
      const isSafeCallback =
        !!callbackUrl &&
        callbackUrl.startsWith("/") &&
        !callbackUrl.startsWith("//") &&
        !callbackUrl.startsWith("/\\");
      let targetUrl: string;
      if (result.mustChangePassword) {
        // 强制改密码：忽略 callbackUrl，改密码后会跳重新登录
        targetUrl = "/settings/security?force=1";
      } else if (isSafeCallback && callbackUrl) {
        targetUrl = callbackUrl;
      } else {
        targetUrl = "/workspace/chat";
      }
      router.push(targetUrl);
      router.refresh();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "登录失败，请稍后重试");
    }
  };

  const handleGoogleLogin = () => {
    const params = new URLSearchParams(window.location.search);
    const callbackUrl = params.get("callbackUrl") || "/workspace/chat";
    signIn("google", { callbackUrl });
  };

  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";

  return (
    <div className="space-y-6">
      {/* 标题 */}
      <div className="text-center lg:text-left select-none">
        <div className="text-foreground text-2xl font-bold tracking-tight">
          欢迎回来
        </div>
        <div className="text-muted-foreground text-xs mt-1">
          请选择您的登录方式继续
        </div>
      </div>

      {/* 错误展示 */}
      {submitError && (
        <div className="bg-destructive/10 border border-destructive/20 text-destructive rounded-lg p-3 text-xs leading-relaxed">
          {submitError}
        </div>
      )}

      {/* Google OAuth 登录按钮 — 仅在服务端启用 Google OAuth 时显示 */}
      {process.env.NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED === "true" && (
      <button
        type="button"
        onClick={handleGoogleLogin}
        className="w-full flex items-center justify-center bg-secondary text-secondary-foreground hover:bg-accent transition-colors border border-border rounded-lg py-2.5 text-sm font-medium cursor-pointer"
      >
        <svg className="mr-2.5 size-4" viewBox="0 0 24 24">
          <path
            fill="currentColor"
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          />
          <path
            fill="currentColor"
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          />
          <path
            fill="currentColor"
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
          />
          <path
            fill="currentColor"
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
          />
        </svg>
        使用 Google 登录
      </button>
      )}

      {/* 三种登录方式 Tab：账号密码 / 手机验证码 / 微信扫码 */}
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v || "password")}>
        <TabsList variant="line" className="w-full border-b border-border pb-1">
          <TabsTrigger value="password" className="flex-1 text-xs">
            账号密码
          </TabsTrigger>
          <TabsTrigger value="sms" className="flex-1 text-xs">
            手机登录
          </TabsTrigger>
          <TabsTrigger value="wechat" className="flex-1 text-xs">
            微信登录
          </TabsTrigger>
        </TabsList>

        <TabsContent value="password" className="pt-5">
          {/* 登录表单（错误提示复用顶部全局区，避免同屏重复） */}
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {/* 邮箱或手机号 */}
        <div className="flex flex-col gap-1.5">
          <label className="text-foreground text-xs font-semibold select-none">
            邮箱或手机号
          </label>
          <input
            type="text"
            placeholder="邮箱或手机号"
            {...register("email")}
            className="w-full h-10 px-3 text-sm bg-transparent border border-input rounded-md text-foreground placeholder:text-muted-foreground outline-none transition-all focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          {errors.email && (
            <span className="text-destructive text-xs leading-none mt-0.5">{errors.email.message}</span>
          )}
        </div>

        {/* 密码 */}
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between items-center select-none">
            <label className="text-foreground text-xs font-semibold">密码</label>
            <Link
              href="/forgot-password"
              className="text-brand text-xs hover:underline"
            >
              忘记密码？
            </Link>
          </div>
          <div className="relative">
            <input
              type={showPassword ? "text" : "password"}
              placeholder="••••••••"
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

        {/* 记住我 */}
        <div className="flex items-center gap-2 select-none py-1">
          <input
            id="rememberMe"
            type="checkbox"
            {...register("rememberMe")}
            className="size-4 rounded-md border-border bg-transparent text-brand focus:ring-2 focus:ring-ring/30 cursor-pointer"
          />
          <label htmlFor="rememberMe" className="text-muted-foreground text-xs cursor-pointer">
            记住我
          </label>
        </div>

        {/* Turnstile 验证框 */}
        {siteKey ? (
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
          </div>
        ) : (
          <div className="text-[10px] text-muted-foreground/40 text-center leading-normal select-none py-2">
            人机验证已禁用（开发模式）
          </div>
        )}

        {/* CTA 按钮 */}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full h-11 bg-brand text-brand-foreground hover:bg-brand-muted disabled:bg-brand/50 rounded-lg flex items-center justify-center font-semibold text-sm transition-all select-none cursor-pointer"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" />
              正在登录...
            </>
          ) : (
            "登 录"
          )}
        </button>
      </form>
        </TabsContent>

        <TabsContent value="sms" className="pt-5">
          {/* 手机登录暂未开放（2026-09-04 起入口关闭，组件保留待后续开放） */}
          <div className="flex flex-col items-center gap-3 py-8 text-center select-none">
            <Smartphone className="size-6 text-muted-foreground" />
            <div className="text-foreground text-sm font-semibold">邀请测试中</div>
            <div className="text-muted-foreground text-xs leading-relaxed max-w-[240px]">
              暂不开放个人注册登录，敬请期待！
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("password")}
              className="mt-1 px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 rounded-md transition-colors select-none cursor-pointer"
            >
              使用账号密码登录
            </button>
          </div>
        </TabsContent>

        <TabsContent value="wechat" className="pt-5">
          {/* 微信登录暂未开放（2026-09-04 起入口关闭，组件保留待后续开放） */}
          <div className="flex flex-col items-center gap-3 py-8 text-center select-none">
            <MessageCircle className="size-6 text-muted-foreground" />
            <div className="text-foreground text-sm font-semibold">邀请测试中</div>
            <div className="text-muted-foreground text-xs leading-relaxed max-w-[240px]">
              暂不开放个人注册登录，敬请期待！
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("password")}
              className="mt-1 px-4 h-9 text-xs font-medium text-brand border border-brand/40 hover:bg-brand/5 rounded-md transition-colors select-none cursor-pointer"
            >
              使用账号密码登录
            </button>
          </div>
        </TabsContent>
      </Tabs>

      {/* 邀约过期弹窗告示（2026-11-06 ADMIN 反馈：已关闭/过期邀约账户再次登录时告示，
          以免用户误以为是平台 bug） */}
      <AlertDialog open={expiredNoticeOpen} onOpenChange={setExpiredNoticeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>账户已过期</AlertDialogTitle>
            <AlertDialogDescription>
              账户已过期，请联系管理员。您的邀约测试期已结束，暂时无法登录；
              如需继续使用，请联系管理员恢复邀约或申请延期。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>我知道了</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 底部提示：邀约注册制 */}
      <div
        data-testid="login-invite-notice"
        className="text-center text-xs select-none rounded-lg border border-brand/25 bg-brand/5 p-3"
      >
        <div className="text-foreground font-semibold mb-1">邀约注册制</div>
        <div className="text-muted-foreground leading-relaxed">
          测试阶段暂未开放个人注册，如需账户请通过邀约链接注册，或联系管理员。
        </div>
      </div>

      {/* 服务条款 & 隐私政策 */}
      <div className="text-center text-[10px] text-muted-foreground/40 leading-normal pt-2 select-none">
        登录即表示您同意我们的
        <br />
        <Link href="/terms" className="text-brand/60 hover:text-brand transition-colors">服务条款</Link>
        与
        <Link href="/privacy" className="text-brand/60 hover:text-brand transition-colors ml-1">隐私政策</Link>
      </div>
    </div>
  );
}
