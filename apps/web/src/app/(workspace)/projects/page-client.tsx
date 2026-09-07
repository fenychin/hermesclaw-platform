"use client";

import { useState, useMemo, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, FolderKanban, LayoutGrid, Columns3 } from "lucide-react";
import { cn } from "@/lib/utils";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";

import { ProjectCard } from "./_components/project-card";
import { ProjectKanbanCard } from "./_components/project-kanban-card";
import { ProjectDetailDrawer } from "./_components/project-detail-drawer";
import { NewProjectDialog } from "./_components/new-project-dialog";
import type { ProjectListItem } from "./_data/types";

interface BackendProject {
  id: string;
  name: string;
  description?: string;
  status?: string;
  activeAgents?: string | string[];
  updatedAt?: string;
  tags?: string[];
  type?: string;
  relatedClient?: string;
  country?: string;
  productLine?: string;
  riskLevel?: unknown;
  automationLevel?: unknown;
  pendingApproval?: unknown;
  hasPendingApproval?: unknown;
  pendingTaskId?: string;
  workflowRunCount?: number;
  workflowRunIds?: string[];
}

/** 分类筛选维度 */
const FILTER_CATEGORIES = [
  { key: "all", label: "全部" },
  { key: "customer", label: "客户" },
  { key: "order", label: "订单" },
  { key: "exhibition", label: "展会" },
  { key: "product-line", label: "产品线" },
] as const;

/** 看板列定义：按 WorkflowRun 状态语义映射 project.status */
const KANBAN_COLUMNS = [
  { key: "processing", label: "进行中", status: "processing" },
  { key: "on-hold", label: "待审批", status: "on-hold" },
  { key: "completed", label: "已完成", status: "completed" },
  { key: "failed", label: "失败", status: "failed" },
] as const;

/**
 * 项目空间一级大盘页面（对接真实 API）
 */
export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [activeFilter, setActiveFilter] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"card" | "kanban">("card");
  const [detailProject, setDetailProject] = useState<ProjectListItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleOpenDetail = useCallback((project: ProjectListItem) => {
    setDetailProject(project);
    setDrawerOpen(true);
  }, []);

  // 1. 获取真实项目列表 (包括 active 和 archived)
  const { data: projectData, isLoading, refetch } = useQuery({
    queryKey: ["projects-list"],
    queryFn: () => apiClient.getProjects(),
  });

  const projects = (projectData?.projects || []) as BackendProject[];

  // 按类型过滤项目 (前端内存中进行过滤，响应速度极快)
  const filteredProjects = useMemo(() => {
    if (activeFilter === "all") return projects;
    // 物理的 type 可能是 product-line 或 exhibition 或 customer 或 order
    return projects.filter((p) => p.type === activeFilter);
  }, [projects, activeFilter]);

  // 2. 新建项目空间 Mutation
  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiClient.createProject(body),
    onSuccess: () => {
      toast.success("项目空间创建成功，已初始化专属中期记忆");
      queryClient.invalidateQueries({ queryKey: ["projects-list"] });
      setDialogOpen(false);
    },
    onError: (err: Error) => {
      toast.error(err.message || "创建失败");
    },
  });

  // 3. 更新项目 Mutation
  const updateMutation = useMutation({
    mutationFn: ({ id, fields }: { id: string; fields: Record<string, unknown> }) =>
      apiClient.updateProject(id, fields),
    onSuccess: () => {
      toast.success("项目更新成功");
      queryClient.invalidateQueries({ queryKey: ["projects-list"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "更新失败");
    },
  });

  // 4. 删除项目 Mutation (物理删除或软归档)
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteProject(id, true),
    onSuccess: () => {
      toast.success("项目已成功删除，关联记忆已自动解绑");
      queryClient.invalidateQueries({ queryKey: ["projects-list"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "删除失败");
    },
  });

  const handleCreateProject = (newProj: {
    name: string;
    description: string;
    industry: "foreign-trade" | "other";
  }) => {
    createMutation.mutate({
      name: newProj.name,
      description: newProj.description,
      industryId: newProj.industry,
      type: "product-line", // 设定一个默认分类
      activeAgents: newProj.industry === "foreign-trade" ? ["Quincy", "Leon"] : [],
    });
  };

  const handleUpdateProject = (id: string, updatedFields: Record<string, unknown>) => {
    updateMutation.mutate({ id, fields: updatedFields });
  };

  const handleDeleteProject = (id: string) => {
    if (confirm("确定要删除此项目空间吗？删除操作会导致与该项目下的工作流及记忆外键解绑，且将被审计。")) {
      deleteMutation.mutate(id);
    }
  };

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        {/* 顶部栏：使用通用 PageHeader */}
        <PageHeader
          title="项目空间"
          description="企业业务的独立运作空间，绑定专属智能体与背景记忆，驱动外贸流程闭环。"
          actions={
            <Button
              onClick={() => setDialogOpen(true)}
              className="bg-primary hover:bg-primary/95 text-primary-foreground rounded-md px-4 py-2 flex items-center gap-1.5 h-10 "
            >
              <Plus className="size-4" />
              新建空间
            </Button>
          }
        />

        {/* 分类筛选栏 + 视图切换控件 */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {FILTER_CATEGORIES.map((cat) => (
              <button
                key={cat.key}
                onClick={() => setActiveFilter(cat.key)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors",
                  activeFilter === cat.key
                    ? "bg-primary/15 text-primary border border-primary/30"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent"
                )}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Segmented Control：卡片 | 看板 */}
          <div className="flex items-center rounded-lg border border-border bg-card p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode("card")}
              title="卡片视图"
              className={cn(
                "flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                viewMode === "card"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent/50",
              )}
            >
              <LayoutGrid className="size-3.5" />
              卡片
            </button>
            <button
              type="button"
              onClick={() => setViewMode("kanban")}
              title="看板视图"
              className={cn(
                "flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                viewMode === "kanban"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent/50",
              )}
            >
              <Columns3 className="size-3.5" />
              看板
            </button>
          </div>
        </div>

        {/* 主内容区 */}
        <div className="flex-1">
          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-40 bg-accent/20 border border-border/30 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="flex h-[350px] items-center justify-center">
              <EmptyState
                icon={FolderKanban}
                title={projects.length === 0 ? "暂无项目空间" : "该分类下暂无项目"}
                description={
                  projects.length === 0
                    ? "点击右上角新建空间按钮，开始管理您的客户项目、采购订单或展会跟进。"
                    : "尝试其他分类筛选，或创建新的项目空间。"
                }
                action={{
                  label: "新建项目空间",
                  onClick: () => setDialogOpen(true),
                }}
              />
            </div>
          ) : viewMode === "card" ? (
            /* 卡片视图 */
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredProjects.map((project) => {
                const adaptedProject = adaptProject(project);
                return (
                  <ProjectCard
                    key={project.id}
                    project={adaptedProject}
                    onOpenDetail={handleOpenDetail}
                  />
                );
              })}
            </div>
          ) : (
            /* 看板视图：按 WorkflowRun 状态语义分列展示同一批项目数据 */
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 min-h-[400px]">
              {KANBAN_COLUMNS.map((col) => {
                const colProjects = filteredProjects
                  .map((p) => adaptProject(p))
                  .filter((p: ProjectListItem) => p.status === col.status);

                return (
                  <div
                    key={col.key}
                    className="flex flex-col gap-2 bg-accent/10 border border-border/40 rounded-lg p-2.5 min-h-[200px]"
                  >
                    <div className="flex items-center justify-between px-1 py-1">
                      <span className="text-xs font-semibold text-foreground">{col.label}</span>
                      <span className="text-[10px] text-hint bg-card border border-border rounded-full px-1.5 py-0.5">
                        {colProjects.length}
                      </span>
                    </div>
                    <div className="flex flex-col gap-2 flex-1">
                      {colProjects.length === 0 ? (
                        <div className="flex items-center justify-center h-20 text-[10px] text-hint italic">
                          暂无项目
                        </div>
                      ) : (
                        colProjects.map((p) => (
                          <ProjectKanbanCard
                            key={p.id}
                            project={p}
                            onOpenDetail={handleOpenDetail}
                          />
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 新建项目空间 Dialog 弹窗 */}
        <NewProjectDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCreate={handleCreateProject}
        />

        {/* 任务详情抽屉（卡片视图与看板视图共用） */}
        <ProjectDetailDrawer
          project={detailProject}
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          onUpdate={handleUpdateProject}
          onDelete={handleDeleteProject}
        />
      </div>
    </PageTransition>
  );
}

/**
 * 将后端 project 对象适配为 ProjectListItem 形态（卡片/看板视图共用）。
 * 同一数据源 → 视图切换时数据保持一致。
 */
function adaptProject(project: BackendProject): ProjectListItem {
  return {
    id: project.id,
    name: project.name,
    description: project.description || project.productLine || "",
    status:
      (project.status === "active"
        ? "processing"
        : project.status === "completed"
          ? "completed"
          : project.status === "on-hold"
            ? "on-hold"
            : project.status === "failed"
              ? "failed"
              : "on-hold") as ProjectListItem["status"],
    agents: (() => {
      const activeAgents = project.activeAgents
        ? (typeof project.activeAgents === "string" ? JSON.parse(project.activeAgents) : project.activeAgents)
        : ["Quincy", "Leon"];
      const colors = ["bg-primary text-primary-foreground", "bg-brand-blue text-brand-foreground", "bg-success text-success-foreground"];
      return activeAgents.map((name: string, index: number) => ({
        id: `agent-${index}`,
        name,
        avatarColor: colors[index % colors.length],
      }));
    })(),
    updatedAt: project.updatedAt || new Date().toISOString(),
    industry: project.tags?.includes("foreign-trade") ? "foreign-trade" : "other",
    type: project.type || "customer",
    relatedClient: project.relatedClient,
    country: project.country,
    productLine: project.productLine,
    tags: project.tags || [],
    // 透传后端可能提供的扩展字段（riskLevel / automationLevel / 待审批标记 / 工作流计数 / workflowRunIds）
    // 注意：connectorId 已不再透传——抽屉使用 /api/projects/[id]/receipts 聚合查询
    ...({
      riskLevel: project.riskLevel,
      automationLevel: project.automationLevel,
      pendingApproval: project.pendingApproval,
      hasPendingApproval: project.hasPendingApproval,
      pendingTaskId: project.pendingTaskId,
      workflowRunCount: project.workflowRunCount,
      workflowRunIds: project.workflowRunIds,
    }),
  } as ProjectListItem;
}
