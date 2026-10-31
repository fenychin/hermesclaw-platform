/**
 * 知识库 ETL 工程估算引擎（套餐 3）—— 前端纯函数即时测算
 *
 * 依据文档页数 / 音视频时长 / 分片参数，动态测算：
 * 人工整理耗时 vs AI 自动化耗时、预估 Chunk 切片总数、向量索引内存占用、
 * 检索准确率提升基线（45% → 92%+）。全部为透明口径的近似模型，无 IO。
 */

import type { KnowledgePipeline } from "@orrix/agent-os/event-contracts";
import type { CompassCountry } from "@orrix/agent-os/event-contracts";
import { COUNTRY_BASELINES } from "./country-industry-const";

/** 人工整理口径：每页阅读+录入分钟数 */
const MANUAL_MINUTES_PER_PAGE = 2.5;
/** 人工口径：音视频听打整理倍率（1 小时素材需 3 小时人工） */
const MANUAL_AV_REALTIME_MULTIPLE = 3;
/** AI 口径：OCR/版面解析每页秒数 */
const AI_SECONDS_PER_PAGE = 2;
/** AI 口径：语音转写加速比（8x 实时） */
const AI_AV_SPEEDUP = 8;
/** 每页平均 Token 数（繁中/双语混排近似） */
export const TOKENS_PER_PAGE = 600;
/** 向量维度（按所选 Embedding 模型切换：BGE-M3=1024 / OpenAI-3-large=3072） */
export function embeddingDims(pipeline: KnowledgePipeline): number {
  return pipeline.embeddingModel === "openai_3_large" ? 3072 : 1024;
}
/** 单向量字节数（float32） */
function bytesPerVector(pipeline: KnowledgePipeline): number {
  return embeddingDims(pipeline) * 4;
}
/** HNSW 索引与元数据开销系数 */
const INDEX_OVERHEAD = 1.6;

export interface KnowledgeEtlEstimate {
  /** 人工整理总耗时（小时） */
  manualHours: number;
  /** AI 自动化 ETL 总耗时（小时） */
  aiHours: number;
  /** 耗时压缩倍数（如 42x） */
  speedupMultiple: number;
  /** 预估 Chunk 切片总数 */
  estimatedChunks: number;
  /** 向量索引内存占用（GB，含 HNSW 开销） */
  vectorMemoryGB: number;
  /** 检索准确率基线（%） */
  accuracyBeforePct: number;
  /** 检索准确率提升目标（%） */
  accuracyAfterPct: number;
  /** 人工整理折算人力成本（本地货币） */
  manualLaborCost: number;
}

export function estimateKnowledgeEtl(
  pipeline: KnowledgePipeline,
  country: CompassCountry,
): KnowledgeEtlEstimate {
  const { totalDocPages: pages, totalAvHours: avHours } = pipeline;

  // 耗时估算
  const manualHours =
    (pages * MANUAL_MINUTES_PER_PAGE) / 60 + avHours * MANUAL_AV_REALTIME_MULTIPLE;
  const aiHours = (pages * AI_SECONDS_PER_PAGE) / 3600 + avHours / AI_AV_SPEEDUP;
  const speedupMultiple = Math.max(1, Math.round(manualHours / Math.max(aiHours, 0.1)));

  // Chunk 估算：总 Token / 有效块长（父子分片因冗余父块上浮 35%）
  const totalTokens = pages * TOKENS_PER_PAGE;
  const effectiveChunkTokens = pipeline.chunkSizeTokens * (1 - pipeline.chunkOverlapPct / 100);
  const rawChunks = Math.ceil(totalTokens / Math.max(effectiveChunkTokens, 64));
  const estimatedChunks = Math.round(
    rawChunks * (pipeline.chunkingMode === "parent_child" ? 1.35 : 1),
  );

  // 向量内存（GB）
  const vectorMemoryGB =
    Math.round(((estimatedChunks * bytesPerVector(pipeline) * INDEX_OVERHEAD) / 1024 ** 3) * 100) / 100;

  // 检索准确率基线：45% 起步，按所选能力叠加
  let accuracyAfterPct = 45;
  if (pipeline.hybridRetrieval) accuracyAfterPct += 22; // 稠密+稀疏混合检索
  if (pipeline.chunkingMode === "parent_child") accuracyAfterPct += 8; // 父子上下文回传
  if (pipeline.graphExtraction) accuracyAfterPct += 12; // 知识图谱多跳推理
  if (pipeline.vectorStore === "hybrid_rerank_guardrail") accuracyAfterPct += 10; // 重排精排
  accuracyAfterPct = Math.min(97, accuracyAfterPct);

  // 人工成本折算：月薪 / 176 小时
  const hourlyRate = COUNTRY_BASELINES[country].baselineFrontlineSalary / 176;

  return {
    manualHours: Math.round(manualHours),
    aiHours: Math.round(aiHours * 10) / 10,
    speedupMultiple,
    estimatedChunks,
    vectorMemoryGB,
    accuracyBeforePct: 45,
    accuracyAfterPct,
    manualLaborCost: Math.round(manualHours * hourlyRate),
  };
}
