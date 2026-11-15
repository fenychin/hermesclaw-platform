"use client";

/**
 * 智能客服渠道绑定板块（2026-10-18 M3）
 *
 * —— 把 IM 渠道账号（飞书/WhatsApp/企微/Telegram/Discord）绑定到当前项目空间：
 *    绑定后该渠道的外部客户消息免 /bind 直接进入项目客服会话，
 *    由指定接待 Agent 即答，真人成员可随时在项目空间接管（M4）。
 * —— 管理面：列出本 workspace 渠道账号 + 当前绑定状态；选择渠道 + 接待 Agent 保存。
 */

import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Headset, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiClient, fetchWithWorkspace } from "@/lib/api-client";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectList, SelectItem } from "@/components/ui/select";

interface ChannelAccount {
  id: string;
  channel: string;
  /** personal | project_cs（2026-11-07 入口隔离） */
  purpose: "personal" | "project_cs";
  displayName: string | null;
  enabled: boolean;
  projectId: string | null;
  agentId: string | null;
  credentialHint: string | null;
}

interface ProjectAgentMember {
  memberType?: string;
  agentId: string | null;
  agent: { id: string; name: string } | null;
}

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  whatsapp: "WhatsApp",
  wecom: "企业微信",
  telegram: "Telegram",
  discord: "Discord",
};

export function ProjectChannelBindingPanel() {
  const params = useParams();
  const projectId = params?.id as string;
  const queryClient = useQueryClient();

  const { data: channels, isLoading: channelsLoading } = useQuery({
    queryKey: ["im-channel-accounts"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/im/channels");
      if (!res.ok) throw new Error("获取渠道账号失败");
      const json = await res.json();
      return (json.data?.channels ?? json.channels ?? []) as ChannelAccount[];
    },
  });

  // 与 project-discussion-bar / members-bar 共用同一 queryKey，必须使用同一规范形状
  // （apiClient.getProjectMembers → { items: [...] }），避免缓存形状冲突
  const { data: agentMembers } = useQuery({
    queryKey: ["project-members", projectId],
    queryFn: () => apiClient.getProjectMembers(projectId),
    enabled: !!projectId,
  });

  // 防御性归一：兼容数组 / {items} 两种历史形状
  const memberItems: ProjectAgentMember[] = Array.isArray(agentMembers)
    ? (agentMembers as ProjectAgentMember[])
    : ((agentMembers as { items?: ProjectAgentMember[] } | undefined)?.items ?? []);

  const agents = memberItems
    .filter((m) => m.memberType === "AGENT" && m.agent?.id && m.agent?.name)
    .map((m) => m.agent!)
    .filter((a): a is { id: string; name: string } => Boolean(a));

  // 2026-11-07 入口隔离：只有 project_cs（项目客服入口）才能绑定项目；
  // 个人入口（personal）不参与项目绑定，避免个人 DM 与项目沙箱混用。
  const csChannels = (channels ?? []).filter((c) => c.purpose === "project_cs");
  // 已绑定本项目的渠道 + 待选接待 Agent
  const boundChannels = csChannels.filter((c) => c.projectId === projectId);
  const [bindChannel, setBindChannel] = useState("");
  const [bindAgentId, setBindAgentId] = useState("");
  const [saving, setSaving] = useState(false);

  const unboundChannels = csChannels.filter((c) => c.projectId !== projectId);
  const hasPersonalOnly =
    (channels ?? []).some((c) => c.purpose !== "project_cs") && csChannels.length === 0;

  /** 绑定/解绑成功后刷新渠道账号缓存（缺失失效曾导致解绑后下拉列表仍为空的假象） */
  const refreshAccounts = () => {
    void queryClient.invalidateQueries({ queryKey: ["im-channel-accounts"] });
  };

  const handleBind = async () => {
    if (!bindChannel || saving) return;
    setSaving(true);
    try {
      const res = await fetchWithWorkspace(`/api/im/channels/${bindChannel}?purpose=project_cs`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          agentId: bindAgentId || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "绑定失败");
      toast.success(`渠道已绑定到本项目${bindAgentId ? "，接待 Agent 已指定" : ""}`);
      setBindChannel("");
      setBindAgentId("");
      refreshAccounts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "绑定失败");
    } finally {
      setSaving(false);
    }
  };

  const handleUnbind = async (channel: string) => {
    try {
      const res = await fetchWithWorkspace(`/api/im/channels/${channel}?purpose=project_cs`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: null, agentId: null }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "解绑失败");
      toast.success("渠道已解绑");
      refreshAccounts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "解绑失败");
    }
  };

  return (
    <div className="bg-card/10 rounded-xl p-3 space-y-2">
      <div className="flex items-center gap-1.5">
        <Headset className="size-3.5 text-primary" />
        <h4 className="text-xs font-semibold text-foreground">智能客服渠道</h4>
      </div>
      <p className="text-[10px] text-hint leading-relaxed">
        绑定后，该渠道的外部客户消息直接进入本项目客服会话，由接待 Agent 即答；Agent 答不上时真人可接管。
      </p>

      {/* 已绑定渠道 */}
      <div className="space-y-1">
        {boundChannels.length === 0 && !channelsLoading && (
          <p className="text-[10px] text-hint">尚未绑定客服渠道。</p>
        )}
        {hasPersonalOnly && (
          <p className="text-[10px] text-warning leading-relaxed">
            当前只有「个人入口」渠道。个人入口与项目客服入口必须使用不同的飞书应用：
            请到「设置 → IM 渠道」新建一个用途为「项目客服入口」的账号（独立 App ID）后再绑定。
          </p>
        )}
        {boundChannels.map((c) => {
          const reception = agents.find((a) => a.id === c.agentId);
          return (
            <div
              key={c.id}
              className="bg-card border border-primary/20 rounded-lg px-2 py-1.5 flex items-center gap-2 group"
            >
              <span className="text-[11px] font-medium text-foreground truncate flex-1">
                {CHANNEL_LABELS[c.channel] ?? c.channel}
                {c.displayName ? ` · ${c.displayName}` : ""}
              </span>
              <span className="text-[9px] text-primary truncate max-w-[90px]">
                {reception ? `接待：${reception.name}` : "接待：默认解析"}
              </span>
              <button
                onClick={() => void handleUnbind(c.channel)}
                className="text-hint hover:text-danger transition-colors opacity-0 group-hover:opacity-100 text-[10px] shrink-0 cursor-pointer"
              >
                解绑
              </button>
            </div>
          );
        })}
      </div>

      {/* 绑定新渠道 */}
      {channelsLoading ? (
        <div className="flex items-center gap-1.5 text-[10px] text-hint">
          <Loader2 className="size-3 animate-spin" /> 加载渠道账号…
        </div>
      ) : unboundChannels.length > 0 ? (
          <div className="space-y-1.5 pt-1 border-t border-border/30">
            <div className="flex gap-1.5">
              <Select value={bindChannel || null} onValueChange={(v) => setBindChannel(v ?? "")}>
                <SelectTrigger className="flex-1 min-w-0 h-7 text-[10px]">
                  <SelectValue placeholder="选择渠道…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {unboundChannels.map((c) => (
                      <SelectItem key={c.id} value={c.channel} className="text-[10px]">
                        {CHANNEL_LABELS[c.channel] ?? c.channel}
                        {c.displayName ? ` · ${c.displayName}` : ""}
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
              <Select value={bindAgentId || null} onValueChange={(v) => setBindAgentId(v === "default" ? "" : v ?? "")}>
                <SelectTrigger className="flex-1 min-w-0 h-7 text-[10px]" title="接待 Agent（留空则由项目第一个智能体成员接待）">
                  <SelectValue placeholder="接待 Agent（默认）" />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="default" className="text-[10px]">接待 Agent（默认）</SelectItem>
                    {agents.map((a) => (
                      <SelectItem key={a.id} value={a.id} className="text-[10px]">
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
          <button
            onClick={() => void handleBind()}
            disabled={!bindChannel || saving}
            className={cn(
              "w-full text-[10px] py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors cursor-pointer",
              (!bindChannel || saving) && "opacity-40 pointer-events-none",
            )}
          >
            {saving ? "绑定中…" : "绑定到本项目"}
          </button>
          <p className="text-[9px] text-hint leading-relaxed">
            下拉仅列出已创建的渠道账号；接入新渠道（飞书/企微/Telegram/Discord/WhatsApp）请先到
            <a href="/settings/im-channels" target="_blank" rel="noreferrer" className="text-primary hover:underline mx-0.5">
              设置 → IM 渠道
            </a>
            创建。
          </p>
        </div>
      ) : channels && channels.length > 0 ? (
        <p className="text-[10px] text-hint pt-1 border-t border-border/30">
          所有渠道账号均已绑定。接入新渠道请先到
          <a href="/settings/im-channels" target="_blank" rel="noreferrer" className="text-primary hover:underline mx-0.5">
            设置 → IM 渠道
          </a>
          创建账号。
        </p>
      ) : (
        channels && (
          <p className="text-[10px] text-hint pt-1 border-t border-border/30">
            工作区还没有 IM 渠道账号，请先到
            <a href="/settings/im-channels" target="_blank" rel="noreferrer" className="text-primary hover:underline mx-0.5">
              设置 → IM 渠道
            </a>
            配置（飞书/WhatsApp…）。
          </p>
        )
      )}
    </div>
  );
}
