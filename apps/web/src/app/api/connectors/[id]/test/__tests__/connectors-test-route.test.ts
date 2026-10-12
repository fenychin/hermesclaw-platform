/**
 * /api/connectors/[id]/test 路由自检语义回归测试
 * ========================================================================
 *
 * 背景（2026-10-06 Zoho CRM / Zoho Mail 配置自检必败修复）：
 *   - 根因 1：模板连接器 config 无 healthCheckUrl → 网络可达性被判 fail；
 *     修复后未配置/占位符未解析判 skip，不计失败
 *   - 根因 2：审批执行服务直写回执无 receiptHash → 回执正确性必败（本测试 mock
 *     verifyReceiptHash，验证路由对 invalid 的传播行为）
 *   - 根因 3：L3 写连接器要求自检时持有 active 租约 → 配置态必败；
 *     修复后无租约时校验 ConnectorSetup 配置态（active / pending_approval 合法）
 *   - 凭证有效性：模板连接器按 formEnvVars + ConnectorSetup 真实校验
 *
 * 标记 [长期红线] 的用例禁止删除或弱化断言（AGENTS.md §11.4 同款约束）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// === Mock Prisma ===
const mockConnectorFindUnique = vi.fn();
const mockConnectorSetupFindUnique = vi.fn();
const mockConnectorLeaseFindFirst = vi.fn();
const mockActionReceiptFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connector: { findUnique: (...args: unknown[]) => mockConnectorFindUnique(...args) },
    connectorSetup: { findUnique: (...args: unknown[]) => mockConnectorSetupFindUnique(...args) },
    connectorLease: { findFirst: (...args: unknown[]) => mockConnectorLeaseFindFirst(...args) },
    actionReceipt: { findFirst: (...args: unknown[]) => mockActionReceiptFindFirst(...args) },
  },
}));

// === Mock withRBAC：直接执行 handler，注入 workspace 上下文 ===
vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: (req: Request, ctx: unknown) => Promise<Response>) => {
    return async (req: Request) => handler(req, { workspaceId: "ws-test", role: "ADMIN", userId: "user-test" });
  },
}));

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "mock-audit-id" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}));

const mockGetConnectorConfig = vi.fn();
vi.mock("@/lib/server/connector-registry", () => ({
  getConnectorConfig: (...args: unknown[]) => mockGetConnectorConfig(...args),
}));

const mockVerifyReceiptHash = vi.fn();
vi.mock("@/lib/server/receipt-hash", () => ({
  generateReceiptHash: vi.fn(() => "mockhash"),
  legacyReceiptHash: vi.fn(() => "legacyhash"),
  receiptHashPayload: vi.fn(),
  verifyReceiptHash: (...args: unknown[]) => mockVerifyReceiptHash(...args),
}));

// === Mock fetch（避免真实网络） ===
const mockFetch = vi.fn();
(globalThis as unknown as { fetch: typeof fetch }).fetch = mockFetch;

const { POST } = await import("@/app/api/connectors/[id]/test/route");

const CONNECTOR_ROW = {
  id: "conn-zoho-mail-row",
  workspaceId: "ws-test",
  name: "Zoho Mail（企业邮箱）",
  category: "email",
  permissions: JSON.stringify(["read", "send", "folders", "accounts"]),
  requiredAutomationLevel: "L3",
};

const ZOHO_TEMPLATE_CONFIG = {
  id: "conn-zoho-mail-row",
  name: "Zoho Mail（企业邮箱）",
  description: "",
  category: "email",
  provider: "zoho",
  authType: "oauth2" as const,
  riskLevel: "high" as const,
  automationLevel: "L3",
  healthCheckUrl: "https://accounts.zoho.com/oauth/v2/auth",
  requiredEnvVars: [] as string[],
  formEnvVars: [
    { key: "ZOHO_MAIL_CLIENT_ID", required: true },
    { key: "ZOHO_MAIL_CLIENT_SECRET", required: true },
    { key: "ZOHO_MAIL_REFRESH_TOKEN", required: true },
  ],
};

const buildReq = (body: unknown) =>
  new Request("http://localhost:3000/api/connectors/conn-zoho-mail-row/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const runTest = async (body: Record<string, unknown> = { confirm: true }) => {
  const res = await POST(buildReq(body));
  expect(res.status).toBe(200);
  return (await res.json()) as {
    success: boolean;
    data: { success: boolean; checks: Array<{ label: string; key: string; status: string; detail?: string }> };
  };
};

const checkBy = (
  data: { checks: Array<{ key: string; status: string }> },
  key: string,
) => data.checks.find((c) => c.key === key);

describe("/api/connectors/[id]/test — 2026-10-06 自检语义修复", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConnectorFindUnique.mockResolvedValue({ ...CONNECTOR_ROW });
    mockGetConnectorConfig.mockResolvedValue({ ...ZOHO_TEMPLATE_CONFIG });
    mockVerifyReceiptHash.mockReturnValue({ valid: true });
    mockActionReceiptFindFirst.mockResolvedValue(null);
    mockConnectorSetupFindUnique.mockResolvedValue(null);
    mockConnectorLeaseFindFirst.mockResolvedValue(null);
    mockFetch.mockResolvedValue({ ok: true, status: 200 });
  });

  it("[长期红线] Zoho Mail 已授权完整配置态（OAuth active + 无租约）→ 5 项全过且 success=true", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue({
      status: "active",
      encryptedCredentials: JSON.stringify({ accessToken: "enc-token", refreshToken: "enc-refresh" }),
    });

    const body = await runTest();
    expect(body.data.success).toBe(true);
    // 根因 1：配置了探针端点 + HTTP 200 → pass
    expect(checkBy(body.data, "network")?.status).toBe("pass");
    // 根因 2：verifyReceiptHash valid → pass
    expect(checkBy(body.data, "receipt")?.status).toBe("pass");
    // 根因 3：L3 写连接器无租约但 setup active → pass（不再 fail）
    expect(checkBy(body.data, "permission")?.status).toBe("pass");
    // 凭证有效性：OAuth accessToken → pass
    expect(checkBy(body.data, "credential")?.status).toBe("pass");
    expect(checkBy(body.data, "template")?.status).toBe("pass");
  });

  it("[长期红线] 未配置 healthCheckUrl（如 Email SMTP，L2）→ 网络可达性 skip 且整体不算失败", async () => {
    // 真实 Email (SMTP) 为 L2 写连接器（无需租约），且 SMTP 协议不适用 HTTP ping
    mockConnectorFindUnique.mockResolvedValue({
      ...CONNECTOR_ROW,
      requiredAutomationLevel: "L2",
      permissions: JSON.stringify(["send", "templates", "attachments"]),
    });
    mockGetConnectorConfig.mockResolvedValue({
      ...ZOHO_TEMPLATE_CONFIG,
      authType: "none" as unknown as "oauth2",
      healthCheckUrl: null,
      formEnvVars: [],
    });

    const body = await runTest();
    expect(checkBy(body.data, "network")?.status).toBe("skip");
    expect(checkBy(body.data, "permission")?.status).toBe("pass");
    expect(body.data.success).toBe(true);
  });

  it("[长期红线] healthCheckUrl 占位符依赖的环境变量缺失 → skip 而非 fail", async () => {
    mockGetConnectorConfig.mockResolvedValue({
      ...ZOHO_TEMPLATE_CONFIG,
      healthCheckUrl: "${UNSET_GATEWAY_BASE_URL}/health",
      formEnvVars: [],
      authType: "none" as unknown as "oauth2",
    });
    delete (process.env as Record<string, string | undefined>).UNSET_GATEWAY_BASE_URL;

    const body = await runTest();
    expect(checkBy(body.data, "network")?.status).toBe("skip");
    expect(checkBy(body.data, "network")?.detail).toContain("UNSET_GATEWAY_BASE_URL");
  });

  it("[长期红线] 探针端点返回 5xx → 网络可达性 fail 且整体失败", async () => {
    mockGetConnectorConfig.mockResolvedValue({
      ...ZOHO_TEMPLATE_CONFIG,
      formEnvVars: [],
      authType: "none" as unknown as "oauth2",
    });
    mockFetch.mockResolvedValue({ ok: false, status: 503 });

    const body = await runTest();
    expect(checkBy(body.data, "network")?.status).toBe("fail");
    expect(body.data.success).toBe(false);
  });

  it("[长期红线] L3 写连接器无租约且无 ConnectorSetup → 权限校验 fail", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue(null);

    const body = await runTest();
    expect(checkBy(body.data, "permission")?.status).toBe("fail");
    expect(body.data.success).toBe(false);
  });

  it("L3 写连接器无租约且 setup=pending_approval → 权限校验 pass（等待审批为合法配置态）", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue({ status: "pending_approval", encryptedCredentials: "{}" });

    const body = await runTest();
    expect(checkBy(body.data, "permission")?.status).toBe("pass");
    // 凭证有效性对 pending_approval 判 skip（不计失败）
    expect(checkBy(body.data, "credential")?.status).toBe("skip");
    expect(body.data.success).toBe(true);
  });

  it("模板连接器手动填凭据（formEnvVars 必填键齐备）→ 凭证有效性 pass", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue({
      status: "active",
      encryptedCredentials: JSON.stringify({
        ZOHO_MAIL_CLIENT_ID: "enc-1",
        ZOHO_MAIL_CLIENT_SECRET: "enc-2",
        ZOHO_MAIL_REFRESH_TOKEN: "enc-3",
      }),
    });

    const body = await runTest();
    expect(checkBy(body.data, "credential")?.status).toBe("pass");
    expect(checkBy(body.data, "credential")?.detail).toContain("加密存储");
  });

  it("[长期红线] 模板连接器已 setup active 但必填凭据键缺失 → 凭证有效性 fail", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue({
      status: "active",
      encryptedCredentials: JSON.stringify({ ZOHO_MAIL_CLIENT_ID: "enc-1" }),
    });

    const body = await runTest();
    expect(checkBy(body.data, "credential")?.status).toBe("fail");
    expect(checkBy(body.data, "credential")?.detail).toContain("ZOHO_MAIL_CLIENT_SECRET");
  });

  it("[长期红线] 最近回执核验 invalid（如 receiptHash 缺失/篡改）→ 回执正确性 fail", async () => {
    mockConnectorSetupFindUnique.mockResolvedValue({
      status: "active",
      encryptedCredentials: JSON.stringify({ accessToken: "enc-token" }),
    });
    mockActionReceiptFindFirst.mockResolvedValue({
      receiptId: "rcpt-legacy-001",
      taskId: "task-1",
      workflowRunId: "run-1",
      connectorId: "conn-zoho-mail-row",
      outcome: "success",
      executedAt: new Date("2026-10-05T08:00:00Z"),
      response: null,
      errorCode: null,
      receiptHash: null,
    });
    mockVerifyReceiptHash.mockReturnValue({ valid: false, reason: "receiptHash 缺失", computed: "", stored: null });

    const body = await runTest();
    expect(checkBy(body.data, "receipt")?.status).toBe("fail");
    expect(body.data.success).toBe(false);
  });

  it("行业包语义（requiredEnvVars 指向 process.env）保持不变：缺失即 fail", async () => {
    mockGetConnectorConfig.mockResolvedValue({
      ...ZOHO_TEMPLATE_CONFIG,
      authType: "none" as unknown as "oauth2",
      formEnvVars: [],
      requiredEnvVars: ["ERP_BASE_URL"],
    });
    delete (process.env as Record<string, string | undefined>).ERP_BASE_URL;

    const body = await runTest();
    expect(checkBy(body.data, "credential")?.status).toBe("fail");
    expect(checkBy(body.data, "credential")?.detail).toContain("ERP_BASE_URL");
  });

  it("高风险分类（email）未 confirm → 409 requiresConfirmation", async () => {
    const res = await POST(buildReq({ confirm: false }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { requiresConfirmation: boolean };
    expect(body.requiresConfirmation).toBe(true);
  });
});
