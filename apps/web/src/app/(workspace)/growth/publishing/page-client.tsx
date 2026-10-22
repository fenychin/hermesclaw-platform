"use client";

/**
 * 【发布中心】（M4 / Prompt 6）
 *
 * PublishTask 全生命周期操作台：列表 / 状态筛选 / 发起审批（DRAFT → 三件套门禁 → READY + 审批点）/
 * 导出包（channel=export，审批通过后打包 zip 人工分发）/ 模拟发布三态注入（channel=mock，显式标注
 * MockPublisher）/ 状态流转（schedule / cancel / retry，状态机由后端流转表 fail-closed 把关）。
 * 自审隔离规则：审批动作在审批中心完成（管理员非发起人），本页只负责发起与流转。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Send,
  Loader2,
  RefreshCw,
  Plus,
  FileArchive,
  Rocket,
  XCircle,
  RotateCcw,
  ClipboardCheck,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { useUser } from "@/hooks/use-user";

interface PublishTask {
  id: string;
  title: string;
  caption: string;
  hashtags: string[];
  locale: string;
  channel: string;
  status: string;
  scheduledAt: string | null;
  coverAssetId: string | null;
  contentAssetIds: string[];
  scriptId: string | null;
  campaignId: string | null;
  approvalCheckpointId: string | null;
  approvalRevision: number;
  exportPackageUrl: string | null;
  externalReference: {
    provider?: string;
    receiptId?: string;
    postedUrl?: string;
    finishedAt?: string;
  } | null;
  failureReason:
    | { code?: string; message?: string }
    | Array<{ key: string; label: string; blocked?: boolean; detail?: string }>
    | null;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
}

interface ExportPackageRow {
  id: string;
  bundleUrl: string;
  sizeBytes: number;
  status: string;
  createdAt: string;
}

const STATUS_TABS = [
  { value: "ALL", label: "全部" },
  { value: "DRAFT", label: "草稿" },
  { value: "READY", label: "待发布" },
  { value: "SCHEDULED", label: "已排期" },
  { value: "PUBLISHED", label: "已发布" },
  { value: "FAILED", label: "失败" },
  { value: "CANCELLED", label: "已取消" },
];

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  DRAFT: { label: "草稿", className: "bg-accent/40 text-muted-foreground border-border" },
  READY: { label: "待发布（已过审批）", className: "bg-primary/10 text-primary border-primary/20" },
  SCHEDULED: { label: "已排期", className: "bg-info/10 text-info border-info/20" },
  PUBLISHED: { label: "已发布", className: "bg-success/15 text-success border-success/30" },
  FAILED: { label: "失败", className: "bg-danger/15 text-danger border-danger/30" },
  CANCELLED: { label: "已取消", className: "bg-accent text-hint border-border" },
};

const MOCK_OUTCOMES = [
  { value: "success", label: "成功" },
  { value: "failure", label: "失败（注入）" },
  { value: "timeout", label: "超时（注入）" },
];

async function publishingFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": useUser.getState().workspaceId,
      ...(init?.headers ?? {}),
    },
  });
  const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.success === false) {
    throw new Error(json.error ?? json.message ?? `HTTP ${res.status}`);
  }
  return json.data as T;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function PublishingClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const taskIdParam = searchParams?.get("taskId") ?? null;

  const [tasks, setTasks] = useState<PublishTask[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [hasFetchError, setHasFetchError] = useState(false);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(taskIdParam);
  const [exportPackages, setExportPackages] = useState<Record<string, ExportPackageRow[]>>({});
  const [mockOutcomeByTask, setMockOutcomeByTask] = useState<Record<string, string>>({});

  const [showCreate, setShowCreate] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [formTitle, setFormTitle] = useState("");
  const [formCaption, setFormCaption] = useState("");
  const [formHashtags, setFormHashtags] = useState("");
  const [formChannel, setFormChannel] = useState("export");

  const fetchTasks = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoading(true);
      try {
        const qs = statusFilter === "ALL" ? "" : `?status=${encodeURIComponent(statusFilter)}`;
        const data = await publishingFetch<{ tasks: PublishTask[] }>(`/api/growth/publishing${qs}`);
        setTasks(data.tasks);
        setHasFetchError(false);
      } catch (err) {
        setHasFetchError(true);
        if (!silent) {
          toast.error(`发布任务加载失败：${err instanceof Error ? err.message : "未知错误"}`);
        }
      } finally {
        setIsLoading(false);
      }
    },
    [statusFilter],
  );

  useEffect(() => {
    // async IIFE 边界：fetchTasks 的同步 setState 不在 effect 同步链上（React 文档
    // 数据获取范式），避免 react-hooks/set-state-in-effect 级联渲染告警
    void (async () => {
      await fetchTasks();
    })();
  }, [fetchTasks]);

  // taskIdParam 后续变化跟随（首渲染由 useState(taskIdParam) 初始化）：
  // React 官方 render-phase adjust 模式（渲染期比较上一渲染值并调整 state），
  // 避免 effect 内直接 setState（react-hooks/set-state-in-effect）。
  const [prevTaskIdParam, setPrevTaskIdParam] = useState(taskIdParam);
  if (taskIdParam !== prevTaskIdParam) {
    setPrevTaskIdParam(taskIdParam);
    if (taskIdParam) setExpandedId(taskIdParam);
  }

  const patchTask = (updated: PublishTask) => {
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  };

  const loadExportPackages = useCallback(async (taskId: string) => {
    try {
      const data = await publishingFetch<{ packages: ExportPackageRow[] }>(
        `/api/growth/publishing/${taskId}/export`,
      );
      setExportPackages((prev) => ({ ...prev, [taskId]: data.packages }));
    } catch (err) {
      toast.error(`导出包加载失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  }, []);

  const transitionTask = async (
    task: PublishTask,
    body: Record<string, unknown>,
    successMsg: string,
  ) => {
    setBusyId(task.id);
    const toastId = toast.loading("正在提交状态流转...");
    try {
      const data = await publishingFetch<{ task: PublishTask }>(
        `/api/growth/publishing/${task.id}/transition`,
        { method: "POST", body: JSON.stringify(body) },
      );
      patchTask(data.task);
      toast.success(successMsg, { id: toastId });
    } catch (err) {
      toast.error(`状态流转失败：${err instanceof Error ? err.message : "未知错误"}`, { id: toastId });
    } finally {
      setBusyId(null);
    }
  };

  const submitForApproval = async (task: PublishTask) => {
    setBusyId(task.id);
    const toastId = toast.loading("正在发起发布审批（执行三件套门禁快照）...");
    try {
      const data = await publishingFetch<{ task: PublishTask; checkpoint: { checkpointId: string } }>(
        `/api/growth/publishing/${task.id}/approval`,
        { method: "POST", body: JSON.stringify({}) },
      );
      patchTask(data.task);
      toast.success("审批已发起：发布任务进入待发布（READY），等待管理员审批", {
        id: toastId,
        description: `审批单 ${data.checkpoint.checkpointId}（发布审核须由他人审批，不可自审）`,
        action: {
          label: "前往审批中心",
          onClick: () =>
            router.push(`/approvals?checkpoint=${encodeURIComponent(data.checkpoint.checkpointId)}&returnTo=${encodeURIComponent('/growth/publishing')}`),
        },
        duration: 12000,
      });
    } catch (err) {
      toast.error(`发起审批失败：${err instanceof Error ? err.message : "未知错误"}`, {
        id: toastId,
        duration: 8000,
      });
    } finally {
      setBusyId(null);
    }
  };

  const createExport = async (task: PublishTask) => {
    setBusyId(task.id);
    const toastId = toast.loading("正在打包导出包（zip + manifest）...");
    try {
      const data = await publishingFetch<{ package: ExportPackageRow }>(
        `/api/growth/publishing/${task.id}/export`,
        { method: "POST", body: JSON.stringify({}) },
      );
      toast.success("导出包已生成，可下载后人工分发到目标渠道", {
        id: toastId,
        action: {
          label: "下载",
          onClick: () => window.open(data.package.bundleUrl, "_blank"),
        },
        duration: 12000,
      });
      await loadExportPackages(task.id);
      await fetchTasks(true);
    } catch (err) {
      toast.error(`导出包生成失败：${err instanceof Error ? err.message : "未知错误"}`, { id: toastId });
    } finally {
      setBusyId(null);
    }
  };

  const runMockPublish = async (task: PublishTask) => {
    const outcome = mockOutcomeByTask[task.id] ?? "success";
    setBusyId(task.id);
    const toastId = toast.loading(`正在提交模拟发布（provider=MockPublisher，outcome=${outcome}）...`);
    try {
      const data = await publishingFetch<{ task: PublishTask }>(
        `/api/growth/publishing/${task.id}/mock-publish`,
        { method: "POST", body: JSON.stringify({ outcome }) },
      );
      patchTask(data.task);
      if (data.task.status === "PUBLISHED") {
        toast.success("模拟发布成功（MockPublisher 回执已落库）", { id: toastId, duration: 8000 });
      } else {
        toast.error("模拟发布失败（失败路径演示：可经「重试」恢复到已排期）", {
          id: toastId,
          duration: 8000,
        });
      }
    } catch (err) {
      toast.error(`模拟发布失败：${err instanceof Error ? err.message : "未知错误"}`, { id: toastId });
    } finally {
      setBusyId(null);
    }
  };

  const createTask = async () => {
    if (!formTitle.trim()) {
      toast.error("请填写发布标题");
      return;
    }
    setIsCreating(true);
    try {
      await publishingFetch<{ task: PublishTask }>("/api/growth/publishing", {
        method: "POST",
        body: JSON.stringify({
          title: formTitle.trim(),
          caption: formCaption,
          hashtags: formHashtags
            .split(/[,，#\s]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          channel: formChannel,
        }),
      });
      toast.success("发布任务已创建（DRAFT），可发起审批");
      setShowCreate(false);
      setFormTitle("");
      setFormCaption("");
      setFormHashtags("");
      await fetchTasks(true);
    } catch (err) {
      toast.error(`创建失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setIsCreating(false);
    }
  };

  const pendingCount = tasks.filter((t) => t.status === "DRAFT" || t.status === "READY").length;

  return (
    <PageTransition>
      <div className="p-6 max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <PageHeader
            title="发布中心"
            description="发布任务全生命周期：发起审批 → 审批通过 → 导出包分发 / 模拟发布（MVP 不直连真实渠道）"
          />
          <div className="self-start md:self-auto flex items-center gap-2.5">
            <button
              onClick={() => setShowCreate((p) => !p)}
              className="bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold px-4 py-2 rounded-lg flex items-center gap-1.5 transition-colors"
            >
              <Plus className="size-3.5" /> 新建发布任务
            </button>
          </div>
        </div>

        {taskIdParam && (
          <div className="flex items-center gap-2 bg-info/10 border border-info/20 text-info rounded-lg px-4 py-2.5 text-xs font-medium">
            <AlertCircle className="size-3.5 shrink-0" />
            已从审批中心跳转：下方已定位关联发布任务
          </div>
        )}

        {/* 新建表单 */}
        {showCreate && (
          <div className="bg-card border border-border rounded-lg p-5 space-y-4">
            <div className="text-sm font-semibold text-foreground">新建发布任务（DRAFT）</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  标题 <span className="text-danger">*</span>
                </label>
                <input
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="例如：宠物自动喂食器开箱短视频"
                  className="w-full bg-card border border-border focus:border-primary rounded-lg px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">发布渠道</label>
                <select
                  value={formChannel}
                  onChange={(e) => setFormChannel(e.target.value)}
                  className="w-full bg-card border border-border focus:border-primary rounded-lg px-3 py-2 text-xs text-foreground outline-none"
                >
                  <option value="export">export — 导出包人工分发（安全默认）</option>
                  <option value="mock">mock — 模拟发布（演示回执链路）</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">文案（caption）</label>
              <textarea
                rows={3}
                value={formCaption}
                onChange={(e) => setFormCaption(e.target.value)}
                placeholder="发布正文，最长 4000 字"
                className="w-full bg-card border border-border focus:border-primary rounded-lg p-3 text-xs text-foreground placeholder:text-muted-foreground outline-none resize-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">话题标签（逗号分隔）</label>
              <input
                value={formHashtags}
                onChange={(e) => setFormHashtags(e.target.value)}
                placeholder="pets, gadget, review"
                className="w-full bg-card border border-border focus:border-primary rounded-lg px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 text-xs">
              <button
                onClick={() => setShowCreate(false)}
                className="bg-card hover:bg-accent border border-border text-foreground px-4 py-2 rounded-lg font-medium transition-colors"
              >
                取消
              </button>
              <button
                disabled={isCreating || !formTitle.trim()}
                onClick={createTask}
                className="bg-primary hover:bg-primary/90 text-primary-foreground px-4 py-2 rounded-lg font-semibold transition-colors disabled:opacity-50 flex items-center gap-1.5"
              >
                {isCreating && <Loader2 className="size-3.5 animate-spin" />} 创建任务
              </button>
            </div>
          </div>
        )}

        {/* 状态筛选 tabs */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex gap-1.5 flex-wrap">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.value}
                onClick={() => setStatusFilter(tab.value)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors",
                  statusFilter === tab.value
                    ? "bg-primary/10 text-primary border border-primary/20 font-semibold"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent/30 border border-transparent",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => fetchTasks(true)}
            className="text-muted-foreground hover:text-foreground p-1.5 rounded-lg hover:bg-accent/30 transition-all flex items-center gap-1 text-xs"
            title="手动刷新"
          >
            <RefreshCw className="size-3.5" /> 刷新
          </button>
        </div>

        {/* 列表 */}
        {isLoading ? (
          <div className="grid grid-cols-1 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-32 bg-accent/30 rounded-lg animate-pulse border border-border/40" />
            ))}
          </div>
        ) : hasFetchError ? (
          <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded-lg bg-card/10 text-center">
            <AlertCircle className="size-10 text-danger opacity-80 mb-3" />
            <h3 className="text-sm font-semibold text-foreground">数据加载失败</h3>
            <p className="text-xs text-muted-foreground mt-1 mb-4">网络请求或接口调用时遇到异常，请重试</p>
            <button
              onClick={() => fetchTasks()}
              className="bg-primary hover:bg-primary/95 text-primary-foreground text-xs font-semibold px-4 py-2 rounded-md transition-all flex items-center gap-1.5"
            >
              <RefreshCw className="size-3.5" /> 点击重试
            </button>
          </div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded-lg bg-card/10 text-center">
            <Send className="size-10 text-muted-foreground opacity-50 mb-3" />
            <h3 className="text-sm font-semibold text-foreground">
              {statusFilter === "ALL" ? "暂无发布任务" : `暂无 ${STATUS_BADGE[statusFilter]?.label ?? statusFilter} 状态的任务`}
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              新建发布任务并发起审批，审批通过后可导出分发或模拟发布
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {tasks.map((task) => {
              const isExpanded = expandedId === task.id;
              const badge = STATUS_BADGE[task.status] ?? {
                label: task.status,
                className: "bg-accent text-hint border-border",
              };
              const isBusy = busyId === task.id;
              const mockOutcome = mockOutcomeByTask[task.id] ?? "success";

              return (
                <div
                  key={task.id}
                  className={cn(
                    "bg-card border border-border rounded-lg p-5 overflow-hidden transition-all flex flex-col space-y-4",
                    taskIdParam === task.id && "border-primary/40 ring-1 ring-primary/20",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-foreground text-sm font-semibold">{task.title}</span>
                        <span className={cn("text-[10px] px-2 py-0.5 rounded-full font-bold border", badge.className)}>
                          {badge.label}
                        </span>
                        <span className="bg-accent/40 text-muted-foreground border border-border text-[10px] px-2 py-0.5 rounded-full font-bold uppercase">
                          {task.channel}
                        </span>
                        <span className="text-[10px] text-hint">rev.{task.approvalRevision}</span>
                      </div>
                      {task.caption && (
                        <p className="text-muted-foreground text-xs mt-1 leading-relaxed line-clamp-2">{task.caption}</p>
                      )}
                      {task.hashtags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {task.hashtags.slice(0, 6).map((tag) => (
                            <span key={tag} className="text-[10px] text-info bg-info/10 px-1.5 py-0.5 rounded">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => {
                        const next = isExpanded ? null : task.id;
                        setExpandedId(next);
                        if (next && task.status !== "DRAFT") loadExportPackages(task.id);
                      }}
                      className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1.5 p-1 rounded-lg transition-colors shrink-0"
                    >
                      {isExpanded ? (
                        <>收起详情 <ChevronUp className="size-3.5" /></>
                      ) : (
                        <>展开详情 <ChevronDown className="size-3.5" /></>
                      )}
                    </button>
                  </div>

                  {task.status === "FAILED" && task.failureReason && (
                    <div className="bg-danger/5 border border-danger/20 rounded-lg p-3 text-xs space-y-1">
                      <div className="font-bold text-danger flex items-center gap-1.5">
                        <XCircle className="size-3.5" /> 发布失败原因（结构化回执）
                      </div>
                      {Array.isArray(task.failureReason) ? (
                        task.failureReason.map((item) => (
                          <div key={item.key} className="text-muted-foreground">
                            <span className="text-foreground font-medium">{item.label}</span>
                            {item.detail && <span>：{item.detail}</span>}
                          </div>
                        ))
                      ) : (
                        <div className="text-muted-foreground break-all">
                          {task.failureReason.code && (
                            <span className="font-mono text-danger mr-2">{task.failureReason.code}</span>
                          )}
                          {task.failureReason.message ?? "-"}
                        </div>
                      )}
                    </div>
                  )}

                  {task.status === "PUBLISHED" && task.externalReference && (
                    <div className="bg-success/5 border border-success/20 rounded-lg p-3 text-xs space-y-1">
                      <div className="font-bold text-success">发布回执（provider：{task.externalReference.provider ?? "-"}）</div>
                      <div className="text-muted-foreground break-all">
                        回执号：{task.externalReference.receiptId ?? "-"}
                      </div>
                      {task.externalReference.postedUrl && (
                        <a
                          href={task.externalReference.postedUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline font-medium inline-flex items-center gap-1"
                        >
                          {task.externalReference.postedUrl} <ExternalLink className="size-3" />
                        </a>
                      )}
                    </div>
                  )}

                  {/* 操作栏：状态机驱动（流转合法性由后端流转表 fail-closed 把关） */}
                  <div className="border-t border-border/40 pt-3 flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      {task.status === "DRAFT" && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => submitForApproval(task)}
                            className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                          >
                            {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ClipboardCheck className="size-3.5" />}
                            发起审批
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => transitionTask(task, { action: "cancel" }, "已取消该发布任务")}
                            className="bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                          >
                            <XCircle className="size-3.5" /> 取消任务
                          </button>
                        </>
                      )}
                      {task.status === "READY" && task.channel === "export" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => createExport(task)}
                          className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                        >
                          {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <FileArchive className="size-3.5" />}
                          生成导出包
                        </button>
                      )}
                      {(task.status === "READY" || task.status === "SCHEDULED") && task.channel === "mock" && (
                        <>
                          <select
                            value={mockOutcome}
                            onChange={(e) =>
                              setMockOutcomeByTask((prev) => ({ ...prev, [task.id]: e.target.value }))
                            }
                            className="bg-card border border-border rounded-md px-2 py-1.5 text-xs text-foreground outline-none min-h-[32px]"
                          >
                            {MOCK_OUTCOMES.map((o) => (
                              <option key={o.value} value={o.value}>
                                回执注入：{o.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runMockPublish(task)}
                            className="bg-warning hover:bg-warning/90 text-warning-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                          >
                            {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Rocket className="size-3.5" />}
                            模拟发布
                          </button>
                        </>
                      )}
                      {(task.status === "READY" || task.status === "SCHEDULED") && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => transitionTask(task, { action: "cancel" }, "已取消该发布任务")}
                          className="bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                        >
                          <XCircle className="size-3.5" /> 取消
                        </button>
                      )}
                      {task.status === "FAILED" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            transitionTask(task, { action: "retry" }, "已重试：任务回到已排期（SCHEDULED）")
                          }
                          className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]"
                        >
                          {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
                          重试（第 {task.retryCount + 1} 次）
                        </button>
                      )}
                      {task.exportPackageUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            if (task.exportPackageUrl) window.open(task.exportPackageUrl, "_blank");
                          }}
                          className="bg-card hover:bg-accent border border-border text-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors min-h-[32px]"
                        >
                          <Download className="size-3.5" /> 下载最新导出包
                        </button>
                      )}
                      {task.status === "PUBLISHED" && (
                        <span className="text-[10px] text-hint flex items-center gap-1">
                          终态：已发布，回执见上方
                        </span>
                      )}
                      {task.status === "CANCELLED" && (
                        <span className="text-[10px] text-hint">终态：已取消（如需重发请新建任务）</span>
                      )}
                    </div>
                    <span className="text-[10px] text-hint">
                      更新于 {new Date(task.updatedAt).toLocaleString()}
                    </span>
                  </div>

                  {/* 详情 */}
                  {isExpanded && (
                    <div className="bg-accent/10 border border-border/50 rounded-lg p-4 space-y-3.5 text-xs text-muted-foreground">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <span className="text-hint">任务 ID：</span>
                          <div className="font-mono text-[11px] text-foreground break-all select-all">{task.id}</div>
                        </div>
                        <div className="space-y-1">
                          <span className="text-hint">审批点：</span>
                          {task.approvalCheckpointId ? (
                            <Link
                              href={`/approvals?checkpoint=${encodeURIComponent(task.approvalCheckpointId)}&returnTo=${encodeURIComponent('/growth/publishing')}`}
                              className="font-mono text-[11px] text-primary hover:underline break-all inline-flex items-center gap-1"
                            >
                              {task.approvalCheckpointId} <ExternalLink className="size-3 shrink-0" />
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">未发起（DRAFT 状态先点「发起审批」）</span>
                          )}
                        </div>
                        <div className="space-y-1">
                          <span className="text-hint">计划发布时间：</span>
                          <div className="text-foreground">
                            {task.scheduledAt ? new Date(task.scheduledAt).toLocaleString() : "未排期"}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <span className="text-hint">关联脚本 / 活动：</span>
                          <div className="font-mono text-[11px] text-foreground break-all">
                            {task.scriptId ?? "—"} / {task.campaignId ?? "—"}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <span className="text-hint">内容素材数：</span>
                          <div className="text-foreground">
                            {task.contentAssetIds.length} 项{task.coverAssetId ? "（含封面）" : ""}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <span className="text-hint">语言 / 渠道：</span>
                          <div className="text-foreground">
                            {task.locale} / {task.channel}
                          </div>
                        </div>
                      </div>

                      {task.status !== "DRAFT" && (
                        <div className="space-y-2 border-t border-border/30 pt-3">
                          <span className="text-hint">导出包历史：</span>
                          {(exportPackages[task.id] ?? []).length === 0 ? (
                            <div className="text-muted-foreground">
                              暂无导出包（channel=export 任务在审批通过后点「生成导出包」）
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {(exportPackages[task.id] ?? []).map((pkg) => (
                                <div
                                  key={pkg.id}
                                  className="flex items-center justify-between gap-3 bg-card border border-border/40 rounded-lg px-3 py-2"
                                >
                                  <div className="min-w-0">
                                    <div className="font-mono text-[11px] text-foreground break-all">{pkg.id}</div>
                                    <div className="text-[10px] text-hint">
                                      {formatBytes(pkg.sizeBytes)} · {new Date(pkg.createdAt).toLocaleString()} · {pkg.status}
                                    </div>
                                  </div>
                                  <a
                                    href={pkg.bundleUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="shrink-0 text-primary hover:text-primary/80 text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    下载 <Download className="size-3" />
                                  </a>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className="text-[10px] text-hint text-center">
          待处理（草稿 + 待发布）共 {pendingCount} 项 · MVP 阶段不直连真实社交渠道：export 渠道走导出包人工分发，mock 渠道由 MockPublisher 演示回执链路
        </p>
      </div>
    </PageTransition>
  );
}
