/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  triggerManualRollback: vi.fn(),
  listRollbacks: vi.fn(),
  formatRollbackError: vi.fn((e: unknown) =>
    Response.json({ success: false, error: e instanceof Error ? e.message : "回滚失败" }, { status: 500 }),
  ),
  checkConfirmValue: vi.fn(),
}));

vi.mock("@/lib/server/manual-rollback-service", () => ({
  triggerManualRollback: mocks.triggerManualRollback,
  listRollbacks: mocks.listRollbacks,
  formatRollbackError: mocks.formatRollbackError,
  RollbackValidationError: class RollbackValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "RollbackValidationError";
    }
  },
}));

vi.mock("@/lib/server/guardrail", () => ({
  checkConfirmValue: mocks.checkConfirmValue,
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, role: string) => {
    const wrapped = async (req: Request) => {
      return handler(req, { workspaceId: "ws-1", userId: "u-1", role })
    }
    return wrapped
  },
}));

function buildRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/rollbacks", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/rollbacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkConfirmValue.mockResolvedValue({ ok: true, actor: "u-1" });
    mocks.triggerManualRollback.mockResolvedValue({
      success: true,
      data: { rollbackId: "hrb-1", canaryId: "hca-1", status: "completed" },
    });
  });

  it("应调用 triggerManualRollback 并返回成功", async () => {
    const res = await POST(
      buildRequest({ canaryId: "hca-1", reason: "测试", triggeredBy: "u-1", confirm: true }),
      null,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    expect(mocks.triggerManualRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        canaryId: "hca-1",
        workspaceId: "ws-1",
        reason: "测试",
        triggeredBy: "u-1",
      }),
    );
  });

  it("校验失败时应返回 400", async () => {
    const { RollbackValidationError } = await import("@/lib/server/manual-rollback-service");
    mocks.triggerManualRollback.mockRejectedValue(new RollbackValidationError("缺少必要字段"));
    const res = await POST(
      buildRequest({ canaryId: "hca-1", reason: "测试", triggeredBy: "u-1", confirm: true }),
      null,
    );
    expect(res.status).toBe(400);
  });
});
