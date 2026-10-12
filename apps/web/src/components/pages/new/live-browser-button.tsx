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
// Phase 3：把 toast 替换为打开右栏面板（不再用 SEARCH-P3 todo）
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel"
// Phase 3 复盘修复：抽 service 层去重两个入口的 profile/session 创建逻辑
import { openLiveSession } from "@/lib/browser/open-live-session"
// Phase 4 闭环修复：把 session 元数据写入 LiveBrowserSession store（让 handoff API / useSearchRun 都能感知）
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store"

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
  // Phase 3：从 zustand store 拿 openViewer（拿到 viewer URL 后挂到右栏）
  const { openViewer } = useLiveBrowserPanel()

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
      // Phase 3 复盘修复：service 层统一处理 profile 列表 + session 创建
      const result = await openLiveSession({
        taskId: snapshot.taskId ?? undefined,
        workflowRunId: snapshot.taskId ?? undefined,
      })
      if (!result.ok) {
        // Phase 5.5 修复：按错误码分类提示
        toast.error(
          result.code === "NO_PROFILE"
            ? "尚无 BrowserProfile"
            : "创建实时浏览器 session 失败",
          {
            description:
              result.code === "NO_PROFILE"
                ? "请前往「浏览器画像」创建一个 BrowserProfile"
                : result.error,
          },
        )
        return
      }
      // Phase 3：把 viewer URL 推到右栏面板（zustand store 跨组件共享）
      // owner="chat"：该按钮仅出现在主对话框上下文，浏览器归属主对话框
      openViewer({
        viewerUrl: result.liveViewerUrl,
        sessionId: result.sessionId,
        profileId: result.profileId,
        cookiesInjected: result.cookiesInjected,
        owner: "chat",
      })
      // Phase 4 闭环修复：同步写入 LiveBrowserSession store（让 handoff API / useSearchRun 都能感知）
      useLiveBrowserSessionStore.getState().setLiveViewerUrl(
        result.sessionId,
        result.liveViewerUrl,
        {
          profileId: result.profileId,
          cookiesInjected: result.cookiesInjected,
          source: "live_browser_button",
        },
      )
      toast.success("实时浏览器面板已打开", {
        description: result.sessionId
          ? `sessionId=${result.sessionId.slice(0, 8)}…（会话保留 30 分钟）`
          : "会话保留 30 分钟",
      })
    } catch (err) {
      toast.error("实时浏览器不可用", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPendingOpen(false)
    }
  }, [snapshot.taskId, snapshot.phase, onRequestHandoff, openViewer])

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
