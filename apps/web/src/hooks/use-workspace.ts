"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { WorkspaceRole } from "@/lib/workspace-roles";

// ==============================
// 类型定义
// ==============================

export interface WorkspaceMember {
  userId: string;
  name: string;
  email: string;
  image: string | null;
  role: WorkspaceRole;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  plan: string;
  createdAt: string;
  automationLevel?: string;
}

export interface WorkspaceData {
  workspace: WorkspaceInfo;
  members: WorkspaceMember[];
}

/** API 实际返回的成员 DTO 形态（来自 workspace-member-service.ts） */
interface MemberDTO {
  id: string;
  role: WorkspaceRole;
  createdAt: string;
  user: { id: string; name: string | null; email: string } | null;
}

// ==============================
// API 调用
// ==============================

async function fetchWorkspaceData(): Promise<WorkspaceData> {
  const res = await fetch("/api/workspace/members");
  if (!res.ok) throw new Error("获取成员列表失败");
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "未知错误");

  // API 实际返回 { items: MemberDTO[], total, page, limit }
  const raw = json.data as { items?: MemberDTO[]; total?: number; page?: number; limit?: number };
  const items = raw.items ?? [];

  // 将 MemberDTO 映射为前端期望的 WorkspaceMember 格式
  const members: WorkspaceMember[] = items
    .filter((m) => m.user != null)
    .map((m) => ({
      userId: m.user!.id,
      name: m.user!.name ?? m.user!.email.split("@")[0],
      email: m.user!.email,
      image: null,
      role: m.role as WorkspaceRole,
    }));

  // workspace 信息：从 workspace-provider 的 context 或独立 API 获取
  // 这里先返回一个最小占位，workspaceId 由 WorkspaceProvider 注入
  return {
    workspace: { id: "", name: "", plan: "free", createdAt: "" },
    members,
  };
}

async function inviteMember(email: string, role: string) {
  const res = await fetch("/api/workspace/members", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, role }),
  });
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "邀请失败");
  return json.data;
}

async function changeMemberRole(userId: string, role: string) {
  const res = await fetch("/api/workspace/members", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, role }),
  });
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "变更角色失败");
  return json.data;
}

async function removeMember(userId: string) {
  const res = await fetch(`/api/workspace/members?userId=${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
  const json = await res.json();
  if (!json.success) throw new Error(json.error ?? "移除成员失败");
  return json.data;
}

// ==============================
// TanStack Query Hooks
// ==============================

/**
 * 统一的 workspace 数据 Hook
 * —— 合并 useCurrentWorkspace / useWorkspaceMembers / useWorkspaceRole 三个查询
 *    共享同一 queryKey 与 queryFn，由 React Query 自动去重
 */
export function useWorkspaceData() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["workspace"],
    queryFn: fetchWorkspaceData,
    staleTime: 60_000,
  });
  return {
    workspace: data?.workspace ?? null,
    members: data?.members ?? [],
    isLoading,
    error,
  };
}

/** 邀请成员 mutation */
export function useInviteMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ email, role }: { email: string; role: string }) =>
      inviteMember(email, role),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
}

/** 变更角色 mutation */
export function useChangeMemberRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: string }) =>
      changeMemberRole(userId, role),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
}

/** 移除成员 mutation */
export function useRemoveMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => removeMember(userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
}
