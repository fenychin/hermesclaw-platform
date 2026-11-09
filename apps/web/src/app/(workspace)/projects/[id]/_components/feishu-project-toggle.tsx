"use client";

/**
 * 项目 → 飞书「项目沙盒」开关（2026-11-07，Workspace ADMIN 指令）
 *
 * 位置：项目页右上角【刷新】左侧。
 * 语义：开 = 我的飞书个人入口消息进入本项目【聊天】并可查看项目全部信息；
 *       关 = 回到个人助手，消息不进入任何项目（默认关）。
 * 约束：同一用户同一 IM 渠道同时只能开一个项目（服务端单字段保证）；
 *       只能在 Web 端控制；未绑定飞书时提示先扫码绑定。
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
};

export function FeishuProjectToggle({ projectId }: { projectId: string }) {
  const [enabled, setEnabled] = useState(false);
  const [hasBinding, setHasBinding] = useState(true);
  const [channel, setChannel] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/im-context`);
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      const d = json?.data ?? json ?? {};
      setEnabled(Boolean(d.enabled));
      setHasBinding(d.hasBinding !== false);
      setChannel(typeof d.channel === "string" ? d.channel : null);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    if (loading || saving) return;
    setSaving(true);
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/im-context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !enabled }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "切换失败");
      const d = json?.data ?? json ?? {};
      setEnabled(Boolean(d.enabled));
      if (typeof d.channel === "string") setChannel(d.channel);
      toast.success(d.enabled ? "已开启：IM 渠道消息进入本项目【聊天】" : "已关闭：IM 渠道消息回到个人助手");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "切换失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={loading || saving}
      title={
        hasBinding
          ? "IM 渠道（飞书等）消息是否进入本项目（同时只能开一个项目，默认关）"
          : "尚未绑定 IM 渠道：请先到「设置 → IM 渠道」扫码绑定"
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
      <span>IM渠道</span>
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
      {channel && CHANNEL_META[channel] && (
        <span className="flex items-center gap-1 pl-1.5 ml-0.5 border-l border-border/60">
          <span
            className={cn("inline-block size-2 rounded-full", CHANNEL_META[channel].dotClass)}
          />
          <span className="font-medium">{CHANNEL_META[channel].label}</span>
        </span>
      )}
    </button>
  );
}
