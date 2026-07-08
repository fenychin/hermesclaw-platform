/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  completeWorkflowRun: vi.fn(),
}));

vi.mock("@/lib/server/workflow-run-completion-service", () => ({
  completeWorkflowRun: mocks.completeWorkflowRun,
  WorkflowRunNotFoundError: class WorkflowRunNotFoundError extends Error {
    constructor(id: string) {
      super(`WorkflowRun not found: ${id}`);
      this.name = "WorkflowRunNotFoundError";
    }
  },
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, role: string) => {
    const wrapped = async (req: Request, _ctx: any, routeContext: any) => {
      return handler(req, { workspaceId: "ws-1", userId: "u-1", role }, routeContext)
    }
    return wrapped
  },
}));

function buildRequest(runId: string, body: Record<string, unknown>) {
  return new Request(`http://localhost/api/workflow-runs/${runId}/complete`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function buildRouteContext(runId: string) {
  return { params: Promise.resolve({ id: runId }) };
}

describe("POST /api/workflow-runs/[id]/complete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.completeWorkflowRun.mockResolvedValue({
      success: true,
      data: {
        workflowRunId: "run-1",
        status: "completed",
        spaceLink: "/space/projects/task-1",
        memoryStored: true,
      },
    });
  });

  it("应调用 completeWorkflowRun 并返回成功", async () => {
    const res = await POST(buildRequest("run-1", { taskId: "task-1" }), null, buildRouteContext("run-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    expect(mocks.completeWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "run-1",
        workspaceId: "ws-1",
        taskId: "task-1",
      }),
    );
  });

  it("WorkflowRun 不存在时应返回 404", async () => {
    const { WorkflowRunNotFoundError } = await import("@/lib/server/workflow-run-completion-service");
    mocks.completeWorkflowRun.mockRejectedValue(new WorkflowRunNotFoundError("run-1"));
    const res = await POST(buildRequest("run-1", { taskId: "task-1" }), null, buildRouteContext("run-1"));
    expect(res.status).toBe(404);
  });
});
