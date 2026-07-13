"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Sidebar } from "./sidebar";
import { TopBar } from "./TopBar";
import { IntelBanner } from "./intel-banner";
import { KeyboardShortcuts } from "./keyboard-shortcuts";
import { useAgentStore } from "@/stores/agent-store";
import { useProjectStore } from "@/stores/project-store";
import { useTradeStore } from "@/stores/trade-store";
import { useSkillStore, useSkillEventBridge } from "@/stores/skill-store";

import dynamic from "next/dynamic";

// 步骤 3 升级：dev 模式也挂载 OpenClawStreamBridge（让 TopBar 状态点能反映 OpenClaw SSE 真实连接）
// —— 与 useExecutionEvents 共享 session-store.eventStreamStatus 字段
const OpenClawStreamBridge =
  dynamic(() => import("./openclaw-stream-bridge").then(m => ({ default: m.OpenClawStreamBridge })), { ssr: false });

/** 工作台外壳：左侧侧边栏 + 右侧（TopBar + 主内容滚动区） */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const showIntelBanner = !pathname.startsWith("/industry-intelligence");

  // P2-2 修复：挂载技能事件桥，订阅 SkillCreated/Updated/Deleted 等事件自动失效缓存
  useSkillEventBridge();

  // ── 分级渲染策略 (R5) ──
  //   L0 (<100ms): 页面内容渲染 — 用户看到的第一个有效帧
  //   L1 (1.5s):  侧边栏 Store 预热 — 错峰加载，不抢占页面数据请求
  //   冷却期 2min，避免路由切换时重复请求
  useEffect(() => {
    const COOLDOWN_MS = 120_000;

    function warmup() {
      const now = Date.now();
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const agentState = useAgentStore.getState();
      if (agentState.agents.length === 0 && !agentState.loading && (now - ((agentState as any)._lastLoadedAt ?? 0)) > COOLDOWN_MS) {
        agentState.loadAgents();
        (agentState as any)._lastLoadedAt = now;
      }
      const projectState = useProjectStore.getState();
      if (projectState.projects.length === 0 && !projectState.loading && (now - ((projectState as any)._lastLoadedAt ?? 0)) > COOLDOWN_MS) {
        projectState.loadProjects();
        (projectState as any)._lastLoadedAt = now;
      }
      const tradeState = useTradeStore.getState();
      if (tradeState.intelligence.length === 0 && !tradeState.loading && (now - ((tradeState as any)._lastLoadedAt ?? 0)) > COOLDOWN_MS) {
        tradeState.loadIntelligence();
        (tradeState as any)._lastLoadedAt = now;
      }
      // P2-2：技能 store 也加入预热（与 Skills 页 / Knowledge 页共用）
      const skillState = useSkillStore.getState();
      if (skillState.skills.length === 0 && !skillState.loading && (now - ((skillState as any)._lastLoadedAt ?? COOLDOWN_MS)) > COOLDOWN_MS) {
        skillState.loadSkills();
        (skillState as any)._lastLoadedAt = now;
      }
      /* eslint-enable @typescript-eslint/no-explicit-any */
    }

    // L1: 页面渲染完成后 1.5s 再预热侧边栏数据
    const t = window.setTimeout(warmup, 1500);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div className="bg-background flex h-screen overflow-hidden">
      <KeyboardShortcuts />
      <OpenClawStreamBridge />
      <Sidebar />
      <div className="flex flex-1 flex-col overflow-hidden">
        <TopBar />
        {showIntelBanner && <IntelBanner />}
        <main className="flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
