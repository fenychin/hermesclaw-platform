"use client";

/**
 * MCP 数据接入配置卡（2026-10-12）
 *
 * 位置：/plugins/external/[id] 插件管理详情页 —— 命中 MCP 接入模板的精选插件显示。
 * 作用：用户在此直接填凭据一键注册/更新 MCP Server（POST/PATCH /api/openclaw/mcp，
 * ADMIN 门禁），无需绕行 /brain/mcp；注册成功后对话工具循环（mcp-executor）即刻可用。
 */
import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import {
  Plug,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ExternalLink,
  ShieldAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { getMcpPluginTemplate, type McpPluginTemplate } from "@/data/mcp-plugin-templates";

type ConnectStatus = "loading" | "unregistered" | "registered" | "gateway_down";

export function McpConnectCard({ pluginId, pluginName }: { pluginId: string; pluginName: string }) {
  const template: McpPluginTemplate | undefined = getMcpPluginTemplate(pluginId);
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";

  const [status, setStatus] = useState<ConnectStatus>("loading");
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const checkStatus = useCallback(async () => {
    if (!template) return;
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message || "查询失败");
      const servers: Array<{ name: string }> = data?.data?.servers ?? [];
      const found = servers.some((s) => s.name === template.serverName);
      setStatus(found ? "registered" : "unregistered");
    } catch {
      setStatus("gateway_down");
    }
  }, [template]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  if (!template) return null;

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      // 只提交已填写的凭据键（optional 留空不注入）
      const env: Record<string, string> = {};
      for (const k of template.envKeys) {
        const v = (envValues[k.key] ?? "").trim();
        if (v) env[k.key] = v;
      }
      const missing = template.envKeys.find((k) => !k.optional && !(env[k.key] ?? "").trim());
      if (missing) {
        setMessage({ type: "error", text: `请填写「${missing.label}」` });
        return;
      }
      const body = JSON.stringify({
        name: template.serverName,
        transport: template.transport,
        command: template.command,
        args: template.args,
        env,
        autoStart: true,
      });
      const res =
        status === "registered"
          ? await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(template.serverName)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body,
            })
          : await fetchWithWorkspace("/api/openclaw/mcp", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body,
            });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const reason = res.status === 403 ? "需要管理员权限（请使用管理员账号操作）" : data?.error?.message || `HTTP ${res.status}`;
        throw new Error(reason);
      }
      setStatus("registered");
      setMessage({
        type: "success",
        text: `「${pluginName}」数据接入成功：现在可以在对话中让智能体直接读写 ${pluginName} 数据了。`,
      });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "接入失败" });
    } finally {
      setSaving(false);
    }
  };

  const statusBadge =
    status === "loading" ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted/50 border border-border/40 px-2 py-0.5 text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" /> 检测中
      </span>
    ) : status === "registered" ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-2 py-0.5 text-[11px] font-semibold text-success">
        <CheckCircle2 className="size-3" /> 已接入 · 对话可调用
      </span>
    ) : status === "gateway_down" ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-2 py-0.5 text-[11px] font-semibold text-warning">
        <AlertTriangle className="size-3" /> 网关状态未知
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-2 py-0.5 text-[11px] font-semibold text-warning">
        <AlertTriangle className="size-3" /> 未接入 · 暂不能读写数据
      </span>
    );

  return (
    <div className="bg-card border border-border rounded-lg p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-foreground font-semibold text-sm flex items-center gap-1.5">
          <Plug className="size-4 text-brand" />
          MCP 数据接入
        </h2>
        {statusBadge}
      </div>

      <p className="text-muted-foreground text-xs leading-relaxed">
        安装只注入了「使用说明技能」。填写下方凭据完成真实数据接入后，对话中即可让智能体直接读写 {pluginName} 数据
        （工具经治理门禁与审计执行；删除/销毁类操作在对话中被拦截）。
      </p>

      <div className="flex items-start gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2.5 text-xs text-foreground/90">
        <ShieldAlert className="size-3.5 shrink-0 mt-0.5 text-brand" />
        <span className="leading-relaxed">
          {template.credentialHint}
          {template.docsUrl && (
            <>
              {" "}
              <a href={template.docsUrl} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline inline-flex items-center gap-0.5">
                打开控制台 <ExternalLink className="size-3" />
              </a>
            </>
          )}
        </span>
      </div>

      {template.envKeys.length > 0 && (
        <div className="space-y-3">
          {template.envKeys.map((k) => (
            <div key={k.key}>
              <label className="text-xs font-medium text-foreground block mb-1.5">
                {k.label}
                {!k.optional && <span className="text-destructive ml-1">*</span>}
              </label>
              <input
                type="text"
                value={envValues[k.key] ?? ""}
                onChange={(e) => setEnvValues((prev) => ({ ...prev, [k.key]: e.target.value }))}
                placeholder={k.placeholder}
                autoComplete="off"
                className="w-full rounded-md border border-border bg-card px-3 py-2 text-sm font-mono text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
              />
            </div>
          ))}
        </div>
      )}

      {message && (
        <div
          className={cn(
            "flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs",
            message.type === "success"
              ? "border-success/20 bg-success/10 text-success"
              : "border-destructive/20 bg-destructive/5 text-destructive",
          )}
        >
          {message.type === "success" ? <CheckCircle2 className="size-3.5 shrink-0" /> : <AlertTriangle className="size-3.5 shrink-0" />}
          {message.text}
        </div>
      )}

      <div className="flex items-center gap-2">
        {isGlobalAdmin ? (
          <button
            type="button"
            onClick={save}
            disabled={saving || status === "loading"}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Plug className="size-4" />}
            {status === "registered" ? "更新接入配置" : "保存并接入"}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldAlert className="size-3.5" />
            数据接入需管理员账号操作（涉及服务凭据，写入平台 MCP 注册表）
          </span>
        )}
        {status === "registered" && (
          <span className="text-xs text-muted-foreground">
            已注册为 MCP 服务「{template.serverName}」，工作空间内所有智能体对话均可调用
          </span>
        )}
      </div>
    </div>
  );
}
