"use client";

import { useEffect, useMemo, useState } from "react";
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
  Check,
  Trash2,
  Play,
  Pencil,
  FileText,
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

const TIMEZONES = ["UTC", "Asia/Shanghai", "Asia/Tokyo", "Europe/London", "America/New_York", "America/Los_Angeles"];

const CRON_PRESETS = [
  { label: "每天 09:00", value: "0 9 * * *" },
  { label: "每天 20:00", value: "0 20 * * *" },
  { label: "每周一 10:00", value: "0 10 * * 1" },
  { label: "工作日 08:00", value: "0 8 * * 1-5" },
  { label: "每小时", value: "0 * * * *" },
];

interface TemplateInput {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "number" | "boolean";
  required: boolean;
  placeholder?: string;
  options?: { label: string; value: string }[];
}

interface ScheduleTemplate {
  id: string;
  packId: string;
  packVersion: string;
  workflowId: string;
  title: string;
  description: string;
  defaultCron: string;
  riskLevel: "low" | "medium" | "high";
  requiredAutomationLevel: "L1" | "L2" | "L3" | "L4";
  inputs: TemplateInput[];
}

interface UserSchedule {
  id: string;
  name: string;
  description: string | null;
  cronExpression: string;
  timezone: string;
  packId: string | null;
  packVersion: string | null;
  workflowId: string | null;
  templateId: string | null;
  inputContext: Record<string, unknown>;
  schedulerOwner: "local" | "openclaw";
  openclawJobId: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ScheduleExecution {
  id: string;
  scheduleId: string;
  scheduleName?: string;
  triggerType: "cron" | "manual";
  status: "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled";
  workflowRunId: string | null;
  scheduledFor: string;
  triggeredAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  output: unknown;
}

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

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function summarizeExecutionOutput(output: unknown): string | null {
  if (!output) return null;
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return null;
  }
}

const STATUS_LABELS: Record<ScheduleExecution["status"], string> = {
  pending: "等待中",
  running: "执行中",
  completed: "成功",
  failed: "失败",
  skipped: "跳过",
  cancelled: "已取消",
};

const STATUS_STYLES: Record<ScheduleExecution["status"], string> = {
  pending: "bg-muted/30 text-muted-foreground",
  running: "bg-primary/10 text-primary",
  completed: "bg-success/10 text-success",
  failed: "bg-danger/10 text-danger",
  skipped: "bg-warning/10 text-warning",
  cancelled: "bg-muted/30 text-muted-foreground",
};

const TRIGGER_LABELS: Record<ScheduleExecution["triggerType"], string> = {
  cron: "自动",
  manual: "手动",
};

const RISK_LABELS: Record<"low" | "medium" | "high", string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
};

const RISK_STYLES: Record<"low" | "medium" | "high", string> = {
  low: "bg-success/10 text-success border-success/20",
  medium: "bg-warning/10 text-warning border-warning/20",
  high: "bg-danger/10 text-danger border-danger/20",
};

interface DialogState {
  mode: "create" | "edit" | "view";
  scheduleId: string | null;
  templateId: string | null;
  template: ScheduleTemplate | null;
  name: string;
  description: string;
  cronExpression: string;
  timezone: string;
  inputContext: Record<string, unknown>;
  initialInputContext: Record<string, unknown>;
  initialEnabled: boolean;
  enabled: boolean;
}

const EMPTY_DIALOG: DialogState = {
  mode: "create",
  scheduleId: null,
  templateId: null,
  template: null,
  name: "",
  description: "",
  cronExpression: "0 9 * * *",
  timezone: "Asia/Shanghai",
  inputContext: {},
  initialInputContext: {},
  initialEnabled: false,
  enabled: false,
};

function DialogForSchedule({
  state,
  onClose,
  onSaved,
  templates,
}: {
  state: DialogState;
  onClose: () => void;
  onSaved: () => void;
  templates: ScheduleTemplate[];
}) {
  const [name, setName] = useState(state.name);
  const [cron, setCron] = useState(state.cronExpression);
  const [timezone, setTimezone] = useState(state.timezone);
  const [description, setDescription] = useState(state.description);
  const [inputContext, setInputContext] = useState<Record<string, unknown>>(state.inputContext);
  const [enabled, setEnabled] = useState(state.enabled);
  const [manualTemplateId, setManualTemplateId] = useState<string | null>(state.templateId);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(state.name);
    setCron(state.cronExpression);
    setTimezone(state.timezone);
    setDescription(state.description);
    setInputContext(state.inputContext);
    setEnabled(state.enabled);
    setManualTemplateId(state.templateId);
    setError(null);
  }, [state]);

  const isEdit = state.mode === "edit" && !!state.scheduleId;
  const template = useMemo(() => {
    const id = state.templateId ?? manualTemplateId;
    return templates.find((t) => t.id === id) ?? null;
  }, [state.templateId, manualTemplateId, templates]);

  useEffect(() => {
    if (state.mode !== "create") return;
    if (template) {
      setCron((current) => current === EMPTY_DIALOG.cronExpression ? template.defaultCron : current);
      setInputContext((current) => ({ ...defaultInputFromTemplate(template), ...current }));
    }
  }, [template?.id]);

  function defaultInputFromTemplate(tpl: ScheduleTemplate): Record<string, unknown> {
    const obj: Record<string, unknown> = {};
    for (const input of tpl.inputs) {
      if (input.type === "boolean") obj[input.key] = false;
      else if (input.options && input.options.length > 0) obj[input.key] = input.options[0].value;
      else obj[input.key] = "";
    }
    return obj;
  }

  function applyTemplate(tplId: string | null) {
    setManualTemplateId(tplId);
    const next = templates.find((t) => t.id === tplId);
    if (next) {
      setName(next.title);
      setDescription(next.description);
      setCron(next.defaultCron);
      setInputContext(defaultInputFromTemplate(next));
    }
  }

  async function handleSave() {
    if (!name.trim()) return setError("任务名称不能为空");
    if (!cron.trim()) return setError("触发时间不能为空");
    const effectiveTemplateId = state.templateId ?? manualTemplateId;
    if (!isEdit && !effectiveTemplateId) {
      return setError("请选择真实可执行的任务模板");
    }
    if (template) {
      const missing = template.inputs
        .filter((i) => i.required)
        .filter((i) => {
          const v = inputContext[i.key];
          return v === undefined || v === null || v === "";
        });
      if (missing.length > 0) {
        return setError(`缺少必填输入：${missing.map((m) => m.label).join("、")}`);
      }
    }

    setIsSaving(true);
    setError(null);

    try {
      const body: Record<string, unknown> = {
        confirm: true,
      };
      if (!isEdit) {
        body.templateId = effectiveTemplateId;
        body.name = name.trim();
        body.cronExpression = cron.trim();
        body.timezone = timezone;
        if (description.trim()) body.description = description.trim();
        body.inputContext = inputContext;
        body.schedulerOwner = "local";
      } else {
        if (name.trim() !== state.name) body.name = name.trim();
        if (description.trim() !== state.description) body.description = description.trim() || null;
        if (cron.trim() !== state.cronExpression) body.cronExpression = cron.trim();
        if (timezone !== state.timezone) body.timezone = timezone;
        if (JSON.stringify(inputContext) !== JSON.stringify(state.initialInputContext)) {
          body.inputContext = inputContext;
        }
        if (enabled !== state.initialEnabled) body.enabled = enabled;
      }
      const url = isEdit ? `/api/schedules/${state.scheduleId}` : "/api/schedules";
      const method = isEdit ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message ?? `HTTP ${res.status}`);
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setIsSaving(false);
    }
  }

  const dialogTitle = isEdit ? "编辑定时任务" : state.templateId ? "基于模板新建任务" : "手动新建定时任务";
  const dialogDesc = isEdit
    ? "修改任务名称、触发时间、时区、模板输入；启用/停用开关立即生效"
    : template
      ? `基于「${template.title}」模板创建，按模板要求填写输入并设置触发时间`
      : "选择真实可执行的任务模板并配置定时规则";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>{dialogDesc}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          {!isEdit && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                <span className="inline-flex items-center gap-1">
                  <LayoutTemplate className="size-3" />
                  任务模板
                </span>
              </label>
              <select
                value={state.templateId ?? manualTemplateId ?? ""}
                onChange={(e) => applyTemplate(e.target.value || null)}
                disabled={!!state.templateId}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50 disabled:opacity-60"
              >
                {!state.templateId && <option value="">请选择模板…</option>}
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.title} · {tpl.packId}</option>
                ))}
              </select>
              {template && (
                <p className="text-[10px] text-muted-foreground mt-1">
                  工作流：<code className="font-mono">{template.workflowId}</code> · 需要 {template.requiredAutomationLevel} · {RISK_LABELS[template.riskLevel]}
                </p>
              )}
              {!template && (
                <p className="text-[10px] text-warning mt-1">
                  未选择模板时无法保存。请先安装并激活支持定时执行的工作流所在行业包。
                </p>
              )}
            </div>
          )}

          {template && template.inputs.length > 0 && (
            <div className="space-y-3 rounded-lg border border-border/40 bg-muted/20 p-3">
              <div className="text-xs font-medium text-foreground">模板输入</div>
              {template.inputs.map((input) => (
                <div key={input.key} className="space-y-1">
                  <label className="text-[11px] font-medium text-foreground">
                    {input.label}
                    {input.required ? <span className="text-danger ml-1">*</span> : null}
                  </label>
                  {input.type === "textarea" ? (
                    <textarea
                      value={String(inputContext[input.key] ?? "")}
                      onChange={(e) => setInputContext((s) => ({ ...s, [input.key]: e.target.value }))}
                      placeholder={input.placeholder}
                      rows={2}
                      className="w-full rounded border border-border bg-background px-2 py-1.5 text-xs resize-none focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  ) : input.type === "select" && input.options ? (
                    <select
                      value={String(inputContext[input.key] ?? "")}
                      onChange={(e) => setInputContext((s) => ({ ...s, [input.key]: e.target.value }))}
                      className="w-full rounded border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
                    >
                      <option value="">请选择…</option>
                      {input.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  ) : input.type === "boolean" ? (
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={Boolean(inputContext[input.key])}
                        onChange={(e) => setInputContext((s) => ({ ...s, [input.key]: e.target.checked }))}
                      />
                      启用
                    </label>
                  ) : input.type === "number" ? (
                    <input
                      type="number"
                      value={String(inputContext[input.key] ?? "")}
                      onChange={(e) => setInputContext((s) => ({ ...s, [input.key]: e.target.value }))}
                      placeholder={input.placeholder}
                      className="w-full rounded border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  ) : (
                    <input
                      type="text"
                      value={String(inputContext[input.key] ?? "")}
                      onChange={(e) => setInputContext((s) => ({ ...s, [input.key]: e.target.value }))}
                      placeholder={input.placeholder}
                      className="w-full rounded border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">任务名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：客户跟进提醒"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">任务描述（可选）</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="描述这个定时任务要做什么"
              rows={2}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50 resize-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">触发时间（Cron）</label>
              <select
                value={CRON_PRESETS.find((p) => p.value === cron)?.value ?? "custom"}
                onChange={(e) => {
                  if (e.target.value !== "custom") setCron(e.target.value);
                }}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
              >
                {CRON_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
                <option value="custom">自定义…</option>
              </select>
              {!CRON_PRESETS.find((p) => p.value === cron) && (
                <input
                  type="text"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  placeholder="0 9 * * 1-5"
                  className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
                />
              )}
              <p className="text-[10px] text-muted-foreground">
                <code className="font-mono bg-muted/30 px-1 py-0.5 rounded">{cron}</code>
                <span className="ml-1">· {humanizeCron(cron)}</span>
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">执行时区</label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
              >
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
              <p className="text-[10px] text-muted-foreground">
                影响 Cron 触发时间，跨夏令时自动跟随
              </p>
            </div>
          </div>

          {isEdit && (
            <label className="inline-flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              启用此任务
            </label>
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
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-border text-foreground hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving || !name.trim() || !template}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
            {isEdit ? "保存" : "创建"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplatesTab({ onUseTemplate, templates, isLoading, isError, refetch }: {
  onUseTemplate: (tpl: ScheduleTemplate) => void;
  templates: ScheduleTemplate[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}) {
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
            <p className="text-xs text-muted-foreground mt-1">当前工作空间可能尚未安装支持定时执行的工作流所在行业包。</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        >
          <RefreshCw className="size-3" /> 重试
        </button>
      </div>
    );
  }
  if (templates.length === 0) {
    return (
      <EmptyState
        icon={LayoutTemplate}
        title="暂无可执行的定时任务模板"
        description="请先安装并激活支持定时执行的工作流所在行业包（manifest 必须声明 workflows 与 skills）"
      />
    );
  }
  return (
    <div className="space-y-3">
      <div className="text-xs text-muted-foreground">
        点击「使用此模板」创建真实定时任务。模板要求填写完整输入后才能创建。
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {templates.map((tpl) => (
          <div key={tpl.id} className="border border-border rounded-xl bg-card p-4 hover:border-primary/40 transition-colors">
            <div className="flex items-start gap-3">
              <div className="bg-primary/10 rounded-lg p-2 shrink-0">
                <LayoutTemplate className="size-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold text-foreground truncate">{tpl.title}</h3>
                  <span className={cn("text-[9px] font-bold px-1.5 py-0.5 rounded border", RISK_STYLES[tpl.riskLevel])}>
                    {RISK_LABELS[tpl.riskLevel]}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{tpl.description}</p>
                <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
                  <Clock className="size-3" />
                  <code className="font-mono bg-muted/30 px-1.5 py-0.5 rounded">{tpl.defaultCron}</code>
                  <span>· {tpl.packId}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onUseTemplate(tpl)}
                  className="mt-3 w-full inline-flex items-center justify-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
                >
                  <Plus className="size-3" /> 使用此模板
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ConfiguredTab({ schedules, onEdit, onToggle, onTrigger, onDelete, busy }: {
  schedules: UserSchedule[];
  onEdit: (task: UserSchedule) => void;
  onToggle: (task: UserSchedule) => void;
  onTrigger: (task: UserSchedule) => void;
  onDelete: (task: UserSchedule) => void;
  busy: Record<string, boolean>;
}) {
  if (schedules.length === 0) {
    return (
      <EmptyState
        icon={Timer}
        title="暂无定时任务"
        description="点击「手动新建」或从「任务模板」选择模板来创建第一个定时任务"
      />
    );
  }
  return (
    <div className="space-y-2">
      {schedules.map((task) => (
        <div
          key={task.id}
          className={cn("border border-border/50 rounded-xl bg-card p-4 flex items-start gap-3", !task.enabled && "opacity-60")}
        >
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onEdit(task)}
                className="text-sm font-semibold text-foreground hover:text-primary transition-colors inline-flex items-center gap-1"
              >
                {task.name}
                <Pencil className="size-3 opacity-0 group-hover:opacity-60 transition-opacity" />
              </button>
              <code className="text-[10px] bg-muted/30 px-1.5 py-0.5 rounded font-mono">
                {task.cronExpression}
              </code>
              <span className="text-[10px] text-muted-foreground">· {humanizeCron(task.cronExpression)}</span>
              <span className="text-[10px] text-muted-foreground">· {task.timezone}</span>
              {task.packId && <span className="text-[10px] text-muted-foreground">· {task.packId}</span>}
              {task.consecutiveFailures > 0 && (
                <span className="text-[10px] text-warning">已连续失败 {task.consecutiveFailures} 次</span>
              )}
            </div>
            {task.description && (
              <p className="text-[11px] text-muted-foreground mt-1 line-clamp-1">{task.description}</p>
            )}
            <div className="text-[10px] text-muted-foreground mt-1 flex items-center gap-3 flex-wrap">
              <span>下次执行：{formatDateTime(task.nextRunAt)}</span>
              <span>上次执行：{formatDateTime(task.lastRunAt)}</span>
              {task.lastError && (
                <span className="text-danger" title={task.lastError}>最近失败：{task.lastError.slice(0, 40)}{task.lastError.length > 40 ? "…" : ""}</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!task.enabled || busy[task.id]}
              onClick={() => onTrigger(task)}
              className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-success/10 text-muted-foreground hover:text-success transition-colors disabled:opacity-40"
              title="立即运行"
            >
              {busy[task.id] ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            </button>
            <button
              type="button"
              onClick={() => onEdit(task)}
              className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-accent/40 text-muted-foreground hover:text-foreground transition-colors"
              title="编辑"
            >
              <Pencil className="size-4" />
            </button>
            <button
              type="button"
              disabled={busy[task.id]}
              onClick={() => onToggle(task)}
              className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-accent/40 text-muted-foreground transition-colors disabled:opacity-40"
              title={task.enabled ? "停用" : "启用"}
            >
              {task.enabled ? <ToggleRight className="size-4 text-success" /> : <ToggleLeft className="size-4 text-muted-foreground" />}
            </button>
            <button
              type="button"
              disabled={busy[task.id]}
              onClick={() => onDelete(task)}
              className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-danger/10 text-muted-foreground hover:text-danger transition-colors disabled:opacity-40"
              title="删除"
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function HistoryTab({ executions, isLoading, isError, refetch, onReload }: {
  executions: ScheduleExecution[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  onReload: () => void;
}) {
  const [selected, setSelected] = useState<ScheduleExecution | null>(null);
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12 gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> 正在加载执行历史…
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
            <p className="text-xs text-muted-foreground mt-1">请稍后重试；如果持续失败，请检查 /api/schedules/* 路由。</p>
          </div>
        </div>
        <button type="button" onClick={() => refetch()} className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline">
          <RefreshCw className="size-3" /> 重试
        </button>
      </div>
    );
  }
  if (executions.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="暂无执行历史"
        description="当定时任务被 cron 自动触发或手动触发后，执行记录会出现在这里"
      />
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>最近 50 条记录（按触发时间倒序）</span>
        <button type="button" onClick={onReload} className="inline-flex items-center gap-1 text-primary hover:underline">
          <RefreshCw className="size-3" /> 刷新
        </button>
      </div>
      {executions.map((exec) => (
        <button
          key={exec.id}
          type="button"
          onClick={() => setSelected(exec)}
          className="w-full text-left border border-border/50 rounded-xl bg-card p-3 hover:border-primary/30 transition-colors"
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className={cn("text-[9px] font-bold px-1.5 py-0.5 rounded", STATUS_STYLES[exec.status] ?? STATUS_STYLES.pending)}>
              {STATUS_LABELS[exec.status] ?? exec.status}
            </span>
            <span className="text-[10px] text-muted-foreground">{TRIGGER_LABELS[exec.triggerType] ?? exec.triggerType}</span>
            <span className="text-[10px] text-muted-foreground">· 计划 {formatDateTime(exec.scheduledFor)}</span>
            <span className="text-[10px] text-muted-foreground">· 触发 {formatDateTime(exec.triggeredAt)}</span>
            {exec.finishedAt && (
              <span className="text-[10px] text-muted-foreground">→ 完成 {formatDateTime(exec.finishedAt)}</span>
            )}
          </div>
          {exec.scheduleName && <div className="text-[10px] text-foreground/80 mt-1 font-medium">{exec.scheduleName}</div>}
          {exec.workflowRunId && (
            <div className="text-[10px] text-muted-foreground mt-0.5">WorkflowRun: <code className="font-mono">{exec.workflowRunId}</code></div>
          )}
          {exec.errorMessage && (
            <div className="text-[10px] text-danger mt-1 line-clamp-2">{exec.errorMessage}</div>
          )}
        </button>
      ))}

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selected?.scheduleName ?? "执行详情"}</DialogTitle>
            <DialogDescription>
              {selected && (
                <span className="flex items-center gap-2 flex-wrap text-xs">
                  <span className={cn("px-1.5 py-0.5 rounded text-[10px]", STATUS_STYLES[selected.status])}>{STATUS_LABELS[selected.status]}</span>
                  <span>{TRIGGER_LABELS[selected.triggerType]}</span>
                  <span>· {formatDateTime(selected.triggeredAt)}</span>
                  {selected.finishedAt && <span>→ {formatDateTime(selected.finishedAt)}</span>}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="space-y-3">
              {selected.workflowRunId && (
                <div className="text-xs text-muted-foreground">
                  WorkflowRun: <code className="font-mono bg-muted/50 px-1.5 py-0.5 rounded">{selected.workflowRunId}</code>
                </div>
              )}
              {selected.errorMessage && (
                <div className="rounded-lg border border-danger/30 bg-danger/5 p-3">
                  <div className="text-xs font-semibold text-danger mb-1">错误信息</div>
                  <div className="text-xs text-danger/90 whitespace-pre-wrap break-words">{selected.errorMessage}</div>
                </div>
              )}
              {(() => {
                const text = summarizeExecutionOutput(selected.output);
                if (!text) {
                  return (
                    <div className="rounded-lg border border-border/30 bg-muted/10 p-4 text-center text-xs text-muted-foreground">
                      本次执行无输出内容
                    </div>
                  );
                }
                return (
                  <div>
                    <div className="text-xs font-semibold text-foreground mb-1.5">执行输出</div>
                    <div className="rounded-lg border border-border/50 bg-muted/20 p-3">
                      <pre className="text-xs text-foreground/90 whitespace-pre-wrap break-words leading-relaxed font-sans">{text}</pre>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AutomationsPageClient() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"templates" | "configured" | "history">("templates");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const templatesQuery = useQuery({
    queryKey: ["schedules", "templates"],
    queryFn: async () => {
      const res = await fetch("/api/schedules/templates");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return (body.data?.templates ?? []) as ScheduleTemplate[];
    },
    retry: 1,
  });

  const schedulesQuery = useQuery({
    queryKey: ["schedules", "configured"],
    queryFn: async () => {
      const res = await fetch("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return (body.data ?? []) as UserSchedule[];
    },
    retry: 1,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

  const executionsQuery = useQuery({
    queryKey: ["schedules", "executions", "unified"],
    queryFn: async () => {
      const schedules = schedulesQuery.data ?? [];
      const all: ScheduleExecution[] = [];
      const batchSize = 5;
      for (let i = 0; i < schedules.length; i += batchSize) {
        const batch = schedules.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (s) => {
            const r = await fetch(`/api/schedules/${s.id}/executions?limit=5`);
            if (!r.ok) return [];
            const b = await r.json();
            const execs = (b.data?.executions ?? []) as ScheduleExecution[];
            return execs.map((e) => ({ ...e, scheduleName: s.name }));
          }),
        );
        for (const list of results) all.push(...list);
      }
      all.sort((a, b) => new Date(b.triggeredAt).getTime() - new Date(a.triggeredAt).getTime());
      return all.slice(0, 50);
    },
    enabled: !!schedulesQuery.data,
  });

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["schedules"] });
  };

  const handleOpenCreateFromTemplate = (tpl: ScheduleTemplate) => {
    setDialog({
      mode: "create",
      scheduleId: null,
      templateId: tpl.id,
      template: tpl,
      name: tpl.title,
      description: tpl.description,
      cronExpression: tpl.defaultCron,
      timezone: "Asia/Shanghai",
      inputContext: {},
      initialInputContext: {},
      initialEnabled: false,
      enabled: false,
    });
  };

  const handleOpenCreateManual = () => {
    if ((templatesQuery.data ?? []).length === 0) {
      templatesQuery.refetch();
      return;
    }
    setDialog({
      mode: "create",
      scheduleId: null,
      templateId: null,
      template: null,
      name: "",
      description: "",
      cronExpression: "0 9 * * *",
      timezone: "Asia/Shanghai",
      inputContext: {},
      initialInputContext: {},
      initialEnabled: false,
      enabled: false,
    });
  };

  const handleOpenEdit = (task: UserSchedule) => {
    const tpl = (templatesQuery.data ?? []).find((t) => t.workflowId === task.workflowId) ?? null;
    setDialog({
      mode: "edit",
      scheduleId: task.id,
      templateId: task.templateId ?? tpl?.id ?? null,
      template: tpl,
      name: task.name,
      description: task.description ?? "",
      cronExpression: task.cronExpression,
      timezone: task.timezone,
      inputContext: task.inputContext ?? {},
      initialInputContext: task.inputContext ?? {},
      initialEnabled: task.enabled,
      enabled: task.enabled,
    });
  };

  const patchSchedule = useMutation({
    mutationFn: async (input: { id: string; body: Record<string, unknown> }) => {
      const res = await fetch(`/api/schedules/${input.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input.body, confirm: true }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: refreshAll,
  });

  const triggerSchedule = useMutation({
    mutationFn: async (task: UserSchedule) => {
      const res = await fetch(`/api/schedules/${task.id}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: refreshAll,
  });

  const deleteSchedule = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/schedules/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error?.message ?? `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: refreshAll,
  });

  function setBusyFlag(id: string, value: boolean) {
    setBusy((s) => ({ ...s, [id]: value }));
  }

  const handleToggle = (task: UserSchedule) => {
    setBusyFlag(task.id, true);
    patchSchedule.mutate(
      { id: task.id, body: { enabled: !task.enabled } },
      { onSettled: () => setBusyFlag(task.id, false) },
    );
  };

  const handleDelete = (task: UserSchedule) => {
    if (!confirm(`确定删除「${task.name}」吗？此操作不可恢复。`)) return;
    setBusyFlag(task.id, true);
    deleteSchedule.mutate(task.id, { onSettled: () => setBusyFlag(task.id, false) });
  };

  const handleTrigger = (task: UserSchedule) => {
    setBusyFlag(task.id, true);
    triggerSchedule.mutate(task, { onSettled: () => setBusyFlag(task.id, false) });
  };

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="自动化"
          description="定时任务、执行历史与任务模板的统一控制面（仅展示真实可执行的工作流）"
          actions={
            <div className="flex items-center gap-2">
              <Link
                href="/workspace/chat?intent=create_automation"
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-border hover:bg-accent/40 transition-colors"
              >
                <Sparkles className="size-3.5" /> 在对话中创建
              </Link>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                onClick={handleOpenCreateManual}
              >
                <Plus className="size-3.5" /> 手动新建
              </button>
            </div>
          }
        />

        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)}>
          <TabsList>
            <TabsTrigger value="templates">
              <LayoutTemplate className="size-3.5" /> 任务模板
            </TabsTrigger>
            <TabsTrigger value="configured">
              <Timer className="size-3.5" /> 已配置
            </TabsTrigger>
            <TabsTrigger value="history">
              <History className="size-3.5" /> 执行历史
            </TabsTrigger>
          </TabsList>

          <TabsContent value="templates" className="mt-4">
            <TemplatesTab
              templates={templatesQuery.data ?? []}
              isLoading={templatesQuery.isLoading}
              isError={templatesQuery.isError}
              refetch={() => templatesQuery.refetch()}
              onUseTemplate={handleOpenCreateFromTemplate}
            />
          </TabsContent>

          <TabsContent value="configured" className="mt-4">
            <ConfiguredTab
              schedules={schedulesQuery.data ?? []}
              onEdit={handleOpenEdit}
              onToggle={handleToggle}
              onTrigger={handleTrigger}
              onDelete={handleDelete}
              busy={busy}
            />
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            <HistoryTab
              executions={executionsQuery.data ?? []}
              isLoading={executionsQuery.isLoading}
              isError={executionsQuery.isError}
              refetch={() => executionsQuery.refetch()}
              onReload={() => {
                schedulesQuery.refetch();
                executionsQuery.refetch();
              }}
            />
          </TabsContent>
        </Tabs>

        {dialog && (
          <DialogForSchedule
            state={dialog}
            templates={templatesQuery.data ?? []}
            onClose={() => setDialog(null)}
            onSaved={() => {
              setDialog(null);
              setActiveTab("configured");
              refreshAll();
            }}
          />
        )}
      </div>
    </PageTransition>
  );
}