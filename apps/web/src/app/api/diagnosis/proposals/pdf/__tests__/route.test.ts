/**
 * /api/diagnosis/proposals/pdf 路由契约测试
 * （Playwright mock：验证矢量 page.pdf 管线与入参，不启动真实 Chromium）
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { POST } from "../route";
import { toCompassSubmission } from "@/lib/compass/compass-draft";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";

// 受限页守卫（requireRestrictedPageApiAccess）要求全局管理员 role === "admin"（小写，
// 与 api-handler requireGlobalAdmin 同一约定）。setup.ts 全局会话 mock 为大写 "ADMIN"，
// 不满足守卫判定；本套件局部覆盖为小写 admin 以通过门禁。
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-e2e-123", email: "e2e-admin@hermesclaw.ai", name: "E2E Admin", role: "admin" },
  })),
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test", role: "OWNER", userId: "u-test" }),
  ),
}));

const setContentMock = vi.fn(async () => undefined);
const pdfMock = vi.fn(async () => Buffer.from("%PDF-1.4 mock"));
const closePageMock = vi.fn(async () => undefined);
const closeContextMock = vi.fn(async () => undefined);
const launchMock = vi.fn();

vi.mock("playwright", () => ({
  chromium: {
    launch: (...args: unknown[]) => launchMock(...args),
  },
  Browser: class {},
}));

async function makeBrowser() {
  return {
    newContext: vi.fn(async () => ({
      newPage: vi.fn(async () => ({
        setContent: setContentMock,
        pdf: pdfMock,
        close: closePageMock,
      })),
      close: closeContextMock,
    })),
    close: vi.fn(async () => undefined),
    isConnected: vi.fn(() => true),
  };
}

beforeEach(() => {
  setContentMock.mockClear();
  pdfMock.mockClear();
  launchMock.mockReset();
  launchMock.mockImplementation(async () => await makeBrowser());
  // 清空路由的浏览器单例，确保每个用例独立走到 launch
  (globalThis as { __compassPdfBrowser?: unknown }).__compassPdfBrowser = undefined;
});

const SUBMISSION = toCompassSubmission(DEMO_PRESETS[0].draft);

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/diagnosis/proposals/pdf", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/diagnosis/proposals/pdf", () => {
  it("方案载荷 → 200 application/pdf，page.pdf 走 A4 矢量管线", async () => {
    const res = await POST(
      makeRequest({
        kind: "proposal",
        title: "测试方案",
        meta: "生成于 测试",
        markdown: "# 标题\n\n正文",
      }) as never,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain("inline");
    // 打印 HTML 经 @page A4 模板构建
    const html = setContentMock.mock.calls[0][0] as string;
    expect(html).toContain("@page { size: A4;");
    expect(html).toContain("测试方案");
    // 矢量输出：page.pdf 而非截图
    const pdfOptions = pdfMock.mock.calls[0][0] as { format: string; printBackground: boolean };
    expect(pdfOptions.format).toBe("A4");
    expect(pdfOptions.printBackground).toBe(true);
  });

  it("签核单载荷 → 结构化五拿 HTML 渲染", async () => {
    const res = await POST(
      makeRequest({
        kind: "signoff",
        title: "五拿确认单",
        submission: SUBMISSION,
        fiveGets: SUBMISSION.fiveGetsChecklist,
      }) as never,
    );
    expect(res.status).toBe(200);
    const html = setContentMock.mock.calls[0][0] as string;
    expect(html).toContain("拿「唯一目标」");
    expect(html).toContain("客户签核人");
  });

  it("非法载荷 → 400", async () => {
    const res = await POST(makeRequest({ kind: "proposal", title: "" }) as never);
    expect(res.status).toBe(400);
  });

  it("Chromium 启动失败 → 503 + 安装提示", async () => {
    launchMock.mockImplementation(async () => {
      throw new Error("Executable doesn't exist");
    });
    const res = await POST(
      makeRequest({ kind: "proposal", title: "t", markdown: "# x" }) as never,
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { hint?: string };
    expect(body.hint).toContain("playwright install chromium");
  });
});
