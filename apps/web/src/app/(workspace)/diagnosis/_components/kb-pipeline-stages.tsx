"use client";

import { useMemo } from "react";
import { AlertTriangle, Check, Database } from "lucide-react";
import { LabeledSlider } from "./labeled-slider";
import {
  KB_ASSET_TYPE_OPTIONS,
  KB_CHUNKING_MODE_OPTIONS,
  KB_CHUNK_SIZE_OPTIONS,
  KB_CLEANING_OPERATOR_OPTIONS,
  KB_VECTOR_STORE_OPTIONS,
} from "@/lib/compass/country-industry-const";
import { estimateKnowledgeEtl, embeddingDims } from "@/lib/compass/knowledge-etl";
import type {
  CompassCountry,
  KnowledgePipeline,
} from "@orrix/agent-os/event-contracts";
import { t } from "@/lib/compass/i18n/locale";
import { cn } from "@/lib/utils";

interface KbPipelineStagePanelProps {
  /** 当前阶段（0-4，对应 S1-S5）—— 每步只渲染对应阶段，杜绝五阶段堆叠 */
  stageIndex: number;
  pipeline: KnowledgePipeline;
  country: CompassCountry;
  onChange: (patch: Partial<KnowledgePipeline>) => void;
}

function CheckboxCard({
  label,
  hint,
  checked,
  onToggle,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className={cn(
        "flex min-h-14 items-start gap-3 rounded-lg border px-4 py-3 text-left transition-colors",
        checked ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded border",
          checked ? "border-brand bg-brand text-brand-foreground" : "border-border",
        )}
      >
        {checked && <Check className="size-3" />}
      </span>
      <span className="min-w-0">
        <span className={cn("block text-sm font-medium", checked ? "text-brand" : "text-foreground")}>
          {label}
        </span>
        {hint && <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">{hint}</span>}
      </span>
    </button>
  );
}

function RadioCard({
  label,
  hint,
  active,
  onSelect,
}: {
  label: string;
  hint?: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onSelect}
      className={cn(
        "flex min-h-14 flex-col justify-center gap-0.5 rounded-lg border px-4 py-3 text-left transition-colors",
        active ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
      )}
    >
      <span className={cn("text-sm font-medium", active ? "text-brand" : "text-foreground")}>{label}</span>
      {hint && <span className="text-[11px] leading-relaxed text-muted-foreground">{hint}</span>}
    </button>
  );
}

/** 阶段内实时工程测算条（本阶段关键数字，随参数即时跳动） */
function StageMetrics({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 rounded-lg border border-brand/20 bg-brand/5 p-3 sm:grid-cols-3">
      {items.map((item) => (
        <div key={item.label}>
          <p className="text-[10px] text-muted-foreground">{item.label}</p>
          <p className="text-sm font-bold tabular-nums text-brand">{item.value}</p>
        </div>
      ))}
    </div>
  );
}

/**
 * 知识库五阶段配置面板 —— 每次只渲染 stageIndex 对应的阶段（真实分步问卷），
 * 各阶段注入实时工程测算（切片数 / 向量内存 / 准确率基线），参数来自契约
 * KnowledgePipeline，测算口径来自 knowledge-etl 引擎。
 */
export function KbPipelineStagePanel({
  stageIndex,
  pipeline,
  country,
  onChange,
}: KbPipelineStagePanelProps) {
  const etl = useMemo(() => estimateKnowledgeEtl(pipeline, country), [pipeline, country]);

  const toggleAsset = (v: KnowledgePipeline["assetTypes"][number]) => {
    const next = pipeline.assetTypes.includes(v)
      ? pipeline.assetTypes.filter((x) => x !== v)
      : [...pipeline.assetTypes, v];
    onChange({ assetTypes: next.length ? next : pipeline.assetTypes });
  };
  const toggleOperator = (v: KnowledgePipeline["cleaningOperators"][number]) => {
    const next = pipeline.cleaningOperators.includes(v)
      ? pipeline.cleaningOperators.filter((x) => x !== v)
      : [...pipeline.cleaningOperators, v];
    onChange({ cleaningOperators: next.length ? next : pipeline.cleaningOperators });
  };

  // ── 阶段 1：多模态数据源盘点 ──
  if (stageIndex === 0) {
    return (
      <div className="space-y-5">
        <section className="space-y-3">
          <h4 className="text-sm font-semibold text-foreground">{t("存量资产类型（勾选后自动推荐清洗算子）", country)}</h4>
          <div className="grid gap-2">
            {KB_ASSET_TYPE_OPTIONS.map((opt) => (
              <CheckboxCard
                key={opt.value}
                label={opt.label}
                hint={opt.hint}
                checked={pipeline.assetTypes.includes(opt.value)}
                onToggle={() => toggleAsset(opt.value)}
              />
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <h4 className="text-sm font-semibold text-foreground">{t("规模预估（真实数据口径，驱动工程账）", country)}</h4>
          <div className="grid gap-6 sm:grid-cols-2">
            <LabeledSlider
              label={t("预估存量文档总页数", country)}
              value={pipeline.totalDocPages}
              min={1000}
              max={500000}
              step={1000}
              onChange={(v) => onChange({ totalDocPages: v })}
              format={(v) => `${v.toLocaleString("en-US")} 页`}
              marks={["1,000 页", "500,000 页"]}
            />
            <LabeledSlider
              label={t("音视频总时长", country)}
              value={pipeline.totalAvHours}
              min={10}
              max={5000}
              step={10}
              onChange={(v) => onChange({ totalAvHours: v })}
              format={(v) => `${v.toLocaleString("en-US")} 小时`}
              marks={["10 小时", "5,000 小时"]}
            />
          </div>
        </section>

        <StageMetrics
          items={[
            { label: "文档 Token 量（约）", value: `${(pipeline.totalDocPages * 600).toLocaleString("en-US")} tk` },
            { label: "人工整理耗时", value: `${etl.manualHours.toLocaleString("en-US")} 小时` },
            { label: "AI 自动化耗时", value: `${etl.aiHours.toLocaleString("en-US")} 小时` },
          ]}
        />

        <div className="space-y-1.5 rounded-lg border border-warning/30 bg-warning/5 p-3">
          <p className="flex items-center gap-1.5 text-xs font-medium text-warning">
            <AlertTriangle className="size-3.5" />
            清洗算子建议（阶段 2 将自动对齐）
          </p>
          <ul className="space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {pipeline.assetTypes.includes("complex_docs") && <li>· 复杂排版文档 → 建议启用「复杂跨页表格无损还原」</li>}
            {pipeline.assetTypes.includes("scans") && (
              <li>· 影像与扫描件 → 必须启用「多语种高精度 OCR」与「隐私合规前置清洗」</li>
            )}
            {pipeline.assetTypes.includes("av_media") && (
              <li>· 音视频资产 → 依赖「多语种语音转写 + 说话人分离」方可入库</li>
            )}
          </ul>
        </div>
      </div>
    );
  }

  // ── 阶段 2：深度解析与版面清洗 ──
  if (stageIndex === 1) {
    const missingOcr = pipeline.assetTypes.includes("scans") && !pipeline.cleaningOperators.includes("multilingual_ocr_asr");
    const missingMasking =
      !pipeline.cleaningOperators.includes("privacy_masking");
    return (
      <div className="space-y-4">
        <div className="grid gap-2">
          {KB_CLEANING_OPERATOR_OPTIONS.map((opt) => (
            <CheckboxCard
              key={opt.value}
              label={t(opt.label, country)}
              hint={t(opt.hint, country)}
              checked={pipeline.cleaningOperators.includes(opt.value)}
              onToggle={() => toggleOperator(opt.value)}
            />
          ))}
        </div>

        {missingOcr && (
          <p className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/5 p-3 text-xs text-danger">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            阶段 1 已勾选「影像与扫描件」，但未启用「多语种高精度 OCR」—— 扫描件将无法入库，请补选。
          </p>
        )}
        {missingMasking && (
          <p className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            未启用「隐私与合规前置清洗」：属地法规（PDPO / PIPL / HIPAA）要求身份证、病历等敏感实体
            入库前脱敏 —— 强烈建议补选，否则知识库存在合规暴露面。
          </p>
        )}

        <StageMetrics
          items={[
            { label: "已选清洗算子", value: `${pipeline.cleaningOperators.length} / 4` },
            { label: "待入库文档", value: `${pipeline.totalDocPages.toLocaleString("en-US")} 页` },
            { label: "待转写音视频", value: `${pipeline.totalAvHours.toLocaleString("en-US")} 小时` },
          ]}
        />
      </div>
    );
  }

  // ── 阶段 3：智能文本分片 ──
  if (stageIndex === 2) {
    const effective = Math.round(pipeline.chunkSizeTokens * (1 - pipeline.chunkOverlapPct / 100));
    return (
      <div className="space-y-4">
        <div role="radiogroup" aria-label="分片模式" className="grid gap-2 sm:grid-cols-2">
          {KB_CHUNKING_MODE_OPTIONS.map((opt) => (
            <RadioCard
              key={opt.value}
              label={opt.label}
              hint={opt.hint}
              active={pipeline.chunkingMode === opt.value}
              onSelect={() => onChange({ chunkingMode: opt.value })}
            />
          ))}
        </div>

        <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-4">
          <div className="space-y-2">
            <span className="text-sm text-foreground">Chunk Size（Token 数）</span>
            <div role="radiogroup" aria-label="Chunk 大小" className="grid grid-cols-3 gap-2">
              {KB_CHUNK_SIZE_OPTIONS.map((opt) => {
                const active = pipeline.chunkSizeTokens === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onChange({ chunkSizeTokens: opt.value })}
                    className={cn(
                      "min-h-11 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                      active
                        ? "border-brand bg-brand/10 text-brand"
                        : "border-border bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <LabeledSlider
            label={t("Chunk Overlap 重叠率", country)}
            value={pipeline.chunkOverlapPct}
            min={10}
            max={25}
            onChange={(v) => onChange({ chunkOverlapPct: v })}
            format={(v) => `${v}%`}
            marks={["10%", "25%"]}
            hint={t("太细丢失上下文、太粗引入噪音 —— 512 Token + 15% 为行业均衡值", country)}
          />
        </div>

        <StageMetrics
          items={[
            { label: "有效块长", value: `${effective} Token` },
            { label: "预估切片总数", value: etl.estimatedChunks.toLocaleString("en-US") },
            { label: "父子分片冗余", value: pipeline.chunkingMode === "parent_child" ? "+35%" : "无" },
          ]}
        />
      </div>
    );
  }

  // ── 阶段 4：向量化与知识图谱 ──
  if (stageIndex === 3) {
    const dims = embeddingDims(pipeline);
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-foreground">{t("Embedding 模型（决定向量维度与内存占用）", country)}</h4>
          <div role="radiogroup" aria-label="Embedding 模型" className="grid gap-2 sm:grid-cols-2">
            <RadioCard
              label={t("A · BGE-M3 多语言稠密向量", country)}
              hint={t("1024 维 · 中英双语表现强 · 可私有化部署，数据不出境", country)}
              active={pipeline.embeddingModel === "bge_m3"}
              onSelect={() => onChange({ embeddingModel: "bge_m3" })}
            />
            <RadioCard
              label={t("B · OpenAI text-embedding-3-large", country)}
              hint={t("3072 维 · 精度上限更高 · 数据出境，适合无合规顾虑场景", country)}
              active={pipeline.embeddingModel === "openai_3_large"}
              onSelect={() => onChange({ embeddingModel: "openai_3_large" })}
            />
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <CheckboxCard
            label={t("混合检索：稠密 + 稀疏向量", country)}
            hint={t("语义向量 + BM25 关键词精准匹配产品型号/法规条文（+22% 准确率）", country)}
            checked={pipeline.hybridRetrieval}
            onToggle={() => onChange({ hybridRetrieval: !pipeline.hybridRetrieval })}
          />
          <CheckboxCard
            label={t("行业知识图谱三元组抽取", country)}
            hint={t("如「客户-偏好-疗程-禁忌症」或「企业-股东-合规风险」，支持多跳推理（+12%）", country)}
            checked={pipeline.graphExtraction}
            onToggle={() => onChange({ graphExtraction: !pipeline.graphExtraction })}
          />
        </div>

        <StageMetrics
          items={[
            { label: "向量维度", value: `${dims} 维` },
            { label: "预估向量内存", value: `${etl.vectorMemoryGB} GB` },
            { label: "检索准确率基线", value: `45% → ${etl.accuracyAfterPct}%` },
          ]}
        />
      </div>
    );
  }

  // ── 阶段 5：向量库落库 ──
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="向量库底座" className="grid gap-2">
        {KB_VECTOR_STORE_OPTIONS.map((opt) => (
          <RadioCard
            key={opt.value}
            label={t(opt.label, country)}
            hint={t(opt.hint, country)}
            active={pipeline.vectorStore === opt.value}
            onSelect={() => onChange({ vectorStore: opt.value })}
          />
        ))}
      </div>

      <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3">
        <p className="text-xs font-medium text-foreground">检索质量投影（45% → 目标）</p>
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-brand transition-all duration-500"
            style={{ width: `${Math.min(100, etl.accuracyAfterPct)}%` }}
          />
        </div>
        <p className="text-[11px] text-muted-foreground">
          选「混合检索重排护栏」时：相似度阈值 &lt;0.78 强制拒答转人工 —— 宁可不答、不可乱答。
        </p>
      </div>

      <StageMetrics
        items={[
          { label: "落库切片", value: etl.estimatedChunks.toLocaleString("en-US") },
          { label: "向量内存", value: `${etl.vectorMemoryGB} GB` },
          { label: "准确率目标", value: `${etl.accuracyAfterPct}%+` },
        ]}
      />

      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Database className="size-3 shrink-0" />
        右侧「套餐拓扑」页签底部常驻渲染五步管线全景图，参数与本配置实时联动。
      </p>
    </div>
  );
}
