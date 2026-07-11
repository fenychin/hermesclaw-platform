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

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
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
  Sparkles,
} from "lucide-react"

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

export default function RedeemClient({ token, error }: RedeemClientProps) {
  const router = useRouter()
  const [status, setStatus] = useState<
    "idle" | "redeeming" | "success" | "error"
  >(error ? "error" : "idle")
  const [result, setResult] = useState<RedeemResult | null>(null)

  // 已登录用户自动兑换
  useEffect(() => {
    if (!token || error) return
    if (status !== "idle") return

    let cancelled = false
    const doRedeem = async () => {
      setStatus("redeeming")
      try {
        const res = await fetch("/api/governance/invite-tokens/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        })
        const json: RedeemResult = await res.json()
        if (cancelled) return

        if (json.success) {
          setResult(json)
          setStatus("success")
          // 延迟跳转让用户看到成功状态
          setTimeout(() => {
            router.push("/invite-onboarding")
          }, 1500)
        } else {
          setResult(json)
          setStatus("error")
        }
      } catch (e) {
        if (cancelled) return
        setResult({
          success: false,
          error: "NETWORK_ERROR",
          message: "网络异常，请稍后重试",
        })
        setStatus("error")
      }
    }
    doRedeem()

    return () => {
      cancelled = true
    }
  }, [token, error, status, router])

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
            <Button asChild variant="outline">
              <Link href="/">返回首页</Link>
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
            <Button asChild className="w-full">
              <Link href={loginUrl}>
                <LogIn className="mr-2 size-4" />
                登录账户
              </Link>
            </Button>
            <Button asChild variant="outline" className="w-full">
              <Link href={registerUrl}>注册新账户</Link>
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
              asChild
              variant="outline"
              className="mt-4"
            >
              <Link href="/invite-onboarding">
                <Sparkles className="mr-2 size-4" />
                进入测试中心
              </Link>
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
            <Button asChild variant="outline">
              <Link href="/">返回首页</Link>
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
    default:
      return {
        title: "兑换失败",
        description: "邀约兑换过程中出现异常，请稍后重试或联系管理员。",
        color: "text-rose-500",
      }
  }
}
