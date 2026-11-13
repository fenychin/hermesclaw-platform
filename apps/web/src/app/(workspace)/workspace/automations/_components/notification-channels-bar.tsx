/**
 * NotificationChannelsBar — 自动化页面顶部"通知渠道"状态条（v3.00.20.02-beta）
 *
 * 视觉：4 个渠道并排胶囊样式（邮件 / Webhook / 飞书 / 微信）
 *   - connected：彩色 + 邮箱/URL/群名
 *   - pending：闪烁 + "授权中…"
 *   - disconnected：灰色 + "未连接"
 *   - 点击 → 触发 NotificationAuthDialog 打开对应渠道
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Check, Loader2, Mail, Webhook, MessageSquare, Globe } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  NotificationAuthDialog,
  type NotificationChannelType,
} from "./notification-auth-dialog";
import { useState } from "react";

interface ChannelBinding {
  type: NotificationChannelType;
  status: "disconnected" | "pending" | "connected";
  displayName?: string;
  email?: string;
  webhookUrl?: string;
}

const TYPE_META: Record<
  NotificationChannelType,
  { name: string; icon: typeof Mail }
> = {
  email: { name: "邮件", icon: Mail },
  webhook: { name: "Webhook", icon: Webhook },
  feishu: { name: "飞书", icon: MessageSquare },
  wecom: { name: "微信", icon: MessageSquare },
  openclaw: { name: "海外 IM", icon: Globe },
};

const ORDER: NotificationChannelType[] = ["email", "webhook", "feishu", "wecom", "openclaw"];

interface NotificationChannelsBarProps {
  /** 紧凑模式：仅显示状态文案，hover/click 展开操作 */
  variant?: "default" | "compact";
}

export function NotificationChannelsBar({ variant = "default" }: NotificationChannelsBarProps) {
  const [authChannel, setAuthChannel] = useState<NotificationChannelType | null>(null);

  const { data, refetch } = useQuery<{ channels: ChannelBinding[] }>({
    queryKey: ["notification-channels", "list"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/notification-channels");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return { channels: body.data?.channels ?? [] };
    },
    retry: 1,
    refetchOnMount: true,
  });

  const channels = data?.channels ?? [];
  const connectedCount = channels.filter((c) => c.status === "connected").length;

  return (
    <>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
          通知渠道
        </span>
        {ORDER.map((type) => {
          const ch = channels.find((c) => c.type === type);
          const meta = TYPE_META[type];
          const Icon = meta.icon;
          const status = ch?.status ?? "disconnected";
          const label = channelLabel(ch);
          return (
            <button
              key={type}
              type="button"
              onClick={() => setAuthChannel(type)}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] transition-colors",
                status === "connected" &&
                  "border-success/30 bg-success/5 text-success hover:bg-success/10",
                status === "pending" &&
                  "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10",
                status === "disconnected" &&
                  "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
              )}
              title={
                status === "connected"
                  ? `已连接 · ${label} · 点击重新配置`
                  : status === "pending"
                    ? "等待授权…"
                    : "未连接 · 点击去连接"
              }
            >
              {status === "connected" && <Check className="size-3" />}
              {status === "pending" && <Loader2 className="size-3 animate-spin" />}
              {status === "disconnected" && <Plus className="size-3" />}
              <Icon className="size-3" />
              <span>{meta.name}</span>
              {variant !== "compact" && status === "connected" && label && (
                <span className="text-[10px] opacity-70 max-w-[120px] truncate">
                  · {label}
                </span>
              )}
            </button>
          );
        })}
        {connectedCount === 0 && (
          <span className="text-[10px] text-muted-foreground ml-1">
            点上面任意一个去连
          </span>
        )}
      </div>
      <NotificationAuthDialog
        open={authChannel !== null}
        channel={authChannel}
        currentStatus={channels.find((c) => c.type === authChannel)?.status}
        currentBinding={channels.find((c) => c.type === authChannel) ?? null}
        onOpenChange={(o) => !o && setAuthChannel(null)}
        onConnected={() => {
          refetch();
          setAuthChannel(null);
        }}
      />
    </>
  );
}

function channelLabel(ch: ChannelBinding | undefined): string {
  if (!ch || ch.status !== "connected") return "";
  return ch.email ?? ch.webhookUrl ?? ch.displayName ?? "已连接";
}
