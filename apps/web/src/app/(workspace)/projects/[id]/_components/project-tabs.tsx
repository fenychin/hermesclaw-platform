"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import {
  MessageSquare,
  ListTodo,
  ListTodo as ListTodoIcon,
  Plus,
  Clock,
  Trash2,
  Calendar,
  PanelRightOpen,
  PanelRightClose,
  Settings as SettingsIcon,
  UsersRound,
} from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ProjectChat } from "./project-chat";
import { ProjectRoomChat } from "./project-room-chat";
import { ProjectContextPanel } from "./project-context-panel";
import { ProjectMembersBar } from "./project-members-bar";
import { ProjectCsHistoryList } from "./project-cs-history-list";
import { apiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";
import { fetchWithWorkspace } from "@/lib/api-client";
// 动态浏览器面板（与 /workspace/chat 主对话框同构）：
// - LiveBrowserPanel 为 img 轮询模式（Playwright 截图）
// - VncBrowserPanel / ScreencastBrowserPanel 需 ssr:false（依赖 DOM/WebSocket）
import { LiveBrowserPanel } from "@/components/browser/live-browser-panel";
import {
  useLiveBrowserPanel,
  useLiveBrowserViewerStore,
} from "@/hooks/use-live-browser-panel";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";
const VncBrowserPanel = dynamic(
  () => import("@/components/browser/vnc-browser-panel").then((m) => m.VncBrowserPanel),
  { ssr: false },
);
const ScreencastBrowserPanel = dynamic(
  () => import("@/components/browser/screencast-browser-panel").then((m) => m.ScreencastBrowserPanel),
  { ssr: false },
);

interface ProjectTask {
  id: string;
  title: string;
  description?: string;
  priority: string;
  status: string;
  dueAt?: string | null;
}

interface ProjectConversation {
  id: string;
  projectId?: string | null;
  title?: string | null;
  /** 创建者（W2a：非本人创建 = 只读浏览，仅显示不可改写） */
  userId?: string | null;
}

const PRIORITY_COLORS: Record<string, string> = {
  LOW: "bg-success/10 text-success border-success/20",
  MEDIUM: "bg-info/10 text-info border-info/20",
  HIGH: "bg-warning/10 text-warning border-warning/20",
  URGENT: "bg-danger/10 text-danger border-danger/20",
};

const STATUS_LABELS: Record<string, string> = {
  OPEN: "未开始",
  IN_PROGRESS: "进行中",
  DONE: "已完成",
  CANCELLED: "已取消",
};

// ============================================================
// 任务 Tab —— 真实接线，展示项目关联的任务列表
// ============================================================
function TasksTabContent({
  rightCollapsed,
  setRightCollapsed,
}: {
  rightCollapsed: boolean;
  setRightCollapsed: (c: boolean) => void;
}) {
  const { id: projectId } = useParams();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string | null>(null);

  // 新建任务表单状态
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newPriority, setNewPriority] = useState("MEDIUM");
  const [newDueAt, setNewDueAt] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 编辑状态 ID 跟踪
  const [editingStatusId, setEditingStatusId] = useState<string | null>(null);
  const [editingPriorityId, setEditingPriorityId] = useState<string | null>(null);

  // W2c 任务留言：展开态 + 缓存 + 提交
  interface TaskCommentItem { id: string; authorName: string; kind: string; content: string; createdAt: string }
  const [openCommentsId, setOpenCommentsId] = useState<string | null>(null);
  const [commentsByTask, setCommentsByTask] = useState<Record<string, TaskCommentItem[]>>({});
  const [commentInput, setCommentInput] = useState("");
  const loadComments = async (taskId: string) => {
    const res = await fetchWithWorkspace(`/api/tasks/${taskId}/comments`);
    if (!res.ok) return;
    const json = await res.json();
    setCommentsByTask((prev) => ({ ...prev, [taskId]: (json.data?.comments ?? []) as TaskCommentItem[] }));
  };
  const toggleComments = (taskId: string) => {
    const next = openCommentsId === taskId ? null : taskId;
    setOpenCommentsId(next);
    setCommentInput("");
    if (next && !commentsByTask[taskId]) void loadComments(taskId);
  };
  const postComment = async (taskId: string) => {
    const content = commentInput.trim();
    if (!content) return;
    const res = await fetchWithWorkspace(`/api/tasks/${taskId}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, kind: "suggestion" }),
    });
    if (res.ok) {
      setCommentInput("");
      await loadComments(taskId);
    }
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ["project-tasks", projectId],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/tasks?projectId=${projectId}`);
      if (!res.ok) throw new Error("获取项目任务失败");
      const json = await res.json();
      return json.data?.tasks || json.tasks || [];
    },
    enabled: !!projectId,
  });

  const tasks = (data || []) as ProjectTask[];
  const filtered = statusFilter
    ? tasks.filter((t) => t.status === statusFilter)
    : tasks;

  const statusCounts: Record<string, number> = {};
  for (const t of tasks) statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;

  // 创建任务提交
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setIsSubmitting(true);
    try {
      const res = await fetchWithWorkspace("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          description: newDesc.trim() || undefined,
          priority: newPriority,
          projectId,
          dueAt: newDueAt || undefined,
        }),
      });
      if (!res.ok) throw new Error("创建任务失败");
      
      // 成功，重置并刷新
      setNewTitle("");
      setNewDesc("");
      setNewPriority("MEDIUM");
      setNewDueAt("");
      setShowAddForm(false);
      queryClient.invalidateQueries({ queryKey: ["project-tasks", projectId] });
    } catch (err) {
      console.error(err);
      alert("创建任务失败，请重试");
    } finally {
      setIsSubmitting(false);
    }
  };

  // 修改任务属性
  const handleUpdate = async (taskId: string, updates: { status?: string; priority?: string }) => {
    try {
      const res = await fetchWithWorkspace(`/api/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (!res.ok) throw new Error("修改任务属性失败");
      
      // 刷新并收起编辑状态
      queryClient.invalidateQueries({ queryKey: ["project-tasks", projectId] });
      setEditingStatusId(null);
      setEditingPriorityId(null);
    } catch (err) {
      console.error(err);
      alert("修改任务失败，请重试");
    }
  };

  // 删除任务
  const handleDelete = async (taskId: string) => {
    if (!confirm("确定要取消并删除此任务吗？")) return;
    try {
      const res = await fetchWithWorkspace(`/api/tasks/${taskId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("删除任务失败");
      queryClient.invalidateQueries({ queryKey: ["project-tasks", projectId] });
    } catch (err) {
      console.error(err);
      alert("删除任务失败，请重试");
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 flex flex-col min-h-0 select-none scrollbar-thin">
      <div className="space-y-3.5">
        {/* 顶栏 */}
        <div className="flex items-center justify-between pb-1 border-b border-border/20">
          <div className="flex items-center gap-1.5">
            <ListTodoIcon className="size-3.5 text-hint" />
            <h3 className="text-foreground text-xs font-bold">项目任务 ({tasks.length})</h3>
          </div>
          <button
            type="button"
            onClick={() => setShowAddForm(!showAddForm)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-[10px] font-bold hover:bg-primary/90 transition-all select-none cursor-pointer active:scale-95"
          >
            <Plus className="size-3" />
            {showAddForm ? "收起" : "创建"}
          </button>
        </div>

        {/* 伸缩式新建表单卡片 (侧边栏优化版) */}
        {showAddForm && (
          <form onSubmit={handleCreate} className="bg-card border border-border/60 p-3 rounded-lg space-y-2.5 shadow-xs animate-in slide-in-from-top-2 duration-150">
            <div className="space-y-1">
              <label className="text-[9px] font-bold text-muted-foreground uppercase">任务标题 *</label>
              <input
                type="text"
                required
                placeholder="例如：发信给客户确认订单细节"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                className="w-full bg-background border border-border/60 rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-bold text-muted-foreground uppercase">执行细节</label>
              <textarea
                placeholder="输入备注信息..."
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                rows={2}
                className="w-full bg-background border border-border/60 rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50 resize-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[9px] font-bold text-muted-foreground uppercase">优先级</label>
                <select
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value)}
                  className="w-full bg-background border border-border/60 rounded-lg px-1.5 py-1 text-xs text-foreground focus:outline-none"
                >
                  <option value="LOW">低</option>
                  <option value="MEDIUM">中</option>
                  <option value="HIGH">高</option>
                  <option value="URGENT">紧急</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[9px] font-bold text-muted-foreground uppercase">截止日期</label>
                <input
                  type="date"
                  value={newDueAt}
                  onChange={(e) => setNewDueAt(e.target.value)}
                  className="w-full bg-background border border-border/60 rounded-lg px-1 py-1 text-[10px] text-foreground focus:outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/95 transition-all disabled:opacity-50 select-none active:scale-[0.98] cursor-pointer"
              >
                {isSubmitting ? "创建中..." : "确认创建"}
              </button>
            </div>
          </form>
        )}

        {/* 状态筛选 */}
        <div className="flex gap-1 overflow-x-auto pb-1 scrollbar-none shrink-0">
          {[
            { value: null, label: "全部", count: tasks.length },
            { value: "OPEN", label: "待办", count: statusCounts["OPEN"] || 0 },
            { value: "IN_PROGRESS", label: "进行中", count: statusCounts["IN_PROGRESS"] || 0 },
            { value: "DONE", label: "已完成", count: statusCounts["DONE"] || 0 },
          ].map((opt) => (
            <button
              key={opt.value ?? "all"}
              onClick={() => setStatusFilter(opt.value)}
              className={cn(
                "text-[9px] px-2 py-0.5 rounded-lg border whitespace-nowrap transition-colors cursor-pointer select-none",
                statusFilter === opt.value
                  ? "bg-primary/10 text-primary border-primary/30 font-medium"
                  : "bg-accent/30 text-muted-foreground border-border/30 hover:border-border/50",
              )}
            >
              {opt.label}
              {opt.count > 0 && <span className="ml-0.5 text-[8px] opacity-75">({opt.count})</span>}
            </button>
          ))}
        </div>

        {isLoading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 bg-accent/20 rounded-lg animate-pulse border border-border/20" />
            ))}
          </div>
        ) : error ? (
          <div className="border border-danger/20 bg-danger/5 text-danger text-[10px] rounded-lg p-3 text-center">
            加载失败: {error instanceof Error ? error.message : "未知错误"}
          </div>
        ) : filtered.length === 0 ? (
          <div className="border border-dashed border-border/40 rounded-lg p-6 text-center bg-card/10">
            <ListTodoIcon className="size-6 text-hint mx-auto mb-1.5 opacity-40" />
            <p className="text-muted-foreground text-xs">
              {statusFilter ? `暂无 "${STATUS_LABELS[statusFilter] || statusFilter}" 任务` : "空间暂无任务记录"}
            </p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-0.5 scrollbar-thin">
            {filtered.map((task) => (
              <div
                key={task.id}
                className="bg-card border border-border/50 rounded-lg p-3 hover:border-primary/20 transition-all flex flex-col gap-2 relative group"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="text-foreground text-xs font-semibold leading-snug break-all">{task.title}</span>
                    
                    {/* 优先级切换 */}
                    <div className="relative shrink-0">
                      {editingPriorityId === task.id ? (
                        <select
                          autoFocus
                          value={task.priority}
                          onChange={(e) => handleUpdate(task.id, { priority: e.target.value })}
                          onBlur={() => setEditingPriorityId(null)}
                          className="text-[9px] bg-background border border-border rounded px-0.5 py-0.5 text-foreground focus:outline-none"
                        >
                          <option value="LOW">低</option>
                          <option value="MEDIUM">中</option>
                          <option value="HIGH">高</option>
                          <option value="URGENT">紧急</option>
                        </select>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setEditingPriorityId(task.id)}
                          className={cn(
                            "text-[8px] px-1.5 py-0.5 rounded-full font-bold border shrink-0 hover:brightness-95 transition-all cursor-pointer select-none",
                            PRIORITY_COLORS[task.priority] || "bg-accent text-muted-foreground"
                          )}
                        >
                          {task.priority || "MEDIUM"}
                        </button>
                      )}
                    </div>
                  </div>
                  {task.description && (
                    <p className="text-muted-foreground text-[10px] leading-relaxed line-clamp-2 break-all">
                      {task.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] mt-0.5 pt-1.5 border-t border-border/10">
                  {/* 截止时间 */}
                  <span className="text-hint font-mono text-[9px] flex items-center gap-0.5 shrink-0">
                    <Calendar className="size-2.5 text-hint/50" />
                    {task.dueAt ? new Date(task.dueAt).toLocaleDateString("zh-CN", {month: "2-digit", day: "2-digit"}) : "无截止"}
                  </span>
                  
                  <div className="flex items-center gap-1">
                    {/* 状态内联切换 */}
                    <div className="relative">
                      {editingStatusId === task.id ? (
                        <select
                          autoFocus
                          value={task.status}
                          onChange={(e) => handleUpdate(task.id, { status: e.target.value })}
                          onBlur={() => setEditingStatusId(null)}
                          className="text-[10px] bg-background border border-border rounded px-1 py-0.5 text-foreground focus:outline-none"
                        >
                          <option value="OPEN">待办</option>
                          <option value="IN_PROGRESS">执行中</option>
                          <option value="DONE">已完成</option>
                          <option value="CANCELLED">取消</option>
                        </select>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setEditingStatusId(task.id)}
                          className={cn(
                            "px-1.5 py-0.5 rounded-md font-bold text-[9px] hover:brightness-95 transition-all cursor-pointer select-none",
                            task.status === "DONE" ? "bg-success/15 text-success" :
                            task.status === "IN_PROGRESS" ? "bg-warning/15 text-warning" :
                            task.status === "CANCELLED" ? "bg-muted text-muted-foreground" :
                            "bg-accent text-foreground"
                          )}
                        >
                          {STATUS_LABELS[task.status] || task.status}
                        </button>
                      )}
                    </div>

                    {/* 删除按钮 */}
                    <button
                      type="button"
                      onClick={() => void handleDelete(task.id)}
                      className="p-1 rounded-md text-hint hover:text-danger hover:bg-danger/10 transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 active:scale-95 cursor-pointer select-none shrink-0"
                      title="删除任务"
                    >
                      <Trash2 className="size-3" />
                    </button>
                    {/* W2c 留言入口（成员建议/疑问 → 负责人红点跟进） */}
                    <button
                      type="button"
                      onClick={() => toggleComments(task.id)}
                      className={cn(
                        "p-1 rounded-md transition-colors cursor-pointer select-none shrink-0",
                        openCommentsId === task.id ? "text-primary bg-primary/10" : "text-hint hover:text-primary hover:bg-primary/10 opacity-0 group-hover:opacity-100 focus:opacity-100",
                      )}
                      title="留言建议/疑问"
                    >
                      <MessageSquare className="size-3" />
                    </button>
                  </div>
                </div>

                {/* W2c 留言面板 */}
                {openCommentsId === task.id && (
                  <div className="mt-2 pt-2 border-t border-border/20 space-y-1.5">
                    {(commentsByTask[task.id] ?? []).map((c) => (
                      <div key={c.id} className="text-[10px] leading-relaxed">
                        <span className="font-semibold text-foreground mr-1">{c.authorName}：</span>
                        <span className="text-muted-foreground break-words">{c.content}</span>
                      </div>
                    ))}
                    {(commentsByTask[task.id] ?? []).length === 0 && (
                      <p className="text-[10px] text-hint">暂无留言；写下您的建议或疑问，项目负责人将收到红点提醒。</p>
                    )}
                    <div className="flex gap-1.5 pt-1">
                      <input
                        value={commentInput}
                        onChange={(e) => setCommentInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) void postComment(task.id);
                        }}
                        placeholder="提出建议或疑问…"
                        className="flex-1 min-w-0 bg-background border border-border/60 rounded-lg px-2 py-1 text-[10px] text-foreground focus:outline-none focus:border-primary/50"
                      />
                      <button
                        type="button"
                        onClick={() => void postComment(task.id)}
                        disabled={!commentInput.trim()}
                        className="px-2 py-0.5 rounded-lg bg-primary text-primary-foreground text-[10px] disabled:opacity-40 cursor-pointer"
                      >
                        留言
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectConversationsSidebar({
  onNewConversation,
}: {
  onNewConversation?: () => void;
}) {
  const { id: projectId } = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentLoadId = searchParams.get("load");
  const { data: session } = useSession();
  const currentUserId = (session?.user as { id?: string } | undefined)?.id ?? null;

  const { data: conversations, isLoading } = useQuery({
    queryKey: ["recent-conversations"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/conversations");
      if (!res.ok) throw new Error("获取会话列表失败");
      const json = await res.json();
      return json.data?.conversations || json.conversations || [];
    },
    enabled: !!projectId,
  });

  const projectConvs = conversations
    ? (conversations as ProjectConversation[]).filter((c) => c.projectId === projectId)
    : [];

  return (
    <div className="flex flex-col w-full h-full select-none">
      {/* 新对话按钮 */}
      <div className="p-3 shrink-0">
        <button
          type="button"
          onClick={() => {
            // 先清空 Zustand 输入态 + 触发 ProjectChat 重置，再做 URL 导航
            onNewConversation?.();
            router.push(`/projects/${projectId}`);
          }}
          className={cn(
            "w-full flex items-center justify-center gap-2 h-9 px-3 rounded-lg border border-border text-xs font-medium bg-card hover:bg-accent hover:text-foreground text-muted-foreground transition-all duration-150 active:scale-[0.98]"
          )}
        >
          <Plus className="size-3.5" />
          开启新对话
        </button>
      </div>

      {/* 2026-10-15 项目多用户协作：项目成员条（历史对话上方，支持添加/移出真人用户与智能体） */}
      <ProjectMembersBar />

      {/* 会话列表 */}
      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
        <div className="px-2 py-1 flex items-center gap-1.5 mb-1">
          <Clock className="size-3.5 text-hint" />
          <span className="text-[10px] font-semibold text-muted-foreground tracking-wider uppercase">历史对话</span>
          <span className="text-[9px] text-hint ml-auto font-mono">{projectConvs.length}</span>
        </div>

        {isLoading ? (
          <div className="space-y-1.5 p-2 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-8 bg-accent/20 rounded-md" />
            ))}
          </div>
        ) : projectConvs.length === 0 ? (
          <p className="text-hint text-[11px] text-center py-8">暂无项目历史对话</p>
        ) : (
          projectConvs.map((c) => {
            const activeMatch = currentLoadId === c.id;
            // W2a：项目内对话互相只读可见——非本人创建的对话标锁，仅浏览不可改写
            const readOnly = !!c.userId && !!currentUserId && c.userId !== currentUserId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => router.push(`/projects/${projectId}?load=${c.id}`)}
                className={cn(
                  "w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition-colors relative group",
                  activeMatch
                    ? "bg-accent text-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                )}
                title={readOnly ? "同事的对话（只读浏览）" : (c.title || "未命名对话")}
              >
                <MessageSquare className={cn("size-3.5 shrink-0", activeMatch ? "text-primary" : "text-hint")} />
                <span className="text-xs truncate flex-1 leading-normal">{c.title || "未命名对话"}</span>
                {readOnly && (
                  <span className="text-[8px] px-1 py-px rounded-full bg-accent text-muted-foreground border border-border/60 shrink-0" title="只读">
                    只读
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * 项目详情页多标签容器
 * —— 简化版本：仅包含 聊天 / 任务 两个 Tab
 * —— 默认进入为 "chat"，URL ?tab=tasks 可直达任务页
 */
export function ProjectTabs() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { id: projectId } = useParams();

  const tabFromUrl = searchParams.get("tab");
  const activeTab = tabFromUrl === "tasks" ? "tasks" : tabFromUrl === "room" ? "room" : "chat";

  // v3.44 手动收缩按键状态：左侧会话栏与右侧配置栏
  const [leftSidebarCollapsed, setLeftSidebarCollapsed] = useState(false);
  const [rightSidebarCollapsed, setRightSidebarCollapsed] = useState(false);

  // 右栏面板固定为「项目上下文」（动态浏览器已从项目空间移除，避免污染项目数据）
  const rightPanelTab = "context";

  // 动态浏览器面板状态（与 /workspace/chat 主对话框同构）：
  // 打开时折叠右侧「项目上下文」面板，把空间让给动态浏览器
  // 【页面级隔离】仅渲染归属本页面（owner="project"）的浏览器面板，
  //   主对话框（owner="chat"）打开的浏览器不会被项目空间复用/同时显示
  const { isOpen: isLiveBrowserOpen, viewerUrl: liveViewerUrl, owner: liveBrowserOwner } = useLiveBrowserPanel();
  const isLiveBrowserOwned = isLiveBrowserOpen && liveBrowserOwner === "project";

  // 【项目级隔离】浏览器 session 与对话透传不得跨项目污染：
  //   1) 切换到不同项目时清空全局浏览器状态（会话归属上一个项目）
  //   2) 离开项目空间（卸载）时同样清空，避免残留到主对话框
  // 注意：/projects/[id] 的 [id] 变化时组件不卸载（App Router 复用），
  //   必须依赖 projectId 变化 effect 显式清理，仅靠卸载 cleanup 不够。
  useEffect(() => {
    return () => {
      useLiveBrowserViewerStore.getState().closeViewer();
      useLiveBrowserSessionStore.getState().clearLiveBrowserSession();
    };
  }, [projectId]);

  // 根据 viewerUrl 协议 + query 判断模式（与主对话框 page-client 完全一致）
  //   - ws:// 或 wss:// 开头 → 交互模式（VNC 或 Screencast）
  //   - /api/browser/screencast/ws 开头 → Screencast 模式（相对路径，前端自动转 wss://）
  //   - 带 ?sessionId= query → Screencast 模式（CDP 双向转发）
  //   - 不带 query 的 ws:// → VNC 模式（noVNC RFB）
  // 其他 → img 轮询模式（原有 Playwright 截图）
  const isWsMode =
    isLiveBrowserOwned &&
    !!liveViewerUrl &&
    (liveViewerUrl.startsWith("ws://") ||
      liveViewerUrl.startsWith("wss://") ||
      liveViewerUrl.startsWith("/api/browser/screencast/ws"));
  const isScreencastMode = isWsMode && liveViewerUrl.includes("sessionId=");
  const isVncMode = isWsMode && !isScreencastMode;

  // Fix: "开启新对话" 用 key 强制 ProjectChat 重新挂载，配合清空 Zustand 输入态
  const [chatKey, setChatKey] = useState(0);
  const clearNewTopicInput = useUiStore((s) => s.clearNewTopicInput);
  const handleNewConversation = useCallback(() => {
    clearNewTopicInput();
    setChatKey((k) => k + 1);
  }, [clearNewTopicInput]);

  // W2c 任务留言红点（2026-10-29）：负责人（或管理员）视角的未读建议/疑问计数，30s 轮询
  const { data: membersForDot } = useQuery({
    queryKey: ["project-members", projectId],
    queryFn: () => apiClient.getProjectMembers(projectId as string),
    enabled: !!projectId,
  });
  const viewerRole = (membersForDot as { viewerRole?: string } | undefined)?.viewerRole ?? "VIEWER";
  const isOwnerView = viewerRole === "OWNER" || viewerRole === "ADMIN";
  const { data: unreadComments } = useQuery({
    queryKey: ["task-comments-unread", projectId],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/task-comments?view=unread-count`);
      if (!res.ok) return 0;
      const json = await res.json();
      return (json.data?.count ?? 0) as number;
    },
    enabled: !!projectId && isOwnerView,
    refetchInterval: 30_000,
  });
  const hasUnread = (unreadComments ?? 0) > 0;

  // W2a：当前加载对话是否为同事的对话（只读浏览）——与侧栏共用同一 conversations 查询缓存
  const { data: session } = useSession();
  const currentUserId = (session?.user as { id?: string } | undefined)?.id ?? null;
  const currentLoadId = searchParams.get("load");
  const { data: conversationsForRO } = useQuery({
    queryKey: ["recent-conversations"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/conversations");
      if (!res.ok) throw new Error("获取会话列表失败");
      const json = await res.json();
      return json.data?.conversations || json.conversations || [];
    },
    enabled: !!projectId && activeTab === "chat",
  });
  const loadedConversation = (conversationsForRO as ProjectConversation[] | undefined)?.find(
    (c) => c.id === currentLoadId,
  );
  const activeReadOnly =
    !!loadedConversation?.userId && !!currentUserId && loadedConversation.userId !== currentUserId;

  const handleTabChange = useCallback(
    (value: string) => {
      if (typeof projectId !== "string") return;
      const params = new URLSearchParams(searchParams.toString());
      if (value === "chat") {
        params.delete("tab");
      } else {
        params.set("tab", value);
      }
      router.replace(`/projects/${projectId}?${params.toString()}`, {
        scroll: false,
      });
    },
    [projectId, router, searchParams],
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-background flex-col">
      {/* 标签导航栏 */}
      <div className="shrink-0 border-b border-border bg-sidebar/50 px-4 flex items-center h-10 select-none">
        <div className="flex gap-1 h-full">
          <button
            type="button"
            onClick={() => handleTabChange("chat")}
            className={cn(
              "text-xs gap-1.5 px-3 h-full border-b-2 flex items-center font-medium transition-all duration-150 cursor-pointer select-none",
              activeTab === "chat"
                ? "border-primary text-primary font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            <MessageSquare className="size-3.5" />
            聊天
          </button>
            {/* 2026-10-18 M1 项目空间 IM：对外统一出口（2026-10-29 群聊更名客服，30 日再定名客群） */}
            <button
              type="button"
              onClick={() => handleTabChange("room")}
              className={cn(
                "text-xs gap-1.5 px-3 h-full border-b-2 flex items-center font-medium transition-all duration-150 cursor-pointer select-none",
                activeTab === "room"
                  ? "border-primary text-primary font-semibold"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <UsersRound className="size-3.5" />
              客群
            </button>
          <button
            type="button"
            onClick={() => handleTabChange("tasks")}
            className={cn(
              "text-xs gap-1.5 px-3 h-full border-b-2 flex items-center font-medium transition-all duration-150 cursor-pointer select-none relative",
              activeTab === "tasks"
                ? "border-primary text-primary font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            <ListTodo className="size-3.5" />
            任务
            {/* W2c：负责人视角新留言红点（呼吸提醒） */}
            {isOwnerView && hasUnread && (
              <span
                className="ml-0.5 flex items-center gap-0.5 text-[9px] font-bold text-danger"
                title={`${unreadComments} 条新建议/疑问待跟进`}
              >
                <span className="size-2 rounded-full bg-danger animate-pulse" />
                {unreadComments}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* 主视图区域：三栏布局 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左侧边栏（宽度 240px，支持折叠） */}
        {!leftSidebarCollapsed && (
          <aside className="w-[240px] shrink-0 border-r border-border/40 bg-sidebar flex flex-col h-full overflow-hidden">
            {activeTab === "chat" ? (
              <ProjectConversationsSidebar onNewConversation={handleNewConversation} />
            ) : activeTab === "room" ? (
              /* 客群 Tab 侧栏（2026-10-30 定名客群）：客群成员卡下移留白 + 客群历史对话列表 */
              <div className="pt-3 flex flex-col h-full overflow-hidden">
                <ProjectMembersBar title="客群成员" />
                <ProjectCsHistoryList />
                <div className="flex-1" />
              </div>
            ) : (
              <TasksTabContent
                rightCollapsed={rightSidebarCollapsed}
                setRightCollapsed={setRightSidebarCollapsed}
              />
            )}
          </aside>
        )}

        {/* 中间聊天主视区 */}
        <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-background">
          {activeTab === "room" ? (
            <ProjectRoomChat />
          ) : (
            <ProjectChat
              key={chatKey}
              readOnly={activeReadOnly}
              leftCollapsed={leftSidebarCollapsed}
              setLeftCollapsed={setLeftSidebarCollapsed}
              rightCollapsed={rightSidebarCollapsed}
              setRightCollapsed={setRightSidebarCollapsed}
            />
          )}
        </main>

        {/* 右侧面板：本页归属的动态浏览器打开时折叠「项目上下文」，把空间让给浏览器
            与 /workspace/chat 主对话框同构（Screencast / VNC / img 轮询三种模式） */}
        {isLiveBrowserOwned ? (
          <aside className="hidden md:flex w-[360px] xl:w-[420px] shrink-0 h-full flex-col overflow-hidden border-l border-border/40 bg-background">
            {isScreencastMode ? (
              <ScreencastBrowserPanel className="w-full h-full" />
            ) : isVncMode ? (
              <VncBrowserPanel className="w-full h-full" />
            ) : (
              <LiveBrowserPanel className="w-full h-full" />
            )}
          </aside>
        ) : (
          !rightSidebarCollapsed && (
            <aside className="hidden md:flex w-[320px] shrink-0 h-full flex-col overflow-hidden border-l border-border/40 bg-card/10">
              <div className="flex shrink-0 border-b border-border/40 px-3 py-2 text-xs font-medium text-foreground/80">
                <SettingsIcon className="size-3.5 mr-1.5" />
                项目上下文
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto">
                <ProjectContextPanel />
              </div>
            </aside>
          )
        )}
      </div>
    </div>
  );
}
