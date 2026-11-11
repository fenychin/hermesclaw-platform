/**
 * 配置医生 → 意见反馈自动回流（PR-2）
 *
 * 红线：
 * 1. 只为 base-system 类问题建单；用户配置问题一律不回流
 * 2. 24h 内同 (workspace, faultCode) 只建一条，后续累加 occurrences（防刷屏）
 * 3. 告警冷却：冷却窗口内的重复问题不重复推送
 * 4. 正文脱敏：不含环境变量/路径/表名等标识
 * 5. 任何依赖失败都不抛错（fire-and-forget 语义）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { dispatchToChannels, feedbackCreate, feedbackFindFirst, feedbackUpdate } = vi.hoisted(() => ({
  dispatchToChannels: vi.fn(async () => [{ channel: "email", delivered: true }]),
  feedbackCreate: vi.fn(async () => ({ feedbackId: "fb-new" })),
  feedbackFindFirst: vi.fn(async () => null),
  feedbackUpdate: vi.fn(async () => ({})),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    feedbackRecord: {
      create: feedbackCreate,
      findFirst: feedbackFindFirst,
      update: feedbackUpdate,
    },
    workspaceSettings: {
      findUnique: vi.fn(async () => ({ webhookUrl: null })),
    },
  },
}));

vi.mock("@/lib/server/webhook-alarm-dispatcher", () => ({
  parseNotifyChannels: vi.fn(() => ["email"]),
  createWebhookAlarmDispatcher: vi.fn(() => ({
    dispatchToChannels,
    dispatch: vi.fn(async () => ({ delivered: false })),
  })),
}));

import { fileConfigDoctorFeedback } from "../feedback-autofile";
import { ConfigFaultCode } from "../fault-codes";
import type { ConfigFinding } from "../types";

function finding(overrides: Partial<ConfigFinding>): ConfigFinding {
  return {
    findingId: "cf-1",
    domain: "industry_pack",
    faultCode: ConfigFaultCode.PACK_INSTALL_FAILED,
    severity: "high",
    state: "degraded",
    repairable: false,
    targetKind: "industry_pack",
    targetId: null,
    title: "行业包安装失败",
    detail: "有 1 个行业包安装失败，相关行业能力不可用。",
    configKey: "industryPackInstallation.status",
    currentHint: "失败 1 个",
    expectedHint: "安装完成",
    suggestedAction: "查看失败原因后重试安装。",
    observedAt: "2026-11-11T00:00:00.000Z",
    ...overrides,
  };
}

const baseInput = {
  workspaceId: "ws-1",
  userId: "user-1",
  runId: "cf-run-1",
  traceId: "trace-1",
  findings: [] as ConfigFinding[],
};

describe("[PR-2] fileConfigDoctorFeedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    feedbackFindFirst.mockResolvedValue(null);
    feedbackCreate.mockResolvedValue({ feedbackId: "fb-new" });
  });

  it("没有 base-system 发现且无探针异常 → 不建单、不告警", async () => {
    const result = await fileConfigDoctorFeedback({
      ...baseInput,
      findings: [finding({ faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID, domain: "memory" })],
    });

    expect(result).toEqual({ filed: 0, aggregated: 0, skipped: 0, alerted: 0 });
    expect(feedbackCreate).not.toHaveBeenCalled();
    expect(dispatchToChannels).not.toHaveBeenCalled();
  });

  it("首次出现 high 级底座问题 → 建单 + 告警，正文脱敏且带稳定前缀", async () => {
    const result = await fileConfigDoctorFeedback({
      ...baseInput,
      findings: [finding({})],
    });

    expect(result.filed).toBe(1);
    expect(result.alerted).toBe(1);

    const createArg = feedbackCreate.mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(createArg.data.source).toBe("config_doctor");
    expect(createArg.data.intent).toBe("bug");
    expect(createArg.data.rawContent).toContain("[config-doctor:CONFIG_PACK_INSTALL_FAILED]");
    // 脱敏红线：不得出现路径分隔符 / 源码扩展名 / env 变量名形态
    expect(createArg.data.rawContent).not.toMatch(/[\\/]/);
    expect(createArg.data.rawContent).not.toMatch(/\.(ts|tsx|prisma)\b/i);
    // 不得把配置值提示写进正文（currentHint 属技术明细，留在卡片）
    expect(createArg.data.rawContent).not.toContain("失败 1 个");

    expect(dispatchToChannels).toHaveBeenCalledTimes(1);
  });

  it("24h 内重复出现 → 不重复建单，只累加 occurrences", async () => {
    feedbackFindFirst.mockResolvedValue({
      feedbackId: "fb-old",
      llmAnalysis: { occurrences: 2 },
      createdAt: new Date(),
    });

    const result = await fileConfigDoctorFeedback({
      ...baseInput,
      findings: [finding({ severity: "medium" })],
    });

    expect(result.filed).toBe(0);
    expect(result.aggregated).toBe(1);
    expect(feedbackCreate).not.toHaveBeenCalled();
    expect(feedbackUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { feedbackId: "fb-old" },
      }),
    );
    const updateArg = feedbackUpdate.mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(updateArg.data.llmAnalysis.occurrences).toBe(3);
  });

  it("告警冷却：已有记录且仍在冷却窗口内 → 不重复告警", async () => {
    feedbackFindFirst.mockResolvedValue({
      feedbackId: "fb-old",
      llmAnalysis: { occurrences: 1 },
      // 刚刚创建，处于 6h 冷却窗口内
      createdAt: new Date(),
    });

    const result = await fileConfigDoctorFeedback({
      ...baseInput,
      findings: [finding({ severity: "high" })],
    });

    expect(result.alerted).toBe(0);
    expect(dispatchToChannels).not.toHaveBeenCalled();
  });

  it("探针自身异常 → 作为底座缺陷单独建单并提供告警", async () => {
    const result = await fileConfigDoctorFeedback({
      ...baseInput,
      findings: [],
      probeErrors: ["memory: timeout"],
    });

    expect(result.filed).toBe(1);
    const createArg = feedbackCreate.mock.calls[0][0] as unknown as { data: Record<string, unknown> };
    expect(createArg.data.rawContent).toContain("CONFIG_DOCTOR_PROBE_ERROR");
    expect(createArg.data.llmAnalysis.faultCode).toBe("CONFIG_DOCTOR_PROBE_ERROR");
  });

  it("依赖全部抛错时也不向上抛（fire-and-forget 语义）", async () => {
    feedbackFindFirst.mockRejectedValue(new Error("db down"));
    dispatchToChannels.mockRejectedValue(new Error("smtp down"));

    await expect(
      fileConfigDoctorFeedback({ ...baseInput, findings: [finding({})] }),
    ).resolves.toBeDefined();
  });
});
