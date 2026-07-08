"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

// PERF: CommandPalette 和 UpgradeToast 懒加载 — 仅在用户触发 Cmd+K 或需要时加载
// 将 cmdk (~50KB gzip) 和 UpgradeToast 从 main-app.js 中拆分到独立 chunk
const CommandPalette = dynamic(
  () => import("@/components/command-palette").then((m) => ({ default: m.CommandPalette })),
  { ssr: false }
);
const UpgradeToast = dynamic(
  () => import("@/components/common/upgrade-toast").then((m) => ({ default: m.UpgradeToast })),
  { ssr: false }
);

/**
 * 工作台全局交互层（客户端组件）
 * —— 挂载命令面板与升级提醒 Toast
 * —— 仅客户端挂载后渲染，避免 SSR hydration 不匹配
 * —— P4 优化：CommandPalette/UpgradeToast 懒加载，main-app.js 减小 ~60KB
 */
export function WorkspaceOverlays() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // SSR hydration 后挂载客户端 overlay；初始化渲染标记
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  // SSR 阶段不渲染任何内容，hydration 后再挂载
  if (!mounted) return null;

  return (
    <>
      <CommandPalette />
      <UpgradeToast />
    </>
  );
}
