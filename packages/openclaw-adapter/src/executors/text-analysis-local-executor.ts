/**
 * MVP LocalExecutor — text-analysis (本地要点总结执行器)
 *
 * 三域归属：OpenClaw Execution Runtime。
 * 责任边界（严格遵守 CLAUDE.md §5.2）：
 *   - 仅消费 dispatch 传入的 TaskEnvelope，不重新创建 TaskEnvelope
 *   - 不调用任何外部 HTTP/SMTP/LLM/文件/mail 通道
 *   - 不修改 TaskEnvelope 的 intent / workflow 字段（Hermes 权限）
 *   - 返回 OpenClawTaskResult（既有契约），不抛异常
 *
 * 行为契约：
 *   - input.text 非空 → 运行本地纯算法要点总结，按空格分词、统计频率、取前 5 名
 *   - input.text 为空或缺失 → 返回 status="failed" + error="empty_input"
 *   - executionMode = "local"（硬编码，写入 output 与 log，禁止冒充外部执行）
 *
 * MVP 范围：仅供演示「Hermes → OpenClaw 闭环」使用，不接入 Tavily / DeepSeek /
 * 真实邮件 / 文件系统 / Gateway。
 */
import type { TaskEnvelope } from "@hermesclaw/event-contracts";
import type { OpenClawTaskResult } from "../types";

/** MVP 执行模式常量（硬编码为 local，禁止 mock 冒充真实外部执行） */
export const TEXT_ANALYSIS_EXECUTION_MODE = "local" as const;
export type TextAnalysisExecutionMode = typeof TEXT_ANALYSIS_EXECUTION_MODE;

/** MVP 输入 schema 类型（仅用于运行时校验，不引入新契约） */
export interface TextAnalysisInput {
  text: string;
  maxPoints?: number;
}

/** MVP 输出 schema 类型 */
export interface TextAnalysisOutput {
  executionMode: TextAnalysisExecutionMode;
  sourceLength: number;
  sentenceCount: number;
  points: Array<{ rank: number; phrase: string; frequency: number }>;
  truncated: boolean;
}

const STOPWORDS = new Set([
  "the", "and", "or", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "to", "of", "in", "on", "for", "as", "by", "with", "from", "at", "this", "that",
  "it", "its", "we", "you", "i", "they", "he", "she", "his", "her", "their",
  "的", "了", "是", "在", "和", "与", "或", "为", "我", "你", "他", "她", "它",
  "我们", "你们", "他们", "这", "那", "这个", "那个", "就", "也", "都", "而",
]);

/**
 * 简易要点提取：按字符 n-gram (1+2) 频率 + 句子切片输出 topN。
 * 输入长度上限 20_000 字符，避免内存异常；超过则截断（标 truncated=true）。
 */
function summarizeLocal(text: string, maxPoints: number): TextAnalysisOutput {
  const HARD_LIMIT = 20_000;
  const truncated = text.length > HARD_LIMIT;
  const source = truncated ? text.slice(0, HARD_LIMIT) : text;

  const sentenceCount = source
    .split(/[。！？!?\n]+/g)
    .map((s) => s.trim())
    .filter(Boolean).length;

  // 1) 词频统计：拆出 uni/bi-gram（中文按字符 2-gram，英文按 word）
  const isChinese = /[一-龥]/.test(source);
  const tokens: string[] = [];
  if (isChinese) {
    for (let i = 0; i < source.length - 1; i += 1) {
      const a = source[i];
      const b = source[i + 1];
      if (/[一-龥]/.test(a) && /[一-龥]/.test(b)) {
        tokens.push(a + b);
      }
    }
  } else {
    tokens.push(...source.toLowerCase().split(/[^a-z0-9]+/g).filter(Boolean));
  }

  const freq = new Map<string, number>();
  for (const t of tokens) {
    if (STOPWORDS.has(t)) continue;
    if (t.length < 2) continue;
    freq.set(t, (freq.get(t) ?? 0) + 1);
  }

  const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.min(5, maxPoints));
  const points = sorted.map(([phrase, frequency], idx) => ({
    rank: idx + 1,
    phrase,
    frequency,
  }));

  return {
    executionMode: TEXT_ANALYSIS_EXECUTION_MODE,
    sourceLength: text.length,
    sentenceCount,
    points,
    truncated,
  };
}

/**
 * LocalExecutor 主体。
 * Hermes caller 构造 TaskEnvelope 并传入：
 *   - envelope.input.text: 待总结文本（必填）
 *   - envelope.input.maxPoints: topN（可选，默认 5）
 */
export const textAnalysisLocalExecutor = async (
  envelope: TaskEnvelope,
): Promise<OpenClawTaskResult> => {
  const taskId = envelope.taskId;
  const startedAt = Date.now();

  const rawInput = (envelope.input ?? {}) as Record<string, unknown>;
  const text = typeof rawInput.text === "string" ? rawInput.text.trim() : "";
  const maxPointsRaw = rawInput.maxPoints;
  const maxPoints =
    typeof maxPointsRaw === "number" && maxPointsRaw > 0
      ? Math.min(10, Math.floor(maxPointsRaw))
      : 5;

  if (!text) {
    return {
      taskId,
      status: "failed",
      error: "empty_input",
      outputs: {
        executionMode: TEXT_ANALYSIS_EXECUTION_MODE,
        reason: "input.text 为空，无法执行本地文本分析",
      },
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    };
  }

  const outputs = summarizeLocal(text, maxPoints);

  return {
    taskId,
    status: "succeeded",
    outputs: outputs as unknown as Record<string, unknown>,
    durationMs: Date.now() - startedAt,
    completedAt: new Date().toISOString(),
  };
};
