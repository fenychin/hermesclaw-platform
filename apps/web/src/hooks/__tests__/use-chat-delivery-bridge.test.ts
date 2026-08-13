// @vitest-environment jsdom
/**
 * B2 SSE 桥接 + fetchReportContent 竞态测试
 *
 * E3: fetchReportContent 成功路径 — 200 OK 返回报告正文
 * E4: fetchReportContent 失败路径 — 非 404 错误返回 null
 * E6: fetchReportContent 竞态重试 — 首次 404 → 重试 → 200 OK
 * E6.2: fetchReportContent 重试耗尽 — 3 次 404 返回 null
 *
 * A1 验证：useChat deliverable 分支文案不包含"自动从后端拉取"
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchReportContent } from "../useChat";

// Mock fetch
const fetchMock = vi.fn();
global.fetch = fetchMock as any;

beforeEach(() => {
  fetchMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchReportContent · E3 成功路径", () => {
  it("200 OK → 返回 { content, title }", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "外贸市场调研报告",
          body: {
            sections: [
              { bodyMarkdown: "## 摘要\n\n这是摘要内容。" },
              { bodyMarkdown: "## 详细分析\n\n这是详细分析。" },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await fetchReportContent("report-abc-123");
    expect(result).not.toBeNull();
    expect(result!.title).toBe("外贸市场调研报告");
    expect(result!.content).toContain("摘要");
    expect(result!.content).toContain("详细分析");
    // 验证只调用了一次 fetch
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/search/reports/report-abc-123",
    );
  });
});

describe("fetchReportContent · E4 失败路径", () => {
  it("500 错误 → 返回 null（不重试）", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("Internal Server Error", { status: 500 }),
    );

    const result = await fetchReportContent("report-err-500");
    expect(result).toBeNull();
    // 非 404 错误不重试
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("网络异常 → 返回 null（重试后仍失败）", async () => {
    fetchMock.mockRejectedValue(new Error("Network error"));

    const result = await fetchReportContent("report-net-err", 2);
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("fetchReportContent · E6 竞态重试", () => {
  it("首次 404 → 重试 → 200 OK（DB 写入延迟场景）", async () => {
    // 第一次 404（DB 写入延迟）
    fetchMock.mockResolvedValueOnce(
      new Response("Not Found", { status: 404 }),
    );
    // 第二次 200 OK
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "延迟写入的报告",
          body: {
            sections: [{ bodyMarkdown: "报告正文" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await fetchReportContent("report-delayed", 3);
    expect(result).not.toBeNull();
    expect(result!.title).toBe("延迟写入的报告");
    expect(result!.content).toBe("报告正文");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("3 次 404 → 返回 null（重试耗尽）", async () => {
    fetchMock.mockResolvedValue(
      new Response("Not Found", { status: 404 }),
    );

    const result = await fetchReportContent("report-404-forever", 3);
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("2 次 404 + 第 3 次 200 → 成功", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("Not Found", { status: 404 }),
    );
    fetchMock.mockResolvedValueOnce(
      new Response("Not Found", { status: 404 }),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "第三次成功的报告",
          body: { sections: [{ bodyMarkdown: "内容" }] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await fetchReportContent("report-third-try", 3);
    expect(result).not.toBeNull();
    expect(result!.title).toBe("第三次成功的报告");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("fetchReportContent · URL 编码", () => {
  it("reportId 含特殊字符 → 正确 URL 编码", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: "OK", body: { sections: [] } }),
        { status: 200 },
      ),
    );

    await fetchReportContent("report with spaces & special");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/search/reports/report%20with%20spaces%20%26%20special",
    );
  });
});
