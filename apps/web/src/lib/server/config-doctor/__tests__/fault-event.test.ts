/**
 * PR-0 故障可见化单测
 *
 * 覆盖红线：
 * 1. 写入契约（source/status/taskName/顶层 traceId+workflowRunId，§3.5 四层关联）
 * 2. 永不抛错（writer 异常不外溢）
 * 3. 同轮同码去重（防写放大：每轮每码最多 1 条 AgentLog）
 * 4. notices 返回副本（调用方篡改不影响内部状态）
 * 5. 用户文案不含技术标识（§6.7）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(async () => {}),
}));

import { writeAgentLog } from "@/lib/server/agent-log";
import {
  ALL_CONFIG_FAULT_CODES,
  CONFIG_FAULT_META,
  ConfigFaultCode,
} from "../fault-codes";
import { createConfigFaultRecorder, recordConfigFault } from "../fault-event";

const ctx = {
  workspaceId: "ws-1",
  taskId: "task-1",
  workflowRunId: "wf-run-1",
  traceId: "trace-1",
};

/** 等待 fire-and-forget 的微任务链落定 */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("[PR-0] recordConfigFault 写入契约", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("落 AgentLog 时携带 source/status/顶层 traceId+workflowRunId，detail 含 faultCode 与 domain", async () => {
    await recordConfigFault(
      ctx,
      ConfigFaultCode.MEMORY_RETRIEVAL_FAILED,
      new Error("connection refused"),
    );

    expect(writeAgentLog).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(writeAgentLog).mock.calls[0][0];

    expect(arg.workspaceId).toBe("ws-1");
    expect(arg.source).toBe("hermes-chat");
    expect(arg.status).toBe("error");
    expect(arg.riskLevel).toBe("low");
    // taskName 带故障码，便于按前缀检索
    expect(arg.taskName).toBe("config_fault:CONFIG_MEMORY_RETRIEVAL_FAILED");
    // §3.5 四层日志链：顶层字段而非塞进 detail
    expect(arg.traceId).toBe("trace-1");
    expect(arg.workflowRunId).toBe("wf-run-1");

    const detail = JSON.parse(String(arg.detail));
    expect(detail.faultCode).toBe(ConfigFaultCode.MEMORY_RETRIEVAL_FAILED);
    expect(detail.domain).toBe("memory");
    expect(detail.taskId).toBe("task-1");
    expect(detail.reason).toContain("connection refused");
  });

  it("writer 抛错时不外溢（recordConfigFault 仍 resolve）", async () => {
    const badWriter = vi.fn(async () => {
      throw new Error("db unavailable");
    });

    await expect(
      recordConfigFault(ctx, ConfigFaultCode.MEMORY_WRITE_FAILED, undefined, {
        writeLog: badWriter,
      }),
    ).resolves.toBeUndefined();
    expect(badWriter).toHaveBeenCalledTimes(1);
  });

  it("超长错误消息被截断，避免整段堆栈写入 AgentLog.detail", async () => {
    const longMessage = "x".repeat(1200);
    await recordConfigFault(ctx, ConfigFaultCode.MCP_DISCOVERY_FAILED, new Error(longMessage));

    const arg = vi.mocked(writeAgentLog).mock.calls[0][0];
    const reason = JSON.parse(String(arg.detail)).reason as string;
    expect(reason.length).toBeLessThanOrEqual(301);
    expect(reason.endsWith("…")).toBe(true);
  });
});

describe("[PR-0] createConfigFaultRecorder 去重与提示", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("同轮同码只落一条 AgentLog、只产出一条提示", async () => {
    const writer = vi.fn(async () => {});
    const recorder = createConfigFaultRecorder(ctx, { writeLog: writer });

    recorder.record(ConfigFaultCode.MEMORY_RETRIEVAL_FAILED);
    recorder.record(ConfigFaultCode.MEMORY_RETRIEVAL_FAILED, new Error("retry"));
    await flush();

    expect(writer).toHaveBeenCalledTimes(1);
    expect(recorder.notices()).toHaveLength(1);
  });

  it("不同故障码各自记录", async () => {
    const writer = vi.fn(async () => {});
    const recorder = createConfigFaultRecorder(ctx, { writeLog: writer });

    recorder.record(ConfigFaultCode.MEMORY_RETRIEVAL_FAILED);
    recorder.record(ConfigFaultCode.SKILL_CATALOG_UNAVAILABLE);
    await flush();

    expect(writer).toHaveBeenCalledTimes(2);
    expect(recorder.notices().map((n) => n.faultCode)).toEqual([
      ConfigFaultCode.MEMORY_RETRIEVAL_FAILED,
      ConfigFaultCode.SKILL_CATALOG_UNAVAILABLE,
    ]);
  });

  it("notices() 返回副本，调用方修改不影响内部状态", () => {
    const recorder = createConfigFaultRecorder(ctx, { writeLog: vi.fn(async () => {}) });
    recorder.record(ConfigFaultCode.PROJECT_CONTEXT_UNAVAILABLE);

    const first = recorder.notices();
    first.push({ faultCode: ConfigFaultCode.MEMORY_WRITE_FAILED, message: "非法注入" });

    expect(recorder.notices()).toHaveLength(1);
  });
});

describe("[PR-0] 故障码元数据完整性", () => {
  it("每个故障码都有非空文案与合法域", () => {
    for (const code of ALL_CONFIG_FAULT_CODES) {
      const meta = CONFIG_FAULT_META[code];
      expect(meta, `缺少 CONFIG_FAULT_META: ${code}`).toBeTruthy();
      expect(meta.userMessage.trim().length).toBeGreaterThan(0);
      expect(meta.opMessage.trim().length).toBeGreaterThan(0);
      expect([
        "memory",
        "knowledge",
        "skill",
        "plugin",
        "connector",
        "industry_pack",
      ]).toContain(meta.domain);
    }
  });

  it("用户文案不含技术标识（表名/路由/源码路径/扩展名），遵守 §6.7", () => {
    for (const code of ALL_CONFIG_FAULT_CODES) {
      const message = CONFIG_FAULT_META[code].userMessage;
      expect(message, `${code} 文案含路径分隔符`).not.toMatch(/[\\/]/);
      expect(message, `${code} 文案含源码扩展名`).not.toMatch(/\.(ts|tsx|prisma|js)\b/i);
      expect(message, `${code} 文案含 prisma 模型标识`).not.toMatch(/prisma\./i);
      expect(message, `${code} 文案含 API 路由`).not.toMatch(/\/api\//i);
      // 对话内一行提示，长度受控
      expect(message.length).toBeLessThanOrEqual(60);
    }
  });
});
