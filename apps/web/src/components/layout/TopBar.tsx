"use client";

import { memo, useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Menu,
  Bell,
  CheckCheck,
  Info,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  User,
  LogOut,
  Settings,
} from "lucide-react";
import { useSession, signOut } from "next-auth/react";
import Image from "next/image";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useUiStore, type Notification } from "@/stores/ui-store";
import {
  EventStreamStatusBadge,
  useEventStreamStatus,
} from "@/components/common/evidence-badges";
import { CommandPaletteTrigger } from "@/components/command-palette";
import { cn } from "@/lib/utils";

// ============================================================
// Mock 通知数据（模块级常量，不在渲染函数内）
// ============================================================

const MOCK_NOTIFICATIONS: Notification[] = [
  {
    id: "notif-1",
    type: "success",
    title: "智能体 Leon 升级完成",
    message: "Leon v2.3 已就绪，新增邮件模板 A/B 测试能力",
    read: false,
    createdAt: new Date().toISOString(),
  },
  {
    id: "notif-2",
    type: "warning",
    title: "汇率预警",
    message: "USD/CNY 突破 7.25，建议关注出口报价窗口",
    read: false,
    createdAt: new Date(Date.now() - 3600000).toISOString(),
  },
  {
    id: "notif-3",
    type: "info",
    title: "新连接器可用",
    message: "Shopify Plus 连接器已上线，可接入独立站数据",
    read: true,
    createdAt: new Date(Date.now() - 7200000).toISOString(),
  },
  {
    id: "notif-4",
    type: "error",
    title: "Gmail 连接器授权过期",
    message: "请重新授权 Gmail 连接器以恢复邮件采集",
    read: false,
    createdAt: new Date(Date.now() - 86400000).toISOString(),
  },
  {
    id: "notif-5",
    type: "info",
    title: "Harness 评估完成",
    message: "3 条新提案待审批，涉及邮件采集与客户画像逻辑",
    read: true,
    createdAt: new Date(Date.now() - 172800000).toISOString(),
  },
];

// ============================================================
// 工具函数
// ============================================================

/** 通知图标映射 */
function NotificationIcon({ type }: { type: Notification["type"] }) {
  switch (type) {
    case "success":
      return <CheckCircle2 className="text-success size-4 shrink-0" />;
    case "warning":
      return <AlertTriangle className="text-warning size-4 shrink-0" />;
    case "error":
      return <XCircle className="text-danger size-4 shrink-0" />;
    case "info":
    default:
      return <Info className="text-brand-blue size-4 shrink-0" />;
  }
}

/** 格式化时间（简短） */
function shortTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时前`;
  const days = Math.floor(hr / 24);
  return `${days}天前`;
}

// ============================================================
// 子组件 1：NotificationBell
// ============================================================

const NotificationBell = memo(function NotificationBell() {
  const notificationPanelOpen = useUiStore((s) => s.notificationPanelOpen);
  const setNotificationPanelOpen = useUiStore(
    (s) => s.setNotificationPanelOpen,
  );
  const markAllNotificationsRead = useUiStore(
    (s) => s.markAllNotificationsRead,
  );
  const reducedMotion = useReducedMotion();
  const panelTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.15, ease: "easeOut" as const };

  const notifications = MOCK_NOTIFICATIONS;
  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="relative">
      <button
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
        {/* 未读红点 */}
        {unreadCount > 0 && (
          <span className="bg-danger absolute right-1 top-1 flex size-2 items-center justify-center rounded-full ring-2 ring-background" />
        )}
      </button>

      {/* 通知弹出面板 */}
      <AnimatePresence>
        {notificationPanelOpen && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={panelTransition}
            className="bg-popover border-border absolute right-0 top-full mt-2 w-80 rounded-xl border shadow-xl"
          >
            {/* 面板头 */}
            <div className="border-border flex items-center justify-between border-b px-4 py-3">
              <h3 className="text-foreground text-sm font-semibold">
                通知
              </h3>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllNotificationsRead}
                  className="text-brand hover:text-brand/80 flex items-center gap-1 text-xs font-medium transition-colors"
                >
                  <CheckCheck className="size-3" />
                  全部已读
                </button>
              )}
            </div>

            {/* 通知列表 */}
            <div className="max-h-[320px] overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="text-hint px-4 py-8 text-center text-xs">
                  暂无通知
                </div>
              ) : (
                notifications.map((notif) => (
                  <button
                    key={notif.id}
                    type="button"
                    className={cn(
                      "hover:bg-accent/60 flex w-full gap-3 px-4 py-3 text-left transition-colors",
                      !notif.read && "bg-accent/30",
                    )}
                  >
                    <div className="mt-0.5">
                      <NotificationIcon type={notif.type} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p
                          className={cn(
                            "text-sm leading-snug",
                            notif.read
                              ? "text-muted-foreground"
                              : "text-foreground font-medium",
                          )}
                        >
                          {notif.title}
                        </p>
                        {!notif.read && (
                          <span className="bg-brand mt-1.5 size-1.5 shrink-0 rounded-full" />
                        )}
                      </div>
                      <p className="text-hint mt-0.5 line-clamp-1 text-xs">
                        {notif.message}
                      </p>
                      <p className="text-hint mt-1 text-[10px]">
                        {shortTime(notif.createdAt)}
                      </p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

// ============================================================
// 子组件 2：UserMenu
// ============================================================

const UserMenu = memo(function UserMenu() {
  const router = useRouter();
  const { data: session } = useSession();
  const [open, setOpen] = useState(false);
  const reducedMotion = useReducedMotion();
  const panelTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.15, ease: "easeOut" as const };

  const userName = session?.user?.name || session?.user?.email?.split("@")[0] || "用户";
  const userEmail = session?.user?.email || "guest@hermesclaw.ai";

  const handleSignOut = useCallback(async () => {
    setOpen(false);
    await signOut({ callbackUrl: "/login" });
  }, []);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex size-8 items-center justify-center rounded-lg transition-colors",
          "bg-accent/50 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
          open && "bg-accent",
        )}
        aria-label="用户菜单"
        aria-expanded={open}
        title={userEmail}
      >
        {session?.user?.image ? (
          <Image
            src={session.user.image}
            alt=""
            width={32}
            height={32}
            className="size-full rounded-lg object-cover"
          />
        ) : (
          <User className="size-4" />
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={panelTransition}
            className="bg-popover border-border absolute right-0 top-full mt-2 w-56 rounded-xl border shadow-xl overflow-hidden"
          >
            <div className="border-border border-b px-4 py-3">
              <p className="text-foreground text-sm font-semibold truncate">
                {userName}
              </p>
              <p className="text-hint text-xs truncate">{userEmail}</p>
            </div>
            <div className="p-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  router.push("/settings/profile");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-foreground hover:bg-accent transition-colors"
              >
                <Settings className="size-4 text-muted-foreground" />
                账户设置
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-danger hover:bg-danger/10 transition-colors"
              >
                <LogOut className="size-4" />
                退出登录
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

// ============================================================
// 子组件 3：EventStreamStatus
// ============================================================

const EventStreamStatus = memo(function EventStreamStatus() {
  const status = useEventStreamStatus();
  return <EventStreamStatusBadge status={status} />;
});

// ============================================================
// TopBar 主组件
// ============================================================

/**
 * 主内容区顶部 TopBar
 * —— 左侧：hamburger（移动端）
 * —— 右侧：事件流状态 + 审批通知 + 用户菜单
 */
export const TopBar = memo(function TopBar() {
  const toggleMobileSidebar = useUiStore((s) => s.toggleMobileSidebar);

  return (
    <header className="border-border bg-background/80 sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between border-b px-4 backdrop-blur-sm">
      {/* ---- 左侧：仅保留移动端汉堡菜单 ---- */}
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

      {/* ---- 右侧：命令面板 + 状态指示 + 审批通知 + 用户菜单 ---- */}
      <div className="flex items-center gap-2">
        <CommandPaletteTrigger />
        <div className="mx-1 h-4 w-px bg-border/60" />
        <EventStreamStatus />
        <NotificationBell />
        <UserMenu />
      </div>
    </header>
  );
});
