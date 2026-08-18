"use client";

/**
 * 合规信任组件族（阶段 3.5）
 *
 * - ComplianceTrustBar：合规信任条。把「无授权禁止反拆 / 无证据拒绝生成 /
 *   三重人工审批 / 全程审计留痕」四条合规承诺前置到入口展示，
 *   对标 oumomo 的信任徽章区，强化 B 端差异化（合规即卖点）。
 * - OriginalityBadge：原创性检查徽章。反拆阶段 originalityCheck 的
 *   通过/风险双态可视化（此前 UI 不分真值一律显示"通过"）。
 *
 * Vercel 风格对齐（v3.1）：
 *  —— 信任条用 border-border 全透明度，去除 /60 透明度变体
 *  —— 徽章圆角统一 rounded-full，语义色仅用 border + text（不加 bg tint）
 *  —— 成功色图标保留（语义指示），文字用 muted-foreground
 */

import { ShieldCheck, FileCheck, Lock, ScrollText, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

const TRUST_POINTS = [
  { icon: FileCheck, label: "无授权禁止反拆", desc: "授权声明必填" },
  { icon: ShieldCheck, label: "无证据拒绝生成", desc: "主张须有依据" },
  { icon: Lock, label: "三重人工审批", desc: "脚本/成片/下一条" },
  { icon: ScrollText, label: "全程审计留痕", desc: "每步可回溯" },
] as const;

export function ComplianceTrustBar({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 rounded-lg border border-border bg-card px-3",
        compact ? "py-1.5" : "py-2.5",
      )}
      role="list"
      aria-label="合规承诺"
    >
      {TRUST_POINTS.map(({ icon: Icon, label, desc }) => (
        <div key={label} role="listitem" className="flex items-center gap-1.5" title={desc}>
          <Icon className="size-3.5 shrink-0 text-success" />
          <span className="text-[11px] text-muted-foreground">
            {label}
            {!compact && <span className="ml-1 text-muted-foreground/60">{desc}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function OriginalityBadge({ pass }: { pass: boolean }) {
  return pass ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-success/40 px-2 py-0.5 text-xs font-medium text-success">
      <ShieldCheck className="size-3.5" />
      原创性检查通过
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-danger/40 px-2 py-0.5 text-xs font-medium text-danger">
      <AlertTriangle className="size-3.5" />
      原创性风险 · 需人工复核
    </span>
  );
}
