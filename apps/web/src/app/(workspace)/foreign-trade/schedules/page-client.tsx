"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  Timer,
  Plus,
  Loader2,
  AlertCircle,
  ToggleLeft,
  ToggleRight,
  RefreshCw,
  CalendarClock,
  Code2,
  Check,
  X,
} from "lucide-react";

/** API 返回的 UserSchedule 结构 */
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

/** 创建/编辑表单数据 */
interface ScheduleFormData {
  name: string;
  cronExpression: string;
  targetWorkflowTemplateId: string;
}

/** 简单的人类可读 cron 转换 */
function humanizeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;

  const [minute, hour, dom, month, dow] = parts;

  // 每日
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow === "*") {
    return `每天 ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  // 工作日
  if (hour !== "*" && minute !== "*" && dom === "*" && month === "*" && dow?.includes("-")) {
    const dayNames: Record<string, string> = { "1": "周一", "2": "周二", "3": "周三", "4": "周四", "5": "周五" };
    const [from, to] = dow.split("-");
    const fromName = dayNames[from] ?? from;
    const toName = dayNames[to] ?? to;
    return `${fromName}至${toName} ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }
  // 每月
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

export function SchedulesPageClient() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<ScheduleFormData>({
    name: "",
    cronExpression: "",
    targetWorkflowTemplateId: "",
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [toggleConfirm, setToggleConfirm] = useState<{ id: string; name: string; newEnabled: boolean } | null>(null);

  // 查询定时任务列表
  const {
    data: schedules,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["schedules"],
    queryFn: async (): Promise<UserSchedule[]> => {
      const res = await fetchWithWorkspace("/api/schedules");
      if (!res.ok) throw new Error("获取定时任务列表失败");
      const body = await res.json();
      return body.data ?? body;
    },
    retry: 1,
  });

  // 创建定时任务
  const createMutation = useMutation({
    mutationFn: async (data: ScheduleFormData) => {
      const res = await fetchWithWorkspace("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, confirm: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "创建失败" }));
        throw new Error(err.error?.message ?? err.error ?? "创建失败");
      }
      const body = await res.json();
      return body.data ?? body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      setShowCreate(false);
      setForm({ name: "", cronExpression: "", targetWorkflowTemplateId: "" });
      setFormError(null);
    },
    onError: (err: Error) => {
      setFormError(err.message);
    },
  });

  // 切换启用/停用
  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const res = await fetchWithWorkspace(`/api/schedules/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, confirm: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "操作失败" }));
        throw new Error(err.error?.message ?? err.error ?? "操作失败");
      }
      const body = await res.json();
      return body.data ?? body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      setToggleConfirm(null);
    },
    onError: () => {
      setToggleConfirm(null);
    },
  });

  const handleSubmit = () => {
    if (!form.name.trim()) {
      setFormError("任务名称不能为空");
      return;
    }
    if (!form.cronExpression.trim()) {
      setFormError("cron 表达式不能为空");
      return;
    }
    setFormError(null);
    createMutation.mutate(form);
  };

  const handleToggle = (id: string, name: string, currentEnabled: boolean) => {
    setToggleConfirm({ id, name, newEnabled: !currentEnabled });
  };

  const confirmToggle = () => {
    if (toggleConfirm) {
      toggleMutation.mutate({ id: toggleConfirm.id, enabled: toggleConfirm.newEnabled });
    }
  };

  // 加载中
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full py-12 gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载定时任务…
      </div>
    );
  }

  // 加载失败
  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center h-full py-12 gap-3">
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4 max-w-md">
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
          className="inline-flex items-center gap-1.5 text-xs text-brand hover:underline"
        >
          <RefreshCw className="size-3" />
          重试
        </button>
      </div>
    );
  }

  const list = schedules ?? [];

  return (
    <div className="flex flex-col h-full max-w-4xl mx-auto p-6 space-y-6">
      {/* 页面标题 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="size-9 rounded-lg bg-brand/10 flex items-center justify-center">
            <Timer className="size-5 text-brand" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-foreground">定时任务管理</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              创建与管理用户级 Cron 定时调度任务
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand text-brand-foreground text-sm font-medium hover:bg-brand/90 transition-colors"
        >
          <Plus className="size-4" />
          新建任务
        </button>
      </div>

      {/* 创建表单 */}
      {showCreate && (
        <div className="bg-card border border-border rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-semibold text-foreground">新建定时任务</h3>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                任务名称
              </label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="例如：每日客户跟进提醒"
                className="w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/30"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                Cron 表达式
              </label>
              <input
                type="text"
                value={form.cronExpression}
                onChange={(e) => setForm((f) => ({ ...f, cronExpression: e.target.value }))}
                placeholder="例如：0 9 * * 1-5（工作日 9:00）"
                className="w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm font-mono text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/30"
              />
              {form.cronExpression && (
                <p className="text-[11px] text-hint mt-1">
                  将按「{humanizeCron(form.cronExpression)}」执行
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                关联 Workflow 模板 ID（可选）
              </label>
              <input
                type="text"
                value={form.targetWorkflowTemplateId}
                onChange={(e) =>
                  setForm((f) => ({ ...f, targetWorkflowTemplateId: e.target.value }))
                }
                placeholder="留空则仅发送通知，不触发工作流"
                className="w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/30"
              />
            </div>

            {formError && (
              <div className="flex items-center gap-1.5 text-xs text-danger">
                <AlertCircle className="size-3" />
                {formError}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={handleSubmit}
              disabled={createMutation.isPending}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand text-brand-foreground text-sm font-medium hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              {createMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" />
              )}
              确认创建
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setFormError(null);
              }}
              className="px-4 py-2 rounded-lg text-sm text-muted-foreground hover:bg-accent transition-colors"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 任务列表 */}
      {list.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 gap-3">
          <CalendarClock className="size-10 text-muted-foreground/30" />
          <p className="text-sm text-muted-foreground">暂无定时任务</p>
          <p className="text-xs text-hint">点击「新建任务」创建第一个 Cron 调度</p>
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((s) => (
            <div
              key={s.id}
              className={cn(
                "bg-card border border-border rounded-lg p-4 space-y-3 transition-colors",
                !s.enabled && "opacity-60",
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-semibold text-foreground truncate">
                      {s.name}
                    </h4>
                    <span
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                        s.enabled
                          ? "bg-success/10 text-success"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {s.enabled ? "运行中" : "已停用"}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggle(s.id, s.name, s.enabled)}
                  disabled={toggleMutation.isPending}
                  className="shrink-0 text-muted-foreground hover:text-brand transition-colors disabled:opacity-50"
                  title={s.enabled ? "停用" : "启用"}
                >
                  {s.enabled ? (
                    <ToggleRight className="size-5 text-brand" />
                  ) : (
                    <ToggleLeft className="size-5" />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
                <div className="flex items-center gap-1">
                  <Code2 className="size-3" />
                  <code className="font-mono text-hint">{s.cronExpression}</code>
                </div>
                <span className="text-hint/40">→</span>
                <span>{humanizeCron(s.cronExpression)}</span>
              </div>

              <div className="flex items-center gap-4 text-[11px] text-hint">
                <span>上次执行：{formatTime(s.lastRunAt)}</span>
                <span>下次执行：{formatTime(s.nextRunAt)}</span>
                {s.targetWorkflowTemplateId && (
                  <span className="truncate max-w-[200px]">
                    关联模板：{s.targetWorkflowTemplateId.slice(0, 12)}…
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 二次确认弹窗 */}
      {toggleConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-card border border-border rounded-lg p-6 max-w-sm w-full mx-4 shadow-lg space-y-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="size-5 text-warning shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-foreground">
                  {toggleConfirm.newEnabled ? "确认启用" : "确认停用"}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {toggleConfirm.newEnabled
                    ? `将启用定时任务「${toggleConfirm.name}」，该任务将按 Cron 表达式定期执行。`
                    : `将停用定时任务「${toggleConfirm.name}」，停用后该任务将不再自动执行。`}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setToggleConfirm(null)}
                className="px-4 py-2 rounded-lg text-sm text-muted-foreground hover:bg-accent transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={confirmToggle}
                disabled={toggleMutation.isPending}
                className={cn(
                  "px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50",
                  toggleConfirm.newEnabled
                    ? "bg-brand text-brand-foreground hover:bg-brand/90"
                    : "bg-danger text-destructive-foreground hover:bg-danger/90",
                )}
              >
                {toggleMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : toggleConfirm.newEnabled ? (
                  "确认启用"
                ) : (
                  "确认停用"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}