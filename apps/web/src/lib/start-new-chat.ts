"use client";

import { useChatTopicsStore } from "@/stores/chat-topics-store";

/**
 * 【新对话】统一入口（2026-11-13 交互简化，ADMIN 反馈）：
 * 侧栏【新对话】/ ⌘N / 命令面板共用。
 *
 * 任何情况下调用都把聊天工作区重置为一个全新空白对话（startNewTopic），
 * 并确保位于 /workspace/chat：
 * - 不在对话页 → 重置后导航过去；
 * - 在对话页但带残留参数（?load= / ?agent= 等）→ 导航到无参路径顺带清除参数，
 *   防止重置后的新视图把残留 ?load= 误判为「打开历史对话」；
 * - 已在无参对话页 → 仅重置（同路径 push 为 no-op，视图凭话题 key 重挂载）。
 */
export function startNewChat(
  router: { push: (url: string) => void },
  pathname: string | null | undefined,
): void {
  useChatTopicsStore.getState().startNewTopic();
  if (
    pathname !== "/workspace/chat" ||
    (typeof window !== "undefined" && window.location.search !== "")
  ) {
    router.push("/workspace/chat");
  }
}
