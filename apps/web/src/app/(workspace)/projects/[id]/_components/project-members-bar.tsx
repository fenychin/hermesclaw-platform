"use client";

/**
 * 项目成员条（2026-10-15 项目多用户协作）
 *
 * 位置：项目空间左侧栏「开启新对话」与「历史对话」之间。
 * 能力：
 *  - 成员头像栈（真人首字母头像 / 智能体 Bot 徽标、群主标记）
 *  - 群主（或 workspace 管理员）可添加 / 移出成员
 *  - 添加来源：本 workspace 成员 + 本 workspace 智能体（双 Tab）
 * 数据：React Query 直连 /api/projects/[id]/members，不新增 Zustand store（§8 三域 Store 红线）
 */
import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Bot, Crown, UserPlus, X, Users, Mail, Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";

type ProjectMemberItem = {
  id: string;
  memberType: "USER" | "AGENT";
  role: string;
  user?: { id: string; name: string | null; email: string; image: string | null } | null;
  agent?: { id: string; name: string; role: string } | null;
};

const ROLE_LABELS: Record<string, string> = {
  OWNER: "群主",
  MEMBER: "成员",
  VIEWER: "观察者",
};

/** 确定性头像底色（按名字哈希选色，视觉可区分且稳定） */
const AVATAR_COLORS = [
  "bg-primary/15 text-primary",
  "bg-info/15 text-info",
  "bg-success/15 text-success",
  "bg-warning/15 text-warning",
  "bg-danger/15 text-danger",
];

function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function MemberAvatar({ member }: { member: ProjectMemberItem }) {
  const isAgent = member.memberType === "AGENT";
  const name = isAgent ? (member.agent?.name ?? "智能体") : (member.user?.name ?? member.user?.email?.split("@")[0] ?? "成员");
  return (
    <span
      className={cn(
        "size-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 border",
        isAgent ? "bg-primary/10 text-primary border-primary/20" : avatarColor(name) + " border-border/40"
      )}
      title={`${name}（${isAgent ? "AI 数字员工" : ROLE_LABELS[member.role] ?? member.role}）`}
    >
      {isAgent ? <Bot className="size-3" /> : name.charAt(0).toUpperCase()}
    </span>
  );
}

export function ProjectMembersBar({ title = "项目成员" }: { title?: string }) {
  const { id: projectId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["project-members", projectId],
    queryFn: async () => {
      const res = await apiClient.getProjectMembers(projectId);
      return res;
    },
    enabled: !!projectId,
    // 轻量轮询：成员变更可见性（M4 SSE 推送上线后可移除）
    refetchInterval: 15_000,
  });

  const members = (data?.items ?? []) as ProjectMemberItem[];
  // viewerRole null（workspace 管理员豁免）由后端按 OWNER 呈现
  const viewerRole = data?.viewerRole ?? "VIEWER";
  const canManage = viewerRole === "OWNER";

  const removeMutation = useMutation({
    mutationFn: ({ memberId }: { memberId: string }) => apiClient.removeProjectMember(projectId, memberId),
    onSuccess: () => {
      toast.success("已移出成员");
      queryClient.invalidateQueries({ queryKey: ["project-members", projectId] });
    },
    onError: (err: Error) => toast.error("移出失败", { description: err.message }),
  });

  return (
    <div className="px-3 pb-1 shrink-0 flex flex-col gap-2.5">
      <div className="rounded-lg border border-border/50 bg-card/60 p-2.5 space-y-2">
        <div className="flex items-center gap-1.5">
          <Users className="size-3 text-hint" />
          <span className="text-[10px] font-semibold text-muted-foreground tracking-wider uppercase">{title}</span>
          <span className="text-[9px] text-hint ml-auto font-mono">{members.length}</span>
        </div>

        {isLoading ? (
          <div className="flex gap-1.5 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="size-6 rounded-full bg-accent/40" />
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {members.map((m) => (
              <span key={m.id} className="relative group/m">
                <MemberAvatar member={m} />
                {m.role === "OWNER" && (
                  <Crown className="absolute -top-1.5 -right-1.5 size-2.5 text-warning fill-warning" />
                )}
                {canManage && m.role !== "OWNER" && (
                  <button
                    type="button"
                    onClick={() => {
                      const name = m.memberType === "AGENT" ? m.agent?.name : (m.user?.name ?? m.user?.email);
                      if (!confirm(`确定将「${name}」移出本项目吗？`)) return;
                      removeMutation.mutate({ memberId: m.id });
                    }}
                    className="absolute -top-1.5 -right-1.5 size-3 rounded-full bg-danger text-danger-foreground items-center justify-center hidden group-hover/m:flex cursor-pointer"
                    title="移出项目"
                  >
                    <X className="size-2" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        {!canManage && !isLoading && members.length === 0 && (
          <p className="text-[9px] text-hint">暂无其他成员</p>
        )}
        {canManage && (
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="w-full flex items-center justify-center gap-1.5 h-7 px-3 rounded-lg border border-dashed border-border text-[10px] font-medium text-muted-foreground hover:text-primary hover:border-primary/40 hover:bg-primary/5 transition-all active:scale-[0.98] cursor-pointer"
          >
            <UserPlus className="size-3" />
            添加成员 / 邀请
          </button>
        )}
      </div>

      <AddProjectMemberDialog open={addOpen} onOpenChange={setAddOpen} existing={members} />
    </div>
  );
}

/** 添加成员弹窗：工作空间成员 / 智能体 / 邮箱邀请新成员 三 Tab（成员条与设置弹窗共用） */
export function AddProjectMemberDialog({
  open,
  onOpenChange,
  existing,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  existing: ProjectMemberItem[];
}) {
  const { id: projectId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const [role, setRole] = useState<"MEMBER" | "VIEWER">("MEMBER");

  // 邀请新成员 Tab 状态
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteResult, setInviteResult] = useState<{ accountCreated: boolean; initialPassword?: string } | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshMembers = () => {
    queryClient.invalidateQueries({ queryKey: ["project-members", projectId] });
    queryClient.invalidateQueries({ queryKey: ["workspace"] });
  };

  const { members } = useWorkspaceData();
  const { data: agentsData } = useQuery({
    queryKey: ["agents-for-project"],
    // 2026-10-30 修复（用户反馈）：裸调 /api/agents 默认 limit=20 且 createdAt 倒序，
    //   4+X 标准编队（营销/销售/客服/运营，较早创建）整批被截断在智能体库之外。
    //   改用 scope=visible（可见性管道：已装包 ∪ 标准编队 ∪ 自建，后端自动放宽 limit=500）。
    queryFn: () => apiClient.getAgents({ scope: "visible" }),
    enabled: open,
  });

  const existingUserIds = new Set(existing.filter((m) => m.memberType === "USER").map((m) => m.user?.id));
  const existingAgentIds = new Set(existing.filter((m) => m.memberType === "AGENT").map((m) => m.agent?.id));

  const addMutation = useMutation({
    mutationFn: (input: { memberType: "USER" | "AGENT"; userId?: string; agentId?: string; role: "MEMBER" | "VIEWER" }) =>
      apiClient.addProjectMember(projectId, input),
    onSuccess: () => {
      toast.success("已添加到项目");
      queryClient.invalidateQueries({ queryKey: ["project-members", projectId] });
    },
    onError: (err: Error) => toast.error("添加失败", { description: err.message }),
  });

  const inviteByEmailMutation = useMutation({
    mutationFn: (input: { email: string; name?: string; role: "MEMBER" | "VIEWER" }) =>
      apiClient.inviteProjectMemberByEmail(projectId, input),
    onSuccess: (res) => {
      setInviteError(null);
      setInviteResult({ accountCreated: res.accountCreated, initialPassword: res.initialPassword });
      toast.success(res.accountCreated ? "账号已创建并加入项目" : "已加入项目");
      refreshMembers();
    },
    onError: (err: Error) => {
      setInviteError(err.message);
      toast.error("邀请失败", { description: err.message });
    },
  });

  const agents = ((agentsData?.agents ?? []) as Array<{ id: string; name: string; role?: string; status?: string; group?: string }>);

  // 2026-10-30：按岗位域分组渲染（4+X 结构可视化）——
  // marketing/sales/support/ops 四域 + enhanced（行业增强）+ custom（自建）
  const GROUP_ORDER: { key: string; label: string }[] = [
    { key: "marketing", label: "营销域" },
    { key: "sales", label: "销售域" },
    { key: "support", label: "客服域" },
    { key: "ops", label: "运营域" },
    { key: "enhanced", label: "行业增强" },
    { key: "custom", label: "用户自建" },
  ];
  const groupedAgents = GROUP_ORDER.map((g) => ({
    ...g,
    items: agents.filter((a) => a.group === g.key),
  })).filter((g) => g.items.length > 0);
  const ungrouped = agents.filter((a) => !a.group);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2.5rem)] max-w-[460px] sm:max-w-[460px] rounded-lg border border-border bg-popover p-5 select-none">
        <DialogHeader className="mb-2">
          <DialogTitle className="text-foreground text-sm font-semibold flex items-center gap-1.5">
            <UserPlus className="size-4 text-primary" />
            添加项目成员
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs mt-1">
            被拉入的成员只能看到本项目，无法查看其他项目空间。智能体会参与项目讨论与任务执行。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 mb-3">
          <span className="text-[10px] text-hint">权限：</span>
          <div className="flex gap-1">
            {(["MEMBER", "VIEWER"] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={cn(
                  "text-[10px] px-2 py-1 rounded-lg border transition-colors cursor-pointer",
                  role === r ? "bg-primary/10 text-primary border-primary/30 font-medium" : "bg-accent/30 text-muted-foreground border-border/30"
                )}
              >
                {r === "MEMBER" ? "成员（可协作）" : "观察者（只读）"}
              </button>
            ))}
          </div>
        </div>

        <Tabs defaultValue="users" className="w-full">
          <TabsList className="bg-accent/40 border border-border/80 rounded-lg p-1 w-full mb-3">
            <TabsTrigger value="users" className="flex-1 text-xs py-1 rounded-lg">工作空间成员</TabsTrigger>
            <TabsTrigger value="agents" className="flex-1 text-xs py-1 rounded-lg">智能体</TabsTrigger>
            <TabsTrigger value="invite" className="flex-1 text-xs py-1 rounded-lg">邀请新成员</TabsTrigger>
          </TabsList>

          <TabsContent value="users" className="space-y-1 max-h-[260px] overflow-y-auto pr-1">
            {members.length === 0 ? (
              <p className="text-[11px] text-hint text-center py-6">工作空间暂无其他成员</p>
            ) : (
              members.map((u) => {
                const added = existingUserIds.has(u.userId);
                return (
                  <div key={u.userId} className="flex items-center justify-between rounded-lg border border-border/40 bg-card px-3 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={cn("size-6 rounded-full flex items-center justify-center text-[10px] font-bold border", avatarColor(u.name) + " border-border/40")}>
                        {u.name.charAt(0).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs text-foreground font-medium truncate">{u.name}</p>
                        <p className="text-[9px] text-hint truncate">{u.email}</p>
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={added || addMutation.isPending}
                      onClick={() => addMutation.mutate({ memberType: "USER", userId: u.userId, role })}
                      className="text-[10px] px-2 h-6 rounded-lg shrink-0"
                    >
                      {added ? "已加入" : "添加"}
                    </Button>
                  </div>
                );
              })
            )}
          </TabsContent>

          <TabsContent value="agents" className="space-y-1 max-h-[320px] overflow-y-auto pr-1">
            {agents.length === 0 ? (
              <p className="text-[11px] text-hint text-center py-6">工作空间暂无智能体</p>
            ) : (
              <>
                {[...groupedAgents, { key: "ungrouped", label: "", items: ungrouped }].map((g) =>
                  g.items.length === 0 ? null : (
                    <div key={g.key || "ungrouped"} className="space-y-1">
                      {g.label && (
                        <p className="text-[9px] font-semibold text-hint uppercase tracking-wider pt-1">{g.label}</p>
                      )}
                      {g.items.map((a) => {
                        const added = existingAgentIds.has(a.id);
                        return (
                          <div key={a.id} className="flex items-center justify-between rounded-lg border border-border/40 bg-card px-3 py-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="size-6 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
                                <Bot className="size-3" />
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs text-foreground font-medium truncate">{a.name}</p>
                                <p className="text-[9px] text-hint truncate">{a.role || "智能体"}</p>
                              </div>
                            </div>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={added || addMutation.isPending}
                              onClick={() => addMutation.mutate({ memberType: "AGENT", agentId: a.id, role })}
                              className="text-[10px] px-2 h-6 rounded-lg shrink-0"
                            >
                              {added ? "已加入" : "添加"}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  ),
                )}
              </>
            )}
          </TabsContent>

          <TabsContent value="invite">
            {inviteResult ? (
              <div className="space-y-3 py-2">
                <div className="flex items-center gap-1.5 text-success text-xs font-medium">
                  <Check className="size-3.5" />
                  {inviteResult.accountCreated ? "已创建账号并加入项目" : "该邮箱已在本工作空间，已加入项目"}
                </div>
                {inviteResult.initialPassword && (
                  <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 space-y-2">
                    <p className="text-[10px] text-warning font-semibold">初始密码（仅显示这一次，请立即复制交给对方）</p>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 bg-background border border-border rounded-lg px-2.5 py-1.5 text-xs font-mono text-foreground select-all">
                        {inviteResult.initialPassword}
                      </code>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          navigator.clipboard.writeText(inviteResult.initialPassword!);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1500);
                        }}
                        className="h-7 px-2 text-[10px] rounded-lg shrink-0"
                      >
                        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                      </Button>
                    </div>
                    <p className="text-[9px] text-hint leading-relaxed">
                      登录邮箱：{inviteEmail || "—"}。对方首次登录将强制修改密码。
                    </p>
                  </div>
                )}
                <Button size="xs" variant="outline" onClick={() => setInviteResult(null)} className="w-full h-8 text-xs rounded-lg">
                  继续邀请其他人
                </Button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!inviteEmail.trim()) return;
                  inviteByEmailMutation.mutate({
                    email: inviteEmail.trim(),
                    name: inviteName.trim() || undefined,
                    role,
                  });
                }}
                className="space-y-3 py-1"
              >
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-muted-foreground uppercase">邮箱 *</label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="colleague@company.com"
                    className="w-full bg-background border border-border/60 rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-muted-foreground uppercase">姓名（可选）</label>
                  <input
                    type="text"
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                    placeholder="例如：张三"
                    className="w-full bg-background border border-border/60 rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
                  />
                </div>
                <p className="text-[9px] text-hint leading-relaxed">
                  对方无账号时将自动创建（使用上方选择的「{role === "MEMBER" ? "成员（可协作）" : "观察者（只读）"}」权限加入本项目），初始密码仅显示一次；已有账号则直接拉入项目。
                </p>
                {inviteError && <p className="text-[10px] text-danger">{inviteError}</p>}
                <Button
                  type="submit"
                  size="xs"
                  disabled={!inviteEmail.trim() || inviteByEmailMutation.isPending}
                  className="w-full h-8 text-xs rounded-lg bg-primary text-primary-foreground flex items-center justify-center gap-1.5"
                >
                  <Mail className="size-3.5" />
                  {inviteByEmailMutation.isPending ? "邀请中..." : "邀请加入项目"}
                </Button>
              </form>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
