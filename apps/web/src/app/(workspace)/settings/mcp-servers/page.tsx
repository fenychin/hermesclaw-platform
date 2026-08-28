"use client";

/**
 * /settings/mcp-servers
 *
 * P2-3（2026-07-07）：MCP Server 管理页面
 * v3.44：新增 stdio 进程实例展示（instanceId/pid/status/uptime）+ 停止按钮
 *
 * 数据源：GET /api/openclaw/mcp（VIEWER）
 * 操作：
 *   - POST   /api/openclaw/mcp           注册 stdio 进程实例（ADMIN）
 *   - POST   /api/openclaw/mcp/[name]    探测能力（VIEWER）
 *   - DELETE /api/openclaw/mcp/[name]    删除 Server + 停止实例（ADMIN）
 *
 * 三域归属：前端展示 OpenClaw 执行域的 MCP Server 注册表状态。
 */

import { useEffect, useState, useCallback, useRef } from "react";
import {
  Server,
  Loader2,
  RefreshCw,
  Trash2,
  Zap,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Plus,
  Cable,
  Globe,
  X,
  Square,
  Activity,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"

// ─── 类型定义 ──────────────────────────────────────────────────────────

type MCPTransport = "stdio" | "sse" | "streamableHttp";

interface McpServer {
  name: string;
  transport: MCPTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  includeTools?: string[];
  excludeTools?: string[];
  autoStart?: boolean;
  // 运行态字段（来自 listServerStatus 合并）
  connected?: boolean;
  lastConnectedAt?: string;
  error?: string;
  toolsCount?: number;
  resourcesCount?: number;
}

/** v3.44.03-dev stdio 进程实例（Runtime Pool 持久模型） */
interface McpInstance {
  instanceId: string;
  serverId: string;
  pid: number;
  status: "running" | "idle" | "error" | "stopped";
  startedAt: string;
  restartCount: number;
  workspaceId: string;
  lastError?: string;
  /** v3.44.03-dev: 治理上下文字段（RuntimeLease 关联） */
  leaseId?: string;
  taskId?: string;
  workflowRunId?: string;
  traceId?: string;
}

interface ProbeResult {
  name: string;
  tools: Array<{ name: string; description?: string }>;
  resources: Array<{ uri: string; name: string; description?: string }>;
  toolsCount: number;
  resourcesCount: number;
  probedAt: string;
}

// ─── 辅助函数 ──────────────────────────────────────────────────────────

function transportIcon(transport: MCPTransport) {
  switch (transport) {
    case "stdio":
      return <Cable className="size-3.5" />;
    case "sse":
    case "streamableHttp":
      return <Globe className="size-3.5" />;
  }
}

function transportLabel(transport: MCPTransport) {
  switch (transport) {
    case "stdio":
      return "stdio";
    case "sse":
      return "SSE";
    case "streamableHttp":
      return "Streamable HTTP";
  }
}

function formatRelativeTime(dateStr?: string): string {
  if (!dateStr) return "—";
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return `${diffSec} 秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    return date.toLocaleDateString("zh-CN");
  } catch {
    return "—";
  }
}

/** v3.44 计算实例 uptime（从 startedAt 到现在） */
function formatUptime(startedAt?: string): string {
  if (!startedAt) return "—";
  try {
    const start = new Date(startedAt).getTime();
    const now = Date.now();
    const diffMs = now - start;
    if (diffMs < 0) return "—";
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return `${diffSec}s`;
    const diffMin = Math.floor(diffSec / 60);
    const remSec = diffSec % 60;
    if (diffMin < 60) return `${diffMin}m ${remSec}s`;
    const diffHour = Math.floor(diffMin / 60);
    const remMin = diffMin % 60;
    if (diffHour < 24) return `${diffHour}h ${remMin}m`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}d ${diffHour % 24}h`;
  } catch {
    return "—";
  }
}

/** v3.44 实例状态徽章颜色 */
function instanceStatusColor(status: McpInstance["status"]): string {
  switch (status) {
    case "running":
      return "text-success bg-success/10";
    case "idle":
      return "text-muted-foreground bg-accent/60";
    case "error":
      return "text-destructive bg-destructive/10";
    case "stopped":
      return "text-muted-foreground bg-accent/40";
  }
}

/** v3.44 实例状态中文标签 */
function instanceStatusLabel(status: McpInstance["status"]): string {
  switch (status) {
    case "running":
      return "运行中";
    case "idle":
      return "空闲";
    case "error":
      return "错误";
    case "stopped":
      return "已停止";
  }
}

// ─── 主组件 ──────────────────────────────────────────────────────────

export default function McpServersPage() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [instances, setInstances] = useState<McpInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [gatewayDown, setGatewayDown] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // P1：刷新态与首次加载分离 —— 已有数据时刷新不清空列表（stale-while-revalidate）
  const [refreshing, setRefreshing] = useState(false);
  const loadedOnceRef = useRef(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [stoppingInstance, setStoppingInstance] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>({});
  const [showAddDialog, setShowAddDialog] = useState(false);

  const fetchServers = useCallback(async () => {
    // P1：stale-while-revalidate —— 已有数据时刷新不清空列表，
    // 仅进入 refreshing 态（列表保留 + 顶部轻提示）；首次加载才全屏 loading。
    if (loadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setGatewayDown(false);
    setErrorMsg(null);
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp");
      const json = await res.json();
      if (!res.ok || !json.ok) {
        const errMsg = json.error?.message ?? "获取 MCP Server 列表失败";
        setErrorMsg(errMsg);
        // 保留旧数据（stale-while-revalidate），错误以横幅呈现
        return;
      }
      const data = json.data ?? {};
      setServers(data.servers ?? []);
      setInstances(data.instances ?? []);
      // P1：结构化 Gateway 可达性判断（替代字符串嗅探）。
      // 后端 GET 返回 data.gateway = { reachable, error }。
      const gw = data.gateway;
      if (gw && gw.reachable === false) {
        setGatewayDown(true);
        setErrorMsg(gw.error ?? "OpenClaw Gateway 不可达");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "网络请求失败");
      // 保留旧数据
    } finally {
      setLoading(false);
      setRefreshing(false);
      loadedOnceRef.current = true;
    }
  }, []);

  useEffect(() => {
    fetchServers();
  }, [fetchServers]);

  const handleProbe = async (name: string) => {
    setProbing(name);
    try {
      const res = await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(name)}`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `探测「${name}」失败`);
        return;
      }
      setProbeResults((prev) => ({ ...prev, [name]: json.data }));
      toast.success(`探测「${name}」完成：${json.data.toolsCount} 个工具，${json.data.resourcesCount} 个资源`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "探测请求失败");
    } finally {
      setProbing(null);
    }
  };

  const handleDelete = async (name: string) => {
    if (!confirm(`确定删除 MCP Server「${name}」？关联的进程实例也将停止。此操作不可撤销。`)) return;
    setDeleting(name);
    try {
      const res = await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `删除「${name}」失败`);
        return;
      }
      toast.success(`已删除 MCP Server「${name}」`);
      setServers((prev) => prev.filter((s) => s.name !== name));
      setProbeResults((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
      fetchServers(); // 刷新实例列表
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除请求失败");
    } finally {
      setDeleting(null);
    }
  };

  /** v3.44 停止单个进程实例（P0-2 修复：改调专用 stop 端点，不再误删 Server 配置） */
  const handleStopInstance = async (instanceId: string, serverId: string) => {
    if (!confirm(`确定停止实例「${instanceId.slice(0, 16)}…」(Server: ${serverId})？`)) return;
    setStoppingInstance(instanceId);
    try {
      // P0-2 修复：原实现复用 DELETE /api/openclaw/mcp/[name]，会连带删除 Server 配置。
      // 现改调专用 POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop，
      // 仅停止单个实例，保留 Server 配置。
      // P0 数据链修复：必须使用 fetchWithWorkspace 携带 x-workspace-id header，
      // 否则后端 withRBAC 无法识别工作空间，导致 ctx.workspaceId 为 undefined，
      // 进而 listMcpInstances(undefined) 跨工作空间查询所有实例（数据泄漏 + 误停风险）。
      const res = await fetchWithWorkspace(
        `/api/openclaw/mcp/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(instanceId)}/stop`,
        { method: "POST" },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `停止实例失败`);
        return;
      }
      toast.success(`已停止实例 (Server: ${serverId})`);
      setInstances((prev) => prev.filter((i) => i.instanceId !== instanceId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "停止请求失败");
    } finally {
      setStoppingInstance(null);
    }
  };

  // ─── 渲染 ──────────────────────────────────────────────────────────

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="MCP Servers"
          description="管理已注册的 MCP Server 配置与连接状态"
        />
        <div className="flex items-center justify-between">
          <div />
          <div className="flex items-center gap-2">
            <button
              onClick={fetchServers}
              disabled={loading || refreshing}
              className="flex items-center gap-1.5 px-3 h-9 rounded-lg border border-border bg-accent/40 hover:bg-accent text-foreground text-xs font-medium transition-colors disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", (loading || refreshing) && "animate-spin")} />
              {refreshing ? "刷新中…" : "刷新"}
            </button>
          <button
            onClick={() => setShowAddDialog(true)}
            className="flex items-center gap-1.5 px-3 h-9 rounded-lg bg-brand text-brand-foreground text-xs font-semibold hover:bg-brand/90 transition-colors"
          >
            <Plus className="size-3.5" />
            添加
          </button>
        </div>
      </div>

      {/* P1：刷新中轻提示（列表保留，不清空 — stale-while-revalidate） */}
      {refreshing && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          正在刷新…
        </div>
      )}

      {/* Gateway 不可达警告 */}
      {gatewayDown && (
        <div className="flex items-start gap-3 rounded-lg border border-warning/30 bg-warning/5 p-4">
          <AlertTriangle className="size-5 text-warning shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-warning dark:text-warning font-medium">
              OpenClaw Gateway 不可达
            </p>
            <p className="text-xs text-muted-foreground mt-1 break-all">
              {errorMsg ?? "无法连接到 OpenClaw Gateway"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              请确认 openclaw CLI 已安装并启动，或稍后重试。
            </p>
          </div>
        </div>
      )}

      {/* 加载状态 */}
      {loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground text-xs">加载中…</span>
        </div>
      )}

      {/* 错误状态（非 Gateway 不可达） */}
      {!loading && !gatewayDown && errorMsg && (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-destructive font-medium">加载失败</p>
            <p className="text-xs text-muted-foreground mt-1">{errorMsg}</p>
          </div>
        </div>
      )}

      {/* 空状态 */}
      {!loading && !gatewayDown && !errorMsg && servers.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <Server className="size-10 text-muted-foreground/30 mb-3" />
          <p className="text-muted-foreground text-sm">暂无已配置的 MCP Server</p>
          <p className="text-muted-foreground/70 text-xs mt-1">
            点击右上角「添加」按钮注册新的 MCP Server
          </p>
        </div>
      )}

      {/* Server 列表 */}
      {!loading && !gatewayDown && servers.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {servers.map((srv) => {
            const probe = probeResults[srv.name];
            return (
              <div
                key={srv.name}
                className="rounded-lg border border-border bg-accent/20 p-4 space-y-3"
              >
                {/* 头部：名称 + 状态 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={cn(
                        "shrink-0",
                        srv.connected ? "text-success" : "text-muted-foreground"
                      )}
                    >
                      {srv.connected ? (
                        <CheckCircle2 className="size-4" />
                      ) : (
                        <AlertCircle className="size-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-foreground text-sm font-semibold truncate">
                        {srv.name}
                      </p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-muted-foreground text-[10px] flex items-center gap-0.5">
                          {transportIcon(srv.transport)}
                          {transportLabel(srv.transport)}
                        </span>
                        {/* P3：sse/streamableHttp 仅注册到 Gateway，Hermes 执行平面
                            进程池（mcp-stdio-pool）暂不支持运行此类传输 */}
                        {srv.transport !== "stdio" && (
                          <span className="text-[10px] text-warning bg-warning/10 rounded px-1 py-0.5">
                            仅注册 · 暂不支持执行
                          </span>
                        )}
                        {srv.autoStart && (
                          <span className="text-[10px] text-brand bg-brand/10 rounded px-1 py-0.5">
                            自动启动
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 text-[10px] font-medium rounded px-1.5 py-0.5",
                      srv.connected
                        ? "text-success bg-success/10"
                        : "text-muted-foreground bg-accent/60"
                    )}
                  >
                    {srv.connected ? "已连接" : "未连接"}
                  </span>
                </div>

                {/* 配置摘要 */}
                <div className="text-xs text-muted-foreground space-y-0.5">
                  {srv.transport === "stdio" && srv.command && (
                    <p className="truncate">
                      <span className="text-muted-foreground/60">命令：</span>
                      <code className="text-foreground/80">{srv.command}</code>
                      {srv.args && srv.args.length > 0 && (
                        <span className="text-muted-foreground/60"> {srv.args.join(" ")}</span>
                      )}
                    </p>
                  )}
                  {(srv.transport === "sse" || srv.transport === "streamableHttp") && srv.url && (
                    <p className="truncate">
                      <span className="text-muted-foreground/60">URL：</span>
                      <code className="text-foreground/80">{srv.url}</code>
                    </p>
                  )}
                  {srv.lastConnectedAt && (
                    <p>
                      <span className="text-muted-foreground/60">最近连接：</span>
                      {formatRelativeTime(srv.lastConnectedAt)}
                    </p>
                  )}
                  {srv.error && (
                    <p className="text-destructive/80 truncate">
                      <span className="text-muted-foreground/60">错误：</span>
                      {srv.error}
                    </p>
                  )}
                </div>

                {/* 能力统计 */}
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-muted-foreground">
                    工具：
                    <span className="text-foreground font-medium ml-1">
                      {probe?.toolsCount ?? srv.toolsCount ?? "—"}
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    资源：
                    <span className="text-foreground font-medium ml-1">
                      {probe?.resourcesCount ?? srv.resourcesCount ?? "—"}
                    </span>
                  </span>
                </div>

                {/* 探测结果（展开） */}
                {probe && probe.tools.length > 0 && (
                  <div className="rounded-lg bg-card border border-border/40 p-2 space-y-1">
                    <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wide">
                      工具列表（{probe.tools.length}）
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {probe.tools.slice(0, 8).map((tool) => (
                        <span
                          key={tool.name}
                          className="text-[10px] text-foreground/70 bg-accent/60 rounded px-1.5 py-0.5"
                          title={tool.description}
                        >
                          {tool.name}
                        </span>
                      ))}
                      {probe.tools.length > 8 && (
                        <span className="text-[10px] text-muted-foreground">
                          +{probe.tools.length - 8}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* 操作按钮 */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={() => handleProbe(srv.name)}
                    disabled={probing === srv.name}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-[11px] font-medium bg-brand/10 text-brand hover:bg-brand/20 transition-colors disabled:opacity-50"
                  >
                    {probing === srv.name ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Zap className="size-3" />
                    )}
                    探测
                  </button>
                  <button
                    onClick={() => handleDelete(srv.name)}
                    disabled={deleting === srv.name}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-[11px] font-medium bg-destructive/10 text-destructive hover:bg-destructive/20 transition-colors disabled:opacity-50"
                  >
                    {deleting === srv.name ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Trash2 className="size-3" />
                    )}
                    删除
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* v3.44 stdio 进程实例列表 */}
      {!loading && !gatewayDown && instances.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Activity className="size-4 text-brand" />
            <h3 className="text-sm font-semibold text-foreground">
              运行中实例
            </h3>
            <span className="text-[10px] text-muted-foreground bg-accent/60 rounded px-1.5 py-0.5">
              {instances.length}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {instances.map((inst) => (
              <div
                key={inst.instanceId}
                className="rounded-lg border border-border bg-accent/20 p-4 space-y-2"
              >
                {/* 实例头部 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-foreground text-sm font-semibold truncate">
                      {inst.serverId}
                    </p>
                    <p className="text-[10px] text-muted-foreground/70 font-mono mt-0.5 truncate">
                      {inst.instanceId}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 text-[10px] font-medium rounded px-1.5 py-0.5",
                      instanceStatusColor(inst.status)
                    )}
                  >
                    {instanceStatusLabel(inst.status)}
                  </span>
                </div>

                {/* 实例指标 */}
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <p className="text-muted-foreground/60 text-[9px] uppercase">PID</p>
                    <p className="text-foreground font-mono font-medium">{inst.pid}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/60 text-[9px] uppercase">Uptime</p>
                    <p className="text-foreground font-medium">{formatUptime(inst.startedAt)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/60 text-[9px] uppercase">重启</p>
                    <p className="text-foreground font-medium">{inst.restartCount}</p>
                  </div>
                </div>

                {/* 错误信息 */}
                {inst.lastError && inst.status === "error" && (
                  <p className="text-[10px] text-destructive/80 truncate" title={inst.lastError}>
                    {inst.lastError}
                  </p>
                )}

                {/* v3.44.03-dev: 治理上下文（TaskEnvelope/WorkflowRun/TraceId） */}
                {(inst.taskId || inst.workflowRunId || inst.leaseId) && (
                  <div className="rounded-md bg-card border border-border/40 p-2 space-y-1">
                    <p className="text-[9px] text-muted-foreground font-semibold uppercase tracking-wide">
                      治理上下文
                    </p>
                    {inst.taskId && (
                      <p className="text-[10px] text-foreground/70 font-mono truncate" title={inst.taskId}>
                        <span className="text-muted-foreground/60">task:</span> {inst.taskId}
                      </p>
                    )}
                    {inst.workflowRunId && (
                      <p className="text-[10px] text-foreground/70 font-mono truncate" title={inst.workflowRunId}>
                        <span className="text-muted-foreground/60">run:</span> {inst.workflowRunId}
                      </p>
                    )}
                    {inst.leaseId && (
                      <p className="text-[10px] text-foreground/70 font-mono truncate" title={inst.leaseId}>
                        <span className="text-muted-foreground/60">lease:</span> {inst.leaseId}
                      </p>
                    )}
                    {inst.traceId && (
                      <p className="text-[10px] text-foreground/70 font-mono truncate" title={inst.traceId}>
                        <span className="text-muted-foreground/60">trace:</span> {inst.traceId}
                      </p>
                    )}
                  </div>
                )}

                {/* 停止按钮 */}
                {inst.status === "running" && (
                  <button
                    onClick={() => handleStopInstance(inst.instanceId, inst.serverId)}
                    disabled={stoppingInstance === inst.instanceId}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-[11px] font-medium bg-warning/10 text-warning hover:bg-warning/20 transition-colors disabled:opacity-50"
                  >
                    {stoppingInstance === inst.instanceId ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Square className="size-3" />
                    )}
                    停止
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 添加 Server 弹窗：POST /api/openclaw/mcp 注册 stdio/sse/streamableHttp Server */}
      {showAddDialog && (
        <AddMcpServerDialog
          onClose={() => setShowAddDialog(false)}
          onAdded={() => {
            setShowAddDialog(false);
            fetchServers();
          }}
        />
      )}
      </div>
    </PageTransition>
  );
}

// ─── 添加 Server 弹窗 ──────────────────────────────────────────────────

function AddMcpServerDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: () => void;
}) {
  // 接入方式卡片：local = stdio（本地进程）｜ remote = SSE / Streamable HTTP（远程服务）
  const [mode, setMode] = useState<"local" | "remote">("local");
  const [remoteProto, setRemoteProto] = useState<MCPTransport>("sse");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [autoStart, setAutoStart] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 卡片选择 → 实际传输协议
  const transport: MCPTransport = mode === "local" ? "stdio" : remoteProto;

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast.error("请输入 Server 名称");
      return;
    }
    if (mode === "local" && !command.trim()) {
      toast.error("本地接入需要填写启动命令（command）");
      return;
    }
    if (mode === "remote" && !url.trim()) {
      toast.error("远程接入需要填写 URL 地址");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          transport,
          command: mode === "local" ? (command.trim() || undefined) : undefined,
          url: mode === "remote" ? (url.trim() || undefined) : undefined,
          autoStart,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? "添加失败");
        return;
      }
      toast.success(`已添加 MCP Server「${name}」`);
      onAdded();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "请求失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/60 backdrop-blur-sm p-4">
      <div className="bg-card border border-border w-full max-w-md rounded-2xl shadow-xl overflow-hidden">
        {/* 头部 */}
        <div className="px-5 py-4 border-b border-border/60 flex items-center justify-between">
          <h3 className="font-semibold text-foreground text-sm">添加 MCP Server</h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>

        {/* 表单 */}
        <div className="p-5 space-y-3">
          <div className="space-y-1">
            <label className="text-muted-foreground text-[10px] font-bold uppercase tracking-wide">
              名称
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-mcp-server"
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-brand"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-muted-foreground text-[10px] font-bold uppercase tracking-wide">
              接入方式
            </label>
            {/* 卡片式选择面板：本地接入 / 远程接入 */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode("local")}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all",
                  mode === "local"
                    ? "border-brand bg-brand/5 ring-1 ring-brand/40"
                    : "border-border bg-background hover:border-brand/40"
                )}
              >
                <span className="flex items-center gap-1.5 text-foreground text-xs font-semibold">
                  <Cable className="size-3.5 text-brand" />
                  本地接入
                </span>
                <span className="text-[10px] text-muted-foreground leading-relaxed">
                  stdio · 本机进程
                </span>
              </button>

              <button
                type="button"
                onClick={() => setMode("remote")}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all",
                  mode === "remote"
                    ? "border-brand bg-brand/5 ring-1 ring-brand/40"
                    : "border-border bg-background hover:border-brand/40"
                )}
              >
                <span className="flex items-center gap-1.5 text-foreground text-xs font-semibold">
                  <Globe className="size-3.5 text-brand" />
                  远程接入
                </span>
                <span className="text-[10px] text-muted-foreground leading-relaxed">
                  SSE / Streamable HTTP
                </span>
              </button>
            </div>
          </div>

          {mode === "local" && (
            <div className="space-y-1">
              <label className="text-muted-foreground text-[10px] font-bold uppercase tracking-wide">
                启动命令
              </label>
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="npx -y @modelcontextprotocol/server-filesystem"
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-brand"
              />
            </div>
          )}

          {mode === "remote" && (
            <div className="space-y-2">
              <div className="space-y-1">
                <label className="text-muted-foreground text-[10px] font-bold uppercase tracking-wide">
                  传输协议
                </label>
                <select
                  value={remoteProto}
                  onChange={(e) => setRemoteProto(e.target.value as MCPTransport)}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-brand"
                >
                  <option value="sse">SSE（Server-Sent Events）</option>
                  <option value="streamableHttp">Streamable HTTP</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-muted-foreground text-[10px] font-bold uppercase tracking-wide">
                  URL
                </label>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/mcp"
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-brand"
                />
                {/* P3：远程传输仅注册到 Gateway，无法在 Hermes 执行平面启动进程实例 */}
                <p className="text-[10px] text-warning/80 leading-relaxed">
                  仅注册到 Gateway 供外部 MCP 客户端使用；Hermes 进程池（mcp-stdio-pool）暂不支持执行
                  SSE / Streamable HTTP 传输，如需执行请切换为「本地接入」。
                </p>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoStart}
              onChange={(e) => setAutoStart(e.target.checked)}
              className="rounded border-border"
            />
            <span className="text-foreground text-xs">自动启动</span>
          </label>
        </div>

        {/* 底部 */}
        <div className="px-5 py-4 border-t border-border/60 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3 h-9 rounded-lg border border-border text-muted-foreground hover:text-foreground text-xs font-medium"
          >
            取消
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="flex items-center gap-1.5 px-4 h-9 rounded-lg bg-brand text-brand-foreground text-xs font-semibold hover:bg-brand/90 disabled:opacity-50"
          >
            {submitting && <Loader2 className="size-3.5 animate-spin" />}
            {submitting ? "添加中…" : "添加"}
          </button>
        </div>
      </div>
    </div>
  );
}
