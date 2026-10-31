"use client";

/**
 * AgentMentionPopover —— 输入框 @ 触发的智能体快捷选择浮层（向上展开）
 *
 * UX 形态（对齐 AddMenuDropdown 交互范式）：
 * - 触发器：command-box textarea 中输入 @（详见 ./agent-mention.ts 触发规则）
 * - 定位：position: fixed 锚定到 textarea 上边沿，固定向上展开（bottom 锚定），
 *   与 useSmartPosition 的「就近下拉」语义不同——mention 面板始终朝上生长
 * - 列表：useAgentStore（/api/agents 单一数据源），按 name / role / description 过滤
 * - 键盘：↑↓ 切换高亮、Enter/Tab 选中、Esc 关闭；
 *   document 捕获阶段拦截（先于 React root 委托），阻止 Enter 冒泡到 textarea 触发发送；
 *   IME 组合输入中（isComposing / keyCode 229）不拦截，保证中文输入法正常上屏
 * - 空列表仅响应 Esc，Enter 放行给 textarea（用户显式发送以 @ 开头的原文）
 *
 * 数据加载：挂载时调用 loadAgents()（store 缓存，已有数据时静默刷新，不闪 loading）
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Bot, Loader2, Plus, SearchX } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAgentStore } from "@/stores/agent-store";
import { formatAgentMentionLabel, type AgentShortName } from "@/lib/agent-taxonomy";

/** @ 选中回传的最小载荷（结构化路由用 id；插入标签用 name + shortName） */
export type AgentMentionPick = {
  id: string;
  name: string;
  shortName?: AgentShortName;
};

interface AgentMentionPopoverProps {
  /** 锚定目标 ref：command-box 的 textarea ref */
  anchorRef: React.RefObject<HTMLTextAreaElement | null>;
  /** @ 之后的过滤词（由 command-box 的 mention state 派生） */
  query: string;
  /** 选中智能体回调（command-box 负责替换 token + 结构化路由） */
  onSelect: (agent: AgentMentionPick) => void;
  /** 关闭回调（Esc / 点击浮层外） */
  onClose: () => void;
}

export function AgentMentionPopover({
  anchorRef,
  query,
  onSelect,
  onClose,
}: AgentMentionPopoverProps) {
  const router = useRouter();
  const agents = useAgentStore((s) => s.agents);
  const loading = useAgentStore((s) => s.loading);
  const loadAgents = useAgentStore((s) => s.loadAgents);

  // ---- 浮层定位：fixed 锚定 textarea 上边沿，固定向上展开 ----
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  useEffect(() => {
    const compute = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setPos({ left: rect.left, bottom: window.innerHeight - rect.top + 6 });
    };
    compute();
    window.addEventListener("resize", compute);
    window.addEventListener("scroll", compute, true);
    return () => {
      window.removeEventListener("resize", compute);
      window.removeEventListener("scroll", compute, true);
    };
  }, [anchorRef]);

  // ---- 打开时拉取 / 刷新智能体列表 ----
  // scope=visible：岗位编排可见性过滤（demo / 未安装行业的其他包智能体不出现），
  // 仅展示与当前行业相关的数字员工 + 编队 + 自建
  useEffect(() => {
    loadAgents("visible");
  }, [loadAgents]);

  // ---- 过滤：name / 短名 / role / description 实时匹配 ----
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.role?.toLowerCase().includes(q) ||
        a.description?.toLowerCase().includes(q) ||
        a.shortName?.zh.includes(q),
    );
  }, [agents, query]);

  // ---- 高亮下标：query 变化时重置为 0（渲染期调整 state，避免 effect 链） ----
  const [rawHighlight, setRawHighlight] = useState(0);
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setRawHighlight(0);
  }
  const highlight =
    filtered.length === 0 ? -1 : Math.min(rawHighlight, filtered.length - 1);

  // ---- 键盘导航：document 捕获阶段拦截（先于 React root 委托） ----
  // filtered / highlight 直接闭包引用并纳入依赖，随过滤词/高亮变化重挂监听
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // IME 组合输入中（拼音候选确认等）不拦截，避免中文输入被浮层吞键
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      // 空列表仅响应 Esc：Enter 放行给 textarea（用户显式发送 @ 原文）
      if (filtered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setRawHighlight((i) => Math.min(i + 1, filtered.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setRawHighlight((i) => Math.max(i - 1, 0));
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        const picked = filtered[Math.max(0, highlight)];
        if (picked) onSelect(picked);
      }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [filtered, highlight, onClose, onSelect]);

  // ---- 高亮项滚动到可视区 ----
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector('[data-highlight="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, filtered.length]);

  const showLoading = loading && agents.length === 0;
  const showEmpty = !loading && agents.length === 0;
  const showNoMatch = agents.length > 0 && filtered.length === 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      transition={{ duration: 0.12 }}
      style={{
        position: "fixed",
        left: pos?.left ?? -9999,
        bottom: pos?.bottom ?? -9999,
        visibility: pos ? "visible" : "hidden",
      }}
      className={cn(
        "z-50",
        "w-[320px] max-w-[calc(100vw-2rem)]",
        "rounded-lg border border-border shadow-lg",
        "bg-popover text-popover-foreground p-1",
      )}
      role="listbox"
      aria-label="智能体列表"
      data-testid="agent-mention-popover"
    >
      {/* 列表区 */}
      {showLoading && (
        <div className="flex items-center gap-2 px-2.5 py-3 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          <span>正在加载智能体…</span>
        </div>
      )}

      {showEmpty && (
        <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
          暂无智能体
          <button
            type="button"
            onClick={() => {
              onClose();
              router.push("/brain/agents");
            }}
            className="text-primary hover:underline ml-1"
          >
            去创建 →
          </button>
        </div>
      )}

      {showNoMatch && (
        <div className="px-2.5 py-3 text-[12px] text-muted-foreground flex items-center gap-1.5">
          <SearchX className="size-3.5 shrink-0" />
          <span>未找到与 &quot;{query}&quot; 匹配的智能体</span>
        </div>
      )}

      {filtered.length > 0 && (
        <div
          ref={listRef}
          className="max-h-60 overflow-y-auto"
          data-testid="agent-mention-list"
        >
          {filtered.map((a, idx) => {
            const active = idx === highlight;
            return (
              <button
                key={a.id}
                type="button"
                // 阻止 mousedown 夺走 textarea 焦点，保证选中后光标仍在输入框
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(a)}
                onMouseEnter={() => setRawHighlight(idx)}
                className={cn(
                  "w-full flex items-start gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                  "text-foreground/80 hover:bg-accent hover:text-foreground",
                  active && "bg-accent text-foreground",
                )}
                role="option"
                aria-selected={active}
                data-highlight={active}
                data-testid={`agent-mention-item-${a.id}`}
              >
                <Bot className="size-4 text-primary shrink-0 mt-0.5" />
                <span className="min-w-0 flex-1">
                  {/* 简短中英文名称（如「Leon 外贸增长黑客」），与 ?agent= 跳转前缀同格式 */}
                  <span className="block truncate font-medium">
                    {formatAgentMentionLabel(a)}
                  </span>
                  {a.role && a.role !== a.name && !a.shortName?.zh && (
                    <span className="block truncate text-[11px] font-normal text-muted-foreground">
                      {a.role}
                    </span>
                  )}
                  {a.description && (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {a.description}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 底部操作提示 */}
      <div className="mt-1 pt-1 border-t border-border/60 px-2.5 py-1 flex items-center gap-2 text-[10px] text-muted-foreground/70 select-none">
        <span>↑↓ 选择</span>
        <span>Enter 确认</span>
        <span>Esc 关闭</span>
        <button
          type="button"
          onClick={() => {
            onClose();
            router.push("/brain/agents");
          }}
          className="ml-auto inline-flex items-center gap-0.5 hover:text-primary transition-colors"
        >
          <Plus className="size-2.5" />
          管理智能体
        </button>
      </div>
    </motion.div>
  );
}
