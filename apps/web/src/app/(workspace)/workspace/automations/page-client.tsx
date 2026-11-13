/**
 * /workspace/automations 页面客户端（v3.00.20.02-beta 重构版）
 *
 * 重构要点（依据用户要求 + Figure 1 / Figure 2）：
 *   1. 单一新建入口：右上角"新建"按钮，点击后弹出模板选择器
 *      → 选模板 / 从空白开始 / 用对话描述
 *   2. 顶部"通知渠道"状态条：直接点 IM chip 弹二维码 / 点邮件弹邮箱登录
 *   3. 卡片网格按 category 分组：新闻 / 生产率 / 研究 / 生活方式 / 开发（开发类移到最后）
 *   4. "我的自动化"折叠区：紧凑展示已配置任务，hover 展开操作
 *   5. 全文本口语化：按钮"存好"/"立即跑"而非"创建"/"立即运行"
 *
 * 删除的旧结构：
 *   - 三 tab（任务模板 / 已配置 / 执行历史）→ 拆为页面 sections
 *   - 独立的"在对话中创建"和"手动新建"按钮 → 合并
 *   - 复杂的 CreateScheduleDialog 多表单 → 简化为 Figure 2 弹窗
 */
"use client";

import { useMemo, useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Plus,
  Sparkles,
  Timer,
  Play,
  Pencil,
  Trash2,
  ToggleLeft,
  ToggleRight,
  Loader2,
  AlertCircle,
  RefreshCw,
  X,
  History,
  ChevronDown,
  Sun,
  Crosshair,
  Megaphone,
  TrendingUp,
  Newspaper,
  ShieldCheck,
  Bug,
  FileCheck,
  GitCommitHorizontal,
  Bot,
  Mail,
  CalendarCheck,
  CalendarDays,
  ListChecks,
  Radar,
  Microscope,
  Lightbulb,
  Heart,
  ChefHat,
  Globe,
} from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { NotificationChannelsBar } from "./_components/notification-channels-bar";
import {
  SimpleCreateDialog,
  type SimpleCreateDialogProps,
} from "./_components/simple-create-dialog";

// ============================================================
// 工具
// ============================================================

function humanizeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  const [minute, hour, dom, month, dow] = parts;
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow === "*") {
    return `每天 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow === "*") {
    return `每天 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow?.includes("-")) {
    const dayNames: Record<string, string> = { "1": "周一", "2": "周二", "3": "周三", "4": "周四", "5": "周五" };
    const [from, to] = dow.split("-");
    return `${dayNames[from] ?? from}至${dayNames[to] ?? to} ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  if (hour !== "*" && minute !== "*" && dom !== "*" && month === "*" && dow === "*") {
    return `每月${dom}日 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  return cron;
}

// ============================================================
// 类型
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
  source?: "static" | "ai_generated";
  scheduleId?: string;
  // v3.00.20.02-beta
  category: "news" | "productivity" | "research" | "lifestyle" | "development";
  instructionPrompt: string;
  brandKeywordsPlaceholder: string | null;
  notifyChannelsDefault: ("email" | "webhook" | "feishu" | "wecom" | "openclaw")[];
}

interface UserSchedule {
  id: string;
  name: string;
  description: string | null;
  cronExpression: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  notifyChannels?: string[] | null;
}

const CATEGORY_LABELS: Record<AutomationTemplate["category"], string> = {
  news: "新闻",
  productivity: "生产率",
  research: "研究",
  lifestyle: "生活方式",
  development: "开发",
};

const CATEGORY_ORDER: AutomationTemplate["category"][] = [
  "news",
  "productivity",
  "research",
  "lifestyle",
  "development",
];

// ============================================================
// 主页面
// ============================================================

export function AutomationsPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  // ============================================================
  // 新建弹窗状态
  // ============================================================
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<AutomationTemplate | null>(null);
  const [editingSchedule, setEditingSchedule] = useState<UserSchedule | null>(null);
  // 删除二次确认（应用内弹窗，替代原生 confirm）
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);

  // ============================================================
  // 监听 ?email-verify=...&token=... 跳转（"邮箱登录"授权回调）
  // ============================================================
  useEffect(() => {
    const verifyType = searchParams.get("email-verify");
    const token = searchParams.get("token");
    const email = searchParams.get("email");
    if (verifyType && token && email) {
      // 自动调用 verify 接口
      (async () => {
        try {
          const r = await fetchWithWorkspace(
            `/api/notification-channels/${verifyType}/verify`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ token, email }),
            },
          );
          if (r.ok) {
            queryClient.invalidateQueries({ queryKey: ["notification-channels", "list"] });
          }
        } catch {
          // 静默
        }
        // 清掉 URL 参数
        const url = new URL(window.location.href);
        url.searchParams.delete("email-verify");
        url.searchParams.delete("token");
        url.searchParams.delete("email");
        router.replace(url.pathname + (url.search ? url.search : ""));
      })();
    }
  }, [searchParams, queryClient, router]);

  // ============================================================
  // 已配置任务（顶部紧凑展示）
  // ============================================================
  const { data: schedules, isLoading: isLoadingSchedules } = useQuery<UserSchedule[]>({
    queryKey: ["schedules", "configured"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return body.data ?? [];
    },
    retry: 1,
  });

  // ============================================================
  // 模板列表
  // ============================================================
  const { data: templatesData, isLoading, isError, error, refetch } = useQuery<{
    templates: AutomationTemplate[];
  }>({
    queryKey: ["schedules", "templates"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/schedules/templates");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return { templates: body.data?.templates ?? [] };
    },
    retry: 1,
  });

  const templates = templatesData?.templates ?? [];
  const aiTemplates = templates.filter((t) => t.source === "ai_generated");
  const staticTemplates = templates.filter((t) => t.source !== "ai_generated");

  // 按 category 分组
  const grouped = useMemo(() => {
    const map: Record<AutomationTemplate["category"], AutomationTemplate[]> = {
      news: [],
      productivity: [],
      research: [],
      lifestyle: [],
      development: [],
    };
    for (const t of staticTemplates) {
      map[t.category]?.push(t);
    }
    return map;
  }, [staticTemplates]);

  // ============================================================
  // 切换 enable / 删除 / 立即跑
  // ============================================================
  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const res = await fetchWithWorkspace(`/api/schedules/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return (await res.json()).data;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<UserSchedule[]>(["schedules", "configured"], (old) =>
        old?.map((s) => (s.id === updated.id ? { ...s, enabled: updated.enabled } : s)) ?? [],
      );
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      toast.success(updated.enabled ? "已启用" : "已暂停", {
        description: updated.name,
      });
    },
    onError: (err) => {
      toast.error("操作失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetchWithWorkspace(`/api/schedules/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return (await res.json()).data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      toast.success("已删除");
    },
    onError: (err) => {
      toast.error("删除失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const triggerMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetchWithWorkspace(`/api/schedules/${id}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return (await res.json()).data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      queryClient.invalidateQueries({ queryKey: ["schedules", "executions-inline"] });
      toast.success("已触发执行", {
        description: "任务已跑完，结果会发到你的通知渠道",
      });
    },
    onError: (err) => {
      toast.error("触发失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const runningId = triggerMutation.isPending ? triggerMutation.variables : null;
  const togglingId = toggleMutation.isPending ? toggleMutation.variables?.id : null;

  const confirmAiTemplate = async (tpl: AutomationTemplate) => {
    if (!tpl.scheduleId) return;
    try {
      const res = await fetchWithWorkspace(`/api/schedules/${tpl.scheduleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, confirm: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      queryClient.invalidateQueries({ queryKey: ["schedules", "templates"] });
    } catch (err) {
      console.error("启用 AI 模板失败:", err);
    }
  };

  // ============================================================
  // 渲染
  // ============================================================
  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        {/* 页面标题 + 单一"新建"入口 */}
        <PageHeader
          title="自动化"
          description="让 AI 帮你定时跑任务，结果发到你常用的地方"
          actions={
            <Button
              type="button"
              size="default"
              onClick={() => setPickerOpen(true)}
              className="rounded-full"
            >
              <Plus className="size-4" />
              新建自动化
            </Button>
          }
        />

        {/* 通知渠道状态条 */}
        <NotificationChannelsBar />

        {/* 我的自动化（卡片网格，排在模板列表最前面，新建优先） */}
        <MyAutomationsSection
          schedules={schedules ?? []}
          isLoading={isLoadingSchedules}
          runningId={runningId}
          togglingId={togglingId}
          onEdit={(s) => {
            setEditingSchedule(s);
            setSelectedTemplate(null);
            setCreateDialogOpen(true);
          }}
          onToggle={(id, enabled) => toggleMutation.mutate({ id, enabled })}
          onDelete={(id, name) => setDeleteTarget({ id, name })}
          onRun={(id) => triggerMutation.mutate(id)}
        />

        {/* AI 建议区（待确认模板） */}
        {aiTemplates.length > 0 && (
          <AiSuggestionSection
            templates={aiTemplates}
            onConfirm={confirmAiTemplate}
            onUseInDialog={() => router.push("/workspace/chat?intent=create_automation")}
          />
        )}

        {/* 模板画廊：按 category 分组（Figure 1 布局） */}
        {isLoading ? (
          <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            模板加载中…
          </div>
        ) : isError ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : staticTemplates.length === 0 ? (
          <EmptyState
            icon={Timer}
            title="还没有模板"
            description="模板会随行业包一起投放"
          />
        ) : (
          <div className="space-y-6">
            {CATEGORY_ORDER.map((cat) => {
              const list = grouped[cat];
              if (!list || list.length === 0) return null;
              return (
                <CategorySection
                  key={cat}
                  title={CATEGORY_LABELS[cat]}
                  templates={list}
                  onAdd={(tpl) => {
                    setSelectedTemplate(tpl);
                    setEditingSchedule(null);
                    setCreateDialogOpen(true);
                  }}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* 模板选择器（点"新建"后的第一个弹窗） */}
      <TemplatePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        templates={staticTemplates}
        onPick={(tpl) => {
          setSelectedTemplate(tpl);
          setEditingSchedule(null);
          setPickerOpen(false);
          setCreateDialogOpen(true);
        }}
        onBlank={() => {
          setSelectedTemplate(null);
          setEditingSchedule(null);
          setPickerOpen(false);
          setCreateDialogOpen(true);
        }}
        onUseInDialog={() => {
          setPickerOpen(false);
          router.push("/workspace/chat?intent=create_automation");
        }}
      />

      {/* 创建/编辑弹窗（Figure 2 简化版） */}
      <SimpleCreateDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        template={selectedTemplate}
        editScheduleId={editingSchedule?.id ?? null}
        initialValues={
          editingSchedule
            ? {
                name: editingSchedule.name,
                cron: editingSchedule.cronExpression,
                description: editingSchedule.description ?? "",
                notifyChannels: (editingSchedule.notifyChannels ?? []) as SimpleCreateDialogProps["initialValues"] extends infer T
                  ? T extends { notifyChannels?: infer C }
                    ? C
                    : never
                  : never,
              }
            : undefined
        }
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
          queryClient.invalidateQueries({ queryKey: ["schedules", "templates"] });
        }}
      />

      {/* 删除二次确认（应用内弹窗，替代原生 confirm） */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <span className="inline-flex items-center justify-center size-7 rounded-lg bg-danger/10 text-danger shrink-0">
                <Trash2 className="size-4" />
              </span>
              删掉这个任务？
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground -mt-1">
            「{deleteTarget?.name}」删了就没了哦
          </p>
          <div className="flex justify-end gap-2 mt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              再想想
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate(deleteTarget.id, {
                    onSettled: () => setDeleteTarget(null),
                  });
                }
              }}
            >
              {deleteMutation.isPending ? (
                <>
                  <Loader2 className="size-3 animate-spin" />
                  删掉中…
                </>
              ) : (
                "删掉"
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageTransition>
  );
}

// ============================================================
// 子组件：通知渠道状态条（已抽到 _components）
// ============================================================

// ============================================================
// 子组件：我的自动化（卡片网格，排在模板列表最前面）
// ============================================================

/** 剥离挂载标注行，取第一条纯指令文本用于卡片描述展示 */
function firstInstructionLine(description: string | null): string {
  const line = (description ?? "")
    .split(/\r?\n/)
    .filter((l) => !/^\s*【挂载(连接器|技能)】/.test(l))
    .find((l) => l.trim().length > 0);
  return line?.trim() ?? "";
}

/**
 * 我的自动化区 —— 与模板画廊同款卡片网格，作为列表第一组渲染在所有模板分类之前；
 * API 按 createdAt 倒序返回，新建的任务自然排在最前。
 */
function MyAutomationsSection({
  schedules,
  isLoading,
  runningId,
  togglingId,
  onEdit,
  onToggle,
  onDelete,
  onRun,
}: {
  schedules: UserSchedule[];
  isLoading: boolean;
  runningId?: string | null;
  togglingId?: string | null;
  onEdit: (s: UserSchedule) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string, name: string) => void;
  onRun: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  if (isLoading) {
    return (
      <div className="rounded-lg border border-border/50 bg-card/40 p-3 text-xs text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-3 animate-spin" /> 加载中…
      </div>
    );
  }

  if (schedules.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/60 bg-card/30 p-4 text-center">
        <p className="text-sm text-muted-foreground">
          你还没有自动化任务 · 点右上角&ldquo;新建自动化&rdquo;开始
        </p>
      </div>
    );
  }

  const visible = expanded ? schedules : schedules.slice(0, 6);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">我的自动化</h2>
          <span className="text-[10px] text-muted-foreground bg-muted/30 px-1.5 py-0.5 rounded">
            {schedules.length}
          </span>
          <span className="text-[10px] text-muted-foreground hidden sm:inline">
            新建的任务排最前
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2 py-1 rounded transition-colors"
          >
            <History className="size-3" />
            执行历史
          </button>
          {schedules.length > 6 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2 py-1 rounded transition-colors"
            >
              <ChevronDown
                className={cn(
                  "size-3 transition-transform",
                  expanded && "rotate-180",
                )}
              />
              {expanded ? "收起" : `展开剩余 ${schedules.length - 6}`}
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {visible.map((task) => (
          <MyScheduleCard
            key={task.id}
            task={task}
            running={runningId === task.id}
            toggling={togglingId === task.id}
            onRun={() => onRun(task.id)}
            onEdit={() => onEdit(task)}
            onToggle={() => onToggle(task.id, !task.enabled)}
            onDelete={() => onDelete(task.id, task.name)}
          />
        ))}
      </div>
      {historyOpen && (
        <HistoryInline onClose={() => setHistoryOpen(false)} />
      )}
    </div>
  );
}

/**
 * 我的自动化任务卡片 —— 与模板卡片（TemplateCard）同款视觉，
 * 主操作为「改一改」（进入编辑弹窗），角落保留跑/停/删快捷操作。
 */
function MyScheduleCard({
  task,
  running,
  toggling,
  onRun,
  onEdit,
  onToggle,
  onDelete,
}: {
  task: UserSchedule;
  running: boolean;
  toggling: boolean;
  onRun: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const description = firstInstructionLine(task.description);
  return (
    <div
      className={cn(
        "border border-primary/25 rounded-lg bg-card p-4 transition-all group hover:border-primary/50",
        !task.enabled && "opacity-60",
      )}
    >
      <div className="flex items-start gap-3">
        <div className="bg-primary/10 rounded-lg p-2 shrink-0">
          <Timer className="size-4 text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-semibold truncate flex-1 min-w-0">{task.name}</h3>
            {!task.enabled && (
              <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-muted/40 text-muted-foreground border border-border shrink-0">
                已暂停
              </span>
            )}
          </div>
          {description ? (
            <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
              {description}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground/60 mt-1 italic">（没有写指令）</p>
          )}
          <div className="flex items-center gap-1 mt-2 text-[10px] text-muted-foreground">
            <Timer className="size-3" />
            <span>{humanizeCron(task.cronExpression)}</span>
          </div>
          <div className="flex items-center gap-1.5 mt-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onEdit}
              className="flex-1"
            >
              <Pencil className="size-3" />
              改一改
            </Button>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={onRun}
                disabled={running}
                className={cn(
                  "p-1.5 rounded transition-colors",
                  running
                    ? "cursor-not-allowed text-success"
                    : "hover:bg-success/10 text-muted-foreground hover:text-success",
                )}
                title="立即跑一次"
              >
                {running ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onToggle}
                disabled={toggling}
                className={cn(
                  "p-1.5 rounded transition-colors",
                  toggling ? "cursor-not-allowed" : "hover:bg-accent/40",
                )}
                title={task.enabled ? "暂停" : "启动"}
              >
                {toggling ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : task.enabled ? (
                  <ToggleRight className="size-3.5 text-success" />
                ) : (
                  <ToggleLeft className="size-3.5 text-muted-foreground" />
                )}
              </button>
              <button
                type="button"
                onClick={onDelete}
                className="p-1.5 rounded hover:bg-danger/10 text-muted-foreground hover:text-danger transition-colors"
                title="删掉"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 子组件：执行历史（内联展开）
// ============================================================

interface ScheduleExecutionSummary {
  id: string;
  scheduleId: string;
  scheduleName?: string;
  triggeredAt: string;
  finishedAt: string | null;
  status: string;
  triggerType: string;
  workflowRunId: string | null;
  errorMessage: string | null;
  output: string | null;
}

function HistoryInline({ onClose }: { onClose: () => void }) {
  const { data, isLoading } = useQuery<{ executions: ScheduleExecutionSummary[] }>({
    queryKey: ["schedules", "executions-inline"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const schedules: UserSchedule[] = body.data ?? [];

      const all: ScheduleExecutionSummary[] = [];
      const batch = 5;
      for (let i = 0; i < schedules.length; i += batch) {
        const results = await Promise.all(
          schedules.slice(i, i + batch).map(async (s) => {
            const r = await fetchWithWorkspace(`/api/schedules/${s.id}/executions?limit=3`);
            if (!r.ok) return [];
            const b = await r.json();
            return ((b.data?.executions ?? []) as ScheduleExecutionSummary[]).map((e) => ({
              ...e,
              scheduleName: s.name,
            }));
          }),
        );
        for (const list of results) all.push(...list);
      }
      all.sort((a, b) => new Date(b.triggeredAt).getTime() - new Date(a.triggeredAt).getTime());
      return { executions: all.slice(0, 20) };
    },
  });

  return (
    <div className="mt-2 rounded-lg border border-border/40 bg-muted/20 p-2 space-y-1.5">
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        <span>最近执行</span>
        <button
          type="button"
          onClick={onClose}
          className="hover:text-foreground"
          aria-label="关闭"
        >
          <X className="size-3" />
        </button>
      </div>
      {isLoading ? (
        <div className="text-[10px] text-muted-foreground flex items-center gap-1.5 py-1">
          <Loader2 className="size-3 animate-spin" /> 加载中…
        </div>
      ) : (data?.executions ?? []).length === 0 ? (
        <div className="text-[10px] text-muted-foreground py-1">
          还没有执行记录
        </div>
      ) : (
        <div className="space-y-1 max-h-64 overflow-y-auto">
          {(data?.executions ?? []).map((e) => {
            const statusStyle: Record<string, string> = {
              success: "bg-success/10 text-success",
              failed: "bg-danger/10 text-danger",
              running: "bg-primary/10 text-primary",
              pending: "bg-muted/40 text-muted-foreground",
              skipped: "bg-warning/10 text-warning",
            };
            const statusLabel: Record<string, string> = {
              success: "成功",
              failed: "失败",
              running: "跑着",
              pending: "等待",
              skipped: "跳过",
            };
            return (
              <div
                key={e.id}
                className="flex items-center gap-2 text-[10px] rounded px-1.5 py-1 hover:bg-accent/30"
              >
                <span
                  className={cn(
                    "px-1 py-0.5 rounded text-[9px] font-bold shrink-0",
                    statusStyle[e.status] ?? statusStyle.pending,
                  )}
                >
                  {statusLabel[e.status] ?? e.status}
                </span>
                <span className="font-medium truncate flex-1">
                  {e.scheduleName ?? e.scheduleId}
                </span>
                <span className="text-muted-foreground shrink-0">
                  {new Date(e.triggeredAt).toLocaleString("zh-CN", {
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 子组件：AI 建议区
// ============================================================

function AiSuggestionSection({
  templates,
  onConfirm,
  onUseInDialog,
}: {
  templates: AutomationTemplate[];
  onConfirm: (tpl: AutomationTemplate) => void;
  onUseInDialog: () => void;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <Sparkles className="size-3.5 text-warning" />
        <span className="text-sm font-semibold">AI 建议</span>
        <span className="text-[10px] text-muted-foreground bg-muted/30 px-1.5 py-0.5 rounded">
          对话里生成的 · 确认一下就能用
        </span>
        <button
          type="button"
          onClick={onUseInDialog}
          className="ml-auto text-[10px] text-primary hover:underline"
        >
          打开对话继续聊 →
        </button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
        {templates.map((tpl) => (
          <div
            key={tpl.id}
            className="border border-warning/30 rounded-lg bg-warning/[0.02] p-3 hover:border-warning/50 transition-all"
          >
            <div className="flex items-start gap-2">
              <Sparkles className="size-3.5 text-warning shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-medium truncate">{tpl.title}</span>
                  <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-warning/10 text-warning border border-warning/20">
                    待确认
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                  {tpl.description}
                </p>
                <p className="text-[10px] text-muted-foreground mt-1">
                  {humanizeCron(tpl.defaultCron)}
                </p>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => onConfirm(tpl)}
                  className="mt-2 w-full bg-warning hover:bg-warning/90 text-warning-foreground"
                >
                  就这样，跑起来
                </Button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================
// 子组件：分类分组（Figure 1 主布局）
// ============================================================

function CategorySection({
  title,
  templates,
  onAdd,
}: {
  title: string;
  templates: AutomationTemplate[];
  onAdd: (tpl: AutomationTemplate) => void;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-[10px] text-muted-foreground bg-muted/30 px-1.5 py-0.5 rounded">
          {templates.length}
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {templates.map((tpl) => (
          <TemplateCard key={tpl.id} tpl={tpl} onAdd={onAdd} />
        ))}
      </div>
    </div>
  );
}

// ============================================================
// 子组件：模板卡片（Figure 1 单卡）
// ============================================================

/**
 * 模板图标组件：用 switch 直接渲染 icon，避开
 * react-hooks/static-components 规则
 */
function TemplateIcon({ name, className = "size-4 text-primary" }: { name: string; className?: string }) {
  switch (name) {
    case "Sun":
      return <Sun className={className} />;
    case "Newspaper":
      return <Newspaper className={className} />;
    case "Megaphone":
      return <Megaphone className={className} />;
    case "Crosshair":
      return <Crosshair className={className} />;
    case "TrendingUp":
      return <TrendingUp className={className} />;
    case "ShieldCheck":
      return <ShieldCheck className={className} />;
    case "Bug":
      return <Bug className={className} />;
    case "FileCheck":
      return <FileCheck className={className} />;
    case "GitCommitHorizontal":
      return <GitCommitHorizontal className={className} />;
    case "Bot":
      return <Bot className={className} />;
    case "Timer":
      return <Timer className={className} />;
    case "Mail":
      return <Mail className={className} />;
    case "CalendarCheck":
      return <CalendarCheck className={className} />;
    case "CalendarDays":
      return <CalendarDays className={className} />;
    case "ListChecks":
      return <ListChecks className={className} />;
    case "Radar":
      return <Radar className={className} />;
    case "Microscope":
      return <Microscope className={className} />;
    case "Lightbulb":
      return <Lightbulb className={className} />;
    case "Heart":
      return <Heart className={className} />;
    case "ChefHat":
      return <ChefHat className={className} />;
    case "Globe":
      return <Globe className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

function TemplateIconSmall({ name }: { name: string }) {
  return <TemplateIcon name={name} className="size-3.5 text-primary" />;
}

function TemplateCard({
  tpl,
  onAdd,
}: {
  tpl: AutomationTemplate;
  onAdd: (tpl: AutomationTemplate) => void;
}) {
  return (
    <div className="border border-border rounded-lg bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group">
      <div className="flex items-start gap-3">
        <div className="bg-primary/10 rounded-lg p-2 shrink-0">
          <TemplateIcon name={tpl.icon} />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold truncate">{tpl.title}</h3>
          <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
            {tpl.description}
          </p>
          <div className="flex items-center gap-1 mt-2 text-[10px] text-muted-foreground">
            <Timer className="size-3" />
            <span>{tpl.defaultCronLabel ?? humanizeCron(tpl.defaultCron)}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onAdd(tpl)}
            className="mt-3 w-full"
          >
            <Plus className="size-3" />
            添加
          </Button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 子组件：错误状态
// ============================================================

function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-12 gap-3">
      <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4 max-w-md">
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
        onClick={onRetry}
        className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
      >
        <RefreshCw className="size-3" />
        重试
      </button>
    </div>
  );
}

// ============================================================
// 子组件：模板选择器（点"新建"后的第一个弹窗）
// ============================================================

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function TemplatePickerDialog({
  open,
  onOpenChange,
  templates,
  onPick,
  onBlank,
  onUseInDialog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: AutomationTemplate[];
  onPick: (tpl: AutomationTemplate) => void;
  onBlank: () => void;
  onUseInDialog: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-2xl max-h-[85vh] overflow-y-auto"
      >
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle className="text-base">从哪里开始？</DialogTitle>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="text-muted-foreground hover:text-foreground p-1 -mr-1"
              aria-label="关闭"
            >
              <X className="size-4" />
            </button>
          </div>
        </DialogHeader>
        <div className="space-y-4">
          {/* 入口选项（融合"在对话中创建"和"手动创建"） */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onUseInDialog}
              className="flex items-start gap-2 p-3 rounded-lg border border-border bg-card hover:border-primary/40 hover:bg-primary/[0.02] transition-colors text-left"
            >
              <Sparkles className="size-4 text-warning mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-medium">用对话描述</div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  跟 AI 聊聊你要干啥，AI 帮你搭好
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={onBlank}
              className="flex items-start gap-2 p-3 rounded-lg border border-border bg-card hover:border-primary/40 hover:bg-primary/[0.02] transition-colors text-left"
            >
              <Plus className="size-4 text-primary mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-medium">从空白开始</div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  自己填名字和指令，不用模板
                </p>
              </div>
            </button>
          </div>

          <div>
            <div className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">
              或者从模板选一个
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-80 overflow-y-auto">
              {templates.map((tpl) => {
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => onPick(tpl)}
                    className="flex items-start gap-2 p-2.5 rounded-lg border border-border bg-card hover:border-primary/40 hover:bg-primary/[0.02] transition-colors text-left"
                  >
                    <div className="bg-primary/10 rounded p-1.5 shrink-0">
                      <TemplateIconSmall name={tpl.icon} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">
                        {tpl.title}
                      </div>
                      <div className="text-[10px] text-muted-foreground line-clamp-1 mt-0.5">
                        {tpl.defaultCronLabel ?? humanizeCron(tpl.defaultCron)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
