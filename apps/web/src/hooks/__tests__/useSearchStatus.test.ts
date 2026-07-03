/**
 * useSearchStatus Hook 单元测试
 *
 * 覆盖要点：
 *   - taskId=null → idle 态
 *   - 派发成功 → polling → completed 终态返回
 *   - 派发失败 → status=failed + error
 *   - 终态后停止轮询
 *   - unmount 后 setTimeout 不再触发 fetch
 *
 * 注意：本测试用真实 setTimeout（不开 fake timer），
 * 因为 fetch 的 microtask 在 fake timer 下不会自动 resolve，
 * 会导致 waitFor 永远等不到。轮询用 setTimeout 真实推进。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useSearchStatus } from "../useSearchStatus";

const fetchMock = vi.fn();
global.fetch = fetchMock as unknown as typeof fetch;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSearchStatus — taskId=null", () => {
  it("taskId 为 null 时保持 idle 态", () => {
    const { result } = renderHook(() => useSearchStatus(null));
    expect(result.current.status).toBe("idle");
    expect(result.current.taskId).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useSearchStatus — 派发成功", () => {
  it("轮询至 completed 终态后返回 sourceUrls + riskLevel", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          executionStatus: "completed",
          riskLevel: "L2_medium",
          evidencePackLinks: {
            evidencePackId: "ep-1",
            apiUrl: "/api/x",
            sourceUrls: ["https://a.com", "https://b.com"],
            generatedAt: "2026-07-03",
            version: "1",
          },
          approvals: null,
        },
      }),
    });

    const { result } = renderHook(() => useSearchStatus("search-task-1"));

    await waitFor(
      () => {
        expect(result.current.status).toBe("completed");
      },
      { timeout: 2_000 },
    );
    expect(result.current.sourceUrls).toEqual(["https://a.com", "https://b.com"]);
    expect(result.current.riskLevel).toBe("L2_medium");
    expect(result.current.approvalCheckpointId).toBeNull();
  });

  it("running → 继续轮询 → completed", async () => {
    let callCount = 0;
    fetchMock.mockImplementation(async () => {
      callCount += 1;
      const isSecondOrLater = callCount >= 2;
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            executionStatus: isSecondOrLater ? "completed" : "running",
            riskLevel: "L1_low",
            evidencePackLinks: null,
            approvals: null,
          },
        }),
      };
    });

    const { result } = renderHook(() => useSearchStatus("search-task-2"));

    await waitFor(
      () => {
        expect(result.current.status).toBe("completed");
      },
      { timeout: 10_000 },
    );
    // 至少调用 2 次（首次 + 3s 后第二次）
    expect(callCount).toBeGreaterThanOrEqual(2);
  });
});

describe("useSearchStatus — 派发失败", () => {
  it("HTTP 500 → status=failed + error", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ success: false, error: "查询失败" }),
    });

    const { result } = renderHook(() => useSearchStatus("search-task-err"));

    await waitFor(
      () => {
        expect(result.current.status).toBe("failed");
      },
      { timeout: 2_000 },
    );
    expect(result.current.error).toContain("500");
  });

  it("网络异常 → status=failed + 错误信息", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));

    const { result } = renderHook(() => useSearchStatus("search-task-net"));

    await waitFor(
      () => {
        expect(result.current.status).toBe("failed");
      },
      { timeout: 2_000 },
    );
    expect(result.current.error).toContain("network down");
  });
});

describe("useSearchStatus — 资源清理", () => {
  it("终态后停止轮询（不重复打 status）", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          executionStatus: "completed",
          riskLevel: "L1_low",
          evidencePackLinks: null,
          approvals: null,
        },
      }),
    });

    const { result } = renderHook(() => useSearchStatus("search-task-stop"));

    await waitFor(
      () => {
        expect(result.current.status).toBe("completed");
      },
      { timeout: 2_000 },
    );
    const callCountAfterTerminal = fetchMock.mock.calls.length;

    // 真实推进 4s（POLL_INTERVAL_MS = 3s），不应再有新调用
    await new Promise((r) => setTimeout(r, 4_000));
    expect(fetchMock.mock.calls.length).toBe(callCountAfterTerminal);
  });

  it("unmount 后 setTimeout 不再触发 fetch", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          executionStatus: "running",
          riskLevel: "L2_medium",
          evidencePackLinks: null,
          approvals: null,
        },
      }),
    });

    const { unmount, result } = renderHook(() => useSearchStatus("search-task-unmount"));

    // 等首次 fetch 完成
    await waitFor(
      () => {
        expect(result.current.status).toBe("running");
      },
      { timeout: 2_000 },
    );
    const callCountBefore = fetchMock.mock.calls.length;
    unmount();
    // 推 4s —— unmount 后 fetch 计数不应继续增长
    await new Promise((r) => setTimeout(r, 4_000));
    expect(fetchMock.mock.calls.length).toBe(callCountBefore);
  });
});
