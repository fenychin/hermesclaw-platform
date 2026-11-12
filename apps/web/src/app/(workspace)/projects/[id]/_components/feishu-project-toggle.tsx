"use client";

/**
 * 项目 → IM 渠道「项目沙盒」开关（2026-11-07，Workspace ADMIN 指令）
 * 2026-11-11：多通道支持 —— 飞书 / WhatsApp 各自有独立 ImUserBinding，
 * 开关按通道分别控制；此前只取 channel 排序第一条（飞书），WhatsApp 绑定
 * 永远无法进入项目，用户反馈「WhatsApp 项目和飞书不一样」。
 *
 * 位置：项目页右上角【刷新】左侧。
 * 语义：开 = 我的该渠道个人入口消息进入本项目【聊天】并可查看项目全部信息；
 *       关 = 回到个人助手，消息不进入任何项目（默认关）。
 * 约束：同一用户同一 IM 渠道同时只能开一个项目（服务端单字段保证）；
 *       只能在 Web 端控制；未绑定时提示先扫码/绑定。
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

const CHANNEL_META: Record<string, { label: string; dotClass: string }> = {
  feishu: { label: "飞书", dotClass: "bg-primary" },
  wecom: { label: "企业微信", dotClass: "bg-success" },
  telegram: { label: "Telegram", dotClass: "bg-info" },
  discord: { label: "Discord", dotClass: "bg-info" },
  whatsapp: { label: "WhatsApp", dotClass: "bg-success" },
  slack: { label: "Slack", dotClass: "bg-info" },
};

interface BindingView {
  channel: string;
  bindingId: string;
  activeProjectId: string | null;
  platformName: string | null;
}

export function FeishuProjectToggle({ projectId }: { projectId: string }) {
  const [bindings, setBindings] = useState<BindingView[]>([]);
  const [selectedChannel, setSelectedChannel] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const selectedBinding =
    bindings.find((b) => b.channel === selectedChannel) ?? null;
  const hasBinding = bindings.length > 0;
  const channelLabel = selectedChannel
    ? CHANNEL_META[selectedChannel]?.label ?? selectedChannel
    : "IM渠道";

  const applyBindings = useCallback(
    (list: BindingView[], preferredChannel?: string | null) => {
      setBindings(list);
      const preferred =
        (preferredChannel
          ? list.find((b) => b.channel === preferredChannel)
          : undefined) ??
        list.find((b) => b.activeProjectId === projectId) ??
        list[0] ??
        null;
      setSelectedChannel(preferred?.channel ?? null);
      setEnabled(preferred?.activeProjectId === projectId);
    },
    [projectId],
  );

  const load = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/im-context`);
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      const d = json?.data ?? json ?? {};
      const list = Array.isArray(d.bindings)
        ? (d.bindings as BindingView[])
        : [];
      applyBindings(list, typeof d.channel === "string" ? d.channel : null);
    } finally {
      setLoading(false);
    }
  }, [projectId, applyBindings]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    if (loading || saving) return;
    if (!selectedChannel) {
      toast.info("尚未绑定 IM 渠道：请先到「设置 → IM 渠道」扫码/绑定");
      return;
    }
    setSaving(true);
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/im-context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !enabled, channel: selectedChannel }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "切换失败");
      const d = json?.data ?? json ?? {};
      const list = Array.isArray(d.bindings) ? (d.bindings as BindingView[]) : bindings;
      applyBindings(list, selectedChannel);
      toast.success(
        d.enabled
          ? `已开启：${channelLabel} 消息进入本项目【聊天】`
          : `已关闭：${channelLabel} 消息回到个人助手`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "切换失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      {bindings.length > 1 && (
        <select
          value={selectedChannel ?? ""}
          onChange={(e) => {
            const next = e.target.value;
            setSelectedChannel(next || null);
            const binding = bindings.find((b) => b.channel === next) ?? null;
            setEnabled(binding?.activeProjectId === projectId);
          }}
          disabled={loading || saving}
          aria-label="选择 IM 渠道"
          className="h-8 rounded-lg border border-border bg-card px-1.5 text-[11px] text-foreground outline-none disabled:opacity-60"
        >
          {bindings.map((b) => (
            <option key={b.channel} value={b.channel}>
              {CHANNEL_META[b.channel]?.label ?? b.channel}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        onClick={toggle}
        disabled={loading || saving}
        title={
          hasBinding
            ? `${channelLabel} 消息是否进入本项目（同一渠道同时只能开一个项目，默认关）`
            : "尚未绑定 IM：先到「设置 → IM 渠道」扫码，再按「我的 IM 绑定」生成的绑定码，用手机向机器人发送 /bind <绑定码>"
        }
        className={cn(
          "flex items-center gap-2 h-8 px-2.5 rounded-lg border text-[11px] transition-colors",
          enabled
            ? "border-success/40 bg-success/10 text-success"
            : "border-border text-muted-foreground hover:text-foreground",
          (loading || saving) && "opacity-60 cursor-wait",
        )}
      >
        <MessageSquare className="size-3" />
        <span>{channelLabel}</span>
        <span
          className={cn(
            "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
            enabled ? "bg-success" : "bg-muted",
          )}
        >
          <span
            className={cn(
              "inline-block size-3 rounded-full bg-background shadow transition-transform",
              enabled ? "translate-x-3.5" : "translate-x-0.5",
            )}
          />
        </span>
        <span className="font-medium">{enabled ? "开" : "关"}</span>
        {selectedBinding?.platformName && (
          <span className="max-w-[100px] truncate text-[10px] opacity-70">
            {selectedBinding.platformName}
          </span>
        )}
      </button>
    </div>
  );
}
