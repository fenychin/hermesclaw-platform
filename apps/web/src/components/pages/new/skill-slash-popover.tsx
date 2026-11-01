"use client";

/**
 * SkillSlashPopover —— 输入框 / 触发的技能库快捷选择浮层（向上展开）
 *
 * UX 形态（对齐 AgentMentionPopover 交互范式）：
 * - 触发器：command-box textarea 中输入 /（详见 ./skill-slash.ts 触发规则）
 * - 定位：position: fixed 锚定到 textarea 上边沿，固定向上展开（bottom 锚定）
 * - 列表：GET /api/skills/list（+ 菜单技能子菜单同一数据源），按 name/description/id 过滤
 * - 键盘：↑↓ 切换高亮、Enter/Tab 选中、Esc 关闭；
 *   document 捕获阶段拦截（先于 React root 委托），阻止 Enter 冒泡到 textarea 触发发送；
 *   IME 组合输入中（isComposing / keyCode 229）不拦截，保证中文输入法正常上屏
 * - 选中行为：token 替换为 `/技能名 ` 并自动挂载（command-box 负责，chip 可见 +
 *   随消息 selectedSkillIds 上行走 P1 显式挂载通道）；已挂载技能标注「已挂载」
 *
 * 数据加载：打开时 fetchWithWorkspace("/api/skills/list")（轻量字段，不拉 SKILL.md 全文）
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Check, Loader2, Plus, SearchX, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

/** / 选中回传的最小载荷（id 用于挂载；name 用于 token 替换） */
export type SkillSlashPick = {
  id: string;
  name: string;
};

interface SkillSlashPopoverProps {
  /** 锚定目标 ref：command-box 的 textarea ref */
  anchorRef: React.RefObject<HTMLTextAreaElement | null>;
  /** / 之后的过滤词（由 command-box 的 slash state 派生） */
  query: string;
  /** 本轮已挂载的技能 id（命中项标注「已挂载」） */
  mountedIds: string[];
  /** 选中技能回调（command-box 负责替换 token + 自动挂载） */
  onSelect: (skill: SkillSlashPick) => void;
  /** 关闭回调（Esc / 点击浮层外） */
  onClose: () => void;
}

interface SkillListItem {
  id: string;
  name: string;
  description: string | null;
  sourceLabel?: string;
}

export function SkillSlashPopover({
  anchorRef,
  query,
  mountedIds,
  onSelect,
  onClose,
}: SkillSlashPopoverProps) {
  const router = useRouter();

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

  // ---- 打开时拉取技能库列表（/api/skills/list，与 + 菜单同源） ----
  const [skills, setSkills] = useState<SkillListItem[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    fetchWithWorkspace("/api/skills/list")
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        const list: SkillListItem[] = Array.isArray(json?.data?.skills) ? json.data.skills : [];
        setSkills(list);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- 过滤：name / description / id 实时匹配 ----
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q),
    );
  }, [skills, query]);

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
      // 空列表仅响应 Esc：Enter 放行给 textarea（用户显式发送 / 原文）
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
        if (picked) onSelect({ id: picked.id, name: picked.name });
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

  const showLoading = loading && skills.length === 0;
  const showEmpty = !loading && skills.length === 0;
  const showNoMatch = skills.length > 0 && filtered.length === 0;
  const mountedSet = useMemo(() => new Set(mountedIds), [mountedIds]);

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
        "w-[340px] max-w-[calc(100vw-2rem)]",
        "rounded-lg border border-border shadow-lg",
        "bg-popover text-popover-foreground p-1",
      )}
      role="listbox"
      aria-label="技能库列表"
      data-testid="skill-slash-popover"
    >
      {/* 列表区 */}
      {showLoading && (
        <div className="flex items-center gap-2 px-2.5 py-3 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          <span>正在加载技能库…</span>
        </div>
      )}

      {showEmpty && (
        <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
          技能库为空
          <button
            type="button"
            onClick={() => {
              onClose();
              router.push("/brain/skills");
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
          <span>未找到与 &quot;{query}&quot; 匹配的技能</span>
        </div>
      )}

      {filtered.length > 0 && (
        <div
          ref={listRef}
          className="max-h-60 overflow-y-auto"
          data-testid="skill-slash-list"
        >
          {filtered.map((s, idx) => {
            const active = idx === highlight;
            const mounted = mountedSet.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                // 阻止 mousedown 夺走 textarea 焦点，保证选中后光标仍在输入框
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect({ id: s.id, name: s.name })}
                onMouseEnter={() => setRawHighlight(idx)}
                className={cn(
                  "w-full flex items-start gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                  "text-foreground/80 hover:bg-accent hover:text-foreground",
                  active && "bg-accent text-foreground",
                )}
                role="option"
                aria-selected={active}
                data-highlight={active}
                data-testid={`skill-slash-item-${s.id}`}
              >
                <Sparkles className="size-4 text-brand shrink-0 mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{s.name}</span>
                  {s.description && (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {s.description}
                    </span>
                  )}
                </span>
                {mounted && (
                  <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] text-brand bg-brand/10 border border-brand/20 rounded-full px-1.5 py-px mt-0.5">
                    <Check className="size-2.5" />
                    已挂载
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 底部操作提示 */}
      <div className="mt-1 pt-1 border-t border-border/60 px-2.5 py-1 flex items-center gap-2 text-[10px] text-muted-foreground/70 select-none">
        <span>↑↓ 选择</span>
        <span>Enter 确认并挂载</span>
        <span>Esc 关闭</span>
        <button
          type="button"
          onClick={() => {
            onClose();
            router.push("/brain/skills");
          }}
          className="ml-auto inline-flex items-center gap-0.5 hover:text-primary transition-colors"
        >
          <Plus className="size-2.5" />
          管理技能
        </button>
      </div>
    </motion.div>
  );
}
