"use client";

/**
 * ShotCandidateGrid —— 抽卡网格（ORRIX §3.4.4 抽卡室）
 * 分镜纵向排列，候选横向并排，悬浮即播放，每镜「选这张」单选。
 *
 * Vercel 风格对齐（v3.1）：
 *  —— 卡片统一 rounded-lg + border-border，去除 bg-brand/10 tint
 *  —— 选中态用 border-foreground + bg-secondary（单色层次），不再用品牌紫
 *  —— 选中角标用 bg-primary（单色），不用 bg-brand
 */
import { Check, Play } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ShotCandidate {
  id: string;
  assetId?: string;
  candidateIndex: number;
  provider: string;
  cost: number;
}

export interface ShotRow {
  shotId: string;
  order: number;
  prompt: string;
  candidates: ShotCandidate[];
  selectedCandidateId?: string;
  onSelect?: (shotId: string, candidateId: string) => void;
}

export function ShotCandidateGrid({
  shots,
  onSelect,
}: {
  shots: ShotRow[];
  onSelect?: (shotId: string, candidateId: string) => void;
}) {
  return (
    <div className="space-y-4">
      {shots.map((shot) => (
        <div key={shot.shotId} className="rounded-lg border border-border p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-sm font-medium">镜 {shot.order + 1}</div>
            <div className="text-[10px] text-muted-foreground truncate max-w-[60%]">{shot.prompt}</div>
          </div>
          <div className="flex gap-3 overflow-x-auto">
            {shot.candidates.map((c) => {
              const selected = shot.selectedCandidateId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => (onSelect ?? shot.onSelect)?.(shot.shotId, c.id)}
                  className={cn(
                    "group relative flex aspect-video w-32 shrink-0 flex-col items-center justify-center rounded-lg border transition-colors",
                    selected ? "border-foreground bg-secondary" : "border-border bg-card hover:bg-accent",
                  )}
                >
                  <Play className="size-5 text-muted-foreground group-hover:text-foreground" />
                  <span className="text-[10px] text-muted-foreground">候选 {c.candidateIndex + 1}</span>
                  <span className="text-[10px] text-muted-foreground">${c.cost}</span>
                  {selected && (
                    <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-3" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
