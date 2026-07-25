"use client"

/**
 * 邀约兑换页客户端
 *
 * 三域归属：Hermes / Governance（前端入口）
 *
 * 状态机：
 *   - NO_TOKEN: URL 无 token 参数
 *   - AUTH_REQUIRED: 未登录，展示登录/注册引导
 *   - REDEEMING: 正在兑换
 *   - SUCCESS: 兑换成功，跳转 onboarding
 *   - ERROR: 兑换失败，展示错误信息
 */

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  LogIn,
  Mail,
  RefreshCw,
  Sparkles,
} from "lucide-react"
import { fetchWithWorkspace } from "@/lib/api-client"

interface RedeemClientProps {
  token: string | null
  error: "NO_TOKEN" | "AUTH_REQUIRED" | null
}

interface RedeemResult {
  success: boolean
  error?: string
  message?: string
  workspaceId?: string
  bindingId?: string
}

// 单次兑换请求硬超时（防御 fetch 卡死 / dev server 冷编译）
const REDEEM_TIMEOUT_MS = 30_000

export default function RedeemClient({ token, error }: RedeemClientProps) {
  const router = useRouter()
  const [status, setStatus] = useState<
    "idle" | "redeeming" | "success" | "error"
  >(error ? "error" : "idle")
  const [result, setResult] = useState<RedeemResult | null>(null)

  // 守卫：避免 React 19 StrictMode 双调用 + Turbopack HMR 重挂载时
  // 重复触发 fetch（一旦某个 effect 拿到控制权，后续 mount 不再发起请求）。
  // 同时也是"重试"按钮的入口：retryTick++ 时清空 guard。
  const initiatedRef = useRef(false)
  const [retryTick, setRetryTick] = useState(0)

  // mounted 标记：防止"组件已真卸载"后还 setState（StrictMode 假卸载不算）。
  // 用 ref 而非 useState 避免触发额外渲染。
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!token || error) return
    if (initiatedRef.current) return
    initiatedRef.current = true

    // 关键修复（v3 第三次）：不要在 cleanup 里 abort fetch！
    // 旧实现（AbortController + cleanup.abort）在 React 19 StrictMode 下会死锁：
    //   1) 第一次 effect 启动 fetch1
    //   2) StrictMode 立即 unmount → cleanup 调 ac1.abort() → fetch1 被取消
    //   3) 第二次 effect 因 initiatedRef=true 直接 return → 不再发起 fetch2
    //   4) 结果：没有任何 fetch 在飞，页面卡在 "redeeming"
    // 修复：让 fetch 跑完。状态更新用 mountedRef 守门（真正卸载时不写 state）。
    // 超时仍由 setTimeout 触发（30s 兜底），并在 fetch 完成时清掉。
    const timeoutId = setTimeout(() => {
      if (!mountedRef.current) return
      setResult({
        success: false,
        error: "REDEEM_TIMEOUT",
        message: `兑换请求超过 ${REDEEM_TIMEOUT_MS / 1000} 秒未响应，请重试或检查网络。`,
      })
      setStatus("error")
      initiatedRef.current = false
    }, REDEEM_TIMEOUT_MS)

    const doRedeem = async () => {
      setStatus("redeeming")
      try {
        const res = await fetchWithWorkspace("/api/governance/invite-tokens/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        })
        if (!mountedRef.current) return
        clearTimeout(timeoutId)
        let json: RedeemResult
        try {
          json = (await res.json()) as RedeemResult
        } catch {
          json = {
            success: false,
            error: "NETWORK_ERROR",
            message: `接口返回非 JSON（status=${res.status}）`,
          }
        }

        if (json?.success) {
          setResult(json)
          setStatus("success")
          setTimeout(() => {
            if (mountedRef.current) router.push("/invite-onboarding")
          }, 1500)
        } else {
          setResult(json)
          setStatus("error")
          // 失败后允许重试
          initiatedRef.current = false
        }
      } catch (e) {
        if (!mountedRef.current) return
        clearTimeout(timeoutId)
        setResult({
          success: false,
          error: "NETWORK_ERROR",
          message: (e as Error)?.message || "网络异常，请稍后重试",
        })
        setStatus("error")
        // 失败后允许重试
        initiatedRef.current = false
      }
    }
    doRedeem()

    // 故意不在 cleanup 里 abort fetch（理由见上注释）；
    // 真卸载由 mountedRef 拦截状态写入，timeout 由 fetch 完成时清掉
    return () => {
      // no-op
    }
  }, [token, error, router, retryTick])

  // 手动重试：仅 error 状态可见，避免误触
  const handleRetry = () => {
    initiatedRef.current = false
    setResult(null)
    setStatus("redeeming")
    setRetryTick((t) => t + 1)
  }

  // 无 token
  if (error === "NO_TOKEN" || !token) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="max-w-md">
          <CardHeader className="text-center">
            <AlertTriangle className="mx-auto mb-3 size-10 text-amber-500" />
            <CardTitle>兑换链接无效</CardTitle>
            <CardDescription>
              邀约链接中缺少必要的 token 参数，请检查邮件中的链接是否完整。
            </CardDescription>
          </CardHeader>
          <CardContent className="text-center">
            <Button variant="outline" onClick={() => router.push("/")}>
              返回首页
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  // 未登录
  if (error === "AUTH_REQUIRED") {
    const loginUrl = `/login?callbackUrl=${encodeURIComponent(`/invite/redeem?token=${token}`)}`
    const registerUrl = `/register?callbackUrl=${encodeURIComponent(`/invite/redeem?token=${token}`)}`
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-primary/10">
              <Mail className="size-6 text-primary" />
            </div>
            <CardTitle>您收到一份测试邀约</CardTitle>
            <CardDescription>
              请先登录或注册账户以完成邀约兑换。兑换后您将进入专属测试工作区。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button className="w-full" onClick={() => router.push(loginUrl)}>
              <LogIn className="mr-2 size-4" />
              登录账户
            </Button>
            <Button variant="outline" className="w-full" onClick={() => router.push(registerUrl)}>
              注册新账户
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  // 正在兑换
  if (status === "redeeming") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="max-w-md">
          <CardContent className="flex flex-col items-center pt-6 text-center">
            <Loader2 className="mb-4 size-10 animate-spin text-primary" />
            <p className="text-lg font-medium">正在兑换邀约…</p>
            <p className="mt-1 text-sm text-muted-foreground">
              正在为您创建隔离测试工作区
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  // 兑换成功
  if (status === "success") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="max-w-md">
          <CardContent className="flex flex-col items-center pt-6 text-center">
            <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100">
              <CheckCircle2 className="size-6 text-emerald-600" />
            </div>
            <p className="text-lg font-medium">邀约兑换成功！</p>
            <p className="mt-1 text-sm text-muted-foreground">
              正在跳转到测试中心…
            </p>
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => router.push("/invite-onboarding")}
            >
              <Sparkles className="mr-2 size-4" />
              进入测试中心
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  // 兑换失败
  if (status === "error" && result) {
    const errorConfig = getErrorConfig(result.error)
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="max-w-md">
          <CardHeader className="text-center">
            <AlertTriangle
              className={`mx-auto mb-3 size-10 ${errorConfig.color}`}
            />
            <CardTitle>{errorConfig.title}</CardTitle>
            <CardDescription>{result.message || errorConfig.description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-center">
            {result.error === "INVITE_EMAIL_MISMATCH" && (
              <p className="text-xs text-muted-foreground">
                邀约发送的邮箱与当前登录账户的邮箱不一致，请使用收到邀约邮件的邮箱登录。
              </p>
            )}
            {result.error === "EMAIL_NOT_VERIFIED" && (
              <p className="text-xs text-muted-foreground">
                请先在账户设置中完成邮箱验证，然后重新点击邀约链接。
              </p>
            )}
            <Button variant="outline" onClick={() => router.push("/")}>
              返回首页
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return null
}

function getErrorConfig(error?: string): {
  title: string
  description: string
  color: string
} {
  switch (error) {
    case "INVITE_INVALID_OR_EXPIRED":
      return {
        title: "邀约链接无效或已过期",
        description: "此邀约链接可能已使用过或已过期，请联系管理员获取新的邀约。",
        color: "text-rose-500",
      }
    case "INVITE_ALREADY_REDEEMED":
      return {
        title: "邀约已使用",
        description: "此邀约链接已被使用过，每个邀约只能兑换一次。",
        color: "text-amber-500",
      }
    case "CAMPAIGN_NOT_ACTIVE":
      return {
        title: "邀约活动不可用",
        description: "邀约对应的测试活动已被关闭或暂停，请联系管理员。",
        color: "text-amber-500",
      }
    case "INVITE_EMAIL_MISMATCH":
      return {
        title: "邮箱不匹配",
        description: "当前登录账户的邮箱与邀约邮箱不一致。",
        color: "text-orange-500",
      }
    case "EMAIL_NOT_VERIFIED":
      return {
        title: "邮箱未验证",
        description: "需要先验证邮箱才能兑换邀约。",
        color: "text-amber-500",
      }
    case "BUDGET_EXHAUSTED":
      return {
        title: "预算已耗尽",
        description: "测试活动预算已达上限，请联系管理员调整预算。",
        color: "text-rose-500",
      }
    case "REDEEM_TIMEOUT":
      return {
        title: "请求超时",
        description: "兑换请求长时间未响应，可能是网络异常或服务端正在冷编译。",
        color: "text-orange-500",
      }
    case "NETWORK_ERROR":
      return {
        title: "网络异常",
        description: "无法连接到兑换服务，请检查网络后重试。",
        color: "text-orange-500",
      }
    default:
      return {
        title: "兑换失败",
        description: "邀约兑换过程中出现异常，请稍后重试或联系管理员。",
        color: "text-rose-500",
      }
  }
}
