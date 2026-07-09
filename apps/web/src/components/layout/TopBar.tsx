"use client";

import { memo, useState, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Menu, Bell, ArrowRight, Activity, RefreshCw } from "lucide-react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useUiStore } from "@/stores/ui-store";
import { useEventStreamStatus } from "@/components/common/evidence-badges";
import { CommandPaletteTrigger } from "@/components/command-palette";
import { AccountMenu } from "./AccountMenu";
import { cn } from "@/lib/utils";
import { requestEventStreamReconnect } from "@/hooks/useExecutionEvents";
import { toast } from "sonner";
import type { EventStreamStatus } from "@/stores/session-store";

// ============================================================
// 事件流状态 → 6×6 圆点（极简）
// —— 绿 = 健康
// —— 黄 = 降级（重连中 / 轮询降级）
// —— 红 = 断开
// —— 灰 = 未知
// —— 鼠标 hover：浏览器原生 title + 自定义 popover 双重提示
// —— 鼠标 click：弹出连接状态面板，含"管理连接"入口
// ============================================================

const STATUS_DOT_META: Record<
  EventStreamStatus,
  { color: string; label: string; description: string; severity: "ok" | "warn" | "down" }
> = {
  connected: {
    color: "bg-success",
    label: "已连接",
    description: "OpenClaw 实时流运行中，事件正常推送。",
    severity: "ok",
  },
  connecting: {
    color: "bg-success animate-pulse",
    label: "连接中",
    description: "正在与 OpenClaw Gateway 建立事件流连接……",
    severity: "ok",
  },
  reconnecting: {
    color: "bg-warning animate-pulse",
    label: "重连中",
    description: "连接中断后正在自动重连，事件可能延迟到达。",
    severity: "warn",
  },
  "fallback-polling": {
    color: "bg-warning",
    label: "轮询降级",
    description: "实时流降级为轮询模式（基础体验可保证，实时性下降）。",
    severity: "warn",
  },
  disconnected: {
    color: "bg-danger",
    label: "已断开",
    description: "OpenClaw 实时流已断开，新事件不会主动推送，需手动检查连接。",
    severity: "down",
  },
  // §L.15：用户未在 Agent 会话页面，全局流无关（灰色，无告警）
  idle: {
    color: "bg-muted-foreground/40",
    label: "未激活",
    description: "当前不在 Agent 会话页面，全局事件流未激活（设置/管理类页面不依赖它）。",
    severity: "ok",
  },
};

const SEVERITY_RING: Record<"ok" | "warn" | "down", string> = {
  ok: "ring-success/40",
  warn: "ring-warning/40",
  down: "ring-danger/40",
};

const StatusDot = memo(function StatusDot() {
  const status = useEventStreamStatus();
  const meta = STATUS_DOT_META[status] ?? {
    color: "bg-muted-foreground",
    label: "未知",
    description: "尚未获取 OpenClaw 实时流状态。",
    severity: "ok" as const,
  };
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  const reducedMotion = useReducedMotion();
  const router = useRouter();

  // §L.16：SSR-safe Portal 初始化（避免 hydration mismatch）
  useEffect(() => {
    setMounted(true);
  }, []);

  // §L.16：计算 popover 位置（基于 button 视口坐标 + Portal 逃出 overflow-hidden 父级）
  useEffect(() => {
    if (!isOpen || !buttonRef.current) return;
    function recompute() {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect()
      setPopoverPos({
        top: rect.bottom + 8, // 8px = mt-2
        right: window.innerWidth - rect.right,
      })
    }
    recompute()
    window.addEventListener("scroll", recompute, true)
    window.addEventListener("resize", recompute)
    return () => {
      window.removeEventListener("scroll", recompute, true)
      window.removeEventListener("resize", recompute)
    }
  }, [isOpen])

  // 点击外部 / Esc 关闭面板
  useEffect(() => {
    if (!isOpen) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node
      if (buttonRef.current && buttonRef.current.contains(target)) return
      const popoverEl = document.getElementById("status-dot-popover")
      if (popoverEl && popoverEl.contains(target)) return
      setIsOpen(false)
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  const goToRuntimeSettings = useCallback(() => {
    setIsOpen(false);
    router.push("/settings/runtime");
  }, [router]);

  // §L.3.4：手动重试连接 — 调 useExecutionEvents.requestEventStreamReconnect()，
  // 触发 custom event 让所有 hook 实例重置 retryCount + 重新 connectWS
  const handleRetryReconnect = useCallback(() => {
    requestEventStreamReconnect();
    toast.success("已请求重试连接 EventStream…", { duration: 2000 });
    setIsOpen(false);
  }, []);

  const panelTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.15, ease: "easeOut" as const };

  // §L.3.4：connected 态 ring "心跳呼吸"动效（CSS keyframes 模拟"心跳"）
  const isHeartbeatActive = status === "connected" && !reducedMotion;

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        title={meta.label}
        aria-label={`OpenClaw 实时流状态：${meta.label}（点击查看详情）`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className={cn(
          "flex size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
          "hover:bg-accent",
          isOpen && "bg-accent",
        )}
      >
        {/* §L.3.4：connected 态 ring 心跳呼吸动效（motion.div scale 1.0 → 1.4 → 1.0 周期 2s） */}
        <motion.span
          key={status}
          initial={{ scale: 1 }}
          animate={
            isHeartbeatActive
              ? { scale: [1, 1.4, 1] }
              : { scale: 1 }
          }
          transition={
            isHeartbeatActive
              ? { duration: 2, repeat: Infinity, ease: "easeInOut" }
              : { duration: 0.15 }
          }
          className={cn(
            "size-1.5 rounded-full ring-2",
            meta.color,
            SEVERITY_RING[meta.severity],
          )}
          data-testid="event-stream-status-dot"
          data-status={status}
        />
      </button>

      {/* §L.16：使用 React Portal 渲染到 document.body 逃出 overflow-hidden 父级（app-shell.tsx） */}
      {mounted && createPortal(
        <AnimatePresence>
          {isOpen && popoverPos && (
            <motion.div
              id="status-dot-popover"
              initial={{ opacity: 0, y: -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.97 }}
              transition={panelTransition}
              role="dialog"
              aria-label="OpenClaw 实时流连接状态"
              style={{
                position: "fixed",
                top: popoverPos.top,
                right: popoverPos.right,
                // §L.16：z-100 与 CommandPalette 平级，确保不被 TopBar backdrop-blur 半透明带
                // 或其他中等 z-index 元素（如 AccountMenu Popover z-50）遮挡
                zIndex: 100,
              }}
              className="bg-popover border-border w-72 rounded-xl border shadow-xl overflow-hidden"
            >
              {/* Header：状态摘要 */}
              <div className="border-border flex items-start gap-3 border-b px-4 py-3">
                <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                  <Activity className="text-muted-foreground size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className={cn("size-2 rounded-full", meta.color)} />
                    <h3 className="text-foreground text-sm font-semibold">
                      OpenClaw 实时流
                    </h3>
                  </div>
                  <p className="text-muted-foreground text-xs mt-0.5">
                    状态：<span className="text-foreground font-medium">{meta.label}</span>
                  </p>
                </div>
              </div>

              {/* Body：状态说明 */}
              <div className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                {meta.description}
              </div>

              {/* Footer：操作入口 — 状态自适应 */}
              <div className="border-border border-t p-1.5 space-y-0.5">
                {/* §L.3.4：disconnected 态增加"重试连接"按钮（高优先级，主操作） */}
                {status === "disconnected" && (
                  <button
                    type="button"
                    onClick={handleRetryReconnect}
                    data-testid="event-stream-retry-btn"
                    className="text-danger hover:bg-danger/10 flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <RefreshCw className="size-3.5" />
                      重试连接
                    </span>
                    <span className="text-[10px] text-muted-foreground">重置退避</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={goToRuntimeSettings}
                  className="text-foreground hover:bg-accent flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs transition-colors"
                >
                  <span>管理连接</span>
                  <ArrowRight className="text-muted-foreground size-3.5" />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
});

// ============================================================
// 子组件：NotificationBell
// —— 保留入口图标（无文字）
// —— Mock 数据已移除；面板在真实通知 API（useNotifications/SSE）接入前
//    展示"暂无通知"空态，避免假数据污染用户认知（AGENTS.md §1.3）
// ============================================================

const NotificationBell = memo(function NotificationBell() {
  const notificationPanelOpen = useUiStore((s) => s.notificationPanelOpen);
  const setNotificationPanelOpen = useUiStore(
    (s) => s.setNotificationPanelOpen,
  );
  const reducedMotion = useReducedMotion();
  const panelTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.15, ease: "easeOut" as const };
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number } | null>(null);
  const [mounted, setMounted] = useState(false);

  // §L.16：SSR-safe Portal 初始化
  useEffect(() => {
    setMounted(true);
  }, []);

  // §L.16：计算 popover 位置
  useEffect(() => {
    if (!notificationPanelOpen || !buttonRef.current) return;
    function recompute() {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect()
      setPopoverPos({
        top: rect.bottom + 8,
        right: window.innerWidth - rect.right,
      })
    }
    recompute()
    window.addEventListener("scroll", recompute, true)
    window.addEventListener("resize", recompute)
    return () => {
      window.removeEventListener("scroll", recompute, true)
      window.removeEventListener("resize", recompute)
    }
  }, [notificationPanelOpen])

  // TODO: 待 useNotifications() (SSE) 上线后替换为真实通知数据源
  const notifications: { id: string; read: boolean }[] = [];
  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setNotificationPanelOpen(!notificationPanelOpen)}
        className={cn(
          "hover:bg-accent text-muted-foreground hover:text-foreground flex size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
          notificationPanelOpen && "bg-accent text-foreground",
        )}
        aria-label="通知"
        aria-expanded={notificationPanelOpen}
      >
        <Bell className="size-4" />
        {unreadCount > 0 && (
          <span className="bg-danger absolute right-1 top-1 flex size-2 items-center justify-center rounded-full ring-2 ring-background" />
        )}
      </button>

      {/* §L.16：使用 React Portal 渲染到 document.body 逃出 overflow-hidden 父级 */}
      {mounted && createPortal(
        <AnimatePresence>
          {notificationPanelOpen && popoverPos && (
            <motion.div
              id="notification-bell-popover"
              initial={{ opacity: 0, y: -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.97 }}
              transition={panelTransition}
              style={{
                position: "fixed",
                top: popoverPos.top,
                right: popoverPos.right,
                // §L.16：z-100 与 CommandPalette 平级
                zIndex: 100,
              }}
              className="bg-popover border-border w-80 rounded-xl border shadow-xl"
            >
              <div className="border-border flex items-center justify-between border-b px-4 py-3">
                <h3 className="text-foreground text-sm font-semibold">通知</h3>
              </div>
              <div className="max-h-[320px] overflow-y-auto">
                <div className="text-hint px-4 py-8 text-center text-xs">
                  暂无通知
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
});

// ============================================================
// TopBar 主组件
// —— 右侧：状态点 + 通知 + 命令面板 + 账号菜单
// —— 命令面板（原左下角 ⌘K）已迁移至此，放在账号菜单（连接按钮）前面
// —— 状态点 / 通知 / 命令 / 账号 = 状态 → 中转 → 操作 → 用户
// ============================================================

export const TopBar = memo(function TopBar() {
  const toggleMobileSidebar = useUiStore((s) => s.toggleMobileSidebar);

  return (
    <header className="border-border bg-background/80 sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between border-b px-4 backdrop-blur-sm">
      {/* 左侧：仅移动端汉堡菜单 */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={toggleMobileSidebar}
          className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 lg:hidden"
          aria-label="打开菜单"
        >
          <Menu className="size-4" />
        </button>
      </div>

      {/* 右侧：事件流状态点 + 通知 + 命令面板 + 账号菜单
          （⌘K 已从侧栏左下角迁至 TopBar，置于账号菜单左侧） */}
      <div className="flex items-center gap-2">
        <StatusDot />
        <NotificationBell />
        <CommandPaletteTrigger collapsed />
        <AccountMenu side="bottom" align="end" collapsed={false} />
      </div>
    </header>
  );
});
