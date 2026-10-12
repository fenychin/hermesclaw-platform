"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Settings,
  Copy,
  Check,
  AlertCircle,
  Loader2,
  MapPin,
  User,
  Package,
  Clock,
  ChevronDown,
  ChevronRight,
  Shield,
  Zap,
  Activity,
  Code2,
  Network,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ProjectSettingsDialog } from "./project-settings-dialog";
import type { ProjectListItem } from "../_data/types";
import { fetchWithWorkspace } from "@/lib/api-client";

/** 后端 ActionReceipt 字段子集（对齐 GET /api/connectors/[id]/receipts） */
interface Receipt {
  receiptHash: string;
  taskId?: string;
  workflowRunId?: string;
  outcome: "success" | "failure";
  failureReason?: string | null;
  retryable?: boolean | null;
  durationMs?: number | null;
  executedAt?: string;
}

/** 后端 serializeProject 透传的扩展字段（不在 ProjectListItem 基类，抽屉按需读取）。 */
interface ProjectExtraFields {
  riskLevel?: string;
  automationLevel?: string;
  workflowRunCount?: number;
}

/** 类 ExecutionEvent 结构（对齐 GET /api/projects/[id]/events） */
interface ProjectEvent {
  eventId: string;
  taskId: string;
  workflowRunId: string;
  runtimeId: string;
  eventType: string;
  status: string;
  timestamp: string;
  payload: Record<string, unknown>;
  version: string;
}

interface ProjectDetailDrawerProps {
  project: ProjectListItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdate: (id: string, fields: Record<string, unknown>) => void;
  onDelete: (id: string) => void;
}

/** 截断哈希用于展示，保留前 8 + 后 4 字符 */
function truncateHash(hash: string): string {
  if (!hash) return "-";
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-4)}`;
}

function formatRelativeTime(dateStr?: string): string {
  if (!dateStr) return "-";
  const diff = Date.now() - new Date(dateStr).getTime();
  if (diff < 0) return new Date(dateStr).toLocaleString();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function ProjectDetailDrawer({
  project,
  open,
  onOpenChange,
  onUpdate,
  onDelete,
}: ProjectDetailDrawerProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  /** 执行记录 Tab 内子 Tab：receipts | events */
  const [execSubTab, setExecSubTab] = useState<"receipts" | "events" | "orchestration">("receipts");
  /** 事件流 payload 展开状态 */
  const [expandedPayloads, setExpandedPayloads] = useState<Set<string>>(new Set());

  // 项目级回执聚合查询：基于 /api/projects/[id]/receipts
  // 后端按 project.id → workflowRuns → ActionReceipt 聚合，天然支持多 connector
  const projectId = project?.id;
  const workflowRunCount = (project as (ProjectListItem & ProjectExtraFields) | null)?.workflowRunCount ?? 0;

  const { data: receiptsData, isLoading: receiptsLoading, isError: receiptsError } = useQuery({
    queryKey: ["project-receipts", projectId],
    queryFn: async (): Promise<Receipt[]> => {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/receipts?limit=20`);
      if (!res.ok) throw new Error("加载执行回执失败");
      const json = await res.json();
      return (json.data?.receipts || []) as Receipt[];
    },
    enabled: expanded && !!projectId,
    retry: 1,
  });

  // 项目级事件流查询：基于 /api/projects/[id]/events
  const {
    data: eventsData,
    isLoading: eventsLoading,
    isError: eventsError,
  } = useQuery({
    queryKey: ["project-events", projectId],
    queryFn: async (): Promise<{
      events: ProjectEvent[];
      workflowRunCount: number;
      hasStandardEvents: boolean;
    }> => {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/events?limit=50`);
      if (!res.ok) throw new Error("加载事件流失败");
      const body = await res.json();
      return body.data ?? body;
    },
    enabled: expanded && execSubTab === "events" && !!projectId,
    retry: 1,
  });

  const receipts = receiptsData ?? [];
  const eventsResult = eventsData ?? { events: [], workflowRunCount: 0, hasStandardEvents: false };

  const copyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(hash);
      setTimeout(() => setCopiedHash(null), 1500);
    } catch {
      /* 剪贴板不可用时静默失败 */
    }
  };

  const togglePayload = (eventId: string) => {
    setExpandedPayloads((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  };

  if (!project) return null;

  const riskLevel = (project as ProjectListItem & ProjectExtraFields).riskLevel;
  const automationLevel = (project as ProjectListItem & ProjectExtraFields).automationLevel;

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(o) => {
          onOpenChange(o);
          if (!o) {
            setExpanded(false);
          }
        }}
      >
        <SheetContent
          side="right"
          showCloseButton
          className="w-full sm:max-w-lg p-0 flex flex-col"
        >
          {/* 标题栏：项目名 + riskLevel/automationLevel 小色块（仅当数据存在时渲染） */}
          <SheetHeader className="border-b border-border px-5 py-4 flex flex-row items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <SheetTitle className="truncate text-base font-semibold">
                {project.name}
              </SheetTitle>
              <SheetDescription className="sr-only">
                项目空间详情与执行记录
              </SheetDescription>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {riskLevel && (
                <span
                  className={cn(
                    "rounded-md px-1.5 py-0.5 text-[10px] font-medium border",
                    riskLevel === "high" || riskLevel === "critical"
                      ? "bg-danger/10 text-danger border-danger/20"
                      : riskLevel === "medium"
                        ? "bg-warning/10 text-warning border-warning/20"
                        : "bg-muted/50 text-muted-foreground border-border",
                  )}
                >
                  {riskLevel === "high" ? "高风险" : riskLevel === "critical" ? "极高风险" : riskLevel === "medium" ? "中风险" : "低风险"}
                </span>
              )}
              {automationLevel && (
                <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 text-primary border border-primary/20 px-1.5 py-0.5 text-[10px] font-medium">
                  <Zap className="size-2.5" />
                  {automationLevel}
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setSettingsOpen(true)}
                title="空间设置"
              >
                <Settings className="size-3.5 mr-1" />
                设置
              </Button>
            </div>
          </SheetHeader>

          <Tabs defaultValue="overview" className="flex-1 flex flex-col min-h-0">
            <TabsList variant="line" className="px-5 pt-3 border-b border-border">
              <TabsTrigger value="overview">概览</TabsTrigger>
              <TabsTrigger value="exec">执行记录</TabsTrigger>
            </TabsList>

            {/* 概览 Tab：已有的客户/产品/负责人信息 */}
            <TabsContent value="overview" className="flex-1 overflow-y-auto p-5 m-0">
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-semibold text-foreground mb-2">项目描述</p>
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    {project.description || "暂无描述"}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {project.relatedClient && (
                    <div className="bg-card border border-border rounded-lg p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <User className="size-3" />
                        关联客户
                      </div>
                      <p className="text-sm text-foreground truncate">{project.relatedClient}</p>
                    </div>
                  )}
                  {project.country && (
                    <div className="bg-card border border-border rounded-lg p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <MapPin className="size-3" />
                        目标国家
                      </div>
                      <p className="text-sm text-foreground truncate">{project.country}</p>
                    </div>
                  )}
                  {project.productLine && (
                    <div className="bg-card border border-border rounded-lg p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <Package className="size-3" />
                        产品线
                      </div>
                      <p className="text-sm text-foreground truncate">{project.productLine}</p>
                    </div>
                  )}
                  <div className="bg-card border border-border rounded-lg p-3">
                    <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                      <Clock className="size-3" />
                      更新时间
                    </div>
                    <p className="text-sm text-foreground truncate">{formatRelativeTime(project.updatedAt)}</p>
                  </div>
                </div>

                <div>
                  <p className="text-xs font-semibold text-foreground mb-2">关联智能体</p>
                  {project.agents.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {project.agents.map((a) => (
                        <div
                          key={a.id}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs",
                            a.avatarColor,
                          )}
                        >
                          <span className="size-4 rounded-full bg-white/20 flex items-center justify-center text-[9px] font-bold">
                            {a.name.charAt(0)}
                          </span>
                          {a.name}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-hint text-xs italic">无关联智能体</p>
                  )}
                </div>
              </div>
            </TabsContent>

            {/* 执行记录 Tab：默认折叠摘要，展开后显示子 Tab（回执 / 事件流） */}
            <TabsContent value="exec" className="flex-1 overflow-y-auto p-5 m-0">
              {/* 摘要（始终展示） */}
              <div className="bg-card border border-border rounded-lg p-3 mb-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">执行摘要</span>
                  <button
                    type="button"
                    onClick={() => setExpanded((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    {expanded ? (
                      <><ChevronDown className="size-3" />收起</>
                    ) : (
                      <><ChevronRight className="size-3" />展开详情</>
                    )}
                  </button>
                </div>
                <p className="text-sm text-foreground mt-1.5">
                  {workflowRunCount > 0
                    ? `${workflowRunCount} 个工作流运行`
                    : "暂无工作流运行记录"}
                </p>
              </div>

              {/* 展开详情：子 Tab（回执 / 事件流） */}
              {expanded && (
                <div className="space-y-3">
                  {/* 子 Tab 切换 */}
                  <div className="flex gap-1 border-b border-border pb-2">
                    <button
                      type="button"
                      onClick={() => setExecSubTab("receipts")}
                      className={cn(
                        "px-3 py-1.5 text-xs font-medium rounded-t-lg transition-colors border-b-2 -mb-[9px]",
                        execSubTab === "receipts"
                          ? "text-brand border-brand"
                          : "text-muted-foreground border-transparent hover:text-foreground",
                      )}
                    >
                      <Shield className="size-3 inline mr-1 -mt-px" />
                      执行回执
                    </button>
                    <button
                      type="button"
                      onClick={() => setExecSubTab("events")}
                      className={cn(
                        "px-3 py-1.5 text-xs font-medium rounded-t-lg transition-colors border-b-2 -mb-[9px]",
                        execSubTab === "events"
                          ? "text-brand border-brand"
                          : "text-muted-foreground border-transparent hover:text-foreground",
                      )}
                    >
                      <Activity className="size-3 inline mr-1 -mt-px" />
                      实时事件流
                    </button>
                    <button
                      type="button"
                      onClick={() => setExecSubTab("orchestration")}
                      className={cn(
                        "px-3 py-1.5 text-xs font-medium rounded-t-lg transition-colors border-b-2 -mb-[9px]",
                        execSubTab === "orchestration"
                          ? "text-brand border-brand"
                          : "text-muted-foreground border-transparent hover:text-foreground",
                      )}
                    >
                      <Network className="size-3 inline mr-1 -mt-px" />
                      编排会话
                    </button>
                  </div>

                  {/* 回执子 Tab */}
                  {execSubTab === "receipts" && (
                    <div className="space-y-2">
                      {!projectId ? (
                        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-4">
                          <AlertCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
                          <div>
                            <p className="text-sm text-muted-foreground">执行数据暂不可用</p>
                            <p className="text-xs text-hint mt-1">
                              缺少项目 ID，无法查询关联工作流回执。
                            </p>
                          </div>
                        </div>
                      ) : receiptsLoading ? (
                        <div className="flex items-center justify-center py-6 gap-2 text-xs text-hint">
                          <Loader2 className="size-4 animate-spin" />
                          正在加载执行回执…
                        </div>
                      ) : receiptsError ? (
                        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4">
                          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
                          <div>
                            <p className="text-sm text-danger">执行回执加载失败</p>
                            <p className="text-xs text-hint mt-1">请稍后重试，或检查连接器状态。</p>
                          </div>
                        </div>
                      ) : receipts.length === 0 ? (
                        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-4">
                          <AlertCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
                          <p className="text-sm text-muted-foreground">暂无执行回执记录</p>
                        </div>
                      ) : (
                        receipts.map((r, i) => (
                          <div
                            key={`${r.receiptHash}-${i}`}
                            className="bg-card border border-border rounded-lg p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[10px] text-hint font-mono shrink-0">HASH</span>
                                <code className="text-xs text-foreground font-mono truncate">
                                  {truncateHash(r.receiptHash)}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => copyHash(r.receiptHash)}
                                  className="text-hint hover:text-primary shrink-0"
                                  title="复制完整哈希"
                                >
                                  {copiedHash === r.receiptHash ? (
                                    <Check className="size-3 text-success" />
                                  ) : (
                                    <Copy className="size-3" />
                                  )}
                                </button>
                              </div>
                              <span
                                className={cn(
                                  "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                                  r.outcome === "success"
                                    ? "bg-success/10 text-success"
                                    : "bg-danger/10 text-danger",
                                )}
                              >
                                {r.outcome === "success" ? "成功" : "失败"}
                              </span>
                            </div>

                            {r.taskId && (
                              <div className="flex items-center gap-2 text-[10px] text-hint">
                                <span className="font-mono">task: {r.taskId.slice(0, 12)}…</span>
                                {r.durationMs != null && (
                                  <span className="font-mono">{(r.durationMs / 1000).toFixed(2)}s</span>
                                )}
                              </div>
                            )}

                            {r.outcome === "failure" && r.failureReason && (
                              <p className="text-xs text-danger leading-relaxed border-t border-border pt-2">
                                {r.failureReason}
                              </p>
                            )}

                            {r.outcome === "failure" && (
                              <div className="flex items-center gap-1 text-[10px] text-hint">
                                <Shield className="size-3" />
                                可重试：{r.retryable ? "是" : "否"}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* 事件流子 Tab */}
                  {execSubTab === "events" && (
                    <div className="space-y-2">
                      {!projectId ? (
                        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-4">
                          <AlertCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
                          <p className="text-sm text-muted-foreground">执行数据暂不可用</p>
                        </div>
                      ) : eventsLoading ? (
                        <div className="flex items-center justify-center py-6 gap-2 text-xs text-hint">
                          <Loader2 className="size-4 animate-spin" />
                          正在加载事件流…
                        </div>
                      ) : eventsError ? (
                        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4">
                          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
                          <div>
                            <p className="text-sm text-danger">事件流加载失败</p>
                            <p className="text-xs text-hint mt-1">请稍后重试，或检查工作流运行状态。</p>
                          </div>
                        </div>
                      ) : !eventsResult.hasStandardEvents ? (
                        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-4">
                          <AlertCircle className="size-4 text-warning shrink-0 mt-0.5" />
                          <div>
                            <p className="text-sm text-warning font-medium">该项目暂未产生标准执行事件</p>
                            <p className="text-xs text-hint mt-1">
                              当前项目关联的工作流尚未产生 StepRun 执行步骤记录。执行工作流后将自动生成事件。
                            </p>
                          </div>
                        </div>
                      ) : (
                        eventsResult.events.map((evt) => (
                          <div
                            key={evt.eventId}
                            className="bg-card border border-border rounded-lg overflow-hidden"
                          >
                            {/* 事件摘要行 */}
                            <button
                              type="button"
                              onClick={() => togglePayload(evt.eventId)}
                              className="w-full flex items-center justify-between gap-2 p-3 text-left hover:bg-accent/30 transition-colors"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={cn(
                                    "size-1.5 rounded-full shrink-0",
                                    evt.status === "completed"
                                      ? "bg-success"
                                      : evt.status === "failed"
                                        ? "bg-danger"
                                        : evt.status === "running"
                                          ? "bg-brand animate-pulse"
                                          : "bg-warning",
                                  )}
                                />
                                <code className="text-xs text-foreground font-mono truncate">
                                  {evt.eventType}
                                </code>
                                <span
                                  className={cn(
                                    "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                                    evt.status === "completed"
                                      ? "bg-success/10 text-success"
                                      : evt.status === "failed"
                                        ? "bg-danger/10 text-danger"
                                        : evt.status === "running"
                                          ? "bg-brand/10 text-brand"
                                          : "bg-warning/10 text-warning",
                                  )}
                                >
                                  {evt.status}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-[10px] text-hint">
                                  {formatRelativeTime(evt.timestamp)}
                                </span>
                                {expandedPayloads.has(evt.eventId) ? (
                                  <ChevronDown className="size-3 text-muted-foreground" />
                                ) : (
                                  <ChevronRight className="size-3 text-muted-foreground" />
                                )}
                              </div>
                            </button>

                            {/* 展开的 payload */}
                            {expandedPayloads.has(evt.eventId) && (
                              <div className="border-t border-border px-3 py-2 bg-muted/20">
                                <div className="flex items-center gap-1.5 mb-1.5">
                                  <Code2 className="size-3 text-hint" />
                                  <span className="text-[10px] text-hint font-semibold uppercase tracking-wide">
                                    Payload
                                  </span>
                                </div>
                                <pre className="text-[10px] text-muted-foreground font-mono whitespace-pre-wrap break-all max-h-48 overflow-y-auto bg-card rounded-lg p-2 border border-border">
                                  {JSON.stringify(evt.payload, null, 2)}
                                </pre>
                                <div className="flex items-center gap-3 mt-1.5 text-[10px] text-hint">
                                  <span>eventId: {evt.eventId.slice(0, 12)}…</span>
                                  <span>runId: {evt.workflowRunId.slice(0, 12)}…</span>
                                </div>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* 编排会话子 Tab */}
                  {execSubTab === "orchestration" && (
                    <div className="space-y-2">
                      {/* 待新增 API 路由提示 */}
                      <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-4">
                        <AlertCircle className="size-4 text-warning shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm text-warning font-medium">
                            待新增 GET 路由
                          </p>
                          <p className="text-xs text-hint mt-1">
                            编排会话数据需通过 <code className="bg-accent/40 px-1 rounded font-mono">GET /api/projects/[id]/orchestration-sessions</code> 查询。
                            当前 OrchestrationSession 有 <code className="bg-accent/40 px-1 rounded font-mono">workflowRunId</code> 字段，可通过项目关联的 workflowRuns 进行关联查询。
                          </p>
                        </div>
                      </div>

                      {/* 暂无编排会话 */}
                      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-4">
                        <AlertCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
                        <p className="text-sm text-muted-foreground">
                          该项目未使用多智能体编排
                        </p>
                      </div>

                      {/* 数据源说明 */}
                      <div className="text-[10px] text-muted-foreground/60 italic pt-2">
                        数据源：OrchestrationSession / SubAgentTask（orchestrator.ts）。
                        Sub-Agent 并发执行状态支持 sequential / parallel / conditional / human-in-loop 四种模式可视化。
                      </div>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>

      {/* 保留原空间设置弹窗入口（编辑/删除） */}
      <ProjectSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        project={project}
        onUpdate={(updatedFields) => onUpdate(project.id, updatedFields)}
        onDelete={onDelete}
      />
    </>
  );
}
