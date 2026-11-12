"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Bot,
  Puzzle,
  Brain,
  ScrollText,
  GitBranch,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Plug,
  Shield,
  Zap,
  XCircle,
  ChevronLeft,
  Plus,
  Trash2,
  Loader2,
  ExternalLink,
  RotateCcw,
  Info,
  History,
  ChevronDown,
  ChevronUp,
  Activity,
  MessageCircle,
  Store,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge } from "@/components/common/status-badge";
import {
  AutomationLevelBadge,
  AUTOMATION_LEVEL_META_V2,
} from "./AutomationLevelBadge";
import { GovernanceTab } from "./GovernanceTab";
import { HarnessEnginePanel } from "./HarnessEnginePanel";
import { PluginEnginePanel } from "./PluginEnginePanel";
import { OutboundConversationFlow } from "@/components/growth/outbound-conversation-flow";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { apiClient, ConfirmationRequiredError } from "@/lib/api-client";
import type { Agent } from "@/types";

/* ------------------------------------------------------------------ */
/* 工具函数                                                            */
/* ------------------------------------------------------------------ */

function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  const hh = d.getHours().toString().padStart(2, "0");
  const min = d.getMinutes().toString().padStart(2, "0");
  return `${mm}月${dd}日 ${hh}:${min}`;
}

/* ------------------------------------------------------------------ */
/* 骨架屏                                                              */
/* ------------------------------------------------------------------ */

function TabSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="bg-card border-border rounded-lg border p-4 animate-pulse"
        >
          <div className="h-4 w-3/4 rounded bg-accent" />
          <div className="mt-2 h-3 w-1/2 rounded bg-accent" />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 日志状态映射                                                        */
/* ------------------------------------------------------------------ */

const LOG_STATUS_META: Record<string, { label: string; className: string }> = {
  completed: { label: "完成", className: "bg-success/10 text-success" },
  failed: { label: "失败", className: "bg-danger/10 text-danger" },
  running: { label: "运行中", className: "bg-muted text-muted-foreground" },
  cancelled: { label: "已取消", className: "bg-muted/50 text-muted-foreground" },
  pending: { label: "等待中", className: "bg-warning/10 text-warning" },
};

/* ------------------------------------------------------------------ */
/* Snapshots 类型                                                       */
/* ------------------------------------------------------------------ */

interface AgentLogItem {
  id: string;
  taskName: string;
  status: string;
  duration: string;
  detail?: string;
  riskLevel?: string;
  workflowRunId?: string;
  traceId?: string;
  createdAt: string;
}

interface SnapshotItem {
  snapshotId: string;
  status: string;
  snapshotType: string;
  policySnapshotVersion: string;
  createdAt: string;
  createdBy: string;
  restoredAt: string | null;
  restoredBy: string | null;
  summary: {
    skillCount: number;
    connectorCount: number;
    canDoCount: number;
    cannotDoCount: number;
    automationLevel: string;
  };
  /** B8 修复：关联的 Canary 信息（仅 pre-canary 快照通常会有） */
  canary?: {
    canaryId: string;
    status: string;
    trafficPercent: number;
    startedAt: string;
    endsAt: string;
    promotedAt: string | null;
    rolledBackAt: string | null;
    rollbackReason: string | null;
  } | null;
}

const SNAPSHOT_STATUS_META: Record<string, { label: string; className: string; icon: typeof CheckCircle2 }> = {
  active: {
    label: "当前生效",
    className: "bg-success/10 text-success border-success/30",
    icon: CheckCircle2,
  },
  superseded: {
    label: "已取代",
    className: "bg-muted/50 text-muted-foreground border-border",
    icon: Clock,
  },
  "rolled-back-to": {
    label: "已回滚至此",
    className: "bg-warning/10 text-warning border-warning/30",
    icon: RotateCcw,
  },
};

const SNAPSHOT_TYPE_LABELS: Record<string, string> = {
  "pre-canary": "Canary 前快照",
  "pre-active": "激活前快照",
  manual: "手动快照",
  scheduled: "定时快照",
};

/* ================================================================== */
/* 主组件                                                               */
/* ================================================================== */

interface AgentDetailClientProps {
  initialAgent: Agent;
}

export function AgentDetailClient({ initialAgent }: AgentDetailClientProps) {
  const router = useRouter();
  const queryClient = useQueryClient();

  /* ---- Agent 数据 (用 initialAgent 做 placeholderData) ---- */
  const { data: agent } = useQuery({
    queryKey: ["agent", initialAgent.id],
    queryFn: async () => {
      // D2 修复：/brain 子页面 fetch 改走 /api/brain/* 管道（§8.2 三域 Store 隔离）
      const res = await fetch(`/api/brain/agents/${initialAgent.id}`);
      if (!res.ok) throw new Error("加载失败");
      const json = await res.json();
      return (json.data?.agent ?? json.agent ?? initialAgent) as Agent;
    },
    placeholderData: initialAgent,
    staleTime: 30_000,
    // 审批即时反馈：connectors/skills 标签读取本查询，审批在 /approvals 通过后返回本页
    // 必须强制重校验，禁止在 staleTime 窗口内展示旧 bindConnectors（须手动刷新两次才可见）
    refetchOnMount: "always",
    // 覆盖「另开标签页完成审批 → 切回本页」场景：本页未重挂载，靠窗口聚焦强制重拉
    refetchOnWindowFocus: "always",
  });

  const currentAgent = agent ?? initialAgent;
  // P2：获客智能体（category 含 acquisition）显示「对话」tab 为首选入口
  const isAcquisitionAgent = (currentAgent.category ?? []).includes("acquisition");

  /* ---- 统计栏空值兜底 ----
   * 编队/运行时创建的 Agent statsJson 落库为 {}（无统计回写方），直接
   * (undefined * 100).toFixed(0) 会渲染 "NaN%"（2026-11-12 修复）。
   * stats 类型声明字段必填，但运行时历史数据可为空对象，故按可选字段防御。
   */
  const agentStats = (currentAgent.stats ?? {}) as {
    todayTasks?: number;
    successRate?: number;
    avgDuration?: string;
  };
  const todayTasks = Number.isFinite(agentStats.todayTasks) ? agentStats.todayTasks : null;
  const successRatePct = Number.isFinite(agentStats.successRate)
    ? Math.round((agentStats.successRate as number) * 100)
    : null;
  const avgDuration = agentStats.avgDuration || null;

  /* ---- 全部技能 (用于选择器) ---- */
  const { data: allSkills } = useQuery({
    queryKey: ["all-skills"],
    queryFn: async () => {
      // 全量分页拉取，对齐智慧大脑技能库（/brain/skills 的 Skill 表全集）。
      // 修复：默认 20 条 + createdAt desc 会把安装较早的行业包技能挤出首页，
      // 导致「已绑定技能(0)」与「可用技能(N)」均为截断假象，与 /brain/skills 不对齐。
      // 服务端 pageSize clamp 上限 100，故循环翻页直到取满 total（硬上限 10 页防御异常死循环）。
      const collected: Array<{
        id: string; name: string; description: string;
        version: string; source: string; status: string;
      }> = [];
      const seen = new Set<string>();
      const MAX_PAGES = 10;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const res = await fetch(`/api/skills?page=${page}&pageSize=100`);
        if (!res.ok) throw new Error("加载技能库失败");
        const json = await res.json();
        const batch = (json.data?.skills ?? []) as Array<{ id: string } & Record<string, unknown>>;
        for (const skill of batch) {
          if (!seen.has(skill.id)) {
            seen.add(skill.id);
            collected.push(skill as (typeof collected)[number]);
          }
        }
        const total = Number(json.data?.total ?? 0);
        if (collected.length >= total || batch.length === 0) break;
      }
      return collected;
    },
    staleTime: 60_000,
  });

  /* ---- 全部连接器（§UI.4 P2：改用 apiClient，统一 RBAC 与重试） ----
   * 事故修复（2026-09-10，生产 agent-004/006/008/010 详情页整页报错）：
   *   原 queryKey 与 /brain/connectors 页面、知识库上传视图共用 ["brain-connectors"]，
   *   但那两处 queryFn 直接把接口信封对象 { connectors, grouped, totalCount } 写进
   *   同一 key（React Query 只按 key 共享缓存，不校验形状）。本页首帧因此可能拿到
   *   对象而非数组，`allConnectors?.find(...)` 抛 "?.find is not a function"
   *   （可选链只对 null/undefined 短路，对对象不短路）→ 触发 app/error.tsx 整页报错。
   *   修复：① 本页改用子 key，形状只由本页决定（invalidateQueries 前缀匹配依旧生效）；
   *         ② queryFn 加数组兜底，接口返回非数组时退化为空列表而非崩溃。
   *   回归测试：__tests__/agent-detail-connectors-cache.test.tsx
   */
  const { data: allConnectors } = useQuery({
    queryKey: ["brain-connectors", "agent-detail"],
    queryFn: async () => {
      const json = await apiClient.getBrainConnectors();
      const list = json?.connectors;
      return (Array.isArray(list) ? list : []) as Array<{
        id: string; name: string; description: string; iconEmoji: string;
        category: string; status: string;
      }>;
    },
    staleTime: 60_000,
  });

  // 渲染期兜底：缓存里的形状不可全信（历史遗留 key 别名仍可能写入信封对象），
  // 非数组一律按空列表处理 —— `obj?.find(...)` 不会因可选链短路而报
  // "?.find is not a function"，这正是 2026-09-10 生产事故的崩溃点。
  const connectorOptions = Array.isArray(allConnectors) ? allConnectors : [];

  /* ---- 运行日志 ---- */
  const { data: logs, isLoading: logsLoading, isError: logsError } = useQuery({
    queryKey: ["agent-logs", currentAgent.id],
    queryFn: async () => {
      const res = await fetch(`/api/brain/agents/${currentAgent.id}/logs`);
      if (!res.ok) throw new Error("加载日志失败");
      const json = await res.json();
      return (json.data?.logs ?? []) as AgentLogItem[];
    },
  });

  /* ---- 记忆权限本地状态（B4 修复：Toggle 改为只读展示，编辑入口移至概览页） ---- */
  const memoryPerm = currentAgent.memoryPermission ?? "read";
  const [memToggles] = useState({
    short: memoryPerm !== "none",
    mid: memoryPerm === "read-write",
    long: memoryPerm === "read-write",
    frozen: false,
  });

  useEffect(() => {
    // B4 修复：memToggles 仅作为只读派生展示，不再支持本地切换
    // 实际权限由 memoryPerm 派生，编辑通过概览页 PATCH /api/agents/[id]
  }, [memoryPerm]);

  const [memPermSubmitting, setMemPermSubmitting] = useState(false);

  const handleMemoryPermChange = useCallback(
    async (next: "read" | "read-write" | "none") => {
      if (next === memoryPerm) return;
      setMemPermSubmitting(true);
      try {
        const res = await fetch(`/api/brain/agents/${currentAgent.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memoryPermission: next }),
        });
        if (!res.ok) throw new Error("更新失败");
        const json = await res.json();
        if (json.success === false) throw new Error(json.error ?? "更新失败");
        toast.success(`记忆权限已更新为：${next === "read-write" ? "读写" : next === "read" ? "只读" : "无权限"}`);
        queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "更新记忆权限失败");
      } finally {
        setMemPermSubmitting(false);
      }
    },
    [memoryPerm, currentAgent.id, queryClient],
  );

  /* ---- 技能绑定操作 ---- */
  const boundSkillIds = new Set(currentAgent.bindSkills ?? []);
  const boundSkills = (allSkills ?? []).filter((s) => boundSkillIds.has(s.id));
  const availableSkills = (allSkills ?? []).filter(
    (s) => s.status === "active" && !boundSkillIds.has(s.id),
  );

  const [skillSubmitting, setSkillSubmitting] = useState(false);

  const handleBindSkill = useCallback(
    async (skillId: string) => {
      setSkillSubmitting(true);
      try {
        const patches = [...boundSkillIds, skillId].map((id) => ({
          skillId: id,
          enabled: true,
        }));
        const res = await fetch(`/api/brain/agents/${currentAgent.id}/skill-bindings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skillBindings: patches }),
        });
        if (!res.ok) throw new Error("绑定失败");
        const json = await res.json();
        if (json.success === false) throw new Error(json.error ?? "绑定失败");
        toast.info(
          json.data?.proposalId
            ? `技能绑定提案已提交，ID: ${json.data.proposalId}`
            : "技能绑定变更已提交",
          // 2026-10-17 审批流简化：toast 带「去审批」深链，不再让用户手抄 ID 找入口
          json.data?.proposalId
            ? {
                action: {
                  label: "去审批",
                  onClick: () => router.push(`/approvals/${json.data.proposalId}`),
                },
                duration: 12000,
              }
            : undefined,
        );
        queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
        queryClient.invalidateQueries({ queryKey: ["all-skills"] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "绑定技能失败");
      } finally {
        setSkillSubmitting(false);
      }
    },
    [boundSkillIds, currentAgent.id, queryClient, router],
  );

  const handleUnbindSkill = useCallback(
    async (skillId: string) => {
      setSkillSubmitting(true);
      try {
        // v3.44.10-dev 移除断链修复（前端层）：解绑必须显式发送 { skillId, enabled: false }。
        // 原实现只发送「剩余技能」的 enabled:true patch —— 服务端按合并语义
        // （boundSet = agent.bindSkills ∪ patches）计算最终列表时被移除技能仍在
        // bindSkills 中，finalSkillIds === 原列表，提案成为 no-op，移除永不生效。
        // 与插件外挂 tab 的 doUnbind / 连接器绑定的 enabled:false 形式对齐。
        const patches = [{ skillId, enabled: false }];
        const res = await fetch(`/api/brain/agents/${currentAgent.id}/skill-bindings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skillBindings: patches }),
        });
        if (!res.ok) throw new Error("解绑失败");
        const json = await res.json();
        if (json.success === false) throw new Error(json.error ?? "解绑失败");
        toast.info(
          json.data?.proposalId
            ? `技能解绑提案已提交，ID: ${json.data.proposalId}，审批通过后生效`
            : "技能解绑变更已提交",
          json.data?.proposalId
            ? {
                action: {
                  label: "去审批",
                  onClick: () => router.push(`/approvals/${json.data.proposalId}`),
                },
                duration: 12000,
              }
            : undefined,
        );
        queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
        queryClient.invalidateQueries({ queryKey: ["all-skills"] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "解绑技能失败");
      } finally {
        setSkillSubmitting(false);
      }
    },
    [currentAgent.id, queryClient, router],
  );

  /* ---- 连接器操作 ---- */
  const [connectorSubmitting, setConnectorSubmitting] = useState(false);
  const currentConnectors = currentAgent.bindConnectors ?? [];

  // D3 修复（2026-07-20）：连接器绑定变更必须经 Proposal 审批生效，
  // 禁止 PATCH /api/brain/agents/[id] 直写 bindConnectors（违反 AGENTS.md §4 治理闭环）
  const handleRemoveConnector = useCallback(
    async (connectorId: string) => {
      setConnectorSubmitting(true);
      try {
        const res = await fetch(
          `/api/brain/agents/${currentAgent.id}/connectors`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              connectorBindings: [
                { connectorId, enabled: false },
              ],
            }),
          },
        );
        if (!res.ok) throw new Error("提交移除提案失败");
        const json = await res.json();
        toast.success("连接器解绑提案已提交", {
          description: `提案 ID: ${json.data?.proposalId ?? "—"}，待审批生效`,
          action: json.data?.proposalId
            ? {
                label: "去审批",
                onClick: () => router.push(`/approvals/${json.data.proposalId}`),
              }
            : undefined,
          duration: 12000,
        });
        queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "操作失败");
      } finally {
        setConnectorSubmitting(false);
      }
    },
    [currentAgent.id, queryClient, router],
  );

  const handleAddConnector = useCallback(
    async (connectorId: string) => {
      if (currentConnectors.includes(connectorId)) return;
      setConnectorSubmitting(true);
      try {
        const res = await fetch(
          `/api/brain/agents/${currentAgent.id}/connectors`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              connectorBindings: [
                { connectorId, enabled: true },
              ],
            }),
          },
        );
        if (!res.ok) throw new Error("提交绑定提案失败");
        const json = await res.json();
        toast.success("连接器绑定提案已提交", {
          description: `提案 ID: ${json.data?.proposalId ?? "—"}，待审批生效`,
          action: json.data?.proposalId
            ? {
                label: "去审批",
                onClick: () => router.push(`/approvals/${json.data.proposalId}`),
              }
            : undefined,
          duration: 12000,
        });
        queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "操作失败");
      } finally {
        setConnectorSubmitting(false);
      }
    },
    [currentConnectors, currentAgent.id, queryClient, router],
  );

  /* ---- Harness 快照数据 ---- */
  const { data: snapshots, isLoading: snapshotsLoading } = useQuery({
    queryKey: ["harness-snapshots", currentAgent.id],
    queryFn: async (): Promise<SnapshotItem[]> => {
      const res = await fetch(`/api/brain/agents/${currentAgent.id}/harness`);
      if (!res.ok) throw new Error("加载快照失败");
      const json = await res.json();
      return (json.data?.snapshots ?? []) as SnapshotItem[];
    },
    staleTime: 60_000,
  });

  /* ---- 回滚操作 ---- */
  const [rollbackSubmitting, setRollbackSubmitting] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<SnapshotItem | null>(null);

  const handleRollbackInitiate = useCallback((snapshot: SnapshotItem) => {
    setConfirmTarget(snapshot);
  }, []);

  const handleRollbackConfirm = useCallback(async () => {
    if (!confirmTarget) return;
    setRollbackSubmitting(true);
    try {
      const res = await fetch("/api/rollbacks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId: currentAgent.id,
          snapshotId: confirmTarget.snapshotId,
          reason: `从智能体详情页回滚至快照 ${confirmTarget.snapshotId}（${confirmTarget.snapshotType}）`,
          confirm: true,
        }),
      });
      const json = await res.json().catch(() => ({ success: false }));
      if (!res.ok || !json.success) {
        throw new Error(json.error ?? "回滚失败");
      }
      toast.success(
        json.data?.message ?? `已回滚至快照 ${confirmTarget.snapshotId.slice(0, 8)}…`,
      );
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: ["agent", currentAgent.id] });
      queryClient.invalidateQueries({
        queryKey: ["harness-snapshots", currentAgent.id],
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "回滚操作失败");
    } finally {
      setRollbackSubmitting(false);
    }
  }, [confirmTarget, currentAgent.id, queryClient]);

  const handleRollbackCancel = useCallback(() => {
    setConfirmTarget(null);
  }, []);

  /* ---- B18 修复：快速执行入口（P0 修复：改走 /api/brain/agents/[id]/execute §8.2 三域隔离） ---- */
  const [executeAction, setExecuteAction] = useState("");
  const [executing, setExecuting] = useState(false);
  const [executeResult, setExecuteResult] = useState<
    { ok: boolean; message: string; detail?: string } | null
  >(null);

  const handleExecuteAction = useCallback(async () => {
    const trimmed = executeAction.trim();
    if (!trimmed) {
      toast.error("请输入要执行的动作描述");
      return;
    }
    setExecuting(true);
    setExecuteResult(null);
    try {
      // P0 修复（2026-07-26）：改走 /api/brain/agents/* 管道（§8.2 三域 Store 隔离）
      const res = await fetch(`/api/brain/agents/${currentAgent.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: trimmed }),
      });
      const json = await res.json().catch(() => ({ success: false }));
      if (!res.ok || json.success === false) {
        const message = json.error ?? json.message ?? "执行失败";
        setExecuteResult({
          ok: false,
          message,
          detail: json.data?.error,
        });
        toast.error(message);
      } else {
        setExecuteResult({
          ok: true,
          message: "执行成功",
          detail: json.data
            ? typeof json.data === "string"
              ? json.data
              : JSON.stringify(json.data).slice(0, 500)
            : undefined,
        });
        toast.success("动作已执行");
        queryClient.invalidateQueries({ queryKey: ["agent-logs", currentAgent.id] });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "执行失败";
      setExecuteResult({ ok: false, message });
      toast.error(message);
    } finally {
      setExecuting(false);
    }
  }, [executeAction, currentAgent.id, queryClient]);

  /* ---- 导出 ---- */
  const level = currentAgent.automationLevel ?? "L2";
  const levelMeta = AUTOMATION_LEVEL_META_V2[level] ?? AUTOMATION_LEVEL_META_V2["L2"];
  const initial = currentAgent.name.charAt(0).toUpperCase();

  return (
    <PageTransition>
      <div className="w-full max-w-5xl mx-auto py-6 px-6 space-y-6">
        {/* 面包屑 */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Link href="/brain/agents" className="hover:text-foreground transition-colors flex items-center gap-1">
            <ChevronLeft className="size-3.5" />
            智能体
          </Link>
          <span>/</span>
          <span className="text-foreground font-medium truncate max-w-[200px]">
            {currentAgent.name}
          </span>
        </div>

        {/* ---- 顶部信息卡 ---- */}
        <div className="bg-card border-border rounded-lg border p-5">
          <div className="flex items-start gap-4">
            <div
              className={cn(
                "flex size-14 shrink-0 items-center justify-center rounded-lg text-xl font-bold",
                "bg-accent text-accent-foreground",
              )}
            >
              {initial}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-foreground truncate text-xl font-bold">
                  {currentAgent.name}
                </h1>
                <StatusBadge status={currentAgent.status} />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <span className="bg-accent text-muted-foreground rounded-full px-2.5 py-0.5 text-xs font-medium">
                  {currentAgent.role}
                </span>
                <AutomationLevelBadge level={level} showTooltip />
              </div>
              <p className="text-muted-foreground text-sm mt-2 leading-relaxed">
                {currentAgent.description || "暂无描述"}
              </p>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push("/brain/agents")}
              className="shrink-0"
            >
              <ChevronLeft className="size-4 mr-1" />
              返回列表
            </Button>
          </div>

          {/* 统计栏 */}
          <div className="border-border mt-5 flex items-center gap-8 border-t pt-4">
            <div>
              <p className="text-hint text-xs">今日任务</p>
              <p className="text-foreground mt-0.5 text-xl font-semibold tabular-nums">
                {todayTasks ?? "—"}
              </p>
            </div>
            <div>
              <p className="text-hint text-xs">成功率</p>
              <p className="text-success mt-0.5 text-xl font-semibold tabular-nums">
                {successRatePct !== null ? `${successRatePct}%` : "—"}
              </p>
            </div>
            <div>
              <p className="text-hint text-xs">平均耗时</p>
              <p className="text-foreground mt-0.5 text-xl font-semibold tabular-nums">
                {avgDuration ?? "—"}
              </p>
            </div>
            <div className="ml-auto">
              <AutomationLevelBadge level={level} showDesc />
            </div>
          </div>
        </div>

        {/* =========================== Tab 区域 =========================== */}
        <Tabs defaultValue={isAcquisitionAgent ? "chat" : "overview"}>
          <TabsList variant="line" className="mb-5">
            {isAcquisitionAgent && (
              <TabsTrigger value="chat">
                <MessageCircle className="size-4 mr-1.5" />对话
              </TabsTrigger>
            )}
            <TabsTrigger value="overview">
              <Info className="size-4 mr-1.5" />概览
            </TabsTrigger>
            <TabsTrigger value="skills">
              <Puzzle className="size-4 mr-1.5" />技能绑定
            </TabsTrigger>
            <TabsTrigger value="connectors">
              <Plug className="size-4 mr-1.5" />连接器
            </TabsTrigger>
            <TabsTrigger value="plugins">
              <Store className="size-4 mr-1.5" />插件外挂
            </TabsTrigger>
            <TabsTrigger value="memory">
              <Brain className="size-4 mr-1.5" />记忆权限
            </TabsTrigger>
            <TabsTrigger value="logs">
              <ScrollText className="size-4 mr-1.5" />运行日志
            </TabsTrigger>
            <TabsTrigger value="harness">
              <GitBranch className="size-4 mr-1.5" />Harness 版本
            </TabsTrigger>
            <TabsTrigger value="governance">
              <Shield className="size-4 mr-1.5" />治理
            </TabsTrigger>
          </TabsList>

          {/* ======================== 对话（获客智能体） ======================== */}
          {isAcquisitionAgent && (
            <TabsContent value="chat" className="space-y-6">
              <OutboundConversationFlow agentName={currentAgent.name} />
            </TabsContent>
          )}

          {/* ======================== 概览 ======================== */}
          <TabsContent value="overview" className="space-y-6">
            <div className="bg-card border-border rounded-lg border p-5">
              <h3 className="text-foreground text-sm font-semibold mb-3">
                能力范围（canDo）
              </h3>
              {currentAgent.canDo.length > 0 ? (
                <ul className="space-y-2">
                  {currentAgent.canDo.map((item, i) => (
                    <li
                      key={i}
                      className="text-muted-foreground flex items-start gap-2 text-sm"
                    >
                      <CheckCircle2 className="text-success mt-0.5 size-4 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-hint text-xs italic">暂无定义</p>
              )}
            </div>

            <div className="bg-card border-border rounded-lg border p-5">
              <h3 className="text-foreground text-sm font-semibold mb-3">
                能力边界（cannotDo）
              </h3>
              {currentAgent.cannotDo.length > 0 ? (
                <ul className="space-y-2">
                  {currentAgent.cannotDo.map((item, i) => (
                    <li
                      key={i}
                      className="text-hint flex items-start gap-2 text-sm"
                    >
                      <XCircle className="text-danger mt-0.5 size-4 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-hint text-xs italic">暂无明确边界限制</p>
              )}
            </div>

            <div className={cn("bg-card border rounded-lg p-5", levelMeta.className)}>
              <h3 className="text-foreground text-sm font-semibold mb-3">
                自动化授权等级
              </h3>
              <div className="space-y-3">
                {(["L1", "L2", "L3", "L4"] as const).map((l) => {
                  const m = AUTOMATION_LEVEL_META_V2[l];
                  const isCurrent = level === l;
                  return (
                    <div
                      key={l}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border p-3 transition-colors",
                        isCurrent
                          ? cn(m.className, "border-2")
                          : "border-border bg-card",
                      )}
                    >
                      <span
                        className={cn(
                          "rounded-lg px-2 py-1 text-xs font-mono font-bold shrink-0 border",
                          m.className,
                        )}
                      >
                        {l}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-foreground text-sm font-medium">
                            {m.label}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] rounded px-1.5 py-0.5 font-medium bg-muted text-muted-foreground">
                              当前等级
                            </span>
                          )}
                        </div>
                        <p className="text-muted-foreground text-xs mt-1">{m.desc}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* B4 修复：概览页 — 记忆权限编辑卡片 */}
            <div className="bg-card border-border rounded-lg border p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-foreground text-sm font-semibold">记忆权限</h3>
                {memPermSubmitting && (
                  <span className="text-hint text-xs flex items-center gap-1">
                    <Loader2 className="size-3 animate-spin" />
                    更新中…
                  </span>
                )}
              </div>
              <p className="text-hint text-xs">
                控制智能体访问记忆体的范围。修改后将通过 PATCH /api/brain/agents/[id] 直接生效。
              </p>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { value: "read-write", label: "读写", desc: "可读可写记忆体", icon: CheckCircle2 },
                  { value: "read", label: "只读", desc: "仅可读不可写", icon: Brain },
                  { value: "none", label: "无权限", desc: "完全屏蔽记忆体", icon: XCircle },
                ] as const).map((opt) => {
                  const Icon = opt.icon;
                  const isActive = memoryPerm === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={memPermSubmitting || isActive}
                      onClick={() => handleMemoryPermChange(opt.value)}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors",
                        isActive
                          ? "border-info bg-info/10 cursor-default"
                          : "border-border bg-card hover:border-info/50 hover:bg-accent/30",
                        !isActive && !memPermSubmitting && "cursor-pointer",
                        memPermSubmitting && !isActive && "opacity-50 cursor-not-allowed",
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <Icon className={cn("size-4", isActive ? "text-info" : "text-muted-foreground")} />
                        <span className="text-foreground text-sm font-medium">{opt.label}</span>
                      </div>
                      <span className="text-hint text-[11px]">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* B18 修复：快速执行入口（P0 修复：对接 /api/brain/agents/[id]/execute §8.2 三域隔离） */}
            <div className="bg-card border-border rounded-lg border p-5">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-foreground text-sm font-semibold flex items-center gap-2">
                    <Zap className="size-4 text-muted-foreground" />
                    快速执行
                  </h3>
                  <p className="text-hint text-xs mt-1">
                    向智能体发送一条动作描述，由 agent-execute-service 调用 LLM 执行并写入 §3.5 四层日志链。
                  </p>
                </div>
                {executing && (
                  <span className="text-hint text-xs flex items-center gap-1">
                    <Loader2 className="size-3 animate-spin" />
                    执行中…
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={executeAction}
                  onChange={(e) => setExecuteAction(e.target.value)}
                  placeholder="例如：总结今日客户跟进进展"
                  className="flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-1 focus:ring-info"
                  disabled={executing}
                  maxLength={2000}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !executing) {
                      e.preventDefault();
                      handleExecuteAction();
                    }
                  }}
                />
                <Button
                  onClick={handleExecuteAction}
                  disabled={executing || !executeAction.trim()}
                  size="sm"
                >
                  {executing ? (
                    <Loader2 className="size-3.5 animate-spin mr-1" />
                  ) : (
                    <Zap className="size-3.5 mr-1" />
                  )}
                  执行
                </Button>
              </div>
              {executeResult && (
                <div
                  className={cn(
                    "mt-3 rounded-lg border p-3 text-xs",
                    executeResult.ok
                      ? "border-success/30 bg-success/5 text-success"
                      : "border-danger/30 bg-danger/5 text-danger",
                  )}
                >
                  <div className="flex items-start gap-2">
                    {executeResult.ok ? (
                      <CheckCircle2 className="size-3.5 mt-0.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="size-3.5 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{executeResult.message}</p>
                      {executeResult.detail && (
                        <pre className="mt-1 text-[10px] whitespace-pre-wrap break-words opacity-80 font-mono">
                          {executeResult.detail}
                        </pre>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>

          {/* ======================== 技能绑定 ======================== */}
          <TabsContent value="skills" className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-foreground text-sm font-semibold">
                已绑定技能 ({boundSkills.length})
              </h3>
            </div>

            {boundSkills.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {boundSkills.map((skill) => (
                  <div
                    key={skill.id}
                    className="bg-card border-border hover:border-foreground/20 rounded-lg border p-4 transition-colors group"
                  >
                    <div className="flex items-center gap-3">
                      <div className="size-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                        <Puzzle className="size-4 text-muted-foreground" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground text-sm font-medium truncate">
                          {skill.name}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-hint text-[10px] font-mono">
                            v{skill.version}
                          </span>
                          <span className={cn(
                            "rounded text-[10px] px-1.5 py-px",
                            skill.source === "BUILTIN"
                              ? "bg-muted/50 text-muted-foreground"
                              : skill.source === "CUSTOM"
                                ? "bg-info/10 text-info"
                                : "bg-brand/10 text-brand",
                          )}>
                            {skill.source === "BUILTIN" ? "内置" : skill.source === "CUSTOM" ? "自定义" : "外部"}
                          </span>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleUnbindSkill(skill.id)}
                        disabled={skillSubmitting}
                        className="shrink-0 text-muted-foreground hover:text-danger opacity-0 group-hover:opacity-100 transition-all"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={Puzzle}
                title="暂无绑定技能"
                description="点击下方「+ 绑定技能」为该智能体关联可用技能。"
              />
            )}

            {/* 技能选择器 */}
            {availableSkills.length > 0 && (
              <div className="bg-accent/10 border-border rounded-lg border p-4 space-y-3">
                <h4 className="text-foreground text-xs font-semibold">
                  可用技能 ({availableSkills.length})
                </h4>
                <div className="max-h-60 overflow-y-auto space-y-2">
                  {availableSkills.map((skill) => (
                    <div
                      key={skill.id}
                      className="flex items-center justify-between gap-3 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground text-sm truncate">{skill.name}</p>
                        <p className="text-hint text-xs mt-0.5 truncate">
                          {skill.description}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleBindSkill(skill.id)}
                        disabled={skillSubmitting}
                        className="shrink-0 h-7 text-xs"
                      >
                        <Plus className="size-3 mr-1" />
                        绑定
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {skillSubmitting && (
              <div className="flex items-center gap-2 text-hint text-xs">
                <Loader2 className="size-3.5 animate-spin" />
                提交中…
              </div>
            )}
          </TabsContent>

          {/* ======================== 连接器 ======================== */}
          <TabsContent value="connectors" className="space-y-4">
            <h3 className="text-foreground text-sm font-semibold">
              已绑定连接器 ({currentConnectors.length})
            </h3>

            {currentConnectors.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {currentConnectors.map((connId, i) => {
                  const conn = connectorOptions.find((c) => c.id === connId);
                  return (
                    <div
                      key={connId}
                      className="bg-card border-border rounded-lg border p-4 hover:border-foreground/20 transition-colors group"
                    >
                      <div className="flex items-center gap-3">
                        <div className="size-8 rounded-lg bg-muted flex items-center justify-center shrink-0 text-sm">
                          {conn?.iconEmoji ?? <Plug className="size-4 text-muted-foreground" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-foreground text-sm font-medium truncate">
                            {conn?.name ?? connId}
                          </p>
                          <p className="text-hint text-xs mt-0.5">
                            {conn?.category ?? "未知类别"}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleRemoveConnector(connId)}
                          disabled={connectorSubmitting}
                          className="shrink-0 text-muted-foreground hover:text-danger opacity-0 group-hover:opacity-100 transition-all"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                icon={Plug}
                title="暂无绑定连接器"
                description="智能体可绑定 Gmail、CRM、Slack 等外部连接器。"
              />
            )}

            {/* 连接器选择器 */}
            {connectorOptions.length > 0 && (
              <div className="bg-accent/10 border-border rounded-lg border p-4 space-y-3">
                <h4 className="text-foreground text-xs font-semibold">
                  已安装连接器
                </h4>
                <div className="max-h-48 overflow-y-auto space-y-2">
                  {connectorOptions
                    .filter((c) => !currentConnectors.includes(c.id))
                    .map((conn) => (
                      <div
                        key={conn.id}
                        className="flex items-center justify-between gap-3 py-1.5"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="text-sm shrink-0">{conn.iconEmoji}</span>
                          <div className="min-w-0">
                            <p className="text-foreground text-sm truncate">{conn.name}</p>
                            <p className="text-hint text-xs truncate">{conn.category}</p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleAddConnector(conn.id)}
                          disabled={connectorSubmitting}
                          className="shrink-0 h-7 text-xs"
                        >
                          <Plus className="size-3 mr-1" />
                          绑定
                        </Button>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {connectorSubmitting && (
              <div className="flex items-center gap-2 text-hint text-xs">
                <Loader2 className="size-3.5 animate-spin" />
                提交中…
              </div>
            )}
          </TabsContent>

          {/* ======================== 记忆权限（B4 修复：只读展示，编辑入口在概览页） ======================== */}
          <TabsContent value="memory" className="space-y-6">
            <div className="bg-card border-border rounded-lg border p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-foreground text-sm font-semibold">
                  当前记忆权限:{" "}
                  <span className={cn(
                    "font-mono px-2 py-0.5 rounded text-xs",
                    memoryPerm === "read-write" && "bg-success/10 text-success",
                    memoryPerm === "read" && "bg-muted/50 text-muted-foreground",
                    memoryPerm === "none" && "bg-muted/50 text-muted-foreground",
                  )}>
                    {memoryPerm === "read-write" ? "读写" : memoryPerm === "read" ? "只读" : "无权限"}
                  </span>
                </h3>
                <span className="text-hint text-[11px] flex items-center gap-1">
                  <Info className="size-3" />
                  编辑请前往「概览」Tab
                </span>
              </div>

              <div className="space-y-3">
                {[
                  {
                    key: "short",
                    label: "短期记忆",
                    desc: "当前会话上下文，任务结束后可选择性沉淀",
                    icon: Clock,
                  },
                  {
                    key: "mid",
                    label: "中期记忆",
                    desc: "项目空间内共享的项目级知识与经验",
                    icon: Brain,
                  },
                  {
                    key: "long",
                    label: "长期记忆",
                    desc: "跨项目的企业级知识资产与最佳实践",
                    icon: ScrollText,
                  },
                  {
                    key: "frozen",
                    label: "冻结记忆",
                    desc: "只读归档，不可修改的历史快照记忆体",
                    icon: Shield,
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  const checked = memToggles[item.key as keyof typeof memToggles];
                  return (
                    <div
                      key={item.key}
                      className="bg-accent/20 border-border flex items-center justify-between rounded-lg border p-4"
                    >
                      <div className="flex items-start gap-3">
                        <div className="size-8 rounded-lg bg-muted/50 flex items-center justify-center shrink-0">
                          <Icon className="size-4 text-muted-foreground" />
                        </div>
                        <div>
                          <p className="text-foreground text-sm font-medium">{item.label}</p>
                          <p className="text-hint text-xs">{item.desc}</p>
                        </div>
                      </div>
                      <Tooltip>
                        <TooltipTrigger>
                          {/* B4 修复：Toggle 改为 disabled 只读展示，不再支持本地切换 */}
                          <div
                            className={cn(
                              "relative inline-flex h-5 w-9 shrink-0 cursor-not-allowed items-center rounded-full border-2 transition-colors opacity-80",
                              checked
                                ? "border-transparent bg-primary"
                                : "border-muted-foreground/30 bg-muted",
                              memoryPerm === "none" && item.key !== "short" && "opacity-40",
                            )}
                            aria-disabled
                          >
                            <span
                              className={cn(
                                "size-3.5 rounded-full bg-background transition-transform",
                                checked ? "translate-x-4" : "translate-x-0.5",
                              )}
                            />
                          </div>
                        </TooltipTrigger>
                        <TooltipContent side="left" className="text-xs">
                          {checked ? "已启用" : "已禁用"} — 只读展示，由 memoryPermission 字段派生
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  );
                })}
              </div>

              <p className="text-hint text-[11px] mt-4 border-t border-border/40 pt-3">
                B4 修复：以上 Toggle 仅展示记忆分级概念（由{" "}
                <code className="bg-accent px-1 py-0.5 rounded text-[10px]">memoryPermission</code>{" "}
                字段派生），不可在此编辑。如需修改，请前往「概览」Tab 的「记忆权限」卡片。
              </p>
            </div>
          </TabsContent>

          {/* ======================== 运行日志 ======================== */}
          <TabsContent value="logs">
            {logsLoading ? (
              <TabSkeleton rows={5} />
            ) : logsError ? (
              <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-lg border px-4 py-3">
                <AlertTriangle className="text-danger size-4 shrink-0" />
                <p className="text-danger text-sm">运行日志加载失败，请稍后重试</p>
              </div>
            ) : logs && logs.length > 0 ? (
              <div className="border-border overflow-hidden rounded-lg border">
                {logs.map((log, i) => {
                  const statusMeta =
                    LOG_STATUS_META[log.status] ?? {
                      label: log.status,
                      className: "bg-warning/10 text-warning",
                    };
                  return (
                    <div
                      key={log.id}
                      className={cn(
                        "border-border flex items-center gap-3 px-4 py-2.5 font-mono text-xs",
                        i < logs.length - 1 && "border-b",
                      )}
                    >
                      <span className="text-hint shrink-0 w-28">
                        {formatDate(log.createdAt)}
                      </span>
                      <span className="text-muted-foreground min-w-0 flex-1 truncate">
                        {log.detail || log.taskName}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                          statusMeta.className,
                        )}
                      >
                        {statusMeta.label}
                      </span>
                      {log.riskLevel && (
                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                            log.riskLevel === "high"
                              ? "text-danger bg-danger/10"
                              : log.riskLevel === "medium"
                                ? "text-warning bg-warning/10"
                                : "text-success bg-success/10",
                          )}
                        >
                          {log.riskLevel === "high"
                            ? "高风险"
                            : log.riskLevel === "medium"
                              ? "中风险"
                              : "低风险"}
                        </span>
                      )}
                      {log.workflowRunId && (
                        <Link
                          href={`/workspace/runs/${log.workflowRunId}`}
                          className="text-muted-foreground hover:underline shrink-0 text-[10px]"
                          title="查看工作流运行详情"
                        >
                          <ExternalLink className="size-3 inline mr-0.5" />
                          {log.workflowRunId.slice(0, 8)}…
                        </Link>
                      )}
                      {/* A3 修复：显示 traceId（§3.5 四层日志链顶层关联） */}
                      {log.traceId && (
                        <span
                          className="text-muted-foreground/70 shrink-0 text-[10px] font-mono"
                          title={`traceId: ${log.traceId}`}
                        >
                          #{log.traceId.slice(0, 8)}
                        </span>
                      )}
                      <span className="text-hint w-16 shrink-0 text-right tabular-nums">
                        {log.duration}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                icon={ScrollText}
                title="暂无运行日志"
                description="该智能体执行任务后，运行日志将在此留痕。"
              />
            )}
          </TabsContent>

          {/* ======================== Harness 版本 ======================== */}
          <TabsContent value="harness" className="space-y-5">
            <HarnessEnginePanel agentId={currentAgent.id} agentName={currentAgent.name} config={currentAgent.harnessConfig} />
            <div className="bg-card border-border rounded-lg border p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-foreground text-sm font-semibold">
                    当前 Harness 版本
                  </h3>
                  <p className="text-hint text-xs mt-1">
                    创建于 {formatDate(currentAgent.createdAt)} · 最后活跃{" "}
                    {formatDate(currentAgent.lastActive)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <AutomationLevelBadge level={level} />
                  <span className="bg-muted text-muted-foreground rounded-lg px-3 py-1.5 text-sm font-mono font-semibold">
                    v{currentAgent.harnessVersion}
                  </span>
                </div>
              </div>
            </div>

            {/* Harness 六大组件 */}
            <div className="bg-card border-border rounded-lg border p-5">
              <h3 className="text-foreground text-sm font-semibold mb-4">
                自动化授权等级（AGENTS.md §5.2）
              </h3>
              <div className="space-y-3">
                {(["L1", "L2", "L3", "L4"] as const).map((l) => {
                  const m = AUTOMATION_LEVEL_META_V2[l];
                  const isCurrent = level === l;
                  return (
                    <div
                      key={l}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border p-3 transition-colors",
                        isCurrent
                          ? cn(m.className, "border-2")
                          : "border-border bg-card",
                      )}
                    >
                      <div
                        className={cn(
                          "size-7 rounded-lg flex items-center justify-center shrink-0",
                          m.className,
                        )}
                      >
                        <span className="text-xs font-mono font-bold">{l}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-foreground text-xs font-medium">
                            {m.label}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] rounded px-1.5 py-0.5 font-medium bg-muted text-muted-foreground">
                              当前等级
                            </span>
                          )}
                        </div>
                        <p className="text-muted-foreground text-xs mt-1">{m.desc}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-card border-border rounded-lg border p-5">
              <h3 className="text-foreground text-sm font-semibold mb-3">
                Harness 六大组件
              </h3>
              <div className="space-y-2">
                {[
                  { name: "任务边界", desc: "canDo / cannotDo 声明" },
                  { name: "上下文供给链", desc: "知识版本化与 KCL 记录" },
                  { name: "受控工具接入", desc: "ToolRegistry + 短期 Token" },
                  { name: "闭环反馈", desc: "AgentLog + AuditLog 留痕" },
                  { name: "安全护栏", desc: "置信度/高危门禁/L1-L4 授权" },
                  { name: "进化调度器", desc: "72h 自动评估 + HEP 提案" },
                ].map((comp) => {
                  // B7 修复：版本号从最新 Harness 快照读取，回退到 harnessVersion
                  const activeSnapshot = (snapshots ?? []).find(
                    (s) => s.status === "active",
                  );
                  const compVer =
                    currentAgent.policySnapshotVersion ??
                    activeSnapshot?.policySnapshotVersion ??
                    currentAgent.harnessVersion ??
                    "v1.0.0";
                  return (
                    <div
                      key={comp.name}
                      className="flex items-center justify-between py-2 border-b border-border last:border-0"
                    >
                      <div>
                        <span className="text-foreground text-sm">{comp.name}</span>
                        <span className="text-hint text-xs ml-2">{comp.desc}</span>
                      </div>
                      <span
                        className="text-hint text-xs font-mono"
                        title="从最新 Harness 快照派生"
                      >
                        v{compVer}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* ---- 快照时间线 ---- */}
            <div className="bg-card border-border rounded-lg border p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-foreground text-sm font-semibold flex items-center gap-2">
                  <History className="size-4 text-muted-foreground" />
                  Harness 快照历史
                </h3>
                <span className="text-hint text-xs">
                  {snapshotsLoading ? "加载中…" : `${snapshots?.length ?? 0} 个版本`}
                </span>
              </div>

              {snapshotsLoading ? (
                <TabSkeleton rows={3} />
              ) : snapshots && snapshots.length > 0 ? (
                <div className="relative pl-6 border-l-2 border-border space-y-4">
                  {snapshots.map((snap, i) => {
                    const statusMeta =
                      SNAPSHOT_STATUS_META[snap.status] ?? {
                        label: snap.status,
                        className: "bg-muted/50 text-muted-foreground border-border",
                        icon: Clock,
                      };
                    const StatusIcon = statusMeta.icon;
                    const isActive = snap.status === "active";
                    const typeLabel =
                      SNAPSHOT_TYPE_LABELS[snap.snapshotType] ?? snap.snapshotType;

                    return (
                      <div key={snap.snapshotId} className="relative">
                        {/* 时间线圆点 */}
                        <div
                          className={cn(
                            "absolute -left-[29px] top-1 size-4 rounded-full border-2 flex items-center justify-center",
                            isActive
                              ? "bg-success border-success ring-2 ring-success/20"
                              : snap.status === "rolled-back-to"
                                ? "bg-warning border-warning"
                                : "bg-card border-border",
                          )}
                        >
                          {isActive && (
                            <span className="size-1.5 rounded-full bg-white" />
                          )}
                        </div>

                        <div
                          className={cn(
                            "bg-card rounded-lg border p-4 transition-colors",
                            isActive
                              ? "border-success/40 bg-success/5"
                              : snap.status === "rolled-back-to"
                                ? "border-warning/30 bg-warning/5"
                                : "border-border hover:border-foreground/20",
                          )}
                        >
                          {/* 头部 */}
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="text-foreground text-sm font-mono font-semibold">
                                v{snap.policySnapshotVersion}
                              </span>
                              <span
                                className={cn(
                                  "rounded-full border px-2 py-0.5 text-[10px] font-medium inline-flex items-center gap-1",
                                  statusMeta.className,
                                )}
                              >
                                <StatusIcon className="size-2.5" />
                                {statusMeta.label}
                              </span>
                              <span className="text-hint text-[10px] bg-muted/50 rounded px-1.5 py-0.5">
                                {typeLabel}
                              </span>
                            </div>
                            {/* A1 修复：仅对 pre-canary 快照且有关联 canary 的展示回滚按钮（manual-rollback-service 要求 canaryId） */}
                            {!isActive && snap.snapshotType === "pre-canary" && snap.canary && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleRollbackInitiate(snap)}
                                disabled={rollbackSubmitting}
                                className="shrink-0 h-7 text-xs border-warning/40 text-warning hover:bg-warning/10 hover:border-warning"
                              >
                                <RotateCcw className="size-3 mr-1" />
                                回滚至此
                              </Button>
                            )}
                            {!isActive && !(snap.snapshotType === "pre-canary" && snap.canary) && (
                              <span className="shrink-0 text-[10px] text-hint italic">
                                非灰度前快照，不可回滚
                              </span>
                            )}
                          </div>

                          {/* 摘要 */}
                          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                            <span>
                              {snap.summary.skillCount} 技能 · {snap.summary.connectorCount} 连接器
                            </span>
                            <span>
                              canDo {snap.summary.canDoCount} · cannotDo {snap.summary.cannotDoCount}
                            </span>
                            <AutomationLevelBadge
                              level={snap.summary.automationLevel}
                              className="scale-90 origin-left"
                            />
                          </div>

                          {/* 底部元信息 */}
                          <div className="mt-2 flex items-center gap-3 text-[10px] text-hint border-t border-border/40 pt-2">
                            <span>{formatDate(snap.createdAt)}</span>
                            <span>·</span>
                            <span>{snap.createdBy}</span>
                            {snap.restoredAt && (
                              <>
                                <span>·</span>
                                <span className="text-warning">
                                  回滚于 {formatDate(snap.restoredAt)} by {snap.restoredBy}
                                </span>
                              </>
                            )}
                          </div>

                          {/* B8 修复：Canary 进度从 HarnessCanary 真实数据派生
                              （trafficPercent 决定进度条宽度，status 决定状态文案） */}
                          {snap.snapshotType === "pre-canary" && !isActive && (
                            <div className="mt-2 bg-accent/30 rounded-lg p-2 border border-border/50">
                              <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
                                <span className="flex items-center gap-1">
                                  <Activity className="size-3" />
                                  Canary 灰度评估
                                </span>
                                <span>
                                  {snap.canary
                                    ? snap.canary.status === "promoted"
                                      ? `已晋级（流量 ${snap.canary.trafficPercent}%）`
                                      : snap.canary.status === "rolled-back" ||
                                          snap.canary.status === "rolling-back"
                                        ? `已回滚（流量 ${snap.canary.trafficPercent}%）`
                                        : snap.canary.status === "failed"
                                          ? "失败"
                                          : `运行中（流量 ${snap.canary.trafficPercent}%）`
                                    : "已取代（由后续快照覆盖）"}
                                </span>
                              </div>
                              <div className="w-full bg-muted rounded-full h-1.5 overflow-hidden">
                                <div
                                  className={cn(
                                    "h-full rounded-full transition-all",
                                    snap.canary?.status === "promoted"
                                      ? "bg-success/60"
                                      : snap.canary?.status === "rolled-back" ||
                                          snap.canary?.status === "rolling-back"
                                        ? "bg-warning/60"
                                        : snap.canary?.status === "failed"
                                          ? "bg-danger/60"
                                          : "bg-muted-foreground/40",
                                  )}
                                  style={{
                                    width: `${Math.min(
                                      Math.max(
                                        snap.canary?.trafficPercent ?? 100,
                                        1,
                                      ),
                                      100,
                                    )}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={History}
                  title="暂无快照记录"
                  description="该智能体尚未创建 Harness 快照，快照在提案通过或手动触发时自动生成。"
                />
              )}
            </div>

            {/* ---- Rollback 确认 Modal ---- */}
            {confirmTarget && (
              <div className="fixed inset-0 z-50 flex items-center justify-center">
                {/* 遮罩 */}
                <div
                  className="absolute inset-0 bg-black/60 backdrop-blur-sm"
                  onClick={handleRollbackCancel}
                />
                {/* 弹窗 */}
                <div className="relative z-10 bg-card border border-border rounded-lg shadow-lg w-full max-w-md p-6 mx-4 animate-in zoom-in-95 duration-200">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="size-10 rounded-lg bg-warning/10 flex items-center justify-center shrink-0">
                      <RotateCcw className="size-5 text-warning" />
                    </div>
                    <div>
                      <h3 className="text-foreground text-sm font-semibold">
                        确认回滚操作
                      </h3>
                      <p className="text-hint text-xs mt-0.5">
                        此操作属于高危变更，将恢复 Harness 至目标快照版本
                      </p>
                    </div>
                  </div>

                  {/* Diff 摘要 */}
                  <div className="bg-accent/20 border border-border rounded-lg p-4 space-y-2 mb-4">
                    <h4 className="text-foreground text-xs font-semibold flex items-center gap-1.5">
                      <GitBranch className="size-3.5" />
                      目标快照 v{confirmTarget.policySnapshotVersion}
                    </h4>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <Puzzle className="size-3 text-muted-foreground" />
                        <span className="text-muted-foreground">技能:</span>
                        <span className="text-foreground font-medium">
                          {confirmTarget.summary.skillCount} 个
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Plug className="size-3 text-muted-foreground" />
                        <span className="text-muted-foreground">连接器:</span>
                        <span className="text-foreground font-medium">
                          {confirmTarget.summary.connectorCount} 个
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Shield className="size-3 text-muted-foreground" />
                        <span className="text-muted-foreground">自动化:</span>
                        <AutomationLevelBadge
                          level={confirmTarget.summary.automationLevel}
                          className="scale-90 origin-left"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Info className="size-3 text-muted-foreground" />
                        <span className="text-muted-foreground">来源:</span>
                        <span className="text-foreground font-medium">
                          {SNAPSHOT_TYPE_LABELS[confirmTarget.snapshotType] ?? confirmTarget.snapshotType}
                        </span>
                      </div>
                    </div>
                    <p className="text-hint text-[10px] mt-1 border-t border-border/40 pt-1.5">
                      创建于 {formatDate(confirmTarget.createdAt)} by {confirmTarget.createdBy}
                    </p>
                  </div>

                  <p className="text-sm text-muted-foreground mb-5 leading-relaxed">
                    回滚将恢复此智能体的 Harness 配置（技能绑定、连接器绑定、自动化等级、
                    任务边界等）至快照 <code className="bg-accent px-1 py-0.5 rounded text-xs font-mono">{confirmTarget.snapshotId.slice(0, 8)}…</code> 的状态。
                    此操作需要 ADMIN 权限，并由系统记录审计日志。
                  </p>

                  <div className="flex gap-3 justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRollbackCancel}
                      disabled={rollbackSubmitting}
                    >
                      取消
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={handleRollbackConfirm}
                      disabled={rollbackSubmitting}
                    >
                      {rollbackSubmitting ? (
                        <Loader2 className="size-4 mr-1.5 animate-spin" />
                      ) : (
                        <RotateCcw className="size-4 mr-1.5" />
                      )}
                      确认回滚
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </TabsContent>

          {/* ======================== 治理 ======================== */}
          <TabsContent value="plugins" className="space-y-5">
            <PluginEnginePanel agent={currentAgent} />
          </TabsContent>
          <TabsContent value="governance">
            <GovernanceTab agentId={currentAgent.id} />
          </TabsContent>
        </Tabs>
      </div>
    </PageTransition>
  );
}
