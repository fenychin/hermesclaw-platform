"use client";

/**
 * useOpenLiveBrowser —— 独立「动态浏览器」入口 hook
 *
 * 与 LiveBrowserButton 的区别：
 * - LiveBrowserButton 依赖搜索流程 snapshot（taskId / phase=handoff_required），仅在搜索接管阶段可用
 * - 本 hook 不依赖任何外部状态，可在 add-menu / 快捷入口等任意位置直接调用
 *
 * 行为：
 * 1. 调用 openLiveSession({}) 选 active profile + 创建 session
 * 2. 成功 → openViewer 推 viewer URL 到右栏面板 store + 同步 LiveBrowserSession store + toast
 * 3. 失败 → 按错误码（NO_PROFILE / UNAUTHORIZED / NETWORK / SERVER）分类 toast
 *
 * 三域边界（CLAUDE.md §2.2）：纯 UI 状态 + service 调用，不耦合具体业务流程。
 */

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { openLiveSession } from "@/lib/browser/open-live-session";
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";

export interface UseOpenLiveBrowserResult {
  /** 打开动态浏览器（调 service + 推 store + toast） */
  handleOpenLiveBrowser: () => Promise<void>;
  /** 是否正在拉起 session（用于按钮 spinner / 防重复点击） */
  pending: boolean;
}

/**
 * 打开动态浏览器的统一入口 hook。
 *
 * @param owner 页面归属（"chat"=主对话框 / "project"=项目空间）。
 *   用于【页面级隔离】：浏览器会话标记归属页面，且防重复判断只拦截同页已打开的会话。
 *   避免主对话框开的浏览器在项目空间被复用/同时显示（资源浪费 + 数据隔离疑虑）。
 */
export function useOpenLiveBrowser(owner: "chat" | "project" = "chat"): UseOpenLiveBrowserResult {
  const [pending, setPending] = useState(false);
  const { openViewer, isOpen, sessionId: existingSessionId, owner: currentOwner } = useLiveBrowserPanel();

  const handleOpenLiveBrowser = useCallback(async () => {
    // 防重复：同页已打开或正在创建中 → 直接 return（避免用户连续点击 spawn 多个 Chrome）
    if (pending) return;
    if (isOpen && currentOwner === owner && existingSessionId) return;

    setPending(true);
    const toastId = toast.loading("正在启动浏览器，请稍候…（约 5-10 秒）");
    try {
      const result = await openLiveSession({});
      if (!result.ok) {
        toast.dismiss(toastId);
        toast.error(
          result.code === "NO_PROFILE"
            ? "尚无 BrowserProfile"
            : result.code === "BUSY"
              ? "动态浏览器暂时被占用"
              : "创建实时浏览器 session 失败",
          {
            description:
              result.code === "NO_PROFILE"
                ? "请前往「浏览器画像」创建一个 BrowserProfile"
                : result.error,
          },
        );
        return;
      }
      toast.dismiss(toastId);
      // 推 viewer URL 到右栏面板 store（LiveBrowserPanel 订阅 isOpen/viewerUrl）
      // owner 标记页面归属：各页面只渲染自己归属的浏览器面板
      openViewer({
        viewerUrl: result.liveViewerUrl,
        sessionId: result.sessionId,
        profileId: result.profileId,
        cookiesInjected: result.cookiesInjected,
        owner,
      });
      // 同步写入 LiveBrowserSession store（让 handoff API / useSearchRun 都能感知）
      useLiveBrowserSessionStore.getState().setLiveViewerUrl(
        result.sessionId,
        result.liveViewerUrl,
        {
          profileId: result.profileId,
          cookiesInjected: result.cookiesInjected,
          source: "add_menu_popover",
        },
      );
      toast.success("动态浏览器已打开", {
        description: result.sessionId
          ? `sessionId=${result.sessionId.slice(0, 8)}…（会话保留 30 分钟）`
          : "会话保留 30 分钟",
      });
    } catch (err) {
      toast.dismiss(toastId);
      toast.error("动态浏览器不可用", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPending(false);
    }
  }, [pending, openViewer, isOpen, existingSessionId, currentOwner, owner]);

  return { handleOpenLiveBrowser, pending };
}
