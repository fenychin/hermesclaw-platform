/**
 * /api/diagnosis/generate-plan 路由契约测试（罗盘 V2）
 *
 * 覆盖：
 * 1. 非法载荷（不符合 CompassSubmission 契约）→ 400
 * 2. LLM 密钥未配置 → 200 SSE + {fallback:true,notice} 事件 + 规则模板方案完整流出
 * 3. 正常路径 → SSE 流式 delta + [DONE]
 * 4. 上游流中失败 → fallback 事件 + 模板方案兜底
 * 5. 套餐 3（知识库基建）载荷 → 模板方案含 ETL 工程章节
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

const createProposalMock = vi.fn(() => Promise.resolve({ id: "proposal-1" }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    compassProposal: {
      create: (...args: unknown[]) => createProposalMock(...args),
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const resolveLlmProviderMock = vi.fn();
const openChatStreamMock = vi.fn();

const isProviderAvailableMock = vi.fn(() => false);

vi.mock("@/lib/server/llm-provider", () => ({
  resolveLlmProvider: (...args: unknown[]) => resolveLlmProviderMock(...args),
  isProviderAvailable: (...args: unknown[]) => isProviderAvailableMock(...args),
  ZAI_STANDARD_MODEL: "glm-5.3",
  DEFAULT_ZAI_MODEL: "glm-5.3-flash",
  DEEPSEEK_PRO_MODEL: "deepseek-v4-pro",
  openChatStream: (...args: unknown[]) => openChatStreamMock(...args),
}));

/** 合法契约载荷（香港医美 6+X 样板） */
const VALID_SUBMISSION = toCompassSubmission(DEMO_PRESETS[0].draft);

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/diagnosis/generate-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function parseSse(text: string): Record<string, unknown>[] {
  return text
    .split("\n\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .filter((data) => data !== "[DONE]")
    .map((data) => JSON.parse(data) as Record<string, unknown>);
}

function deltasOf(events: Record<string, unknown>[]): string {
  return events
    .map((e) => (typeof e["delta"] === "string" ? e["delta"] : ""))
    .join("");
}

beforeEach(() => {
  resolveLlmProviderMock.mockReset();
  openChatStreamMock.mockReset();
  createProposalMock.mockClear();
  createProposalMock.mockImplementation(() => Promise.resolve({ id: "proposal-1" }));
  isProviderAvailableMock.mockReset();
  isProviderAvailableMock.mockReturnValue(false);
});

describe("POST /api/diagnosis/generate-plan（Compass V2）", () => {
  it("非法载荷（不符合契约 schema）→ 400", async () => {
    const res = await POST(makeRequest({ mode: "quick" }) as never);
    expect(res.status).toBe(400);
  });

  it("LLM 密钥未配置 → 200 SSE + fallback 标注 + 规则模板方案完整流出", async () => {
    resolveLlmProviderMock.mockImplementation(() => {
      throw new Error("未配置可用 LLM 密钥");
    });
    const res = await POST(makeRequest(VALID_SUBMISSION) as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = parseSse(await res.text());
    expect(events[0]["fallback"]).toBe(true);
    const notice = events[0]["notice"] as { what: string; why: string; next: string };
    expect(notice.what).toBeTruthy();
    expect(notice.why).toBeTruthy();
    expect(notice.next).toBeTruthy();

    const text = deltasOf(events);
    expect(text).toContain("一、执行摘要与三本经营账");
    expect(text).toContain("属地合规与治理边界分析");
    expect(text).toContain("五、90 天验收路线图");
    expect(text).toContain("香港悦容医美集团");
  });

  it("模型链优先：Z.AI 可用时选 GLM-5.3，仅 DeepSeek 可用时选 deepseek-v4-pro", async () => {
    isProviderAvailableMock.mockImplementation((p: string) => p === "zai");
    resolveLlmProviderMock.mockReturnValue({ provider: "minimax", model: "MiniMax-M3" });
    openChatStreamMock.mockResolvedValue(undefined);

    await POST(makeRequest(VALID_SUBMISSION) as never);
    const options = openChatStreamMock.mock.calls[0][0] as { provider: string; model: string };
    expect(options.provider).toBe("zai");
    expect(options.model).toBe("glm-5.3");

    isProviderAvailableMock.mockImplementation((p: string) => p === "deepseek");
    await POST(makeRequest(VALID_SUBMISSION) as never);
    const options2 = openChatStreamMock.mock.calls[1][0] as { provider: string; model: string };
    expect(options2.provider).toBe("deepseek");
    expect(options2.model).toBe("deepseek-v4-pro");
  });

  it("正常路径 → SSE 流式 delta + saved 落库事件 + [DONE]，无降级标注", async () => {
    resolveLlmProviderMock.mockReturnValue({ provider: "minimax", model: "MiniMax-M3" });
    openChatStreamMock.mockImplementation(
      async (_options: unknown, onDelta: (t: string) => void) => {
        onDelta("# 方案标题");
        onDelta("\n\n正文内容".repeat(130));
      },
    );

    const res = await POST(makeRequest(VALID_SUBMISSION) as never);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('data: {"delta":"# 方案标题"}');
    expect(text).toContain('"saved":{"id":"proposal-1"}');
    expect(createProposalMock).toHaveBeenCalledTimes(1);
    const createArg = createProposalMock.mock.calls[0][0] as {
      data: { workspaceId: string; engine: string; country: string };
    };
    expect(createArg.data.workspaceId).toBe("ws-test");
    expect(createArg.data.country).toBe("hk");
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(text).not.toContain('"fallback"');
  });

  it("思考通道经 {reasoning} 事件下发供前端滚动展示，不混入方案正文", async () => {
    resolveLlmProviderMock.mockReturnValue({ provider: "zai", model: "glm-5.3" });
    openChatStreamMock.mockImplementation(
      async (_options: unknown, onDelta: (t: string, isReasoning?: boolean) => void) => {
        onDelta("Let me think about what's defensible...", true);
        onDelta("Hmm, careful.", true);
        onDelta("# 方案标题\n\n正文正文".padEnd(650, "正"));
      },
    );

    const res = await POST(makeRequest(VALID_SUBMISSION) as never);
    const text = await res.text();
    // 思考过程以独立事件通道下发（前端滚动展示，防长时间无反馈误判卡死）
    expect(text).toContain('"reasoning":"Let me think');
    expect(text).toContain("Hmm, careful");
    // 且绝不混入方案正文（delta 通道）
    expect(text).toContain("# 方案标题");
    const deltaOnly = text
      .split("\n\n")
      .filter((line) => line.trim().startsWith("data: ") && !line.includes('"reasoning"'))
      .join("\n");
    expect(deltaOnly).not.toContain("Let me think");
    expect(deltaOnly).not.toContain("Hmm, careful");
  });

  it("生成被截断（正文过短）→ discardPartial 协议：客户端丢弃残文，库中只存完整模板", async () => {
    resolveLlmProviderMock.mockReturnValue({ provider: "zai", model: "glm-5.3" });
    openChatStreamMock.mockImplementation(
      async (_options: unknown, onDelta: (t: string, isReasoning?: boolean) => void) => {
        onDelta("省人账：人力池 28 人 × HK", true); // 思考泄漏（应被过滤）
        onDelta("省人账：人力池 28 人 × HK"); // 正文被截断
      },
    );

    const res = await POST(makeRequest(VALID_SUBMISSION) as never);
    expect(res.status).toBe(200);

    // 模拟客户端累积逻辑（含 discardPartial 丢弃协议）
    const events = parseSse(await res.text());
    let clientText = "";
    let discardPartial = false;
    for (const e of events) {
      if (typeof e["delta"] === "string") clientText += e["delta"];
      const notice = e["notice"] as { discardPartial?: boolean } | undefined;
      if (e["fallback"] === true && notice?.discardPartial) {
        discardPartial = true;
        clientText = "";
      }
    }
    expect(discardPartial).toBe(true);
    expect(clientText).not.toContain("人力池 28 人");
    expect(clientText).toContain("五、90 天验收路线图");

    // 库中同样只存完整模板（fullText 已被清空后重灌）
    expect(createProposalMock).toHaveBeenCalledTimes(1);
    const createArg = createProposalMock.mock.calls[0][0] as {
      data: { fallbackUsed: boolean; engine: string; planMarkdown: string };
    };
    expect(createArg.data.fallbackUsed).toBe(true);
    expect(createArg.data.engine).toBe("fallback-rule-engine");
    expect(createArg.data.planMarkdown).not.toContain("人力池 28 人");
    expect(createArg.data.planMarkdown).toContain("五、90 天验收路线图");
  });

  it("上游流中失败 → fallback 事件 + 模板方案兜底后正常关闭", async () => {
    resolveLlmProviderMock.mockReturnValue({ provider: "minimax", model: "MiniMax-M3" });
    openChatStreamMock.mockRejectedValue(new Error("上游 502"));

    const res = await POST(makeRequest(VALID_SUBMISSION) as never);
    expect(res.status).toBe(200);
    const events = parseSse(await res.text());
    expect(events.some((e) => e["fallback"] === true)).toBe(true);
    expect(deltasOf(events)).toContain("五、90 天验收路线图");
  });

  it("套餐 3（知识库基建）载荷 → 模板方案含 ETL 工程章节", async () => {
    resolveLlmProviderMock.mockImplementation(() => {
      throw new Error("未配置可用 LLM 密钥");
    });
    const draft = toCompassSubmission(DEMO_PRESETS.find((p) => p.key === "uk-lawfirm")!.draft);
    draft.packageMode = "knowledge_infra";
    const res = await POST(makeRequest(draft) as never);
    expect(res.status).toBe(200);
    const text = deltasOf(parseSse(await res.text()));
    expect(text).toContain("RAG + Graph）工程实施方案");
    expect(text).toContain("人工 vs AI 自动化");
  });
});
