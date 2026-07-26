"use client";

import { useState, useEffect } from "react";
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
  // v3.00.18.04-beta: 新增表单控件所需 icon
  Crosshair,
  Mail,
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
import { fetchWithWorkspace } from "@/lib/api-client";

// ============================================================
// 类型定义（与 /api/schedules 返回对齐，系统边界字段允许 null）
// ============================================================

interface UserSchedule {
  id: string;
  name: string;
  description: string | null;
  cronExpression: string;
  targetWorkflowTemplateId: string | null;
  templateId: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================
// 工具函数
// ============================================================

/** 简单人类可读 cron 转换 */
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
// 任务模板类型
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
  /** 模板来源：static=8张系统模板，ai_generated=对话中创建的待确认模板 */
  source?: "static" | "ai_generated";
  /** AI 生成的模板关联的 UserSchedule ID，用于确认启用 */
  scheduleId?: string;
}

// ============================================================
// Dialog 状态
// ============================================================

interface CreateDialogState {
  open: boolean;
  templateId: string | null;
  scheduleId: string | null; // 编辑模式
  name: string;
  cronExpression: string;
  description: string;
  /** 手动新建时用户选择的模板 ID（独立于 templateId，避免与模板快速创建混淆） */
  selectedTemplateId: string | null;
  // v3.00.18.04-beta: 新增字段,支持品牌关键词与通知通道配置
  brandKeywords?: string | null;
  notifyChannels?: string[] | null;
}

const EMPTY_DIALOG: CreateDialogState = {
  open: false,
  templateId: null,
  scheduleId: null,
  name: "",
  cronExpression: "0 9 * * *",
  description: "",
  selectedTemplateId: null,
  brandKeywords: null,
  notifyChannels: ["email"],
};

// ============================================================
// 创建/编辑 Dialog（模板使用 + 手动新建 + 编辑共用）
// ============================================================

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
  const [desc, setDesc] = useState(state.description);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 手动新建时用户选择的模板（独立于 state.templateId）
  const [manualTemplateId, setManualTemplateId] = useState<string | null>(state.selectedTemplateId);
  // v3.00.18.04-beta: 品牌关键词与通知通道
  const [brandKeywords, setBrandKeywords] = useState<string>(state.brandKeywords ?? "");
  const [notifyChannels, setNotifyChannels] = useState<string[]>(state.notifyChannels ?? ["email"]);

  // 当 state 变化时同步内部状态（编辑模式切换 + 手动新建数据链闭环）
  useEffect(() => {
    setName(state.name);
    setCron(state.cronExpression);
    setDesc(state.description);
    setError(null);
    setManualTemplateId(state.selectedTemplateId);
    setBrandKeywords(state.brandKeywords ?? "");
    setNotifyChannels(state.notifyChannels ?? ["email"]);
  }, [state.open, state.scheduleId, state.name, state.cronExpression, state.description, state.selectedTemplateId, state.brandKeywords, state.notifyChannels]);

  // 加载可用模板列表（用于手动新建时的模板选择器）
  const [availableTemplates, setAvailableTemplates] = useState<AutomationTemplate[]>([]);
  useEffect(() => {
    if (!state.open) return;
    fetchWithWorkspace("/api/schedules/templates")
      .then((r) => r.json())
      .then((body) => setAvailableTemplates(body.data?.templates ?? []))
      .catch(() => setAvailableTemplates([]));
  }, [state.open]);

  const isEditMode = !!state.scheduleId;
  // 模板来源：优先 state.templateId（从模板 tab 点击），其次 manualTemplateId（手动选择）
  const effectiveTemplateId = state.templateId || manualTemplateId;

  const cronPresets = [
    { label: "每天 09:00", value: "0 9 * * *" },
    { label: "每天 20:00", value: "0 20 * * *" },
    { label: "每周一 10:00", value: "0 10 * * 1" },
    { label: "工作日 08:00", value: "0 8 * * 1-5" },
    { label: "每小时", value: "0 * * * *" },
  ];

  // 选中模板时自动预填名称、cron、描述
  const handleTemplateSelect = (tplId: string | null) => {
    setManualTemplateId(tplId);
    if (tplId) {
      const tpl = availableTemplates.find((t) => t.id === tplId);
      if (tpl) {
        setName(tpl.title);
        setCron(tpl.defaultCron);
        setDesc(tpl.description);
      }
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("任务名称不能为空");
      return;
    }
    if (!cron.trim()) {
      setError("触发时间不能为空");
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        cronExpression: cron.trim(),
        description: desc.trim() || null,
        confirm: true,
      };
      // 传入模板 ID（优先 state.templateId，其次手动选择的模板）
      if (effectiveTemplateId) {
        body.templateId = effectiveTemplateId;
      }
      // v3.00.18.04-beta: 传入品牌关键词与通知通道
      if (brandKeywords.trim()) {
        body.brandKeywords = brandKeywords.trim();
      }
      if (notifyChannels.length > 0) {
        body.notifyChannels = notifyChannels;
      }

      let res: Response;
      if (isEditMode) {
        // 编辑模式 → PATCH
        res = await fetchWithWorkspace(`/api/schedules/${state.scheduleId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } else {
        // 创建模式 → POST
        res = await fetchWithWorkspace("/api/schedules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message ?? `HTTP ${res.status}`);
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message ?? "保存失败");
    } finally {
      setIsSaving(false);
    }
  };

  const selectedTemplate = effectiveTemplateId
    ? availableTemplates.find((t) => t.id === effectiveTemplateId)
    : null;

  const dialogTitle = isEditMode
    ? "编辑定时任务"
    : state.templateId
      ? "新建自动化任务"
      : "手动新建定时任务";

  const dialogDesc = isEditMode
    ? "修改任务名称、触发时间与描述"
    : state.templateId
      ? `基于「${state.name}」模板创建，可修改名称、触发时间与描述`
      : "选择任务模板并配置定时规则，系统将按计划自动搜索并生成摘要";

  return (
    <Dialog open={state.open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>{dialogDesc}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* 模板选择器（仅在创建模式且非模板卡点击时显示） */}
          {!isEditMode && !state.templateId && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                <span className="inline-flex items-center gap-1">
                  <LayoutTemplate className="size-3" />
                  任务模板
                </span>
              </label>
              <select
                value={manualTemplateId ?? ""}
                onChange={(e) => handleTemplateSelect(e.target.value || null)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
              >
                <option value="">无模板（仅定时记录）</option>
                {availableTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.title}
                  </option>
                ))}
              </select>
              {selectedTemplate && (
                <p className="text-[10px] text-muted-foreground mt-1">
                  选择模板后，触发时将自动执行全网搜索 + AI 摘要生成
                </p>
              )}
              {!selectedTemplate && (
                <p className="text-[10px] text-muted-foreground mt-1">
                  不选择模板时，触发后将使用任务描述调用 AI 生成执行结果
                </p>
              )}
            </div>
          )}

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

          {/* 描述 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <span className="inline-flex items-center gap-1">
                <FileText className="size-3" />
                任务描述
              </span>
            </label>
            <textarea
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="描述这个定时任务要做什么（可选）"
              rows={3}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50 resize-none"
            />
          </div>

          {/* 触发时间 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">触发时间</label>
            <select
              value={cronPresets.find((p) => p.value === cron)?.value ?? ""}
              onChange={(e) => setCron(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
            >
              {cronPresets.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
              <option value="custom">自定义…</option>
            </select>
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
              Cron：<code className="font-mono bg-muted/30 px-1 py-0.5 rounded">{cron}</code>
              <span className="ml-1">· {humanizeCron(cron)}</span>
            </p>
          </div>

          {/* 模板信息（仅模板创建时显示） */}
          {state.templateId && !isEditMode && (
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

          {/* v3.00.18.04-beta: 品牌关键词输入(模板有 placeholder 时显示) */}
          {(() => {
            const tplForPlaceholder = effectiveTemplateId
              ? availableTemplates.find((t) => t.id === effectiveTemplateId)
              : null;
            // 从模板 manifest 读取 brandKeywordsPlaceholder(后端模板扩展字段)
            // 注意:前端 AutomationTemplate 类型未声明 brandKeywordsPlaceholder,通过 (t as any) 访问
            const placeholder = (tplForPlaceholder as any)?.brandKeywordsPlaceholder ?? null;
            if (!placeholder) return null;
            return (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Crosshair className="size-3" />
                    品牌关键词 <span className="text-danger">*</span>
                  </span>
                </label>
                <input
                  type="text"
                  value={brandKeywords}
                  onChange={(e) => setBrandKeywords(e.target.value)}
                  placeholder={placeholder}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
                />
                <p className="text-[10px] text-muted-foreground mt-1">
                  任务执行时将以该关键词为查询词,调用深度研究服务生成报告
                </p>
              </div>
            );
          })()}

          {/* v3.00.18.04-beta: 通知通道多选 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <span className="inline-flex items-center gap-1">
                <Mail className="size-3" />
                结果通知渠道
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              {[
                { value: "email", label: "邮件", desc: "发送到 owner 邮箱" },
                { value: "webhook", label: "Webhook", desc: "HTTP POST 到工作区配置的 webhookUrl" },
                { value: "feishu", label: "飞书", desc: "机器人推送" },
                { value: "wecom", label: "企业微信", desc: "机器人推送" },
              ].map((ch) => {
                const checked = notifyChannels.includes(ch.value);
                return (
                  <label
                    key={ch.value}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? "border-primary bg-primary/5 text-primary"
                        : "border-border text-muted-foreground hover:bg-accent/40"
                    }`}
                    title={ch.desc}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setNotifyChannels((prev) => [...new Set([...prev, ch.value])]);
                        } else {
                          setNotifyChannels((prev) => prev.filter((c) => c !== ch.value));
                        }
                      }}
                      className="size-3 rounded border-border"
                    />
                    {ch.label}
                  </label>
                );
              })}
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              任务执行成功/失败时通过勾选渠道推送结果。默认邮件通知 workspace owner。
            </p>
          </div>

          {/* v3.00.18.04-beta: 执行说明(模板有 executionHint 时显示) */}
          {(() => {
            const tplForHint = effectiveTemplateId
              ? availableTemplates.find((t) => t.id === effectiveTemplateId)
              : null;
            const hint = (tplForHint as any)?.executionHint ?? null;
            if (!hint) return null;
            return (
              <div className="rounded-lg border border-primary/20 bg-primary/5 p-3">
                <div className="flex items-start gap-2 text-xs text-foreground">
                  <Sparkles className="size-3.5 text-primary shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium mb-1">执行说明</p>
                    <p className="text-muted-foreground leading-relaxed">{hint}</p>
                  </div>
                </div>
              </div>
            );
          })()}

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
            disabled={isSaving || !name.trim()}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                {isEditMode ? "保存中…" : "创建中…"}
              </>
            ) : (
              <>
                <Check className="size-3" />
                {isEditMode ? "保存" : "创建"}
              </>
            )}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
    queryClient.invalidateQueries({ queryKey: ["schedules", "templates"] });
    // 创建成功后自动切换到"已配置" tab，让用户立即看到新任务
    setActiveTab("configured");
  };

  /** AI 生成的模板：直接确认启用（PATCH enabled=true），跳过对话框 */
  const handleConfirmAiTemplate = async (tpl: AutomationTemplate) => {
    if (!tpl.scheduleId) return;
    try {
      const res = await fetchWithWorkspace(`/api/schedules/${tpl.scheduleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, confirm: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message ?? `HTTP ${res.status}`);
      }
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      queryClient.invalidateQueries({ queryKey: ["schedules", "templates"] });
      setActiveTab("configured");
    } catch (err: any) {
      // 静默失败，用户可以重试
      console.error("确认AI模板失败:", err);
    }
  };

  const openManualCreate = () => {
    setDialog({
      open: true,
      templateId: null,
      scheduleId: null,
      name: "",
      cronExpression: "0 9 * * *",
      description: "",
      selectedTemplateId: null,
    });
  };

  const openEditDialog = (task: UserSchedule) => {
    setDialog({
      open: true,
      templateId: null,
      scheduleId: task.id,
      name: task.name,
      cronExpression: task.cronExpression,
      description: task.description ?? "",
      selectedTemplateId: null,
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
            <TemplatesTab
              onUseTemplate={(tpl) => {
                if (tpl.source === "ai_generated") {
                  handleConfirmAiTemplate(tpl);
                } else {
                  setDialog({
                    open: true,
                    templateId: tpl.id,
                    scheduleId: null,
                    name: tpl.title,
                    cronExpression: tpl.defaultCron,
                    description: tpl.description,
                    selectedTemplateId: null,
                  });
                }
              }}
            />
          </TabsContent>

          <TabsContent value="configured" className="mt-4">
            <ConfiguredTab onEdit={openEditDialog} />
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
// Tab 1: 任务模板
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
      const res = await fetchWithWorkspace("/api/schedules/templates");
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

  const aiTemplates = templates.filter((t) => t.source === "ai_generated");
  const staticTemplates = templates.filter((t) => t.source !== "ai_generated");

  return (
    <div>
      {/* AI 建议区 */}
      {aiTemplates.length > 0 && (
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <Sparkles className="size-4 text-amber-500" />
            <span className="text-sm font-semibold text-foreground">AI 建议</span>
            <span className="text-[10px] text-muted-foreground bg-muted/30 px-1.5 py-0.5 rounded">
              对话中生成，待你确认
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {aiTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="border border-amber-500/30 rounded-xl bg-amber-500/[0.02] p-4 hover:border-amber-500/50 transition-all group"
              >
                <div className="flex items-start gap-3">
                  <div className="bg-amber-500/10 rounded-lg p-2 shrink-0">
                    <Sparkles className="size-4 text-amber-500" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground truncate">
                        {tpl.title}
                      </h3>
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 border border-amber-500/20">
                        待确认
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                      {tpl.description}
                    </p>
                    <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
                      <Clock className="size-3" />
                      <code className="font-mono bg-muted/30 px-1.5 py-0.5 rounded">
                        {tpl.defaultCron}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => onUseTemplate(tpl)}
                      className="mt-3 w-full inline-flex items-center justify-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-white hover:bg-amber-600 transition-colors"
                    >
                      <Check className="size-3" />
                      确认启用
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 系统模板区 */}
      <div className="mb-4 text-xs text-muted-foreground">
        点击「使用此模板」可快速创建定时任务
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {staticTemplates.map((tpl) => (
          <div
            key={tpl.id}
            className="border border-border rounded-xl bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group"
          >
            <div className="flex items-start gap-3">
              <div className="bg-primary/10 rounded-lg p-2 shrink-0">
                <LayoutTemplate className="size-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground truncate cursor-pointer hover:text-primary transition-colors" title="点击查看详情">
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
// Tab 2: 已配置（支持编辑 + 立即运行 + 增强反馈）
// ============================================================

function ConfiguredTab({ onEdit }: { onEdit: (task: UserSchedule) => void }) {
  const queryClient = useQueryClient();
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);
  const [triggerResult, setTriggerResult] = useState<{
    id: string;
    success: boolean;
    executionId?: string;
    workflowRunId?: string;
    message: string;
    output?: string;
    triggeredAt?: string;
  } | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery<UserSchedule[]>({
    queryKey: ["schedules", "configured"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return body.data ?? [];
    },
    retry: 1,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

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
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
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
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
    },
  });

  // Trigger 立即运行 mutation（增强反馈）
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
      return res.json() as Promise<{
        data?: {
          executionId?: string;
          scheduleId?: string;
          status?: string;
          workflowRunId?: string;
          output?: string;
          triggeredAt?: string;
        };
      }>;
    },
    onSuccess: (resData, id) => {
      queryClient.invalidateQueries({ queryKey: ["schedules", "configured"] });
      queryClient.invalidateQueries({ queryKey: ["schedules", "executions"] });
      const d = resData?.data;
      const triggeredTime = d?.triggeredAt
        ? new Date(d.triggeredAt).toLocaleTimeString("zh-CN", { hour12: false })
        : new Date().toLocaleTimeString("zh-CN", { hour12: false });
      setTriggerResult({
        id,
        success: true,
        executionId: d?.executionId,
        workflowRunId: d?.workflowRunId,
        output: d?.output,
        message: d?.workflowRunId
          ? `✓ 已触发执行（WorkflowRun: ${d.workflowRunId.slice(0, 8)}...）`
          : d?.output
            ? "✓ 已触发执行并生成结果"
            : "✓ 已触发执行（记录模式，无关联 Workflow）",
        triggeredAt: triggeredTime,
      });
      // 延长显示时间到 8 秒
      setTimeout(() => setTriggerResult(null), 8000);
    },
    onError: (err: any, id) => {
      setTriggerResult({
        id,
        success: false,
        message: `✗ 触发失败：${err?.message ?? "未知错误"}`,
        triggeredAt: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      });
      setTimeout(() => setTriggerResult(null), 8000);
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
              "border border-border/50 rounded-xl bg-card p-4 flex items-start gap-3",
              !task.enabled && "opacity-60",
            )}
          >
            <div className="flex-1 min-w-0">
              {/* 标题行：点击标题编辑 + cron */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onEdit(task)}
                  className="text-sm font-semibold text-foreground hover:text-primary transition-colors inline-flex items-center gap-1 group/title"
                  title="点击编辑"
                >
                  {task.name}
                  <Pencil className="size-3 opacity-0 group-hover/title:opacity-60 transition-opacity" />
                </button>
                <code className="text-[10px] bg-muted/30 px-1.5 py-0.5 rounded font-mono">
                  {task.cronExpression}
                </code>
                <span className="text-[10px] text-muted-foreground">
                  · {humanizeCron(task.cronExpression)}
                </span>
              </div>
              {/* 描述 */}
              {task.description && (
                <p className="text-[11px] text-muted-foreground mt-1 line-clamp-1">
                  {task.description}
                </p>
              )}
              {/* 执行时间 */}
              <div className="text-[10px] text-muted-foreground mt-1 flex items-center gap-3">
                <span>上次执行：{formatTime(task.lastRunAt)}</span>
                <span>下次执行：{formatTime(task.nextRunAt)}</span>
              </div>
              {task.targetWorkflowTemplateId && (
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  关联 Workflow：{task.targetWorkflowTemplateId}
                </div>
              )}
              {/* 触发结果提示（增强） */}
              {isTriggered && (
                <div className="mt-1.5 space-y-1.5">
                  <div className={cn(
                    "text-[10px] flex items-center gap-1.5 rounded px-2 py-1",
                    triggerResult.success
                      ? "bg-success/10 text-success"
                      : "bg-danger/10 text-danger",
                  )}>
                    {triggerResult.success ? <Check className="size-3" /> : <AlertCircle className="size-3" />}
                    <span>{triggerResult.message}</span>
                    {triggerResult.executionId && (
                      <code className="font-mono opacity-70">#{triggerResult.executionId.slice(-6)}</code>
                    )}
                  </div>
                  {triggerResult.output && (
                    <div className="text-[10px] rounded px-2 py-1.5 bg-muted/30 text-foreground/80 leading-relaxed">
                      {triggerResult.output}
                    </div>
                  )}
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
              {/* 编辑按钮 */}
              <button
                type="button"
                onClick={() => onEdit(task)}
                className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-accent/40 text-muted-foreground hover:text-foreground transition-colors"
                title="编辑任务"
              >
                <Pencil className="size-4" />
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
  scheduleName?: string;
  triggeredAt: string;
  finishedAt: string | null;
  status: string;
  triggerType: string;
  workflowRunId: string | null;
  errorMessage: string | null;
  output: string | null;
}

function HistoryTab() {
  const [selectedExec, setSelectedExec] = useState<ScheduleExecutionSummary | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery<{
    executions: ScheduleExecutionSummary[];
    total: number;
  }>({
    queryKey: ["schedules", "executions"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/schedules");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const schedules: UserSchedule[] = body.data ?? [];

      const allExecutions: ScheduleExecutionSummary[] = [];
      const batchSize = 5;
      for (let i = 0; i < schedules.length; i += batchSize) {
        const batch = schedules.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (s) => {
            const r = await fetchWithWorkspace(`/api/schedules/${s.id}/executions?limit=5`);
            if (!r.ok) return [];
            const b = await r.json();
            const execs = (b.data?.executions ?? []) as ScheduleExecutionSummary[];
            // 注入 scheduleName 便于弹窗展示
            return execs.map((e) => ({ ...e, scheduleName: s.name }));
          }),
        );
        for (const list of results) {
          allExecutions.push(...list);
        }
      }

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
    <>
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
            <button
              key={exec.id}
              type="button"
              onClick={() => setSelectedExec(exec)}
              className="w-full text-left border border-border/50 rounded-xl bg-card p-3 flex items-start gap-3 hover:border-primary/30 hover:bg-primary/[0.02] transition-all group cursor-pointer"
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
                {exec.scheduleName && (
                  <div className="text-[10px] text-foreground/70 mt-0.5 font-medium">
                    {exec.scheduleName}
                  </div>
                )}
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
                {exec.output && (
                  <div className="text-[10px] mt-1 rounded px-2 py-1 bg-muted/30 text-foreground/80 leading-relaxed line-clamp-3">
                    {exec.output}
                  </div>
                )}
                <div className="text-[9px] text-muted-foreground mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  点击查看完整输出 →
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 执行详情弹窗 */}
      <Dialog open={!!selectedExec} onOpenChange={(open) => !open && setSelectedExec(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selectedExec?.scheduleName ?? "执行详情"}
            </DialogTitle>
            <DialogDescription>
              {selectedExec && (
                <span className="flex items-center gap-2 flex-wrap">
                  <ExecutionStatusBadge status={selectedExec.status} />
                  <span>{selectedExec.triggerType === "cron" ? "自动触发" : selectedExec.triggerType === "manual" ? "手动触发" : selectedExec.triggerType}</span>
                  <span>·</span>
                  <span>{formatTime(selectedExec.triggeredAt)}</span>
                  {selectedExec.finishedAt && (
                    <>
                      <span>→</span>
                      <span>{formatTime(selectedExec.finishedAt)}</span>
                    </>
                  )}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>

          {selectedExec && (
            <div className="space-y-3">
              {selectedExec.workflowRunId && (
                <div className="text-xs text-muted-foreground">
                  WorkflowRun: <code className="font-mono bg-muted/50 px-1.5 py-0.5 rounded">{selectedExec.workflowRunId}</code>
                </div>
              )}

              {selectedExec.errorMessage && (
                <div className="rounded-lg border border-danger/30 bg-danger/5 p-3">
                  <div className="text-xs font-semibold text-danger mb-1">错误信息</div>
                  <div className="text-xs text-danger/90 whitespace-pre-wrap break-words">
                    {selectedExec.errorMessage}
                  </div>
                </div>
              )}

              {selectedExec.output ? (
                <div>
                  <div className="text-xs font-semibold text-foreground mb-1.5">执行输出</div>
                  <div className="rounded-lg border border-border/50 bg-muted/20 p-3">
                    <pre className="text-xs text-foreground/90 whitespace-pre-wrap break-words leading-relaxed font-sans">
                      {selectedExec.output}
                    </pre>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-border/30 bg-muted/10 p-4 text-center text-xs text-muted-foreground">
                  本次执行无输出内容
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ExecutionStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    pending: "bg-muted/30 text-muted-foreground",
    running: "bg-primary/10 text-primary",
    success: "bg-success/10 text-success",
    failed: "bg-danger/10 text-danger",
    skipped: "bg-warning/10 text-warning",
  };
  const labels: Record<string, string> = {
    pending: "等待中",
    running: "执行中",
    success: "成功",
    failed: "失败",
    skipped: "跳过",
  };
  return (
    <span className={cn("text-[9px] font-bold px-1.5 py-0.5 rounded", styles[status] ?? styles.pending)}>
      {labels[status] ?? status}
    </span>
  );
}
