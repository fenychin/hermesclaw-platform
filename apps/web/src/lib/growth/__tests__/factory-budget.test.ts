/**
 * 成本预估前置纯逻辑测试（阶段 3.4）
 *
 * 约束：与服务端熔断（industry-pack-sdk checkBudget）同源；
 * 预估镜数 = ceil(时长 / 5s)；候选数固定 2（与编排层一致）；
 * RenderProfile 未加载/无预算上限时返回 null（不阻塞启动）。
 */
import { describe, it, expect } from "vitest";
import { checkBudget } from "@hermesclaw/industry-pack-sdk";
import {
  estimateRunBudget, SECONDS_PER_SHOT, CANDIDATES_PER_SHOT,
} from "../factory-budget";

describe("estimateRunBudget", () => {
  it("15s 档：3 镜 × 2 候选 × $0.5 = $3，未超 $20 上限", () => {
    const est = estimateRunBudget(15, 0.5, 20);
    expect(est).not.toBeNull();
    expect(est!.shots).toBe(3);
    expect(est!.totalCost).toBe(3);
    expect(est!.ok).toBe(true);
  });

  it("30s 档：6 镜 × 2 候选 × $2 = $24，超 $20 上限 → ok=false（前置拦截）", () => {
    const est = estimateRunBudget(30, 2, 20);
    expect(est).not.toBeNull();
    expect(est!.shots).toBe(6);
    expect(est!.totalCost).toBe(24);
    expect(est!.ok).toBe(false);
  });

  it("刚好等于上限不熔断（服务端为 > 判定，同源）", () => {
    const est = estimateRunBudget(15, 0.5, 3);
    expect(est!.totalCost).toBe(3);
    expect(est!.ok).toBe(true);
  });

  it("时长不是整镜倍数向上取整（17s → 4 镜）", () => {
    const est = estimateRunBudget(17, 1, 100);
    expect(est!.shots).toBe(4);
    expect(est!.totalCost).toBe(8);
  });

  it("RenderProfile 未加载（unitPrice 缺失）→ null，不阻塞启动", () => {
    expect(estimateRunBudget(15, undefined, 20)).toBeNull();
    expect(estimateRunBudget(15, null, 20)).toBeNull();
  });

  it("无预算上限（maxCostPerRun 缺失/0）→ null", () => {
    expect(estimateRunBudget(15, 0.5, undefined)).toBeNull();
    expect(estimateRunBudget(15, 0.5, 0)).toBeNull();
  });

  it("常量与编排层一致：5s/镜、每镜 2 候选", () => {
    expect(SECONDS_PER_SHOT).toBe(5);
    expect(CANDIDATES_PER_SHOT).toBe(2);
  });

  it("与 SDK checkBudget 等价（客户端本地实现 vs 服务端熔断真源）", () => {
    for (const [duration, unitPrice, maxCost] of [
      [15, 0.5, 20], [30, 2, 20], [15, 0.5, 3], [17, 1, 100], [60, 3, 40], [15, 0, 10],
    ] as const) {
      const est = estimateRunBudget(duration, unitPrice, maxCost)!;
      const sdk = checkBudget(est.shots, CANDIDATES_PER_SHOT, unitPrice, maxCost);
      expect(est.totalCost).toBe(sdk.totalCost);
      expect(est.maxCost).toBe(sdk.maxCost);
      expect(est.ok).toBe(sdk.ok);
    }
  });
});
