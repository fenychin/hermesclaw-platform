/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  setupConnector: vi.fn(),
}));

vi.mock("@/lib/server/connector-setup-service", () => ({
  setupConnector: mocks.setupConnector,
  ConnectorSetupSchema: {
    parse: (v: unknown) => v,
  },
  ConnectorSetupValidationError: class ConnectorSetupValidationError extends Error {
    constructor(
      message: string,
      public readonly status: number,
    ) {
      super(message);
      this.name = "ConnectorSetupValidationError";
    }
  },
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => {
    const wrapped = async (req: Request, _ctx: any, routeContext: any) => {
      return handler(req, { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }, routeContext);
    };
    return wrapped;
  },
}));

function buildRequest(connectorId: string, body: Record<string, unknown>) {
  return new Request(`http://localhost/api/connectors/${connectorId}/setup`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function buildRouteContext(connectorId: string) {
  return { params: Promise.resolve({ id: connectorId }) };
}

describe("POST /api/connectors/[id]/setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("高风险连接器应返回 requiresApproval", async () => {
    mocks.setupConnector.mockResolvedValue({
      success: true,
      connectorId: "erp-1",
      status: "pending_approval",
      requiresApproval: true,
      message: "连接器配置已保存，等待管理员审批激活",
    });

    const res = await POST(
      buildRequest("erp-1", { credentials: { API_KEY: "x" }, confirmRiskAcknowledged: true }),
      null,
      buildRouteContext("erp-1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.requiresApproval).toBe(true);

    expect(mocks.setupConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: "erp-1",
        workspaceId: "ws-1",
        role: "ADMIN",
        body: expect.objectContaining({ credentials: { API_KEY: "x" }, confirmRiskAcknowledged: true }),
      }),
    );
  });

  it("低风险连接器不应需要审批", async () => {
    mocks.setupConnector.mockResolvedValue({
      success: true,
      connectorId: "email-1",
      status: "active",
      requiresApproval: false,
      message: "连接器已激活",
    });

    const res = await POST(
      buildRequest("email-1", { credentials: {}, confirmRiskAcknowledged: true }),
      null,
      buildRouteContext("email-1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.requiresApproval).toBe(false);
  });
});
