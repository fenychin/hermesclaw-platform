"use client";

/**
 * Live Browser Button —— MVP 手动接管入口
 *
 * 设计边界（CLAUDE.md §2.2 / §4.1 / §5.2）：
 * - 仅在 handoff_required 阶段激活可点击
 * - 接管 = 在 L3 接管阶段为用户打开 LiveBrowserSession
 * - 三种状态：idle（无 task）/ ready（handoff_required，可点击接管）/ pending_handoff（点击后等待 LiveBrowserSession 创建）
 *
 * 实现要点（SEARCH-P2-#101）：
 * - 调用 POST /api/browser/profiles/[profileId]/session 创建 LiveBrowserSession
 * - profileId 来源：先 GET /api/browser/profiles 取当前用户 active profiles 列表，选第一个
 * - 拿到 liveViewerUrl → window.open 打开接管窗口（SEARCH-P3 todo；当前仅 toast）
 * - 失败回退：将 phase 切回 failed 并展示 toast
 */

import { useCallback, useState } from "react"
import { cn } from "@/lib/utils"
import { Globe, ExternalLink, Loader2 } from "lucide-react"
import { toast } from "sonner"
import type { SearchRunSnapshot } from "@/hooks/use-search-run"

export interface LiveBrowserButtonProps {
  snapshot: SearchRunSnapshot
  /** 上层通常把 requestHandoff 传入以切换到 handoff_required 阶段 */
  onRequestHandoff?: () => void
  disabled?: boolean
}

type ButtonState = "idle" | "ready" | "pending" | "active"

export function LiveBrowserButton({
  snapshot,
  onRequestHandoff,
  disabled = false,
}: LiveBrowserButtonProps) {
  const [pendingOpen, setPendingOpen] = useState(false)

  const state: ButtonState = (() => {
    if (!snapshot.taskId) return "idle"
    if (snapshot.phase !== "handoff_required") return "idle"
    // 进入此处 phase 必为 "handoff_required"
    if (pendingOpen) return "pending"
    return snapshot.handoffUrl ? "active" : "ready"
  })()

  const handleClick = useCallback(async () => {
    if (!snapshot.taskId) {
      // 没有 task: 不发起,只提示
      toast.info("实时浏览器", {
        description: "请先发起搜索任务，遇到验证码时可手动接管",
      })
      return
    }

    if (snapshot.phase !== "handoff_required") {
      // 还没到 handoff 阶段：上层可配置"主动进入"的语义
      onRequestHandoff?.()
      return
    }

    // handoff 阶段:基于 SearchTask.browserProfileId 创建 LiveBrowserSession
    if (!snapshot.taskId) {
      toast.error("实时浏览器接管需要 SearchTask")
      setPendingOpen(false)
      return
    }

    setPendingOpen(true)
    try {
      // SEARCH-P2-#101：先 GET 当前用户 active BrowserProfile 列表，选第一个 active 的
      //   之前错误地调 /api/browser/profiles/default/session（该 URL 不存在）
      let profileId = "default"  // 后端 404 时兜底引导用户去创建
      try {
        const profileRes = await fetch("/api/browser/profiles", {
          method: "GET",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
        })
        const profileJson = await profileRes.json().catch(() => ({}))
        const profiles = (profileJson.data?.profiles ?? []) as Array<{
          profileId: string
          status: string
        }>
        const active = profiles.find((p) => p.status === "active")
        if (active) profileId = active.profileId
      } catch {
        // 列出 profile 失败 → 用 default 让后端兜底
      }

      const res = await fetch(
        `/api/browser/profiles/${encodeURIComponent(profileId)}/session`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            taskId: snapshot.taskId,
            workflowRunId: snapshot.taskId,
            ttlMs: 30 * 60 * 1000,
          }),
        },
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.success || !json.data) {
        toast.error("创建实时浏览器 session 失败", {
          description:
            json.error ??
            (res.status === 404
              ? "未找到可用 BrowserProfile，请先在『浏览器画像』中创建"
              : `HTTP ${res.status}`),
        })
        setPendingOpen(false)
        return
      }
      const sessionId = json.data.sessionId as string | undefined
      toast.success("实时浏览器接管会话已创建", {
        description: sessionId
          ? `sessionId=${sessionId}，请在会话中心确认状态`
          : "请在会话中心查看会话状态",
      })
    } catch (err) {
      toast.error("实时浏览器不可用", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPendingOpen(false)
    }
  }, [snapshot.taskId, snapshot.phase, onRequestHandoff])

  const visibleLabel =
    state === "idle"
      ? "实时浏览器"
      : state === "ready"
        ? "启动接管"
        : state === "pending"
          ? "正在拉起…"
          : "已接管"

  const tone =
    state === "ready"
      ? "bg-warning text-warning-foreground hover:bg-warning/90"
      : state === "active"
        ? "bg-success/10 text-success border border-success/30"
        : "bg-muted text-muted-foreground hover:text-foreground hover:bg-muted/70"

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled || state === "pending"}
      aria-label="实时浏览器接管"
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        "disabled:opacity-60",
        tone,
      )}
    >
      {state === "pending" ? (
        <Loader2 className="size-3 animate-spin" />
      ) : state === "active" ? (
        <ExternalLink className="size-3" />
      ) : (
        <Globe className="size-3" />
      )}
      {visibleLabel}
    </button>
  )
}
