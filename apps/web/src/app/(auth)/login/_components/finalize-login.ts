"use client";

import type { useRouter } from "next/navigation";

// ============================================================
// 验证码 / 微信扫码登录收尾（两条 ticket 通道共用）
//
// 与 /login 密码流程同一套跳转决策：
// - 同步 workspaceId 到 Zustand store（消除 WorkspaceProvider
//   mount 前的默认值竞态，与密码流程 2026-08-10 修复一致）
// - mustChangePassword=true → 强制改密（邀约初始密码闭环）
// - callbackUrl → 回跳（邀约 redeem 流程）
// - 默认 → /workspace/chat
// ============================================================

export interface TicketLoginResult {
  workspaceId?: string;
  mustChangePassword?: boolean;
}

type RouterLike = Pick<ReturnType<typeof useRouter>, "push" | "refresh">;

export async function syncWorkspaceStore(workspaceId?: string): Promise<void> {
  if (!workspaceId) return;
  try {
    const { useUser } = await import("@/hooks/use-user");
    useUser.getState().setWorkspaceId(workspaceId);
  } catch {
    // store 同步失败不阻塞登录跳转
  }
}

export function resolvePostLoginTarget(mustChangePassword?: boolean): string {
  const params = new URLSearchParams(window.location.search);
  const callbackUrl = params.get("callbackUrl");
  if (mustChangePassword) return "/settings/security?force=1";
  if (callbackUrl) return callbackUrl;
  return "/workspace/chat";
}

export async function completeTicketLogin(
  result: TicketLoginResult,
  router: RouterLike,
): Promise<void> {
  await syncWorkspaceStore(result.workspaceId);
  router.push(resolvePostLoginTarget(result.mustChangePassword));
  router.refresh();
}
