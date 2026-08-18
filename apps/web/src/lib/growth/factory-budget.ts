/**
 * 内容工厂成本预估（阶段 3.4 · 前置）
 *
 * 与服务端熔断（industry-pack-sdk checkBudget）同源公式：
 * totalCost = shots × candidatesPerShot × unitPrice，totalCost > maxCostPerRun 判超限。
 * 注意：本模块跑在浏览器端，禁止直接 import SDK（其 dist 含 Node 依赖 fs，会炸客户端构建）；
 * 等价性由 __tests__ 中对照 SDK 真实实现保障。
 *
 * 预估口径：镜数 = 时长档 ÷ 每镜秒数（脚本未生成，实际以分镜数为准）；
 * 候选数与编排层 runProducingB 的 candidatesPerShot 保持一致。
 */

export const SECONDS_PER_SHOT = 5;
export const CANDIDATES_PER_SHOT = 2;

export interface RunBudgetEstimate {
  /** 预估镜数 */
  shots: number;
  /** 每镜候选数 */
  candidatesPerShot: number;
  /** 单候选渲染单价（RenderProfile.unitPrice） */
  unitPrice: number;
  /** 单轮预算上限（RenderProfile.maxCostPerRun） */
  maxCost: number;
  /** 预估总成本 = shots × candidates × unitPrice */
  totalCost: number;
  /** 是否超限（超限将触发服务端熔断） */
  ok: boolean;
}

/**
 * 按时长档预估单轮成本；unitPrice/maxCostPerRun 缺失（未加载 RenderProfile）时返回 null，
 * 调用方跳过预估展示（不阻塞启动）。
 */
export function estimateRunBudget(
  durationSec: number,
  unitPrice: number | null | undefined,
  maxCostPerRun: number | null | undefined,
): RunBudgetEstimate | null {
  if (unitPrice == null || maxCostPerRun == null || maxCostPerRun <= 0 || durationSec <= 0) return null;
  const shots = Math.max(1, Math.ceil(durationSec / SECONDS_PER_SHOT));
  const totalCost = shots * CANDIDATES_PER_SHOT * unitPrice;
  return {
    shots,
    candidatesPerShot: CANDIDATES_PER_SHOT,
    unitPrice,
    maxCost: maxCostPerRun,
    totalCost,
    ok: totalCost <= maxCostPerRun,
  };
}
