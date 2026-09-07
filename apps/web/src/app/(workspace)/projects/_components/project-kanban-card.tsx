"use client";

import { useRouter } from "next/navigation";
import { MapPin, User, Package, Settings, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ProjectListItem } from "../_data/types";

interface ProjectKanbanCardProps {
  project: ProjectListItem;
  onOpenDetail?: (project: ProjectListItem) => void;
  className?: string;
}

/**
 * 看板视图下的项目卡片。
 *
 * - 字段与卡片视图保持一致（客户/国家/产品线/负责人头像/更新时间）
 * - 右下角 ⚙️ 触发详情抽屉（与卡片视图共用同一抽屉）
 * - 当 project 数据包含 pending approval 标记时叠加红色"待审批"角标
 *   （当前 project API 不含审批字段 → 不显示，符合"禁止假数据"约定）
 */
export function ProjectKanbanCard({
  project,
  onOpenDetail,
  className,
}: ProjectKanbanCardProps) {
  const router = useRouter();

  // 仅当后端在 project 数据中提供 pendingApproval / hasPendingApproval 标记时才视为待审批
  // 说明：审批字段不属于 ProjectListItem 契约，此处用带可选字段的交叉类型收窄 wire 差异（运行时行为不变）
  const approvalProject = project as ProjectListItem & {
    pendingApproval?: boolean;
    hasPendingApproval?: boolean;
    pendingTaskId?: string;
  };
  const pendingApproval =
    approvalProject.pendingApproval === true ||
    approvalProject.hasPendingApproval === true;
  const pendingTaskId = approvalProject.pendingTaskId;

  const handleBadgeClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    // 跳转审批中心并带上 taskId 查询参数（前向兼容；审批中心当前未实现 taskId 预筛选）
    const target = pendingTaskId
      ? `/approvals?taskId=${encodeURIComponent(pendingTaskId)}`
      : `/approvals`;
    router.push(target);
  };

  return (
    <div
      onClick={() => onOpenDetail?.(project)}
      className={cn(
        "relative bg-card rounded-lg border border-border p-3.5 hover:border-primary/40 transition-all cursor-pointer flex flex-col gap-2 group",
        className,
      )}
    >
      {/* 待审批红色角标（仅当数据存在 pending 标记时显示） */}
      {pendingApproval && (
        <button
          type="button"
          onClick={handleBadgeClick}
          title="存在高风险未审批任务，点击查看"
          className="absolute -top-1.5 -right-1.5 z-10 inline-flex items-center gap-0.5 rounded-full bg-danger text-destructive-foreground px-1.5 py-0.5 text-[9px] font-semibold  hover:bg-danger/90"
        >
          <AlertCircle className="size-2.5" />
          待审批
        </button>
      )}

      {/* 标题 */}
      <h3 className="text-foreground font-medium text-sm group-hover:text-primary transition-colors line-clamp-1">
        {project.name}
      </h3>

      {/* 描述 */}
      <p className="text-muted-foreground text-xs line-clamp-2 flex-1">
        {project.description}
      </p>

      {/* 元信息行 */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-hint text-[10px]">
        {project.relatedClient && (
          <span className="inline-flex items-center gap-0.5" title={project.relatedClient}>
            <User className="size-2.5" />
            {project.relatedClient.length > 10 ? project.relatedClient.slice(0, 10) + "…" : project.relatedClient}
          </span>
        )}
        {project.country && (
          <span className="inline-flex items-center gap-0.5">
            <MapPin className="size-2.5" />
            {project.country}
          </span>
        )}
        {project.productLine && (
          <span className="inline-flex items-center gap-0.5">
            <Package className="size-2.5" />
            {project.productLine.length > 8 ? project.productLine.slice(0, 8) + "…" : project.productLine}
          </span>
        )}
      </div>

      {/* 底部：负责人头像 + 更新时间 + 设置按钮 */}
      <div className="flex items-center justify-between pt-1.5 border-t border-border/50">
        <div className="flex items-center gap-1">
          {project.agents.length > 0 ? (
            <div className="flex -space-x-1">
              {project.agents.slice(0, 3).map((agent) => (
                <div
                  key={agent.id}
                  className={cn(
                    "flex size-4 items-center justify-center rounded-full text-[8px] font-bold ring-1 ring-card select-none",
                    agent.avatarColor,
                  )}
                  title={agent.name}
                >
                  {agent.name.charAt(0)}
                </div>
              ))}
            </div>
          ) : (
            <span className="text-hint text-[10px]">无负责人</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-hint text-[10px] font-light">
            {formatRelativeTime(project.updatedAt)}
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenDetail?.(project);
            }}
            type="button"
            className="text-hint hover:text-primary p-1 hover:bg-accent rounded-lg transition-colors shrink-0"
            title="项目详情"
          >
            <Settings className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

function formatRelativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  const weeks = Math.floor(days / 7);
  return `${weeks} 周前`;
}
