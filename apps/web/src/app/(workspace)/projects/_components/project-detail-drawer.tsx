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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ProjectSettingsDialog } from "./project-settings-dialog";
import type { MockProject } from "../_data/mock-projects";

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

interface ProjectDetailDrawerProps {
  project: MockProject | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdate: (id: string, fields: any) => void;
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

  // 项目级回执聚合查询：基于 /api/projects/[id]/receipts
  // 后端按 project.id → workflowRuns → ActionReceipt 聚合，天然支持多 connector
  const projectId = project?.id;
  const workflowRunCount = (project as any)?.workflowRunCount ?? 0;

  const { data: receiptsData, isLoading: receiptsLoading, isError: receiptsError } = useQuery({
    queryKey: ["project-receipts", projectId],
    queryFn: async (): Promise<Receipt[]> => {
      const res = await fetch(`/api/projects/${projectId}/receipts?limit=20`);
      if (!res.ok) throw new Error("加载执行回执失败");
      const json = await res.json();
      return (json.data?.receipts || []) as Receipt[];
    },
    enabled: expanded && !!projectId,
    retry: 1,
  });

  const receipts = receiptsData ?? [];

  const copyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(hash);
      setTimeout(() => setCopiedHash(null), 1500);
    } catch {
      /* 剪贴板不可用时静默失败 */
    }
  };

  if (!project) return null;

  const riskLevel = (project as any)?.riskLevel;
  const automationLevel = (project as any)?.automationLevel;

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
                    <div className="bg-card border border-border rounded-xl p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <User className="size-3" />
                        关联客户
                      </div>
                      <p className="text-sm text-foreground truncate">{project.relatedClient}</p>
                    </div>
                  )}
                  {project.country && (
                    <div className="bg-card border border-border rounded-xl p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <MapPin className="size-3" />
                        目标国家
                      </div>
                      <p className="text-sm text-foreground truncate">{project.country}</p>
                    </div>
                  )}
                  {project.productLine && (
                    <div className="bg-card border border-border rounded-xl p-3">
                      <div className="flex items-center gap-1.5 text-hint text-[10px] mb-1">
                        <Package className="size-3" />
                        产品线
                      </div>
                      <p className="text-sm text-foreground truncate">{project.productLine}</p>
                    </div>
                  )}
                  <div className="bg-card border border-border rounded-xl p-3">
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

            {/* 执行记录 Tab：默认折叠摘要，展开后加载回执 */}
            <TabsContent value="exec" className="flex-1 overflow-y-auto p-5 m-0">
              {/* 摘要（始终展示） */}
              <div className="bg-card border border-border rounded-xl p-3 mb-3">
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

              {/* 展开详情：回执列表 */}
              {expanded && (
                <div className="space-y-2">
                  {!projectId ? (
                    <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-4">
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
                    <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 p-4">
                      <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm text-danger">执行回执加载失败</p>
                        <p className="text-xs text-hint mt-1">请稍后重试，或检查连接器状态。</p>
                      </div>
                    </div>
                  ) : receipts.length === 0 ? (
                    <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-4">
                      <AlertCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
                      <p className="text-sm text-muted-foreground">暂无执行回执记录</p>
                    </div>
                  ) : (
                    receipts.map((r, i) => (
                      <div
                        key={`${r.receiptHash}-${i}`}
                        className="bg-card border border-border rounded-xl p-3 space-y-2"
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
