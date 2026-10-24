"use client";

import { BadgeCheck, Bot, Lock, LockOpen, ShieldCheck, Sparkle, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { deriveAgentBlueprint, type CompassInsightCounts } from "@/lib/compass/compass-agent-blueprint";
import { deriveBattleMap } from "@/lib/compass/battle-map";
import { createDefaultKnowledgePipeline } from "@/lib/compass/compass-draft";
import { flattenCompassAnswers } from "@orrix/agent-os/event-contracts";
import { formatMoney } from "@/lib/compass/country-industry-const";
import { t } from "@/lib/compass/i18n/locale";
import { EtlPipelineStrip } from "./etl-pipeline-strip";
import type { CompassSubmission } from "@orrix/agent-os/event-contracts";
import { cn } from "@/lib/utils";

/**
 * Tab 2 · 🕸️ 套餐拓扑与知识清洗管线可视化
 * 上部：4+X / 6+X 智能体卡片矩阵；底部常驻：5 步知识库 ETL 管线图（流光联动）。
 */
export function BattleMapPanel({
  submission,
  insights,
}: {
  submission: CompassSubmission;
  /** 历史高频洞察（注入蓝图推荐态，自我升级） */
  insights?: CompassInsightCounts;
}) {
  const blueprint = deriveAgentBlueprint(submission, insights);
  const is6x = submission.packageMode === "enterprise_6x";
  const map = deriveBattleMap(flattenCompassAnswers(submission), submission.guardrails, {
    includeExtended: is6x,
  });
  const totalSkills = is6x ? 24 : 16;
  const money = (n: number) => formatMoney(submission.country, n);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Zap className="size-4 text-brand" />
          <span className="text-muted-foreground">{t("已确认", submission.country)}</span>
          <span className="font-bold tabular-nums text-brand">
            {map.activeSkillTotal} / {totalSkills}
          </span>
          {blueprint.recommendedTotal > 0 && (
            <>
              <span className="text-muted-foreground">· 行业/历史推荐</span>
              <span className="font-bold tabular-nums text-warning">{blueprint.recommendedTotal}</span>
            </>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {blueprint.insightNote ?? "随左侧问卷实时推导 · 星标为最佳适配推荐"}
        </span>
      </div>

      {/* 智能体卡片矩阵 */}
      <div className="grid gap-3 md:grid-cols-2">
        {blueprint.agents.map((agent) => (
          <Card key={agent.id} className={agent.activeCount > 0 ? "border-brand/30" : undefined}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Bot className="size-4 text-brand" />
                <span className="text-sm font-semibold">{t(agent.name, submission.country)}</span>
                <span className="ml-auto text-[10px] font-normal tabular-nums text-muted-foreground">
                  {agent.activeCount}/4{agent.recommendedCount > 0 ? ` +${agent.recommendedCount}★` : ""}
                </span>
              </CardTitle>
              <p className="text-xs text-muted-foreground">{t(agent.role, submission.country)}</p>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-1.5">
              {agent.skills.map((skill) => (
                <Badge
                  key={skill.id}
                  variant="outline"
                  title={
                    skill.status === "recommended"
                      ? skill.recommendationReason
                      : skill.evidence?.answerLabels.join("、") || undefined
                  }
                  className={cn(
                    "gap-1 px-2 py-1 text-[11px]",
                    skill.status === "active"
                      ? "border-brand/40 bg-brand/10 text-brand"
                      : skill.status === "recommended"
                        ? "border-warning/50 bg-warning/10 text-warning"
                        : "border-border text-muted-foreground",
                  )}
                >
                  {skill.status === "active" ? (
                    <BadgeCheck className="size-3" />
                  ) : skill.status === "recommended" ? (
                    <Sparkle className="size-3" />
                  ) : (
                    <span className="size-1.5 rounded-full bg-muted-foreground/40" />
                  )}
                  {t(skill.label, submission.country)}
                </Badge>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* X 治理底座 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-success" />
            <span className="text-sm font-semibold">{t("X 治理底座 · 属地安全锁状态", submission.country)}</span>
          </CardTitle>
          <p className="text-xs text-muted-foreground">{t("审批矩阵：", submission.country)}{map.approvalSummary}</p>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            {map.locks.map((lock) => (
              <div
                key={lock.id}
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2",
                  lock.locked ? "border-success/40 bg-success/5" : "border-border bg-card",
                )}
              >
                {lock.locked ? (
                  <Lock className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : (
                  <LockOpen className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0">
                  <p
                    className={cn(
                      "text-xs font-medium",
                      lock.locked ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {lock.label} {lock.locked ? "· 已启用" : "· 待启用"}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{lock.detail}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-[11px] text-muted-foreground">
            <span>{t("折扣红线", submission.country)} <b className="text-foreground">{submission.guardrails.minDiscountFloorPct}</b></span>
            <span>免审安抚 <b className="text-foreground">{money(submission.guardrails.frontlineSoothingQuotaHKD)}</b></span>
            <span>单日投放熔断 <b className="text-foreground">{money(submission.guardrails.dailyContentBudgetCapHKD)}</b></span>
          </div>
        </CardContent>
      </Card>

      {/* 底部常驻：知识库 ETL 管线图 */}
      <EtlPipelineStrip
        pipeline={submission.knowledgePipeline ?? createDefaultKnowledgePipeline()}
        country={submission.country}
      />
    </div>
  );
}
