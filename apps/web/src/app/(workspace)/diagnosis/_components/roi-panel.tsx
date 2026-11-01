"use client";

import { Clock, Coins, Database, PiggyBank, Timer, TrendingDown, Users, Zap } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { computeCompassRoi } from "@/lib/compass/roi-engine";
import { estimateKnowledgeEtl } from "@/lib/compass/knowledge-etl";
import { formatMoney, COUNTRY_BASELINES } from "@/lib/compass/country-industry-const";
import { createDefaultKnowledgePipeline } from "@/lib/compass/compass-draft";
import type { CompassSubmission } from "@orrix/agent-os/event-contracts";

/**
 * Tab 1 · 💰 跨国经营账与基建成本实时精算
 * 套餐 1/2：三本账（省人含 HR/财务释放 · 省钱含财务防跑冒滴漏 · 抢时）
 * 套餐 3：工程账（人工 vs AI ETL 耗时、切片总数、向量内存、准确率基线）
 */
export function RoiPanel({ submission }: { submission: CompassSubmission }) {
  if (submission.packageMode === "knowledge_infra") {
    return <KnowledgeEtlPanel submission={submission} />;
  }
  return <BusinessRoiPanel submission={submission} />;
}

function BusinessRoiPanel({ submission }: { submission: CompassSubmission }) {
  const roi = computeCompassRoi(submission);
  const money = (n: number) => formatMoney(submission.country, n);
  const baseline = COUNTRY_BASELINES[submission.country];
  const is6x = submission.packageMode === "enterprise_6x";
  const goalLabel =
    submission.clientProfile.coreGoal === "save_labor"
      ? "省人账 · 释放前线重复工时"
      : submission.clientProfile.coreGoal === "save_money"
        ? "省钱账 · 防失血与跑冒滴漏"
        : submission.clientProfile.coreGoal === "save_time"
          ? "抢时账 · 响应制胜防退单"
          : null;

  return (
    <div className="space-y-3">
      {/* 合计卡 */}
      <Card className="border-brand/30 bg-brand/5">
        <CardContent className="flex items-center justify-between gap-4 py-4">
          <div>
            <p className="text-xs text-muted-foreground">
              {baseline.flag} {baseline.label} · 三本账合计（每月可省/可守）
            </p>
            <p className="mt-1 text-2xl font-bold tabular-nums tracking-tight text-brand">
              {money(roi.totalSaved)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              90 天预估 {money(roi.quarterlySaved)}
              {goalLabel ? ` · 目标锁定：${goalLabel}` : ""}
              {roi.calibrated ? ` · 含现场校准（${roi.calibrationFactors.map((f) => f.label).join("、")}）` : ""}
            </p>
          </div>
          <Coins className="size-9 shrink-0 text-brand/40" />
        </CardContent>
      </Card>

      {/* 省人账 */}
      <RoiCard
        icon={<Users className="size-4" />}
        tone="success"
        title={`省人账 · 每月释放有效工时价值${is6x ? "（含 HR/财务后台释放）" : ""}`}
        value={money(roi.laborSaved)}
        lines={[
          `${submission.clientProfile.frontlineStaffCount} 人 × ${money(submission.clientProfile.avgMonthlySalary)} × 30% 机械工时释放${is6x ? " + 8% 后台释放" : ""}`,
          `≈ 每月释放 ${roi.laborHoursReleased.toLocaleString("en-US")} 小时前线工时（AI 接管 80% 夜间/重复问答）`,
        ]}
      />

      {/* 省钱账 */}
      <RoiCard
        icon={<PiggyBank className="size-4" />}
        tone="warning"
        title="省钱账 · 每月守住毛利与防爽约止损"
        value={money(roi.moneySaved)}
        lines={[
          `外包与试错节省 ${money(roi.outsourcingSaved)}／月`,
          `${submission.clientProfile.branchCount} 网点 × ${money(baseline.savingsBase.noShowPerBranchMonthly)} × (流失率 ${submission.clientProfile.noShowRatePct}% ÷ 20%) = ${money(roi.noShowRecovered)}`,
          ...(is6x
            ? [`财务防跑冒滴漏（6+X）+${money(roi.financeLeakPlugged)}／月`]
            : []),
        ]}
      />

      {/* 抢时账 */}
      <RoiCard
        icon={<Timer className="size-4" />}
        tone="brand"
        title="抢时账 · 极速响应与防退单目标"
        value={`${roi.responseBeforeLabel} → ${roi.responseAfterLabel}`}
        lines={[
          `查位与客诉证据包归集 ≤ 3 分钟`,
          `预计拦截超时退单率 ${roi.interceptionTargetPct}%+（死守黄金 15 分钟）`,
        ]}
      />

      <p className="flex items-start gap-1.5 px-1 text-[11px] leading-relaxed text-muted-foreground print:hidden">
        <Clock className="mt-0.5 size-3 shrink-0" />
        测算口径随左侧国家/规模滑块实时联动；知识库 ETL 管线与工程账见「4+X 布阵」页签底部常驻管线图。
        <TrendingDown className="mt-0.5 size-3 shrink-0" />
      </p>
    </div>
  );
}

function KnowledgeEtlPanel({ submission }: { submission: CompassSubmission }) {
  const pipeline = submission.knowledgePipeline ?? createDefaultKnowledgePipeline();
  const etl = estimateKnowledgeEtl(pipeline, submission.country);
  const money = (n: number) => formatMoney(submission.country, n);
  const accPct = Math.min(100, etl.accuracyAfterPct);

  return (
    <div className="space-y-3">
      <Card className="border-brand/30 bg-brand/5">
        <CardContent className="flex items-center justify-between gap-4 py-4">
          <div>
            <p className="text-xs text-muted-foreground">人工整理 vs AI 自动化 ETL · 耗时对比</p>
            <p className="mt-1 text-2xl font-bold tabular-nums tracking-tight text-brand">
              {etl.speedupMultiple}× 提速
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              人工 {etl.manualHours.toLocaleString("en-US")} 小时（约 {money(etl.manualLaborCost)} 人力成本）→ AI 仅 {etl.aiHours.toLocaleString("en-US")} 小时
            </p>
          </div>
          <Zap className="size-9 shrink-0 text-brand/40" />
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3">
        <RoiCard
          icon={<Database className="size-4" />}
          tone="brand"
          title="预估 Chunk 切片总数"
          value={etl.estimatedChunks.toLocaleString("en-US")}
          lines={[
            `${pipeline.chunkSizeTokens} Token · 重叠 ${pipeline.chunkOverlapPct}%`,
            pipeline.chunkingMode === "parent_child" ? "父子分片（含父块冗余 +35%）" : "语义边界自适应分片",
          ]}
        />
        <RoiCard
          icon={<Database className="size-4" />}
          tone="warning"
          title="向量索引内存占用"
          value={`${etl.vectorMemoryGB} GB`}
          lines={[
            "1024 维稠密向量 · 含 HNSW 索引开销",
            pipeline.vectorStore === "pgvector" ? "PGVector 落库（零额外运维）" : pipeline.vectorStore === "qdrant_milvus" ? "独立集群（亿级向量）" : "重排护栏落库",
          ]}
        />
      </div>

      <Card>
        <CardContent className="space-y-2 py-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-muted-foreground">知识检索准确率提升基线</span>
            <span className="font-bold tabular-nums text-brand">
              {etl.accuracyBeforePct}% → {etl.accuracyAfterPct}%+
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-brand transition-all duration-500"
              style={{ width: `${accPct}%` }}
            />
          </div>
          <ul className="space-y-1 pt-1 text-[11px] leading-relaxed text-muted-foreground">
            <li>· 混合检索（稠密 + 稀疏）{pipeline.hybridRetrieval ? "已启用 +22%" : "未启用"}</li>
            <li>· 父子文档层级分片{pipeline.chunkingMode === "parent_child" ? "已启用 +8%" : "未启用"}</li>
            <li>· 知识图谱多跳推理{pipeline.graphExtraction ? "已启用 +12%" : "未启用"}</li>
            <li>· 重排精排护栏{pipeline.vectorStore === "hybrid_rerank_guardrail" ? "已启用 +10%" : "未启用"}（相似度不足强制拒答转人工）</li>
          </ul>
        </CardContent>
      </Card>

      <p className="px-1 text-[11px] leading-relaxed text-muted-foreground print:hidden">
        测算口径随左侧五阶段滑块实时联动；金额为月度经营账口径（非财务承诺）。
      </p>
    </div>
  );
}

function RoiCard({
  icon,
  title,
  value,
  lines,
  tone,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  lines: string[];
  tone: "success" | "warning" | "brand";
}) {
  const toneClass =
    tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-brand";
  return (
    <Card>
      <CardContent className="space-y-2 py-4">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span className={toneClass}>{icon}</span>
          <span className="text-xs font-medium">{title}</span>
        </div>
        <p className={`text-xl font-bold tabular-nums tracking-tight ${toneClass}`}>{value}</p>
        <ul className="space-y-1">
          {lines.map((line, i) => (
            <li key={i} className="text-xs leading-relaxed text-muted-foreground">
              · {line}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
