"use client";

/**
 * 官方办公应用分区（2026-11-08，插件市场）
 *
 * 展示 ORRIX 官方内置的 MCP 办公插件（飞书，后续企微/Slack 同范式）。
 * 安装 = 校验工作区已配置的渠道凭据 → 注册能力 mcp:orrix-feishu 到 CapabilityRegistry；
 * 安装后 Web 端 Agent 与 IM 端 Agent 共用同一工具集。
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Building2, Loader2, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

interface OfficialApp {
  pluginId: string;
  name: string;
  description: string;
  capabilityId: string;
}

const APPS: OfficialApp[] = [
  {
    pluginId: "feishu-mcp",
    name: "飞书官方办公应用",
    description:
      "会话 / 消息 / 云文档 / 任务读写；Web 端与飞书端 Agent 共用同一工具集（官方 MCP 插件）",
    capabilityId: "mcp:orrix-feishu",
  },
  {
    pluginId: "wecom-mcp",
    name: "企业微信官方办公应用",
    description: "应用消息 / 部门 / 成员读写；与飞书插件同 schema 的公共子集（官方 MCP 插件）",
    capabilityId: "mcp:orrix-wecom",
  },
  {
    pluginId: "slack-mcp",
    name: "Slack 官方办公应用",
    description: "频道 / 消息 / 成员读写；与飞书插件同 schema 的公共子集（凭据走 SLACK_BOT_TOKEN）",
    capabilityId: "mcp:orrix-slack",
  },
];

export function OfficialOfficeApps() {
  const [state, setState] = useState<Record<string, { installed: boolean; version: string | null }>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const entries = await Promise.all(
        APPS.map(async (app) => {
          const res = await fetchWithWorkspace(`/api/plugins/official/${app.pluginId}/install`);
          if (!res.ok) return [app.pluginId, { installed: false, version: null }] as const;
          const json = await res.json().catch(() => ({}));
          const d = json?.data ?? json ?? {};
          return [app.pluginId, { installed: Boolean(d.installed), version: d.version ?? null }] as const;
        }),
      );
      setState(Object.fromEntries(entries));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (app: OfficialApp, install: boolean) => {
    if (busy) return;
    setBusy(app.pluginId);
    try {
      const res = await fetchWithWorkspace(`/api/plugins/official/${app.pluginId}/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: install ? "install" : "uninstall" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "操作失败");
      toast.success(
        install
          ? `已安装：${app.name}（能力 ${app.capabilityId} 已注册）`
          : `已卸载：${app.name}`,
      );
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Building2 className="size-3.5 text-primary" />
        <h3 className="text-xs font-semibold text-foreground">官方办公应用</h3>
        <span className="text-[10px] text-hint">渠道授权即平台能力 · Web 与 IM 端共用同一工具集</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {APPS.map((app) => {
          const st = state[app.pluginId] ?? { installed: false, version: null };
          return (
            <div
              key={app.pluginId}
              className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5"
            >
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                <MessageSquare className="size-4 text-primary" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{app.name}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                    <span className="inline-block size-2 rounded-full bg-primary" />
                    飞书
                  </span>
                  {st.installed && (
                    <span className="rounded-md border border-success/30 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
                      已安装
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-hint leading-relaxed">{app.description}</p>
                <p className="mt-1 font-mono text-[10px] text-hint">{app.capabilityId}</p>
              </div>
              <button
                type="button"
                onClick={() => void toggle(app, !st.installed)}
                disabled={loading || busy === app.pluginId}
                className={cn(
                  "shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors",
                  st.installed
                    ? "border-border text-muted-foreground hover:text-danger hover:border-danger/40"
                    : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20",
                  (loading || busy === app.pluginId) && "opacity-60 cursor-wait",
                )}
              >
                {busy === app.pluginId ? <Loader2 className="size-3 animate-spin" /> : st.installed ? "卸载" : "安装"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
