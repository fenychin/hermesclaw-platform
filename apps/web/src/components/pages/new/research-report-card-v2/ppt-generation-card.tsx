/**
 * PptGenerationCard —— 深度研究报告底部「生成演示 PPT」指引卡片
 *
 * 背景：报告生成后，用户手动追问"把以上报告生成 N 页 PPT"常被误判为研究主题，
 * 且上下文易丢失。此卡片把「页数」收敛为前端可点选项：
 *  - 视觉风格：Style B（瑞士国际主义无衬线网格）已固化为默认，不在前端露出
 *  - 页数预设：10 / 15 / 20
 * 用户在卡片内直接确认（非模态、内联，贯彻「对话即交付」），
 * 卡片据此调用 buildPptGenerationRequest 组装自包含指令，
 * 再由上层 onGeneratePpt 直接 sendMessage（绕开 dispatch，杜绝研究误判）。
 *
 * 2026-11-11 简化（用户反馈卡片太复杂）：移除风格选择、风格提示与操作脚注，
 * 仅保留「标题 + 取材副标题 + 页数选择 + 生成按钮」。
 *
 * data-testid:
 *  - ppt-generation-card
 *  - ppt-generation-subtitle
 *  - ppt-generation-pages-{n}
 *  - ppt-generation-generate
 */

"use client";

import { useMemo, useState } from "react";
import { Presentation } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import {
  buildPptGenerationRequest,
  buildPptGenerationRequestFromContent,
  PPT_DEFAULT_PAGES,
  PPT_DEFAULT_STYLE_ID,
  PPT_PAGE_PRESETS,
  type PptGenerationRequest,
} from "@/lib/ppt-generation";

export interface PptGenerationCardProps {
  /** 结构化 V2 报告（优先使用；与 sourceContent 二选一） */
  report?: ResearchReportBodyV2;
  /** 旧版 Markdown 报告全文（无结构化 body 时使用），随卡片构建自包含指令 */
  sourceContent?: string;
  /** 报告标题（用于副标题取材；缺省从 sourceContent 首行标题解析） */
  sourceTitle?: string;
  /** 确认生成时回调（携带自包含指令，由上层 sendMessage） */
  onGeneratePpt: (req: PptGenerationRequest) => void;
}

export function PptGenerationCard({
  report,
  sourceContent,
  sourceTitle,
  onGeneratePpt,
}: PptGenerationCardProps) {
  const [pages, setPages] = useState<number>(PPT_DEFAULT_PAGES);

  // 取材标题（副标题展示 + 指令内嵌）：结构化报告优先，其次显式标题，最后从正文解析
  const materialTitle = useMemo(() => {
    if (report?.title) return report.title;
    if (sourceTitle?.trim()) return sourceTitle.trim();
    const first = (sourceContent || "").split("\n").find((l) => l.trim().startsWith("#")) || "";
    const parsed = first.replace(/^#+\s*/, "").trim();
    return parsed || "深度研究报告";
  }, [report, sourceTitle, sourceContent]);

  // 默认风格（Style B）+ 页数 → 一组可直接发送的指令（依赖报告内容，可被 memo 缓存）
  const request = useMemo(() => {
    if (report) return buildPptGenerationRequest(report, PPT_DEFAULT_STYLE_ID, pages);
    return buildPptGenerationRequestFromContent(
      sourceContent ?? "",
      PPT_DEFAULT_STYLE_ID,
      pages,
      materialTitle,
    );
  }, [report, sourceContent, pages, materialTitle]);

  return (
    <section
      className="border-t border-border bg-muted/30 px-4 py-3"
      data-testid="ppt-generation-card"
      aria-label="将本报告生成为演示 PPT"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <Presentation className="size-3.5 text-primary" aria-hidden="true" />
        <span>将本报告生成为演示 PPT</span>
        <Badge variant="secondary" className="ml-auto font-mono text-[10px]">
          输出 HTML · 单文件 · 可翻页
        </Badge>
      </div>
      <p
        className="mt-0.5 text-[11px] text-muted-foreground"
        data-testid="ppt-generation-subtitle"
      >
        取材：{materialTitle} · 点击确认即可直接输出 PPT HTML
      </p>

      {/* 页数选择 */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {PPT_PAGE_PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPages(p)}
            data-testid={`ppt-generation-pages-${p}`}
            aria-pressed={pages === p}
            className={cn(
              "rounded-md border px-3 py-1 font-mono text-xs transition-colors",
              pages === p
                ? "border-primary/50 bg-primary/10 text-foreground"
                : "border-border/60 text-muted-foreground hover:border-hint/60 hover:text-foreground",
            )}
          >
            {p} 页
          </button>
        ))}
        <Button
          size="sm"
          className="ml-auto"
          data-testid="ppt-generation-generate"
          onClick={() => onGeneratePpt({ ...request, pages })}
        >
          生成 PPT
        </Button>
      </div>
    </section>
  );
}

export default PptGenerationCard;
