"use client";

/**
 * /brain/mcp —— MCP Server 管理（唯一常规入口：连接器页「MCP 接入」按钮）
 *
 * 2026-10-30 收敛重构（数据链路连通闭环 + 安全收敛）：
 *   1. 移除云端 MCP 市场接入口（原 McpMarketplaceDialog + 15 项市场预设）——
 *      市场预设与行业包 / 诊断罗盘核心场景无关、与既有能力（Tavily 检索 /
 *      三级记忆体 / 知识中心 / 连接器体系）重复，或属高风险能力（任意文件
 *      读写、浏览器自动化），全部清理，不再提供市场式一键接入。
 *   2. 移除「本地 / 云端」双 Tab 与云端 transport 注册入口 —— 执行面
 *      （对话工具循环 mcp-executor）仅支持 stdio，SSE / Streamable HTTP
 *      属「仅注册、不能执行」的断链能力；后端同步拒绝非 stdio 注册。
 *      历史云端 Server 仍可在列表查看 / 探测 / 删除（带停用徽标）。
 *   3. 简化用户配置：原「手动配置 JSON 编辑器」改为极简表单
 *      （名称 / 启动命令 / 启动参数 / 可选凭据），transport 固定 stdio、
 *      autoStart 固定开启、include/exclude 工具过滤移除。
 *   4. 安装即用闭环：注册成功（后端自动桥接 CapabilityRegistry 并清空
 *      对话工具清单缓存）→ 前端自动探测能力 → 新对话即时可调用。
 *
 * 数据源：GET /api/openclaw/mcp（VIEWER）
 * 操作：
 *   - POST /api/openclaw/mcp           注册 stdio Server（ADMIN）
 *   - GET /api/openclaw/mcp/[name]     查询单 Server 完整配置（VIEWER）
 *   - PATCH /api/openclaw/mcp/[name]   更新 Server 配置（ADMIN，卡片「编辑」）
 *   - POST /api/openclaw/mcp/[name]    探测能力（VIEWER）
 *   - DELETE /api/openclaw/mcp/[name]  删除 Server + 停止实例（ADMIN）
 *   - POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop 停止实例
 */

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  X,
  Plus,
  Cable,
  Globe,
  Loader2,
  Trash2,
  Zap,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Square,
  Activity,
  Eye,
  Pencil,
  Compass,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";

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
  connected?: boolean;
  lastConnectedAt?: string;
  error?: string;
  toolsCount?: number;
  resourcesCount?: number;
}

interface McpInstance {
  instanceId: string;
  serverId: string;
  pid: number;
  status: "running" | "idle" | "error" | "stopped";
  startedAt: string;
  restartCount: number;
  workspaceId: string;
  lastError?: string;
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

/** POST /api/openclaw/mcp/health 响应体（一键巡检汇总） */
interface HealthSummary {
  total: number;
  healthy: number;
  degraded: number;
  results: Array<{
    name: string;
    transport: string;
    ok: boolean;
    connected: boolean;
    toolsCount: number;
    resourcesCount: number;
    latencyMs: number | null;
    error?: string;
  }>;
  checkedAt: string;
}

/** GET /api/openclaw/mcp 响应体（用于写入组件状态） */
interface McpListPayload {
  ok?: boolean;
  error?: { message?: string };
  data?: {
    servers?: McpServer[];
    instances?: McpInstance[];
    gateway?: { reachable?: boolean; error?: string };
  };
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
    const diffMs = Date.now() - date.getTime();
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

function formatUptime(startedAt?: string): string {
  if (!startedAt) return "—";
  try {
    const start = new Date(startedAt).getTime();
    const diffMs = Date.now() - start;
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

export default function BrainMcpPage() {
  const router = useRouter();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [instances, setInstances] = useState<McpInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [gatewayDown, setGatewayDown] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadedOnceRef = useRef(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [stoppingInstance, setStoppingInstance] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>({});
  const [showAddDialog, setShowAddDialog] = useState(false);
  // Awesome MCP Servers 目录（2026-11-05：目录选型 → 预填注册表单）
  const [showAwesomeDialog, setShowAwesomeDialog] = useState(false);
  const [awesomeInitial, setAwesomeInitial] = useState<{
    name: string;
    command: string;
    args: string[];
    repoUrl?: string | null;
  } | null>(null);
  // 一键巡检（Q2 打通 MCP 健康巡检）
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthSummary, setHealthSummary] = useState<HealthSummary | null>(null);
  // 卡片【查】【改】：详情弹窗 + 编辑弹窗（MCP 卡片 CRUD）
  const [viewing, setViewing] = useState<McpServer | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // 将接口响应写入组件状态（仅在异步回调 / 事件处理器内调用，避免 effect 内同步 setState）
  const applyServersPayload = useCallback((json: McpListPayload) => {
    if (!json?.ok) {
      setGatewayDown(false);
      setErrorMsg(json.error?.message ?? "获取 MCP Server 列表失败");
      setLoading(false);
      setRefreshing(false);
      loadedOnceRef.current = true;
      return;
    }
    const data = json.data ?? {};
    setServers(data.servers ?? []);
    setInstances(data.instances ?? []);
    const gw = data.gateway;
    // 网关不可达时仅记录状态，不渲染告警卡片，避免增加用户心理负担
    setGatewayDown(Boolean(gw && gw.reachable === false));
    setErrorMsg(null);
    setLoading(false);
    setRefreshing(false);
    loadedOnceRef.current = true;
  }, []);

  const applyServersError = useCallback((err: unknown) => {
    setGatewayDown(false);
    setErrorMsg(err instanceof Error ? err.message : "网络请求失败");
    setLoading(false);
    setRefreshing(false);
    loadedOnceRef.current = true;
  }, []);

  // 拉取 MCP 列表（供事件处理器 / 手动刷新调用）
  const fetchServers = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp");
      applyServersPayload(await res.json());
    } catch (err) {
      applyServersError(err);
    }
  }, [applyServersPayload, applyServersError]);

  // 手动刷新：在事件处理器内调用，可同步置位 refreshing 指示器（effect 内禁止）
  const refreshServers = useCallback(async () => {
    setRefreshing(true);
    await fetchServers();
  }, [fetchServers]);

  // 首次挂载拉取：仅在 Promise 回调内写状态，规避 effect 内同步 setState
  useEffect(() => {
    let cancelled = false;
    fetchWithWorkspace("/api/openclaw/mcp")
      .then((res) => (cancelled ? null : res.json()))
      .then((json) => {
        if (!cancelled && json) applyServersPayload(json);
      })
      .catch((err) => {
        if (!cancelled) applyServersError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [applyServersPayload, applyServersError]);

  // Awesome 目录预热（2026-11-05 修复「打开目录响应慢」）：页面挂载即后台预热
  // 服务端目录缓存（limit=1 仅回 1 条，payload 极小，但服务端会完成全量抓取+解析），
  // 用户点开目录弹窗时直接命中缓存，秒开。失败静默——弹窗内有完整加载/降级提示。
  // 纯 fire-and-forget，无状态写入，无需 cleanup。
  useEffect(() => {
    fetchWithWorkspace("/api/brain/mcp/awesome?limit=1").catch(() => undefined);
  }, []);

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
      toast.success(
        `探测「${name}」完成：${json.data.toolsCount} 个工具，${json.data.resourcesCount} 个资源`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "探测请求失败");
    } finally {
      setProbing(null);
    }
  };

  // 一键巡检：全量探测 + 落库（POST /api/openclaw/mcp/health）
  const handleHealthCheck = async () => {
    setHealthChecking(true);
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp/health", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? "MCP 健康巡检失败");
        return;
      }
      setHealthSummary(json.data);
      if (json.data.degraded === 0) {
        toast.success(`巡检完成：${json.data.healthy}/${json.data.total} 个 Server 全部健康`);
      } else {
        toast.warning(
          `巡检完成：${json.data.healthy}/${json.data.total} 健康，${json.data.degraded} 个异常`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "巡检请求失败");
    } finally {
      setHealthChecking(false);
    }
  };

  // 卡片【查】：拉取单 Server 完整配置（GET /api/openclaw/mcp/[name]，先以列表数据兜底展示）
  const handleView = async (name: string) => {
    const current = servers.find((s) => s.name === name) ?? null;
    setViewing(current ?? { name, transport: "stdio" });
    setViewLoading(true);
    try {
      const res = await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(name)}`);
      const json = await res.json();
      if (res.ok && json.ok && json.data?.server) {
        setViewing((prev) => (prev && prev.name === name ? { ...prev, ...json.data.server } : prev));
      } else if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `查询「${name}」配置失败`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "查询请求失败");
    } finally {
      setViewLoading(false);
    }
  };

  // 卡片【改】：打开编辑弹窗（以 GET 详情为基线，列表接口的 env 字段可能被缓存裁剪）
  const handleEdit = async (name: string) => {
    const current = servers.find((s) => s.name === name) ?? null;
    setEditing(current ?? { name, transport: "stdio" });
    setEditLoading(true);
    try {
      const res = await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(name)}`);
      const json = await res.json();
      if (res.ok && json.ok && json.data?.server) {
        setEditing((prev) => (prev && prev.name === name ? { ...prev, ...json.data.server } : prev));
      } else if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `获取「${name}」配置失败`);
        setEditing(null);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "获取配置失败");
      setEditing(null);
    } finally {
      setEditLoading(false);
    }
  };

  // 卡片【改】：提交编辑（PATCH /api/openclaw/mcp/[name]）
  const handleEditSave = async (name: string, body: Record<string, unknown>): Promise<boolean> => {
    setEditSaving(true);
    try {
      const res = await fetchWithWorkspace(`/api/openclaw/mcp/${encodeURIComponent(name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `更新「${name}」失败`);
        return false;
      }
      toast.success(`已更新 MCP Server「${name}」`);
      setEditing(null);
      await refreshServers();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新请求失败");
      return false;
    } finally {
      setEditSaving(false);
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
      refreshServers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除请求失败");
    } finally {
      setDeleting(null);
    }
  };

  const handleStopInstance = async (instanceId: string, serverId: string) => {
    if (!confirm(`确定停止实例「${instanceId.slice(0, 16)}…」(Server: ${serverId})？`)) return;
    setStoppingInstance(instanceId);
    try {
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

  // 注册成功 → 刷新列表 + 自动探测（安装即验证；后端已同步清空对话工具清单缓存，
  // 智能体新对话即可调用该 Server 的工具）
  const onAdded = async (name?: string) => {
    setShowAddDialog(false);
    setRefreshing(true);
    await fetchServers();
    if (name) void handleProbe(name);
  };

  // ─── 渲染 ──────────────────────────────────────────────────────────

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="MCP 接入"
          description="注册本地 MCP Server（stdio），为智能体对话扩展工具能力；注册成功自动探测，新对话中即可直接调用。"
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAwesomeDialog(true)}
                className="border-border text-foreground hover:bg-accent inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
                title="浏览 Awesome MCP Servers 目录（punkpeye/awesome-mcp-servers），选中后预填安装表单"
              >
                <Globe className="size-3.5 text-brand" />
                Awesome 目录
              </button>
              <button
                type="button"
                onClick={() => router.push("/brain/connectors")}
                className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
                title="返回连接器"
              >
                <Compass className="size-3.5" />
                返回连接器
              </button>
            </div>
          }
        />

        {/* 健康巡检汇总条（一键巡检后显示） */}
        {healthSummary && (
          <div className="rounded-lg border border-border/60 bg-card/40 px-5 py-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="flex items-center gap-2">
                {healthSummary.degraded === 0 ? (
                  <CheckCircle2 className="size-4 text-success" />
                ) : (
                  <AlertTriangle className="size-4 text-warning" />
                )}
                <span className="text-sm font-medium text-foreground">
                  健康巡检：{healthSummary.healthy}/{healthSummary.total} 健康
                  {healthSummary.degraded > 0 && `，${healthSummary.degraded} 异常`}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                巡检时间 {new Date(healthSummary.checkedAt).toLocaleString()}
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {healthSummary.results.map((r) => (
                  <span
                    key={r.name}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]",
                      r.ok
                        ? "border-success/30 bg-success/10 text-success"
                        : "border-warning/30 bg-warning/10 text-warning",
                    )}
                    title={r.error ?? `${r.toolsCount} 工具 / ${r.resourcesCount} 资源 / ${r.latencyMs ?? "-"}ms`}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        r.ok ? "bg-success" : "bg-warning",
                      )}
                    />
                    {r.name}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* MCP Servers 管理 卡片 */}
        <section className="rounded-lg border border-border/60 bg-card/40">
          {/* 卡片头部 */}
          <div className="flex items-start justify-between gap-4 border-b border-border/40 px-5 py-4">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground">MCP Servers 管理</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                注册即自动启动并接入智能体对话；仅支持 stdio 本地 Server，凭据仅注入子进程环境变量。
              </p>
            </div>

            <button
              type="button"
              onClick={handleHealthCheck}
              disabled={healthChecking}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-60"
              title="对全部 MCP Server 执行健康巡检（探测能力清单并记录历史）"
            >
              {healthChecking ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Activity className="size-3.5" />
              )}
              一键巡检
            </button>
            <button
              type="button"
              onClick={() => setShowAddDialog(true)}
              className="bg-brand text-brand-foreground hover:bg-brand/90 inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
              title="注册 MCP Server（stdio，注册后自动启动并可在对话中调用）"
            >
              <Plus className="size-3.5" />
              添加 Server
            </button>
          </div>

          {/* 卡片内容区 */}
          <div className="p-5">
            {loading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
                <span className="ml-2 text-xs text-muted-foreground">加载中…</span>
              </div>
            ) : errorMsg ? (
              <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                <AlertCircle className="mt-0.5 size-5 shrink-0 text-destructive" />
                <div>
                  <p className="text-sm text-destructive">加载失败</p>
                  <p className="mt-1 text-xs text-muted-foreground">{errorMsg}</p>
                </div>
              </div>
            ) : servers.length === 0 ? (
              <McpEmptyState />
            ) : (
              <McpServerList
                servers={servers}
                probeResults={probeResults}
                probing={probing}
                deleting={deleting}
                onProbe={handleProbe}
                onDelete={handleDelete}
                onView={handleView}
                onEdit={handleEdit}
              />
            )}

            {/* 运行中实例 */}
            {!loading && !gatewayDown && !errorMsg && instances.length > 0 && (
              <div className="mt-6 space-y-3 border-t border-border/40 pt-5">
                <div className="flex items-center gap-2">
                  <Activity className="size-4 text-brand" />
                  <h3 className="text-sm font-semibold text-foreground">运行中实例</h3>
                  <span className="rounded bg-accent/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {instances.length}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {instances.map((inst) => (
                    <McpInstanceCard
                      key={inst.instanceId}
                      instance={inst}
                      stopping={stoppingInstance === inst.instanceId}
                      onStop={() => handleStopInstance(inst.instanceId, inst.serverId)}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* 刷新提示 */}
            {refreshing && (
              <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                正在刷新…
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 添加弹窗 */}
      {showAwesomeDialog && (
        <AwesomeMcpCatalogDialog
          onClose={() => setShowAwesomeDialog(false)}
          onPick={(entry) => {
            setAwesomeInitial(entry);
            setShowAwesomeDialog(false);
            setShowAddDialog(true);
          }}
        />
      )}
      {showAddDialog && (
        <AddMcpServerDialog
          onClose={() => setShowAddDialog(false)}
          onAdded={onAdded}
          initial={awesomeInitial}
        />
      )}

      {/* Server 详情弹窗（卡片【查】） */}
      {viewing && (
        <McpServerDetailDialog
          server={viewing}
          loading={viewLoading}
          onClose={() => setViewing(null)}
        />
      )}

      {/* Server 编辑弹窗（卡片【改】；key 保证加载完成后以完整配置重新初始化表单） */}
      {editing && (
        <McpServerEditDialog
          key={`${editing.name}-${editLoading}`}
          server={editing}
          loading={editLoading}
          saving={editSaving}
          onClose={() => setEditing(null)}
          onSave={(body) => handleEditSave(editing.name, body)}
        />
      )}
    </PageTransition>
  );
}

// ─── 空状态（示意图 + 什么是 MCP Servers?）─────────────────────────────

function McpEmptyState() {
  return (
    <div className="flex flex-col items-center px-4 py-10 text-center">
      <McpDiagram />
      <h3 className="mt-6 text-lg font-semibold text-foreground">什么是 MCP Servers?</h3>
      <p className="mt-2 max-w-xl text-center text-xs leading-relaxed text-muted-foreground">
        Model Context Protocol（MCP）允许大语言模型访问自定义工具和服务。点击右上角「添加
        Server」，填写启动命令即可注册：注册后自动启动、自动探测能力，智能体在对话中即可直接调用其工具。
      </p>
    </div>
  );
}

/** 空状态示意图：MCP Services 图标 + 弧形扩散的子服务器 */
function McpDiagram() {
  return (
    <svg viewBox="0 0 520 232" className="mx-auto w-full max-w-[520px]">
      <defs>
        <linearGradient id="mcpArcGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--viz-2)" stopOpacity="0" />
          <stop offset="50%" stopColor="var(--viz-2)" stopOpacity="0.9" />
          <stop offset="100%" stopColor="var(--viz-2)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* 顶部图标（类显示器） */}
      <rect x="212" y="6" width="96" height="56" rx="12" className="fill-muted stroke-muted-foreground" strokeWidth="2" />
      <circle cx="238" cy="34" r="7" className="fill-muted-foreground" />
      <rect x="256" y="27" width="34" height="14" rx="4" className="fill-muted-foreground" />
      <text x="260" y="84" textAnchor="middle" className="fill-foreground" fontSize="15" fontWeight="600">
        MCP Servers
      </text>

      {/* 连接线 + 弧形 */}
      <line x1="260" y1="92" x2="260" y2="112" className="stroke-muted-foreground" strokeWidth="2" />
      <path d="M80,190 Q260,96 440,190" className="stroke-viz-2" strokeWidth="2" fill="none" />

      {/* 弧形上的节点 */}
      <circle cx="80" cy="188" r="15" className="fill-viz-3 stroke-border" strokeWidth="2" />
      <circle cx="125" cy="168" r="15" className="fill-viz-2 stroke-border" strokeWidth="2" />
      <circle cx="180" cy="153" r="15" className="fill-destructive stroke-border" strokeWidth="2" />
      <circle cx="260" cy="143" r="16" className="fill-viz-1 stroke-border" strokeWidth="2" />
      <circle cx="340" cy="153" r="15" className="fill-viz-4 stroke-border" strokeWidth="2" />
      <circle cx="395" cy="168" r="15" className="fill-viz-6 stroke-border" strokeWidth="2" />
      <circle cx="440" cy="188" r="15" className="fill-viz-5 stroke-border" strokeWidth="2" />
    </svg>
  );
}

// ─── Server 列表 ──────────────────────────────────────────────────────

function McpServerList({
  servers,
  probeResults,
  probing,
  deleting,
  onProbe,
  onDelete,
  onView,
  onEdit,
}: {
  servers: McpServer[];
  probeResults: Record<string, ProbeResult>;
  probing: string | null;
  deleting: string | null;
  onProbe: (name: string) => void;
  onDelete: (name: string) => void;
  onView: (name: string) => void;
  onEdit: (name: string) => void;
}) {
  if (servers.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {servers.map((srv) => {
        const probe = probeResults[srv.name];
        const isLegacyCloud = srv.transport !== "stdio";
        return (
          <div key={srv.name} className="space-y-3 rounded-lg border border-border bg-accent/20 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className={cn("shrink-0", srv.connected ? "text-success" : "text-muted-foreground")}>
                  {srv.connected ? <CheckCircle2 className="size-4" /> : <AlertCircle className="size-4" />}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">{srv.name}</p>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                      {transportIcon(srv.transport)}
                      {transportLabel(srv.transport)}
                    </span>
                    {isLegacyCloud && (
                      <span className="rounded bg-warning/10 px-1 py-0.5 text-[10px] text-warning">
                        已停用接入 · 仅可删除
                      </span>
                    )}
                    {srv.autoStart && !isLegacyCloud && (
                      <span className="rounded bg-brand/10 px-1 py-0.5 text-[10px] text-brand">自动启动</span>
                    )}
                  </div>
                </div>
              </div>
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                  srv.connected ? "bg-success/10 text-success" : "bg-accent/60 text-muted-foreground",
                )}
              >
                {srv.connected ? "已连接" : "未连接"}
              </span>
            </div>

            <div className="space-y-0.5 text-xs text-muted-foreground">
              {srv.transport === "stdio" && srv.command && (
                <p className="truncate">
                  <span className="text-muted-foreground/60">命令：</span>
                  <code className="text-foreground/80">{srv.command}</code>
                  {srv.args && srv.args.length > 0 && (
                    <span className="text-muted-foreground/60"> {srv.args.join(" ")}</span>
                  )}
                </p>
              )}
              {isLegacyCloud && srv.url && (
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
                <p className="truncate text-destructive/80">
                  <span className="text-muted-foreground/60">错误：</span>
                  {srv.error}
                </p>
              )}
            </div>

            <div className="flex items-center gap-3 text-[11px]">
              <span className="text-muted-foreground">
                工具：<span className="ml-1 font-medium text-foreground">{probe?.toolsCount ?? srv.toolsCount ?? "—"}</span>
              </span>
              <span className="text-muted-foreground">
                资源：<span className="ml-1 font-medium text-foreground">{probe?.resourcesCount ?? srv.resourcesCount ?? "—"}</span>
              </span>
            </div>

            {probe && probe.tools.length > 0 && (
              <div className="space-y-1 rounded-lg border border-border/40 bg-card p-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  工具列表（{probe.tools.length}）
                </p>
                <div className="flex flex-wrap gap-1">
                  {probe.tools.slice(0, 8).map((tool) => (
                    <span
                      key={tool.name}
                      className="rounded bg-accent/60 px-1.5 py-0.5 text-[10px] text-foreground/70"
                      title={tool.description}
                    >
                      {tool.name}
                    </span>
                  ))}
                  {probe.tools.length > 8 && (
                    <span className="text-[10px] text-muted-foreground">+{probe.tools.length - 8}</span>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                onClick={() => onView(srv.name)}
                className="flex h-7 items-center gap-1 rounded-md bg-accent/60 px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
              >
                <Eye className="size-3" />
                详情
              </button>
              {!isLegacyCloud && (
                <button
                  onClick={() => onEdit(srv.name)}
                  className="flex h-7 items-center gap-1 rounded-md bg-brand/10 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/20"
                >
                  <Pencil className="size-3" />
                  编辑
                </button>
              )}
              <button
                onClick={() => onProbe(srv.name)}
                disabled={probing === srv.name}
                className="flex h-7 items-center gap-1 rounded-md bg-brand/10 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/20 disabled:opacity-50"
              >
                {probing === srv.name ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
                探测
              </button>
              <button
                onClick={() => onDelete(srv.name)}
                disabled={deleting === srv.name}
                className="flex h-7 items-center gap-1 rounded-md bg-destructive/10 px-2.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-50"
              >
                {deleting === srv.name ? <Loader2 className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
                删除
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── 运行实例卡片 ──────────────────────────────────────────────────────

function McpInstanceCard({
  instance: inst,
  stopping,
  onStop,
}: {
  instance: McpInstance;
  stopping: boolean;
  onStop: () => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-border bg-accent/20 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">{inst.serverId}</p>
          <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/70">{inst.instanceId}</p>
        </div>
        <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium", instanceStatusColor(inst.status))}>
          {instanceStatusLabel(inst.status)}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div>
          <p className="text-[9px] uppercase text-muted-foreground/60">PID</p>
          <p className="font-mono font-medium text-foreground">{inst.pid}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase text-muted-foreground/60">Uptime</p>
          <p className="font-mono font-medium text-foreground">{formatUptime(inst.startedAt)}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase text-muted-foreground/60">重启</p>
          <p className="font-mono font-medium text-foreground">{inst.restartCount}</p>
        </div>
      </div>

      {inst.lastError && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          <p className="break-all text-xs text-destructive/80">{inst.lastError}</p>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="truncate text-[10px] text-muted-foreground/60">
          {inst.workspaceId ? `Workspace: ${inst.workspaceId}` : "Workspace: —"}
        </span>
        <button
          type="button"
          onClick={onStop}
          disabled={stopping}
          className="bg-destructive/10 text-destructive hover:bg-destructive/20 inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors disabled:opacity-50"
        >
          {stopping ? <Loader2 className="size-3 animate-spin" /> : <Square className="size-3" />}
          停止
        </button>
      </div>
    </div>
  );
}

// ─── 添加弹窗（极简表单：注册即用，不再提供 JSON 编辑器与市场预设）──────

function AddMcpServerDialog({
  onClose,
  onAdded,
  initial,
}: {
  onClose: () => void;
  onAdded: (name?: string) => Promise<void>;
  /** Awesome 目录条目预填（2026-11-05：目录选型 → 注册表单） */
  initial?: {
    name: string;
    command: string;
    args: string[];
    repoUrl?: string | null;
  } | null;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [argsText, setArgsText] = useState(initial?.args.join("\n") ?? "");
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setFormError(null);
    const trimmedName = name.trim();
    const trimmedCommand = command.trim();
    if (!trimmedName) {
      setFormError("请填写 Server 名称");
      return;
    }
    if (!trimmedCommand) {
      setFormError("请填写启动命令（如 npx / uvx / node）");
      return;
    }
    const args = argsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const envEntries: Record<string, string> = {};
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k) {
        setFormError("凭据存在未填写的名称");
        return;
      }
      if (k in envEntries) {
        setFormError(`凭据名称重复：${k}`);
        return;
      }
      if (row.value.trim() !== "") envEntries[k] = row.value.trim();
    }

    setSubmitting(true);
    try {
      const res = await fetchWithWorkspace("/api/openclaw/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          transport: "stdio",
          command: trimmedCommand,
          args: args.length > 0 ? args : undefined,
          env: Object.keys(envEntries).length > 0 ? envEntries : undefined,
          autoStart: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error?.message ?? `添加「${trimmedName}」失败`);
        return;
      }
      toast.success(`已注册「${trimmedName}」，智能体新对话中即可调用其工具`);
      await onAdded(trimmedName);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "注册请求失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        disabled={submitting}
        className="absolute inset-0 cursor-default"
      />
      <div className="bg-card relative z-10 w-full max-w-xl overflow-hidden rounded-lg border border-border/60 shadow-lg">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border/40 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">添加 MCP Server</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              注册后自动启动并接入智能体对话，无需其他配置
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="text-muted-foreground hover:bg-accent hover:text-foreground rounded-md p-1 transition-colors disabled:opacity-50"
            title="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 表单 */}
        <div className="space-y-4 px-5 py-4">
          {formError && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              <p className="text-xs text-destructive">{formError}</p>
            </div>
          )}

          {/* Awesome 目录来源提示（2026-11-05：manual 条目不再置灰，预填名称 + README 指引） */}
          {initial && (
            <div className="rounded-md border border-brand/30 bg-brand/5 px-3 py-2">
              <p className="text-xs leading-5 text-foreground">
                来自 Awesome 目录：<span className="font-medium">{initial.name}</span>
                {initial.command
                  ? "，已预填识别到的安装命令，可调整后提交。"
                  : "。未自动识别到 npm/PyPI 安装命令，请查阅仓库 README 后填写启动命令。"}
              </p>
              {initial.repoUrl && (
                <a
                  href={initial.repoUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-center gap-0.5 text-[11px] text-brand hover:underline"
                >
                  查看仓库 README ↗
                </a>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-add-name">
                Server 名称
              </label>
              <input
                id="mcp-add-name"
                type="text"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={submitting}
                placeholder="如 customer-tools"
                className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-brand/50 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-add-command">
                启动命令
              </label>
              <input
                id="mcp-add-command"
                type="text"
                autoComplete="off"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                disabled={submitting}
                placeholder="npx / uvx / node …"
                className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-brand/50 disabled:opacity-50"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-add-args">
              启动参数（每行一个，可选）
            </label>
            <textarea
              id="mcp-add-args"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              disabled={submitting}
              rows={3}
              spellCheck={false}
              placeholder={"-y\n@modelcontextprotocol/server-xxx"}
              className="border-border/60 bg-foreground/5 mt-1.5 w-full resize-none rounded-lg border px-3 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-foreground">凭据（可选）</label>
              <button
                type="button"
                onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
                disabled={submitting}
                className="text-brand inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-brand/10 disabled:opacity-50"
              >
                <Plus className="size-3" />
                添加凭据
              </button>
            </div>
            {envRows.length === 0 ? (
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                无需凭据的 Server 可跳过；凭据仅注入子进程环境变量，不会入日志或返回值。
              </p>
            ) : (
              <div className="mt-1.5 space-y-2">
                {envRows.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      autoComplete="off"
                      value={row.key}
                      onChange={(e) =>
                        setEnvRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                        )
                      }
                      disabled={submitting}
                      placeholder="API_KEY"
                      className="border-border/60 bg-foreground/5 w-2/5 shrink-0 rounded-lg border px-2.5 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={row.value}
                      onChange={(e) =>
                        setEnvRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      disabled={submitting}
                      placeholder="凭据值"
                      className="border-border/60 bg-foreground/5 min-w-0 flex-1 rounded-lg border px-2.5 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                    />
                    <button
                      type="button"
                      onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                      disabled={submitting}
                      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0 rounded-md p-1.5 transition-colors disabled:opacity-50"
                      title="删除该凭据"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 底部：风险提示 + 取消 / 确认 */}
        <div className="bg-accent/10 flex items-center justify-between gap-3 border-t border-border/40 px-5 py-3">
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <AlertTriangle className="size-3.5 text-warning" />
            请确认 Server 来源可信；删除类破坏性工具在对话中默认拦截
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-8 items-center rounded-lg border px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              className="bg-brand text-brand-foreground hover:bg-brand/90 inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
              注册
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Server 详情弹窗（卡片【查】，GET /api/openclaw/mcp/[name]）───────

function McpServerDetailDialog({
  server,
  loading,
  onClose,
}: {
  server: McpServer;
  loading: boolean;
  onClose: () => void;
}) {
  const envEntries = Object.entries(server.env ?? {});
  const isStdio = server.transport === "stdio";
  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="bg-card relative z-10 flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border/60 shadow-lg">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border/40 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">{server.name}</h2>
            <span
              className={cn(
                "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                server.connected ? "bg-success/10 text-success" : "bg-accent/60 text-muted-foreground",
              )}
            >
              {server.connected ? "已连接" : "未连接"}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:bg-accent hover:text-foreground rounded-md p-1 transition-colors"
            title="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 内容 */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在获取完整配置…
            </div>
          ) : (
            <div className="space-y-4">
              {/* 基本信息 */}
              <section className="space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                  基本信息
                </p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div>
                    <p className="text-muted-foreground/70">传输方式</p>
                    <p className="mt-0.5 flex items-center gap-1 text-foreground">
                      {transportIcon(server.transport)}
                      {transportLabel(server.transport)}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/70">自动启动</p>
                    <p className="mt-0.5 text-foreground">{server.autoStart ? "是" : "否"}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/70">最近连接</p>
                    <p className="mt-0.5 text-foreground">
                      {server.lastConnectedAt ? formatRelativeTime(server.lastConnectedAt) : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/70">能力规模</p>
                    <p className="mt-0.5 text-foreground">
                      工具 {server.toolsCount ?? "—"} · 资源 {server.resourcesCount ?? "—"}
                    </p>
                  </div>
                </div>
              </section>

              {/* 连接参数 */}
              <section className="space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                  连接参数
                </p>
                <div className="space-y-1.5 rounded-lg border border-border/60 bg-foreground/5 p-3 text-xs">
                  {isStdio ? (
                    <>
                      <p>
                        <span className="text-muted-foreground/70">命令：</span>
                        <code className="text-foreground/90">{server.command ?? "—"}</code>
                      </p>
                      <p className="break-all">
                        <span className="text-muted-foreground/70">参数：</span>
                        <code className="text-foreground/90">
                          {server.args && server.args.length > 0 ? server.args.join(" ") : "—"}
                        </code>
                      </p>
                    </>
                  ) : (
                    <p className="break-all">
                      <span className="text-muted-foreground/70">URL：</span>
                      <code className="text-foreground/90">{server.url ?? "—"}</code>
                    </p>
                  )}
                </div>
              </section>

              {/* 环境变量（值脱敏显示） */}
              <section className="space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                  环境变量（{envEntries.length}）
                </p>
                {envEntries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">未配置</p>
                ) : (
                  <div className="space-y-1 rounded-lg border border-border/60 bg-foreground/5 p-3 text-xs">
                    {envEntries.map(([k]) => (
                      <p key={k} className="flex items-center justify-between gap-3">
                        <code className="truncate text-foreground/90">{k}</code>
                        <code className="shrink-0 text-muted-foreground/60">••••••</code>
                      </p>
                    ))}
                  </div>
                )}
              </section>

              {/* 错误信息 */}
              {server.error && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <p className="text-xs text-destructive">{server.error}</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部 */}
        <div className="bg-accent/10 flex items-center justify-end gap-2 border-t border-border/40 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-8 items-center rounded-lg border px-3.5 text-xs font-medium transition-colors"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Server 编辑弹窗（卡片【改】，stdio 专用，提交 PATCH）──────────────

function McpServerEditDialog({
  server,
  loading,
  saving,
  onClose,
  onSave,
}: {
  server: McpServer;
  loading: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [command, setCommand] = useState(server.command ?? "");
  const [argsText, setArgsText] = useState((server.args ?? []).join("\n"));
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>(
    Object.entries(server.env ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [formError, setFormError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setFormError(null);
    const trimmedCommand = command.trim();
    if (!trimmedCommand) {
      setFormError("请填写启动命令");
      return;
    }
    const args = argsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const envEntries: Record<string, string> = {};
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k) {
        setFormError("凭据存在未填写的名称");
        return;
      }
      if (k in envEntries) {
        setFormError(`凭据名称重复：${k}`);
        return;
      }
      if (row.value.trim() !== "") envEntries[k] = row.value.trim();
    }

    // env 始终整体提交（空对象 = 清空全部），后端 PATCH 以 body.env 是否存在决定是否替换
    const body: Record<string, unknown> = { transport: "stdio", command: trimmedCommand, env: envEntries };
    if (args.length > 0) body.args = args;
    await onSave(body);
  };

  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        disabled={saving}
        className="absolute inset-0 cursor-default"
      />
      <div className="bg-card relative z-10 flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border/60 shadow-lg">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border/40 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">编辑 MCP Server</h2>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {server.name}（名称创建后不可修改）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="text-muted-foreground hover:bg-accent hover:text-foreground rounded-md p-1 transition-colors disabled:opacity-50"
            title="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 内容 */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在获取完整配置…
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {formError && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <p className="text-xs text-destructive">{formError}</p>
                </div>
              )}

              {/* 启动命令 */}
              <div>
                <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-command">
                  启动命令
                </label>
                <input
                  id="mcp-edit-command"
                  type="text"
                  autoComplete="off"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  disabled={saving}
                  placeholder="npx / uvx / node …"
                  className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-brand/50 disabled:opacity-50"
                />
              </div>

              {/* 启动参数 */}
              <div>
                <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-args">
                  启动参数（每行一个）
                </label>
                <textarea
                  id="mcp-edit-args"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  disabled={saving}
                  rows={3}
                  spellCheck={false}
                  placeholder={"-y\n@modelcontextprotocol/server-xxx"}
                  className="border-border/60 bg-foreground/5 mt-1.5 w-full resize-none rounded-lg border px-3 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                />
              </div>

              {/* 凭据 */}
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-medium text-foreground">凭据（环境变量）</label>
                  <button
                    type="button"
                    onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
                    disabled={saving}
                    className="text-brand inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-brand/10 disabled:opacity-50"
                  >
                    <Plus className="size-3" />
                    添加凭据
                  </button>
                </div>
                {envRows.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">未配置凭据</p>
                ) : (
                  <div className="mt-1.5 space-y-2">
                    {envRows.map((row, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          autoComplete="off"
                          value={row.key}
                          onChange={(e) =>
                            setEnvRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                            )
                          }
                          disabled={saving}
                          placeholder="API_KEY"
                          className="border-border/60 bg-foreground/5 w-2/5 shrink-0 rounded-lg border px-2.5 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                        />
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={row.value}
                          onChange={(e) =>
                            setEnvRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                            )
                          }
                          disabled={saving}
                          placeholder="凭据值"
                          className="border-border/60 bg-foreground/5 min-w-0 flex-1 rounded-lg border px-2.5 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                        />
                        <button
                          type="button"
                          onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                          disabled={saving}
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0 rounded-md p-1.5 transition-colors disabled:opacity-50"
                          title="删除该凭据"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="mt-1.5 text-[10px] text-muted-foreground/70">
                  保存时按当前列表整体替换服务端凭据；留空的值会被忽略。
                </p>
              </div>
            </div>

            {/* 底部 */}
            <div className="bg-accent/10 flex items-center justify-between gap-3 border-t border-border/40 px-5 py-3">
              <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <AlertTriangle className="size-3.5 text-warning" />
                保存即生效，Server 将以新配置重新注册
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-8 items-center rounded-lg border px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirm}
                  disabled={saving}
                  className="bg-brand text-brand-foreground hover:bg-brand/90 inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Pencil className="size-3.5" />}
                  保存
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─── Awesome MCP Servers 目录弹窗（2026-11-05，ADMIN 指令：优先接入
//     github.com/punkpeye/awesome-mcp-servers 作为上游目录源）──────────────
//     浏览 + 搜索 + 分类过滤；npm/pypi 徽章命中的条目可一键预填安装表单
//     （经既有 POST /api/openclaw/mcp 全链：L2 门禁 + 审计）。

interface AwesomeEntry {
  name: string;
  description: string;
  repoUrl: string;
  category: string;
  markers: string[];
  npmPackage: string | null;
  pypiPackage: string | null;
  suggestedCommand: string | null;
  suggestedArgs: string[];
  installTemplate: "npm" | "pypi" | "manual";
}

/** 目录列表增量渲染批次（300 条一次全量挂载 DOM 卡顿，先渲 50 条 + 加载更多） */
const AWESOME_VISIBLE_BATCH = 50;

function AwesomeMcpCatalogDialog({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (entry: {
    name: string;
    command: string;
    args: string[];
    repoUrl?: string | null;
  }) => void;
}) {
  const [entries, setEntries] = useState<AwesomeEntry[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [visibleCount, setVisibleCount] = useState(AWESOME_VISIBLE_BATCH);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (refresh) params.set("refresh", "1");
      const res = await fetchWithWorkspace(`/api/brain/mcp/awesome?${params.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error?.message ?? "目录拉取失败");
      setEntries(json.data.entries as AwesomeEntry[]);
      setCategories(json.data.categories as string[]);
      setDegraded(Boolean(json.data.degraded));
      if (json.data.degraded && (json.data.error as string)) {
        setLoadError(`上游降级：${json.data.error}`);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = entries.filter((e) => {
    if (cat && e.category !== cat) return false;
    if (!q.trim()) return true;
    const s = q.trim().toLowerCase();
    return (
      e.name.toLowerCase().includes(s) ||
      e.description.toLowerCase().includes(s) ||
      e.category.toLowerCase().includes(s)
    );
  });
  const visibleEntries = filtered.slice(0, visibleCount);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      onClick={(ev) => ev.target === ev.currentTarget && onClose()}
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-lg">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Awesome MCP Servers 目录
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              数据源：punkpeye/awesome-mcp-servers · 选中条目预填安装表单，提交后由网关统一托管并在对话中可调用
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 border-b border-border px-5 py-2.5">
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              // 筛选变化时重置增量渲染窗口（事件驱动，避免 effect 内 setState）
              setVisibleCount(AWESOME_VISIBLE_BATCH);
            }}
            placeholder="搜索名称 / 描述 / 分类"
            className="h-8 flex-1 rounded-lg border border-border bg-background px-3 text-xs outline-none focus:ring-1 focus:ring-brand"
          />
          <select
            value={cat}
            onChange={(e) => {
              setCat(e.target.value);
              setVisibleCount(AWESOME_VISIBLE_BATCH);
            }}
            className="h-8 max-w-[200px] rounded-lg border border-border bg-background px-2 text-xs"
            aria-label="按分类过滤"
          >
            <option value="">全部分类</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void load(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            disabled={loading}
          >
            <Loader2 className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>

        {degraded && (
          <div className="mx-5 mt-3 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="size-3.5 shrink-0" />
            {loadError ?? "上游抓取降级：当前展示为上一次成功缓存"}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在拉取 Awesome 目录…
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              {loadError && !degraded
                ? `目录拉取失败：${loadError}`
                : "无匹配条目（换个关键词或分类试试）"}
            </div>
          ) : (
            <>
            <ul className="space-y-2">
              {visibleEntries.map((e) => {
                const installable = e.installTemplate !== "manual";
                return (
                  <li
                    key={`${e.repoUrl}|${e.name}`}
                    className="rounded-lg border border-border px-3 py-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={e.repoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate text-xs font-medium text-foreground hover:underline"
                          >
                            {e.name}
                          </a>
                          <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {e.category}
                          </span>
                          {e.markers.length > 0 && (
                            <span className="text-[10px] text-muted-foreground">
                              {e.markers.slice(0, 5).join(" ")}
                            </span>
                          )}
                          {e.installTemplate !== "manual" && (
                            <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[10px] text-brand">
                              {e.installTemplate === "npm"
                                ? `npx -y ${e.npmPackage}`
                                : `uvx ${e.pypiPackage}`}
                            </span>
                          )}
                        </div>
                        {e.description && (
                          <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                            {e.description}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onPick({
                            name: e.name,
                            command: e.suggestedCommand ?? "",
                            args: e.suggestedArgs,
                            repoUrl: e.repoUrl,
                          })
                        }
                        className="inline-flex shrink-0 items-center gap-1 self-center rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
                        title={
                          installable
                            ? "已识别 npm/PyPI 安装命令，预填安装表单（可调整后提交）"
                            : "未自动识别安装命令：预填名称与仓库链接，请查阅仓库 README 后填写启动命令"
                        }
                      >
                        <Plus className="size-3.5" />
                        填入表单
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {filtered.length > visibleEntries.length && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + AWESOME_VISIBLE_BATCH)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  加载更多（还有 {filtered.length - visibleEntries.length} 条）
                </button>
              </div>
            )}
            </>
          )}
        </div>

        <div className="border-t border-border px-5 py-2.5 text-[11px] text-muted-foreground">
          共 {filtered.length} 条匹配 · 安装提交走既有 L2 门禁与审计链 · 网关由活跃色持有，候选色上安装/巡检会提示网关不可达
        </div>
      </div>
    </div>
  );
}
