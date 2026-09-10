"use client";

/**
 * /brain/mcp —— MCP 连接器独立页（跟随 brain 布局，不与 Settings 子页混淆）
 *
 * 2026-08-29 重构：
 *   1. 移除全屏 overlay，改为与 /brain/connectors 一致的版式
 *      （PageTransition + max-w-7xl 容器 + PageHeader + 内容卡片）。
 *   2. 「添加」按钮为下拉菜单，含「从市场添加 / 手动配置」两项（参考图2）：
 *      - 从市场添加 → 打开 McpMarketplaceDialog（参考图1），内置一批可真实注册的
 *        预设 MCP Server，点击 + 即 POST /api/openclaw/mcp 注册并回显（添加即可使用）。
 *      - 手动配置   → 打开 JSON 编辑器弹窗，解析后真实 POST /api/openclaw/mcp 注册。
 *   3. 本地 / 云端 Tab 按 transport 对真实后端数据做过滤。
 *   4. 后端网关不可达时不显示「Orrix Gateway 不可达」告警卡片，避免增加用户心理负担，
 *      改为正常渲染空状态 / 服务器列表。
 *
 * 数据源：GET /api/openclaw/mcp（VIEWER）
 * 操作：
 *   - POST /api/openclaw/mcp           注册 stdio/sse/streamableHttp Server（ADMIN）
 *   - GET /api/openclaw/mcp/[name]     查询单 Server 完整配置（VIEWER）
 *   - PATCH /api/openclaw/mcp/[name]   更新 Server 配置（ADMIN，卡片「编辑」）
 *   - POST /api/openclaw/mcp/[name]    探测能力（VIEWER）
 *   - DELETE /api/openclaw/mcp/[name]  删除 Server + 停止实例（ADMIN）
 *   - POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop 停止实例
 */

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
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
  ChevronDown,
  Search,
  Store,
  PenLine,
  Eye,
  Pencil,
  Brain,
  FileText,
  FolderOpen,
  Sparkles,
  Lightbulb,
  Compass,
  Monitor,
  Flame,
  GitBranch,
  MessageSquare,
  GitMerge,
  Cloud,
  CircleDot,
  Key,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";

// ─── 类型定义 ──────────────────────────────────────────────────────────

type MCPTransport = "stdio" | "sse" | "streamableHttp";
type MCPTab = "local" | "cloud";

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

/** 从 JSON 配置解析出的 Server 定义 */
interface ParsedServer {
  name: string;
  transport: MCPTransport;
  command?: string;
  args?: string[];
  url?: string;
  autoStart?: boolean;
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

/** 将任意 transport / type 归一化为后端认可的 MCPTransport */
function normalizeTransport(value: unknown): MCPTransport {
  const s = value === undefined || value === null ? "" : String(value).toLowerCase();
  if (s === "stdio") return "stdio";
  if (s === "sse") return "sse";
  if (s === "streamablehttp" || s === "streamable" || s === "http" || s === "https") {
    return "streamableHttp";
  }
  return "stdio";
}

/**
 * 解析「手动配置」粘贴的 JSON 文本。
 * 支持两种形态：
 *   ① Claude Desktop 风格：{ "mcpServers": { "name": { "command": ..., "args": [...], "url": ... } } }
 *   ② 单个 Server 对象：   { "name": "x", "transport": "stdio", "command": "npx ...", "args": [...] }
 * 抛错时给出可读的错误信息。
 */
function parseConfigJson(raw: string): ParsedServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("JSON 格式错误，请粘贴合法的 JSON 配置");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("配置需为 JSON 对象");
  }

  const top = parsed as Record<string, unknown>;

  // ① mcpServers 包裹格式
  if (top.mcpServers && typeof top.mcpServers === "object") {
    const servers = top.mcpServers as Record<string, unknown>;
    return Object.entries(servers).map(([name, cfg]) => {
      const c = (cfg && typeof cfg === "object" ? cfg : {}) as Record<string, unknown>;
      return {
        name,
        transport: normalizeTransport(c.transport ?? (c.type ? "sse" : undefined) ?? (c.command ? "stdio" : "sse")),
        command: typeof c.command === "string" ? c.command : undefined,
        args: Array.isArray(c.args) ? (c.args as string[]) : undefined,
        url: typeof c.url === "string" ? c.url : undefined,
        autoStart: c.autoStart === true ? true : undefined,
      };
    });
  }

  // ② 单个配置对象
  if (typeof top.name === "string" && top.name.trim()) {
    const transport = normalizeTransport(
      top.transport ?? (top.command ? "stdio" : top.url ? "sse" : "stdio"),
    );
    return [
      {
        name: top.name.trim(),
        transport,
        command: typeof top.command === "string" ? top.command : undefined,
        args: Array.isArray(top.args) ? (top.args as string[]) : undefined,
        url: typeof top.url === "string" ? top.url : undefined,
        autoStart: top.autoStart === true ? true : undefined,
      },
    ];
  }

  throw new Error('未识别到 MCP Server 配置，请使用 { "mcpServers": { "name": {...} } } 或单对象格式');
}

/** 手动配置弹窗的示例 JSON（真实可解析，添加即可使用） */
const MANUAL_EXAMPLE = `{
  "mcpServers": {
    "example-server": {
      "command": "npx",
      "args": ["-y", "mcp-server-example"]
    }
  }
}`;

// ─── 市场预设（MCP Marketplace，参考图1）──────────────────────────────
//
// 说明：市场项为「可立即注册使用」的预设配置。点击 + 会真实 POST
// /api/openclaw/mcp 注册（stdio 需 command，sse/streamableHttp 需 url），
// 注册成功后即出现在本地 / 云端列表中，因此不是「假虚拟数据」。

type McpMarketIcon =
  | "memory"
  | "filesystem"
  | "everything"
  | "thinking"
  | "playwright"
  | "devtools"
  | "puppeteer"
  | "firecrawl"
  | "search"
  | "notion"
  | "github"
  | "slack"
  | "gitlab"
  | "azure"
  | "circleci";

interface McpMarketItem {
  id: string;
  name: string;
  description: string;
  icon: McpMarketIcon;
  transport: MCPTransport;
  command?: string;
  args?: string[];
  url?: string;
  verified?: boolean;
  /** 需凭据条目：点击添加时先弹出录入表单，值随注册写入 env */
  envKeys?: { key: string; label: string; placeholder?: string }[];
}

const MCP_MARKET_ITEMS: McpMarketItem[] = [
  // ── 开箱即用（无需凭据，点击即注册）──────────────────────────────
  {
    id: "knowledge-graph-memory",
    name: "Knowledge Graph Memory",
    description: "基于本地知识图谱的持久化记忆，支持跨会话存储、管理和检索用户相关信息。",
    icon: "memory",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    verified: true,
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    description: "提供结构化的分步思考工具，适合复杂问题的推理、规划与修正。",
    icon: "thinking",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    verified: true,
  },
  {
    id: "server-everything",
    name: "Everything",
    description: "MCP 官方参考 Server，覆盖资源、提示、采样等全部能力，适合验证与演示。",
    icon: "everything",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-everything"],
    verified: true,
  },
  {
    id: "playwright",
    name: "Playwright",
    description: "微软官方浏览器自动化，支持网页导航、截图、点击与表单交互（无头模式）。",
    icon: "playwright",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp"],
    verified: true,
  },
  {
    id: "chrome-devtools",
    name: "Chrome DevTools",
    description: "基于 Chrome DevTools 协议的页面调试，可查看网络请求、性能 trace 与控制台。",
    icon: "devtools",
    transport: "stdio",
    command: "npx",
    args: ["-y", "chrome-devtools-mcp"],
    verified: true,
  },
  {
    id: "puppeteer",
    name: "Puppeteer",
    description: "MCP 官方浏览器自动化，支持网页截图与页面内 JS 执行（无头模式）。",
    icon: "puppeteer",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-puppeteer"],
    verified: true,
  },
  {
    id: "filesystem",
    name: "Filesystem",
    description: "MCP 官方文件读写，默认授权 /tmp 目录，更多目录可通过手动配置追加。",
    icon: "filesystem",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
    verified: true,
  },
  // ── 需凭据（点击后先录入 Key，随注册写入 env）───────────────────
  {
    id: "brave-search",
    name: "Brave Search",
    description: "Brave 独立索引的网页与本地搜索，需在 brave.com/search/api 免费申请 API Key。",
    icon: "search",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-brave-search"],
    verified: true,
    envKeys: [{ key: "BRAVE_API_KEY", label: "Brave API Key", placeholder: "BSA..." }],
  },
  {
    id: "firecrawl",
    name: "Firecrawl",
    description: "网页抓取与结构化提取，可爬取整站并输出 Markdown，需 firecrawl.dev 的 API Key。",
    icon: "firecrawl",
    transport: "stdio",
    command: "npx",
    args: ["-y", "firecrawl-mcp"],
    verified: true,
    envKeys: [{ key: "FIRECRAWL_API_KEY", label: "Firecrawl API Key", placeholder: "fc-..." }],
  },
  {
    id: "github",
    name: "GitHub",
    description: "仓库、Issue、PR 的读写与检索，需 GitHub Personal Access Token。",
    icon: "github",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-github"],
    verified: true,
    envKeys: [
      {
        key: "GITHUB_PERSONAL_ACCESS_TOKEN",
        label: "GitHub Personal Access Token",
        placeholder: "ghp_ / github_pat_...",
      },
    ],
  },
  {
    id: "gitlab",
    name: "GitLab",
    description: "GitLab 项目、Issue、MR 管理，默认接入 gitlab.com，自建实例可手动配置 GITLAB_API_URL。",
    icon: "gitlab",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-gitlab"],
    verified: true,
    envKeys: [
      {
        key: "GITLAB_PERSONAL_ACCESS_TOKEN",
        label: "GitLab Personal Access Token",
        placeholder: "glpat-...",
      },
    ],
  },
  {
    id: "slack",
    name: "Slack",
    description: "频道消息收发与历史检索，需 Slack App 的 Bot Token 与 Team ID。",
    icon: "slack",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-slack"],
    verified: true,
    envKeys: [
      { key: "SLACK_BOT_TOKEN", label: "Slack Bot Token", placeholder: "xoxb-..." },
      { key: "SLACK_TEAM_ID", label: "Slack Team ID", placeholder: "T0..." },
    ],
  },
  {
    id: "notion",
    name: "Notion",
    description: "页面与数据库的搜索、读取、追加，需 Notion Internal Integration Token。",
    icon: "notion",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@notionhq/notion-mcp-server"],
    verified: true,
    envKeys: [
      {
        key: "OPENAPI_MCP_HEADERS",
        label: "Notion 凭据头（JSON）",
        placeholder: '{"Authorization":"Bearer ntn_...","Notion-Version":"2022-06-28"}',
      },
    ],
  },
  {
    id: "circleci",
    name: "CircleCI",
    description: "流水线查询与构建日志获取，需 CircleCI Personal API Token。",
    icon: "circleci",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@circleci/mcp-server-circleci"],
    verified: true,
    envKeys: [{ key: "CIRCLECI_TOKEN", label: "CircleCI Token", placeholder: "个人 API Token" }],
  },
  {
    id: "azure",
    name: "Azure",
    description: "Azure 官方 MCP，覆盖订阅、资源、AKS 等查询，需 Service Principal 三元组。",
    icon: "azure",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@azure/mcp"],
    verified: true,
    envKeys: [
      { key: "AZURE_TENANT_ID", label: "Tenant ID", placeholder: "目录（租户）ID" },
      { key: "AZURE_CLIENT_ID", label: "Client ID", placeholder: "应用（客户端）ID" },
      { key: "AZURE_CLIENT_SECRET", label: "Client Secret", placeholder: "客户端密钥" },
    ],
  },
];

function marketIcon(icon: McpMarketIcon | string) {
  switch (icon) {
    case "memory":
      return <Brain className="size-4" />;
    case "filesystem":
      return <FolderOpen className="size-4" />;
    case "everything":
      return <Sparkles className="size-4" />;
    case "thinking":
      return <Lightbulb className="size-4" />;
    case "playwright":
    case "puppeteer":
      return <Monitor className="size-4" />;
    case "devtools":
      return <Compass className="size-4" />;
    case "firecrawl":
      return <Flame className="size-4" />;
    case "search":
      return <Search className="size-4" />;
    case "notion":
      return <FileText className="size-4" />;
    case "github":
      return <GitBranch className="size-4" />;
    case "slack":
      return <MessageSquare className="size-4" />;
    case "gitlab":
      return <GitMerge className="size-4" />;
    case "azure":
      return <Cloud className="size-4" />;
    case "circleci":
      return <CircleDot className="size-4" />;
    default:
      return <Store className="size-4" />;
  }
}

// ─── 主组件 ──────────────────────────────────────────────────────────

export default function BrainMcpPage() {
  const router = useRouter();
  const [tab, setTab] = useState<MCPTab>("local");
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
  const [showMarketDialog, setShowMarketDialog] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  // 一键巡检（Q2 打通 MCP 健康巡检）
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthSummary, setHealthSummary] = useState<HealthSummary | null>(null);
  // 卡片【查】【改】：详情弹窗 + 编辑弹窗（MCP 卡片 CRUD）
  const [viewing, setViewing] = useState<McpServer | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // 点击「添加」下拉外部时关闭菜单
  useEffect(() => {
    if (!addMenuOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [addMenuOpen]);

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

  const onAdded = useCallback(async () => {
    setShowAddDialog(false);
    setAddMenuOpen(false);
    await refreshServers();
  }, [refreshServers]);

  const onMarketAdded = useCallback(async () => {
    setShowMarketDialog(false);
    setAddMenuOpen(false);
    await refreshServers();
  }, [refreshServers]);

  // 本地 = stdio；云端 = sse / streamableHttp（真实后端按 transport 过滤）
  const localServers = servers.filter((s) => s.transport === "stdio");
  const cloudServers = servers.filter(
    (s) => s.transport === "sse" || s.transport === "streamableHttp",
  );
  const visibleServers = tab === "local" ? localServers : cloudServers;

  // ─── 渲染 ──────────────────────────────────────────────────────────

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="MCP"
          description="接入与管理 MCP Servers，为智能体提供工具能力；本地 stdio 或云端 SSE / Streamable HTTP 均可添加。"
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleHealthCheck}
                disabled={healthChecking}
                className="border-border text-foreground hover:bg-accent inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                title="对全部 MCP Server 执行健康巡检（探测能力清单并记录历史）"
              >
                {healthChecking ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Activity className="size-3.5 text-brand" />
                )}
                一键巡检
              </button>
              <button
                type="button"
                onClick={() => router.push("/brain/connectors")}
                className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
                title="返回连接器"
              >
                <ArrowLeft className="size-3.5" />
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

        {/* 本地 / 云端 Tab */}
        <div className="inline-flex items-center gap-1 rounded-lg bg-accent/40 p-1">
          <button
            type="button"
            onClick={() => setTab("local")}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              tab === "local"
                ? "bg-background text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Cable className="size-3.5" />
            本地
            <span className="rounded bg-accent/60 px-1 py-0.5 text-[10px] text-muted-foreground">
              {localServers.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab("cloud")}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              tab === "cloud"
                ? "bg-background text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Globe className="size-3.5" />
            云端
            <span className="rounded bg-accent/60 px-1 py-0.5 text-[10px] text-muted-foreground">
              {cloudServers.length}
            </span>
          </button>
        </div>

        {/* MCP Servers 管理 卡片 */}
        <section className="rounded-lg border border-border/60 bg-card/40">
          {/* 卡片头部 */}
          <div className="flex items-start justify-between gap-4 border-b border-border/40 px-5 py-4">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground">MCP Servers 管理</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                管理您已添加的 MCP 服务器，可启用、配置或添加新的工具能力。
              </p>
            </div>

            <div className="relative shrink-0" ref={addMenuRef}>
              <button
                type="button"
                onClick={() => setAddMenuOpen((v) => !v)}
                className="bg-brand text-brand-foreground hover:bg-brand/90 inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                title="添加 MCP Server（从市场添加 / 手动配置）"
              >
                <Plus className="size-3.5" />
                添加
                <ChevronDown className={cn("size-3.5 transition-transform", addMenuOpen && "rotate-180")} />
              </button>

              {addMenuOpen && (
                <div className="bg-card absolute right-0 top-full z-30 mt-1.5 w-40 overflow-hidden rounded-lg border border-border/60 p-1 shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false);
                      setShowMarketDialog(true);
                    }}
                    className="hover:bg-accent text-foreground flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors"
                  >
                    <Store className="size-3.5 text-brand" />
                    从市场添加
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false);
                      setShowAddDialog(true);
                    }}
                    className="hover:bg-accent text-foreground flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors"
                  >
                    <PenLine className="size-3.5 text-muted-foreground" />
                    手动配置
                  </button>
                </div>
              )}
            </div>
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
            ) : visibleServers.length === 0 ? (
              <McpEmptyState scope={tab} />
            ) : (
              <McpServerList
                servers={visibleServers}
                probeResults={probeResults}
                probing={probing}
                deleting={deleting}
                onProbe={handleProbe}
                onDelete={handleDelete}
                onView={handleView}
                onEdit={handleEdit}
              />
            )}

            {/* 运行中实例（本地 Tab 且存在实例时） */}
            {tab === "local" && !loading && !gatewayDown && !errorMsg && instances.length > 0 && (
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

      {/* 手动配置弹窗 */}
      {showAddDialog && (
        <AddMcpServerDialog onClose={() => setShowAddDialog(false)} onAdded={onAdded} />
      )}

      {/* 市场添加弹窗 */}
      {showMarketDialog && (
        <McpMarketplaceDialog
          onClose={() => setShowMarketDialog(false)}
          onAdded={onMarketAdded}
          existingNames={servers.map((s) => s.name)}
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

function McpEmptyState({ scope }: { scope: MCPTab }) {
  return (
    <div className="flex flex-col items-center px-4 py-10 text-center">
      <McpDiagram />
      <h3 className="mt-6 text-lg font-semibold text-foreground">
        {scope === "local" ? "什么是 MCP Servers?" : "暂无云端 MCP 服务"}
      </h3>
      <p className="mt-2 max-w-xl text-center text-xs leading-relaxed text-muted-foreground">
        {scope === "local"
          ? "Model Context Protocol（MCP）允许大语言模型访问自定义工具和服务。MCP Servers 是支持该协议的服务，提供工具和功能来扩展智能体的能力。添加后，智能体会自动调用合适的工具完成任务。"
          : "云端 MCP 服务以 SSE / Streamable HTTP 方式接入。点击右上角「添加」，粘贴云端 Server 的 JSON 配置即可注册并立即使用。"}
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
                    {srv.transport !== "stdio" && (
                      <span className="rounded bg-warning/10 px-1 py-0.5 text-[10px] text-warning">
                        仅注册 · 暂不支持执行
                      </span>
                    )}
                    {srv.autoStart && (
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
              <button
                onClick={() => onEdit(srv.name)}
                className="flex h-7 items-center gap-1 rounded-md bg-brand/10 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/20"
              >
                <Pencil className="size-3" />
                编辑
              </button>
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

// ─── 手动配置弹窗（JSON 编辑器，参照图1）────────────────────────────────

function AddMcpServerDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const [raw, setRaw] = useState(MANUAL_EXAMPLE);
  const [submitting, setSubmitting] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const onEditorScroll = () => {
    if (taRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = taRef.current.scrollTop;
    }
  };

  const handleConfirm = async () => {
    setParseError(null);
    let parsed: ParsedServer[];
    try {
      parsed = parseConfigJson(raw);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "配置解析失败");
      return;
    }

    if (parsed.length === 0) {
      setParseError("未解析到任何 Server 配置");
      return;
    }

    setSubmitting(true);
    try {
      let addedCount = 0;
      for (const server of parsed) {
        if (!server.name.trim()) continue;
        const res = await fetchWithWorkspace("/api/openclaw/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: server.name.trim(),
            transport: server.transport,
            command: server.command,
            args: server.args,
            url: server.url,
            autoStart: server.autoStart,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          toast.error(json.error?.message ?? `添加「${server.name}」失败`);
          continue;
        }
        addedCount += 1;
      }

      if (addedCount > 0) {
        toast.success(`已添加 ${addedCount} 个 MCP Server`);
        await onAdded();
      } else {
        toast.error("未能添加任何 MCP Server");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "注册请求失败");
    } finally {
      setSubmitting(false);
    }
  };

  const lineCount = raw.split("\n").length;

  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        disabled={submitting}
        className="absolute inset-0 cursor-default"
      />
      <div className="bg-card relative z-10 w-full max-w-2xl overflow-hidden rounded-lg border border-border/60 shadow-lg">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border/40 px-5 py-4">
          <h2 className="text-sm font-semibold text-foreground">手动配置</h2>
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

        {/* 描述 */}
        <div className="px-5 pt-4">
          <p className="text-xs leading-relaxed text-muted-foreground">
            请从 MCP Servers 的介绍页面复制配置 JSON（优先使用 NPX 或 UVX 配置），并粘贴到输入框中。
          </p>
          {parseError && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              <p className="text-xs text-destructive">{parseError}</p>
            </div>
          )}
        </div>

        {/* JSON 编辑器 */}
        <div className="px-5 py-4">
          <div className="overflow-hidden rounded-lg border border-border/60 bg-foreground/5">
            <div className="bg-foreground/5 border-b border-border/40 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
              JSON 配置
            </div>
            <div className="flex">
              <div
                ref={gutterRef}
                aria-hidden
                className="select-none overflow-hidden border-r border-border/40 bg-foreground/5 py-3 text-right font-mono text-[11px] leading-[1.7] text-muted-foreground/40"
              >
                {Array.from({ length: lineCount }, (_, i) => (
                  <div key={i} className="px-2.5">
                    {i + 1}
                  </div>
                ))}
              </div>
              <textarea
                ref={taRef}
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                onScroll={onEditorScroll}
                spellCheck={false}
                className="h-64 min-w-0 flex-1 resize-none bg-transparent px-3 py-3 font-mono text-[11px] leading-[1.7] text-foreground/90 outline-none placeholder:text-muted-foreground/40"
              />
            </div>
          </div>
        </div>

        {/* 底部：风险提示 + 取消 / 确认 */}
        <div className="bg-accent/10 flex items-center justify-between gap-3 border-t border-border/40 px-5 py-3">
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <AlertTriangle className="size-3.5 text-warning" />
            配置前请确认来源，甄别风险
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
              确认
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 市场添加弹窗（MCP Marketplace，参照图1）────────────────────────────

function McpMarketplaceDialog({
  onClose,
  onAdded,
  existingNames,
}: {
  onClose: () => void;
  onAdded: () => Promise<void>;
  existingNames: string[];
}) {
  const [query, setQuery] = useState("");
  const [addingId, setAddingId] = useState<string | null>(null);
  const [credentialItem, setCredentialItem] = useState<McpMarketItem | null>(null);
  const [envValues, setEnvValues] = useState<Record<string, string>>({});

  const filtered = MCP_MARKET_ITEMS.filter(
    (item) =>
      item.name.toLowerCase().includes(query.trim().toLowerCase()) ||
      item.description.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const handleAdd = async (item: McpMarketItem, env?: Record<string, string>): Promise<boolean> => {
    setAddingId(item.id);
    try {
      const body: Record<string, unknown> = {
        name: item.name,
        transport: item.transport,
        command: item.command,
        args: item.args,
        url: item.url,
        autoStart: true,
      };
      const envEntries = Object.fromEntries(
        Object.entries(env ?? {}).filter(([, v]) => v.trim() !== ""),
      );
      if (Object.keys(envEntries).length > 0) body.env = envEntries;
      const res = await fetchWithWorkspace("/api/openclaw/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        const errMsg =
          json.error?.message ??
          (typeof json.message === "string" && json.message ? json.message : undefined) ??
          (typeof json.error === "string" ? json.error : undefined) ??
          `添加「${item.name}」失败`;
        toast.error(errMsg);
        return false;
      }
      toast.success(`已添加 MCP Server「${item.name}」`);
      await onAdded();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加请求失败");
      return false;
    } finally {
      setAddingId(null);
    }
  };

  const handleCredentialConfirm = async () => {
    if (!credentialItem) return;
    const env: Record<string, string> = {};
    for (const ek of credentialItem.envKeys ?? []) {
      const v = (envValues[ek.key] ?? "").trim();
      if (v) env[ek.key] = v;
    }
    const ok = await handleAdd(credentialItem, env);
    if (ok) {
      setCredentialItem(null);
      setEnvValues({});
    }
  };

  return (
    <div className="bg-background/80 fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="bg-card relative z-10 flex h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border/60 shadow-lg">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border/40 px-5 py-4">
          <h2 className="text-sm font-semibold text-foreground">MCP Marketplace</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:bg-accent hover:text-foreground rounded-md p-1 transition-colors"
            title="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 搜索 */}
        <div className="px-5 pt-4">
          <div className="border-border/60 bg-foreground/5 flex items-center gap-2 rounded-lg border px-3 py-2">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索"
              className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
            />
          </div>
        </div>

        {/* 凭据录入（需凭据条目先录入 Key 再注册） */}
        {credentialItem ? (
          <div className="flex flex-1 flex-col overflow-y-auto px-5 py-4">
            <div className="flex items-center gap-2">
              <span className="bg-accent/60 border-border/40 flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground">
                {marketIcon(credentialItem.icon)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-foreground">
                  {credentialItem.name}
                </p>
                <p className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                  <Key className="size-2.5" />
                  注册前录入凭据，将随注册写入环境变量
                </p>
              </div>
            </div>
            <div className="mt-4 space-y-3">
              {(credentialItem.envKeys ?? []).map((ek) => (
                <div key={ek.key}>
                  <label
                    className="text-[11px] font-medium text-foreground"
                    htmlFor={`mkt-env-${ek.key}`}
                  >
                    {ek.label}
                  </label>
                  <p className="mt-0.5 text-[10px] text-muted-foreground/80">{ek.key}</p>
                  <input
                    id={`mkt-env-${ek.key}`}
                    type="password"
                    autoComplete="off"
                    value={envValues[ek.key] ?? ""}
                    onChange={(e) =>
                      setEnvValues((prev) => ({ ...prev, [ek.key]: e.target.value }))
                    }
                    placeholder={ek.placeholder ?? ""}
                    className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-brand/50"
                  />
                </div>
              ))}
            </div>
            <div className="mt-auto flex justify-end gap-2 pt-4">
              <button
                type="button"
                onClick={() => {
                  setCredentialItem(null);
                  setEnvValues({});
                }}
                disabled={addingId === credentialItem.id}
                className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-8 items-center rounded-lg border px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleCredentialConfirm}
                disabled={addingId === credentialItem.id}
                className="bg-brand text-brand-foreground hover:bg-brand/90 inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors disabled:opacity-50"
              >
                {addingId === credentialItem.id ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Plus className="size-3.5" />
                )}
                注册
              </button>
            </div>
          </div>
        ) : (
        <div className="mt-3 flex-1 overflow-y-auto px-3 pb-3">
          {filtered.length === 0 ? (
            <p className="px-3 py-10 text-center text-xs text-muted-foreground">
              未找到匹配的 MCP Server
            </p>
          ) : (
            filtered.map((item) => {
              const isAdded = existingNames.includes(item.name);
              const isAdding = addingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-accent/30"
                >
                  <span className="bg-accent/60 border-border/40 ml-1 flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground">
                    {marketIcon(item.icon)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-xs font-semibold text-foreground">{item.name}</p>
                      {item.verified && (
                        <CheckCircle2 className="size-3 text-success" aria-label="已验证" />
                      )}
                      <span className="flex items-center gap-0.5 rounded bg-accent/60 px-1 py-0.5 text-[9px] text-muted-foreground">
                        <Cable className="size-2.5" />
                        Local
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      item.envKeys?.length ? setCredentialItem(item) : handleAdd(item)
                    }
                    disabled={isAdded || isAdding}
                    className={cn(
                      "mr-1 flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors",
                      isAdded
                        ? "border-border/40 text-muted-foreground/40"
                        : "border-border/60 text-foreground hover:bg-accent",
                    )}
                    title={isAdded ? `「${item.name}」已添加` : "添加"}
                  >
                    {isAdding ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : isAdded ? (
                      <CheckCircle2 className="size-3.5 text-success" />
                    ) : (
                      <Plus className="size-3.5" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
        )}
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

              {/* 工具过滤 */}
              {(server.includeTools?.length ?? 0) > 0 || (server.excludeTools?.length ?? 0) > 0 ? (
                <section className="space-y-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                    工具过滤
                  </p>
                  <div className="space-y-1 text-xs">
                    {(server.includeTools?.length ?? 0) > 0 && (
                      <p className="break-all">
                        <span className="text-muted-foreground/70">仅包含：</span>
                        <code className="text-foreground/90">{server.includeTools?.join(", ")}</code>
                      </p>
                    )}
                    {(server.excludeTools?.length ?? 0) > 0 && (
                      <p className="break-all">
                        <span className="text-muted-foreground/70">排除：</span>
                        <code className="text-foreground/90">{server.excludeTools?.join(", ")}</code>
                      </p>
                    )}
                  </div>
                </section>
              ) : null}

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

// ─── Server 编辑弹窗（卡片【改】，提交 PATCH）─────────────────────────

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
  const [transport, setTransport] = useState<MCPTransport>(server.transport ?? "stdio");
  const [command, setCommand] = useState(server.command ?? "");
  const [argsText, setArgsText] = useState((server.args ?? []).join("\n"));
  const [url, setUrl] = useState(server.url ?? "");
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>(
    Object.entries(server.env ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [includeTools, setIncludeTools] = useState((server.includeTools ?? []).join(", "));
  const [excludeTools, setExcludeTools] = useState((server.excludeTools ?? []).join(", "));
  const [autoStart, setAutoStart] = useState(server.autoStart ?? false);
  const [formError, setFormError] = useState<string | null>(null);

  const isStdio = transport === "stdio";

  const parseList = (raw: string) =>
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const handleConfirm = async () => {
    setFormError(null);
    const trimmedCommand = command.trim();
    const trimmedUrl = url.trim();
    if (isStdio && !trimmedCommand) {
      setFormError("stdio 传输需要填写启动命令");
      return;
    }
    if (!isStdio && !trimmedUrl) {
      setFormError("SSE / Streamable HTTP 传输需要填写 URL");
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
        setFormError("环境变量存在未填写的 Key");
        return;
      }
      if (k in envEntries) {
        setFormError(`环境变量 Key 重复：${k}`);
        return;
      }
      if (row.value.trim() !== "") envEntries[k] = row.value.trim();
    }

    // env 始终整体提交（空对象 = 清空全部），后端 PATCH 以 body.env 是否存在决定是否替换
    const body: Record<string, unknown> = { transport, env: envEntries, autoStart };
    if (isStdio) {
      body.command = trimmedCommand;
      if (args.length > 0) body.args = args;
    } else {
      body.url = trimmedUrl;
    }
    const inc = parseList(includeTools);
    if (inc.length > 0) body.includeTools = inc;
    const exc = parseList(excludeTools);
    if (exc.length > 0) body.excludeTools = exc;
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

              {/* 传输方式 */}
              <div>
                <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-transport">
                  传输方式
                </label>
                <select
                  id="mcp-edit-transport"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as MCPTransport)}
                  disabled={saving}
                  className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none focus:border-brand/50 disabled:opacity-50"
                >
                  <option value="stdio">stdio（本地进程）</option>
                  <option value="sse">sse（云端）</option>
                  <option value="streamableHttp">streamableHttp（云端）</option>
                </select>
              </div>

              {/* 连接参数 */}
              {isStdio ? (
                <>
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
                </>
              ) : (
                <div>
                  <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-url">
                    服务地址 URL
                  </label>
                  <input
                    id="mcp-edit-url"
                    type="text"
                    autoComplete="off"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    disabled={saving}
                    placeholder="https://example.com/mcp"
                    className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-brand/50 disabled:opacity-50"
                  />
                </div>
              )}

              {/* 环境变量 */}
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-medium text-foreground">环境变量</label>
                  <button
                    type="button"
                    onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
                    disabled={saving}
                    className="text-brand inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-brand/10 disabled:opacity-50"
                  >
                    <Plus className="size-3" />
                    添加变量
                  </button>
                </div>
                {envRows.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">未配置环境变量</p>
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
                          placeholder="KEY"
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
                          placeholder="VALUE"
                          className="border-border/60 bg-foreground/5 min-w-0 flex-1 rounded-lg border px-2.5 py-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                        />
                        <button
                          type="button"
                          onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                          disabled={saving}
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive shrink-0 rounded-md p-1.5 transition-colors disabled:opacity-50"
                          title="删除该变量"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="mt-1.5 text-[10px] text-muted-foreground/70">
                  保存时按当前列表整体替换服务端环境变量；留空的 VALUE 会被忽略。
                </p>
              </div>

              {/* 工具过滤 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-include">
                    仅包含工具（逗号分隔）
                  </label>
                  <input
                    id="mcp-edit-include"
                    type="text"
                    autoComplete="off"
                    value={includeTools}
                    onChange={(e) => setIncludeTools(e.target.value)}
                    disabled={saving}
                    placeholder="tool_a, tool_b"
                    className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-2.5 py-2 text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-foreground" htmlFor="mcp-edit-exclude">
                    排除工具（逗号分隔）
                  </label>
                  <input
                    id="mcp-edit-exclude"
                    type="text"
                    autoComplete="off"
                    value={excludeTools}
                    onChange={(e) => setExcludeTools(e.target.value)}
                    disabled={saving}
                    placeholder="tool_x"
                    className="border-border/60 bg-foreground/5 mt-1.5 w-full rounded-lg border px-2.5 py-2 text-[11px] text-foreground outline-none placeholder:text-muted-foreground/40 focus:border-brand/50 disabled:opacity-50"
                  />
                </div>
              </div>

              {/* 自动启动 */}
              <label className="flex items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => setAutoStart(e.target.checked)}
                  disabled={saving}
                  className="size-3.5"
                />
                网关启动时自动拉起该 Server
              </label>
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