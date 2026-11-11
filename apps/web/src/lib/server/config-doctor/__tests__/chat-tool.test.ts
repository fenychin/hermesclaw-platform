/**
 * config_doctor 对话工具契约（PR-1）
 *
 * 覆盖：
 * 1. RBAC：VIEWER 拒绝，MEMBER+ 放行
 * 2. 输出契约：repairEnabled=false、finding 投影不含内部 id、超量截断
 * 3. 永不抛错：诊断抛异常时返回结构化 errorCode
 * 4. 不支持的操作明确拒绝
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../diagnose", () => ({
  runConfigDiagnosis: vi.fn(),
}));

import { runConfigDiagnosis } from "../diagnose";
import { handleConfigDoctorTool } from "../chat-tool";
import type { DiagnoseReport } from "../types";

function buildReport(overrides: Partial<DiagnoseReport> = {}): DiagnoseReport {
  return {
    runId: "cf-run-1",
    workspaceId: "ws-1",
    generatedAt: "2026-11-11T00:00:00.000Z",
    probeTotal: 6,
    probeSucceeded: 6,
    findings: [
      {
        findingId: "cf-internal-id",
        domain: "connector",
        faultCode: "CONFIG_CONNECTOR_HEALTH_DEGRADED",
        severity: "medium",
        state: "degraded",
        repairable: false,
        targetKind: "connector",
        targetId: null,
        title: "连接器健康度下降",
        detail: "有 1 个连接器处于降级或不可用状态，调用可能失败。",
        configKey: "connector.health",
        currentHint: "异常 1 个",
        expectedHint: "全部为健康",
        suggestedAction: "到连接器管理页查看详情并重新连接。",
        observedAt: "2026-11-11T00:00:00.000Z",
      },
    ],
    summary: { healthy: 0, degraded: 1, transient: 0, unknown: 0 },
    repairEnabled: false,
    ...overrides,
  };
}

const ctx = { workspaceId: "ws-1", role: "MEMBER", userId: "user-1" };

describe("[PR-1] handleConfigDoctorTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(runConfigDiagnosis).mockResolvedValue(buildReport());
  });

  it("VIEWER 被拒绝，且不执行诊断", async () => {
    const raw = await handleConfigDoctorTool({ operation: "diagnose" }, { ...ctx, role: "VIEWER" }, "trace-1");
    const result = JSON.parse(raw);

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("RBAC_DENIED");
    expect(runConfigDiagnosis).not.toHaveBeenCalled();
  });

  it("MEMBER 放行：repairEnabled=false，finding 投影不含内部 id", async () => {
    const raw = await handleConfigDoctorTool({ operation: "diagnose" }, ctx, "trace-1");
    const result = JSON.parse(raw);

    expect(result.ok).toBe(true);
    expect(result.repairEnabled).toBe(false);
    expect(result.summary.degraded).toBe(1);
    expect(result.findings).toHaveLength(1);
    // findingId 必须外露（PR-3 修复提案需要），但不含任何配置/内部字段
    expect(result.findings[0].findingId).toBe("cf-internal-id");
    // 默认 ctx.role=MEMBER → summary 档，不下发技术明细（PR-1.5 / D-3）
    expect(result.findings[0].configKey).toBeUndefined();
    expect(result.findings[0].title).toBe("连接器健康度下降");
    // 引导语必须明示"只诊断不修复"
    expect(result.guidance).toContain("repairEnabled=false");
  });

  it("诊断抛异常时返回结构化错误，不向上抛", async () => {
    vi.mocked(runConfigDiagnosis).mockRejectedValue(new Error("db down"));

    const raw = await handleConfigDoctorTool({ operation: "diagnose" }, ctx, "trace-1");
    const result = JSON.parse(raw);

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("CONFIG_DOCTOR_FAILED");
  });

  it("不支持的操作明确拒绝（PR-1 无修复/无 list）", async () => {
    const raw = await handleConfigDoctorTool({ operation: "repair" }, ctx, "trace-1");
    const result = JSON.parse(raw);

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("UNSUPPORTED_OPERATION");
    expect(runConfigDiagnosis).not.toHaveBeenCalled();
  });

  it("finding 数量超过上限时截断并标记 truncated", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...buildReport().findings[0],
      findingId: `cf-${i}`,
    }));
    vi.mocked(runConfigDiagnosis).mockResolvedValue(
      buildReport({ findings: many, summary: { healthy: 0, degraded: 20, transient: 0, unknown: 0 } }),
    );

    const result = JSON.parse(await handleConfigDoctorTool({}, ctx, "trace-1"));

    expect(result.findings.length).toBeLessThanOrEqual(15);
    expect(result.truncated).toBe(true);
    expect(result.findingCount).toBe(20);
  });

  it("ADMIN → card.detailLevel=full，含配置键与当前/期望值", async () => {
    const result = JSON.parse(
      await handleConfigDoctorTool({}, { ...ctx, role: "ADMIN" }, "trace-1"),
    );

    expect(result.card.detailLevel).toBe("full");
    expect(result.card.findings[0].configKey).toBe("connector.health");
    expect(result.card.findings[0].current).toBe("异常 1 个");
    expect(result.card.findings[0].expected).toBe("全部为健康");
    expect(result.card.runId).toBe("cf-run-1");
  });

  it("MEMBER → card.detailLevel=summary，技术明细不进入卡片", async () => {
    const result = JSON.parse(
      await handleConfigDoctorTool({}, { ...ctx, role: "MEMBER" }, "trace-1"),
    );

    expect(result.card.detailLevel).toBe("summary");
    expect(result.card.findings[0].configKey).toBeUndefined();
    expect(result.card.findings[0].current).toBeUndefined();
    // 但问题描述与建议动作必须保留，否则 MEMBER 无法自助
    expect(result.card.findings[0].title).toBe("连接器健康度下降");
    expect(result.card.findings[0].suggestedAction).toBeTruthy();
  });
});
