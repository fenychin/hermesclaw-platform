"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Timer,
  Plus,
  Sparkles,
  History,
  LayoutTemplate,
  Loader2,
  AlertCircle,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
  Clock,
  ArrowRight,
  Check,
  Trash2,
  Play,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

// ============================================================
// 类型定义（与 /api/schedules 返回对齐，系统边界字段允许 null）
// ============================================================

interface UserSchedule {
  id: string;
  name: string;
  cronExpression: string;
  targetWorkflowTemplateId: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================
// 工具函数
// ============================================================

/** 简单人类可读 cron 转换（复用 foreign-trade/schedules 已验证版本） */
function humanizeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  const [minute, hour, dom, month, dow] = parts;
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow === "*") {
    return `每天 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow?.includes("-")) {
    const dayNames: Record<string, string> = { "1": "周一", "2": "周二", "3": "周三", "4": "周四", "5": "周五" };
    const [from, to] = dow.split("-");
    const fromName = dayNames[from] ?? from;
    const toName = dayNames[to] ?? to;
    return `${fromName}至${toName} ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  if (hour !== "*" && minute !== "*" && dom !== "*" && month === "*" && dow === "*") {
    return `每月${dom}日 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  return cron;
}

/** 格式化时间 */
function formatTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// ============================================================
// 任务模板类型（与 /api/schedules/templates 返回对齐）
// ============================================================

interface AutomationTemplate {
  id: string;
  title: string;
  description: string;
  icon: string;
  defaultCron: string;
  defaultCronLabel: string;
  riskLevel: "low" | "medium" | "high";
  requiredAutomationLevel: "L1" | "L2" | "L3" | "L4";
  capabilityKey: string;
  targetWorkflowTemplateId: string | null;
}

// ============================================================
// 主页面组件
// ============================================================

export function AutomationsPageClient() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"templates" | "configured" | "history">("templates");
  const [dialog, setDialog] = useState<CreateDialogState>(EMPTY_DIALOG);

  const handleDialogSuccess = () => {
    queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
  };

  const openManualCreate = () => {
    setDialog({
      open: true,
      templateId: null,
      name: "",
      cronExpression: "0 9 * * *",
      cronLabel: "每天 09:00",
      description: "",
    });
  };

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="自动化"
          description="定时任务、执行历史与任务模板的统一控制面"
          actions={
            <div className="flex items-center gap-2">
              <Link
                href="/workspace/chat?intent=create_automation"
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-border hover:bg-accent/40 transition-colors"
              >
                <Sparkles className="size-3.5" />
                在对话中创建
              </Link>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                onClick={openManualCreate}
              >
                <Plus className="size-3.5" />
                手动新建
              </button>
            </div>
          }
        />

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as typeof activeTab)}
        >
          <TabsList>
            <TabsTrigger value="templates">
              <LayoutTemplate className="size-3.5" />
              任务模板
            </TabsTrigger>
            <TabsTrigger value="configured">
              <Timer className="size-3.5" />
              已配置
            </TabsTrigger>
            <TabsTrigger value="history">
              <History className="size-3.5" />
              执行历史
            </TabsTrigger>
          </TabsList>

          <TabsContent value="templates" className="mt-4">
            <TemplatesTab onUseTemplate={(tpl) => setDialog({
              open: true,
              templateId: tpl.id,
              name: tpl.title,
              cronExpression: tpl.defaultCron,
              cronLabel: tpl.defaultCronLabel,
              description: tpl.description,
            })} />
          </TabsContent>

          <TabsContent value="configured" className="mt-4">
            <ConfiguredTab />
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            <HistoryTab />
          </TabsContent>
        </Tabs>

        {/* Dialog 提升到顶层，避免 tab 切换时 unmount */}
        <CreateScheduleDialog
          state={dialog}
          onClose={() => setDialog(EMPTY_DIALOG)}
          onSuccess={handleDialogSuccess}
        />
      </div>
    </PageTransition>
  );
}

// ============================================================
// 创建/编辑 Dialog（模板使用 + 手动新建共用）
// ============================================================

interface CreateDialogState {
  open: boolean;
  templateId: string | null;
  name: string;
  cronExpression: string;
  cronLabel: string;
  description: string;
}

const EMPTY_DIALOG: CreateDialogState = {
  open: false,
  templateId: null,
  name: "",
  cronExpression: "0 9 * * *",
  cronLabel: "每天 09:00",
  description: "",
};

function CreateScheduleDialog({
  state,
  onClose,
  onSuccess,
}: {
  state: CreateDialogState;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [name, setName] = useState(state.name);
  const [cron, setCron] = useState(state.cronExpression);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // cron 预设快捷选项
  const cronPresets = [
    { label: "每天 09:00", value: "0 9 * * *" },
    { label: "每天 20:00", value: "0 20 * * *" },
    { label: "每周一 10:00", value: "0 10 * * 1" },
    { label: "工作日 08:00", value: "0 8 * * 1-5" },
    { label: "每小时", value: "0 * * * *" },
  ];

  const handleCreate = async () => {
    if (!name.trim()) {
      setError("任务名称不能为空");
      return;
    }
    if (!cron.trim()) {
      setError("触发时间不能为空");
      return;
    }

    setIsCreating(true);
    setError(null);

    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        cronExpression: cron.trim(),
        confirm: true,
      };
      if (state.templateId) {
        body.templateId = state.templateId;
      }

      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message ?? `HTTP ${res.status}`);
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message ?? "创建失败");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={state.open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {state.templateId ? "新建自动化任务" : "手动新建定时任务"}
          </DialogTitle>
          <DialogDescription>
            {state.templateId
              ? `基于「${state.description || state.name}」模板创建，可修改名称与触发时间`
              : "配置一个定时任务，系统将按计划自动执行"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* 任务名称 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">任务名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="输入任务名称"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
            />
          </div>

          {/* 触发时间 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">触发时间</label>
            <div className="flex items-center gap-2">
              <select
                value={cronPresets.find((p) => p.value === cron)?.value ?? ""}
                onChange={(e) => setCron(e.target.value)}
                className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
              >
                {cronPresets.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">自定义…</option>
              </select>
            </div>
            {/* 自定义 cron 输入（当选择 custom 时显示） */}
            {!cronPresets.find((p) => p.value === cron) && (
              <input
                type="text"
                value={cron}
                onChange={(e) => setCron(e.target.value)}
                placeholder="0 9 * * *"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
            )}
            <p className="text-[10px] text-muted-foreground">
              Cron 表达式：
              <code className="font-mono bg-muted/30 px-1 py-0.5 rounded">{cron}</code>
              <span className="ml-1">· {humanizeCron(cron)}</span>
            </p>
          </div>

          {/* 模板信息（仅模板创建时显示） */}
          {state.templateId && (
            <div className="rounded-lg border border-border/50 bg-muted/30 p-3">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <LayoutTemplate className="size-3.5" />
                <span>模板：{state.name}</span>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">
                {state.description}
              </p>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
              <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
              <p className="text-xs text-danger">{error}</p>
            </div>
          )}
        </div>

        <DialogFooter>
          <button
            type="button"
            onClick={onClose}
            disabled={isCreating}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-border text-foreground hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={isCreating || !name.trim()}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isCreating ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                创建中…
              </>
            ) : (
              <>
                <Check className="size-3" />
                创建
              </>
            )}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Tab 1: 任务模板（从 API 拉取 + Dialog 创建）
// ============================================================

function TemplatesTab({
  onUseTemplate,
}: {
  onUseTemplate: (tpl: AutomationTemplate) => void;
}) {
  const { data, isLoading, isError, error, refetch } = useQuery<{
    templates: AutomationTemplate[];
  }>({
    queryKey: ["schedules", "templates"],
    queryFn: async () => {
      const res = await fetch("/api/schedules/templates");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return { templates: body.data?.templates ?? [] };
    },
    retry: 1,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载任务模板…
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3">
        <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 p-4 max-w-md">
          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-danger font-medium">模板加载失败</p>
            <p className="text-xs text-muted-foreground mt-1">
              {error instanceof Error ? error.message : "未知错误"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        >
          <RefreshCw className="size-3" />
          重试
        </button>
      </div>
    );
  }

  const templates = data?.templates ?? [];

  if (templates.length === 0) {
    return (
      <EmptyState
        icon={LayoutTemplate}
        title="暂无任务模板"
        description="任务模板将通过 Industry Pack 注入，敬请期待"
      />
    );
  }

  return (
    <div>
      <div className="mb-4 text-xs text-muted-foreground">
        点击「使用此模板」可快速创建定时任务，系统将自动预填 cron 表达式与关联能力
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {templates.map((tpl) => (
          <div
            key={tpl.id}
            className="border border-border rounded-xl bg-card/30 p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group"
          >
            <div className="flex items-start gap-3">
              <div className="bg-primary/10 rounded-lg p-2 shrink-0">
                <LayoutTemplate className="size-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground truncate">
                    {tpl.title}
                  </h3>
                  <RiskBadge level={tpl.riskLevel} />
                </div>
                <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                  {tpl.description}
                </p>
                <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
                  <Clock className="size-3" />
                  <code className="font-mono bg-muted/30 px-1.5 py-0.5 rounded">
                    {tpl.defaultCron}
                  </code>
                  <span>· {tpl.defaultCronLabel}</span>
                </div>
                <div className="flex items-center gap-1 mt-2 text-[10px]">
                  <span className="text-muted-foreground">需要</span>
                  <span className="bg-accent/40 px-1.5 py-0.5 rounded font-semibold">
                    {tpl.requiredAutomationLevel}
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <code className="text-muted-foreground font-mono">
                    {tpl.capabilityKey}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => onUseTemplate(tpl)}
                  className="mt-3 w-full inline-flex items-center justify-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
                >
                  <Plus className="size-3" />
                  使用此模板
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RiskBadge({ level }: { level: "low" | "medium" | "high" }) {
  const styles = {
    low: "bg-success/10 text-success border-success/20",
    medium: "bg-warning/10 text-warning border-warning/20",
    high: "bg-danger/10 text-danger border-danger/20",
  };
  const labels = { low: "低风险", medium: "中风险", high: "高风险" };
  return (
    <span className={cn("text-[9px] font-bold px-1.5 py-0.5 rounded border", styles[level])}>
      {labels[level]}
    </span>
  );
}

// ============================================================
// Tab 2: 已配置（读取 /api/schedules）
// ============================================================

function ConfiguredTab() {
  const queryClient = useQueryClient();
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);
  const [triggerResult, setTriggerResult] = useState<{ id: string; success: boolean; message: string } | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery<UserSchedule[]>({
    queryKey: ["schedules", "configured"],
    queryFn: async () => {
      const res = await fetch("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return body.data ?? [];
    },
    retry: 1,
  });

  // Toggle 启用/停用 mutation
  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const res = await fetch(`/api/schedules/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
    },
  });

  // Delete mutation
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/schedules/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
    },
  });

  // Trigger 立即运行 mutation
  const triggerMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/schedules/${id}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      queryClient.invalidateQueries({ queryKey: ["schedules", "executions"] });
      setTriggerResult({ id, success: true, message: "已触发执行" });
      setTimeout(() => setTriggerResult(null), 3000);
    },
    onError: (err: any, id) => {
      setTriggerResult({ id, success: false, message: err?.message ?? "触发失败" });
      setTimeout(() => setTriggerResult(null), 3000);
    },
  });

  const handleToggle = (id: string, currentEnabled: boolean) => {
    setTogglingId(id);
    toggleMutation.mutate(
      { id, enabled: !currentEnabled },
      { onSettled: () => setTogglingId(null) },
    );
  };

  const handleDelete = (id: string) => {
    if (!confirm("确定要删除这个定时任务吗？此操作不可恢复。")) return;
    setDeletingId(id);
    deleteMutation.mutate(id, { onSettled: () => setDeletingId(null) });
  };

  const handleTrigger = (id: string) => {
    setTriggeringId(id);
    triggerMutation.mutate(id, { onSettled: () => setTriggeringId(null) });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载定时任务…
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3">
        <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 p-4 max-w-md">
          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-danger font-medium">定时任务加载失败</p>
            <p className="text-xs text-muted-foreground mt-1">
              {error instanceof Error ? error.message : "未知错误"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        >
          <RefreshCw className="size-3" />
          重试
        </button>
      </div>
    );
  }

  const list = data ?? [];

  if (list.length === 0) {
    return (
      <EmptyState
        icon={Timer}
        title="暂无定时任务"
        description="点击右上方「手动新建」创建第一个定时任务，或从「任务模板」tab 选择模板快速创建"
      />
    );
  }

  return (
    <div className="space-y-2">
      {list.map((task) => {
        const isTriggered = triggerResult?.id === task.id;
        return (
          <div
            key={task.id}
            className={cn(
              "border border-border/50 rounded-xl bg-card/30 p-4 flex items-start gap-3",
              !task.enabled && "opacity-60",
            )}
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">{task.name}</span>
                <code className="text-[10px] bg-muted/30 px-1.5 py-0.5 rounded font-mono">
                  {task.cronExpression}
                </code>
                <span className="text-[10px] text-muted-foreground">
                  · {humanizeCron(task.cronExpression)}
                </span>
              </div>
              <div className="text-[10px] text-muted-foreground mt-1 flex items-center gap-3">
                <span>上次执行：{formatTime(task.lastRunAt)}</span>
                <span>下次执行：{formatTime(task.nextRunAt)}</span>
              </div>
              {task.targetWorkflowTemplateId && (
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  关联 Workflow：{task.targetWorkflowTemplateId}
                </div>
              )}
              {/* 触发结果提示 */}
              {isTriggered && (
                <div className={cn(
                  "text-[10px] mt-1 flex items-center gap-1",
                  triggerResult.success ? "text-success" : "text-danger",
                )}>
                  {triggerResult.success ? <Check className="size-3" /> : <AlertCircle className="size-3" />}
                  {triggerResult.message}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {/* 立即运行按钮 */}
              <button
                type="button"
                disabled={triggeringId === task.id}
                onClick={() => handleTrigger(task.id)}
                className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-success/10 text-muted-foreground hover:text-success transition-colors disabled:opacity-50"
                title="立即运行"
              >
                {triggeringId === task.id ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Play className="size-4" />
                )}
              </button>
              {/* Toggle 按钮 */}
              <button
                type="button"
                disabled={togglingId === task.id}
                onClick={() => handleToggle(task.id, task.enabled)}
                className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
                title={task.enabled ? "点击停用" : "点击启用"}
              >
                {togglingId === task.id ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : task.enabled ? (
                  <ToggleRight className="size-4 text-success" />
                ) : (
                  <ToggleLeft className="size-4 text-muted-foreground" />
                )}
              </button>
              {/* Delete 按钮 */}
              <button
                type="button"
                disabled={deletingId === task.id}
                onClick={() => handleDelete(task.id)}
                className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-danger/10 text-muted-foreground hover:text-danger transition-colors disabled:opacity-50"
                title="删除任务"
              >
                {deletingId === task.id ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Trash2 className="size-4" />
                )}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ============================================================
// Tab 3: 执行历史
// ============================================================

interface ScheduleExecutionSummary {
  id: string;
  scheduleId: string;
  triggeredAt: string;
  finishedAt: string | null;
  status: string;
  triggerType: string;
  workflowRunId: string | null;
  errorMessage: string | null;
}

function HistoryTab() {
  const { data, isLoading, isError, error, refetch } = useQuery<{
    executions: ScheduleExecutionSummary[];
    total: number;
  }>({
    queryKey: ["schedules", "executions"],
    queryFn: async () => {
      // 先获取所有任务，再取每个任务最近的执行记录（简化：只取所有任务最近 20 条汇总）
      const res = await fetch("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const schedules: UserSchedule[] = body.data ?? [];

      // 对每个任务取最近 5 条执行记录（并发 ≤ 5）
      const allExecutions: ScheduleExecutionSummary[] = [];
      const batchSize = 5;
      for (let i = 0; i < schedules.length; i += batchSize) {
        const batch = schedules.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (s) => {
            const r = await fetch(`/api/schedules/${s.id}/executions?limit=5`);
            if (!r.ok) return [];
            const b = await r.json();
            return (b.data?.executions ?? []) as ScheduleExecutionSummary[];
          }),
        );
        for (const list of results) {
          allExecutions.push(...list);
        }
      }

      // 按时间倒序
      allExecutions.sort(
        (a, b) =>
          new Date(b.triggeredAt).getTime() - new Date(a.triggeredAt).getTime(),
      );

      return {
        executions: allExecutions.slice(0, 50),
        total: allExecutions.length,
      };
    },
    retry: 1,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载执行历史…
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3">
        <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 p-4 max-w-md">
          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-danger font-medium">执行历史加载失败</p>
            <p className="text-xs text-muted-foreground mt-1">
              {error instanceof Error ? error.message : "未知错误"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        >
          <RefreshCw className="size-3" />
          重试
        </button>
      </div>
    );
  }

  const list = data?.executions ?? [];

  if (list.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="暂无执行历史"
        description="当定时任务被触发后（cron 自动触发或手动触发），执行记录将出现在这里"
      />
    );
  }

  return (
    <div className="space-y-2">
      {list.map((exec) => {
        const status = exec.status as "pending" | "running" | "success" | "failed" | "skipped";
        const statusStyles = {
          pending: "bg-muted/30 text-muted-foreground",
          running: "bg-primary/10 text-primary",
          success: "bg-success/10 text-success",
          failed: "bg-danger/10 text-danger",
          skipped: "bg-warning/10 text-warning",
        };
        const statusLabels = {
          pending: "等待中",
          running: "执行中",
          success: "成功",
          failed: "失败",
          skipped: "跳过",
        };
        const triggerLabels: Record<string, string> = {
          cron: "自动",
          manual: "手动",
          template: "模板",
        };
        return (
          <div
            key={exec.id}
            className="border border-border/50 rounded-xl bg-card/30 p-3 flex items-start gap-3"
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className={cn("text-[9px] font-bold px-1.5 py-0.5 rounded", statusStyles[status] ?? statusStyles.pending)}>
                  {statusLabels[status] ?? status}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {triggerLabels[exec.triggerType] ?? exec.triggerType}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  · {formatTime(exec.triggeredAt)}
                </span>
                {exec.finishedAt && (
                  <span className="text-[10px] text-muted-foreground">
                    → {formatTime(exec.finishedAt)}
                  </span>
                )}
              </div>
              {exec.workflowRunId && (
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  WorkflowRun: <code className="font-mono">{exec.workflowRunId}</code>
                </div>
              )}
              {exec.errorMessage && (
                <div className="text-[10px] text-danger mt-0.5 line-clamp-2">
                  {exec.errorMessage}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
