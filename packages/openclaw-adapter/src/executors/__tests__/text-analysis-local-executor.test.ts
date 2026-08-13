/**
 * MVP: textAnalysisLocalExecutor 单元测试
 *
 * 验收点：
 *   1) 正常输入 → succeeded + outputs.executionMode === "local"
 *   2) text 为空或缺失 → failed + error === "empty_input"
 *   3) 输出 points 数组按 frequency 倒序、长度 ≤ maxPoints
 */
import { describe, it, expect } from "vitest";
import {
  textAnalysisLocalExecutor,
  TEXT_ANALYSIS_EXECUTION_MODE,
} from "../text-analysis-local-executor";
import type { TaskEnvelope } from "@hermesclaw/event-contracts";

function makeEnvelope(input: Record<string, unknown>): TaskEnvelope {
  return {
    taskId: "task-test-mvp-001",
    workflowRunId: "run-test-mvp-001",
    workspaceId: "ws-test-001",
    industryId: "default",
    agentId: "mvp-text-summarizer",
    actionType: "text.summarize",
    input,
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: "idem-test-mvp-001",
    callbackTarget: "mvp-local-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
  };
}

describe("textAnalysisLocalExecutor", () => {
  it("正常输入 → succeeded 且 executionMode=local", async () => {
    const result = await textAnalysisLocalExecutor(
      makeEnvelope({ text: "赫尔墨斯 Hermes 是 AI 智能体平台", maxPoints: 3 }),
    );
    expect(result.status).toBe("succeeded");
    expect(result.outputs).toBeDefined();
    expect((result.outputs as Record<string, unknown>).executionMode).toBe(TEXT_ANALYSIS_EXECUTION_MODE);
    expect(TEXT_ANALYSIS_EXECUTION_MODE).toBe("local");
    const points = (result.outputs as { points: Array<{ frequency: number }> }).points;
    expect(points.length).toBeGreaterThan(0);
    expect(points.length).toBeLessThanOrEqual(3);
    // 频率降序
    for (let i = 1; i < points.length; i += 1) {
      expect(points[i - 1].frequency).toBeGreaterThanOrEqual(points[i].frequency);
    }
  });

  it("text 为空 → failed error=empty_input 且模式仍标识 local", async () => {
    const result = await textAnalysisLocalExecutor(makeEnvelope({ text: "   " }));
    expect(result.status).toBe("failed");
    expect(result.error).toBe("empty_input");
    expect((result.outputs as Record<string, unknown>).executionMode).toBe(TEXT_ANALYSIS_EXECUTION_MODE);
  });

  it("text 字段缺失 → failed error=empty_input", async () => {
    const result = await textAnalysisLocalExecutor(makeEnvelope({}));
    expect(result.status).toBe("failed");
    expect(result.error).toBe("empty_input");
  });

  it("包含英文+中文混合文本也能输出 points", async () => {
    const result = await textAnalysisLocalExecutor(
      makeEnvelope({ text: "Hermes hermes Hermes openclaw OpenClaw openclaw 赫尔墨斯 赫尔墨斯" }),
    );
    expect(result.status).toBe("succeeded");
    const points = (result.outputs as { points: Array<{ phrase: string }> }).points;
    expect(points.length).toBeGreaterThan(0);
    const phrases = new Set(points.map((p) => p.phrase));
    // 至少出现 hermes / openclaw / 赫尔墨斯 其一（受停用词过滤影响，结果稳定但不固定）
    expect(phrases.size).toBeGreaterThan(0);
  });
});
