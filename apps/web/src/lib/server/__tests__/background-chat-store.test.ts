// @vitest-environment node
// 后台对话运行存储单元测试（2026-11-05 lastError 捕获）
// 覆盖：错误帧文本记录（不再静默丢原因）/ 终态视图暴露 lastError /
//       空内容 + 错误 → finalize 以失败说明落库（不再静默消失）
import { describe, it, expect, vi, beforeEach } from "vitest";

// prisma mock：仅校验 create 收到的 assistant 内容，不触库
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      create: vi.fn(async ({ data }: { data: { messages: { create: Array<{ role: string; content: string }> } } }) => {
        return { id: "conv-test", ...data };
      }),
      update: vi.fn(async () => ({})),
    },
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  registerBackgroundChatRun,
  appendBackgroundFrame,
  backgroundRunView,
  finalizeBackgroundChatRun,
} from "../background-chat-store";
import { prisma } from "@/lib/prisma";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("后台运行 lastError 捕获（2026-11-05）", () => {
  it("错误帧文本记录到 lastError；空内容时状态翻转为 error", () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "生成 PPT" });
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ error: "Z.AI: 上游流超过 120s 无任何帧" })}\n\n`);
    const view = backgroundRunView(run);
    expect(view.status).toBe("error");
    expect(view.lastError).toContain("无任何帧");
  });

  it("有正文后收到错误帧：status 保持，lastError 仍记录", () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "q" });
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ text: "部分内容" })}\n\n`);
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ error: "上游错误 429" })}\n\n`);
    const view = backgroundRunView(run);
    expect(view.status).toBe("running");
    expect(view.lastError).toContain("429");
  });

  it("空内容 + 错误 → finalize 以失败说明落库（assistant 内容含原因）", async () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "生成 PPT" });
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ error: "上游错误 429: AI 服务暂时繁忙" })}\n\n`);
    await finalizeBackgroundChatRun(run.runId, { content: "", clientConnected: false });
    expect(prisma.conversation.create).toHaveBeenCalledTimes(1);
    const assistant = (prisma.conversation.create as ReturnType<typeof vi.fn>).mock.calls[0][0]
      .data.messages.create.find((m: { role: string }) => m.role === "assistant");
    expect(assistant.content).toContain("任务失败");
    expect(assistant.content).toContain("429");
  });

  it("空内容且无错误 → 仍跳过落库（无话可说）", async () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "q" });
    await finalizeBackgroundChatRun(run.runId, { content: "", clientConnected: false });
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it("正常完成照旧落库正文（回归保护）", async () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "q" });
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ text: "完整回复" })}\n\n`);
    await finalizeBackgroundChatRun(run.runId, { content: "完整回复", clientConnected: false });
    expect(prisma.conversation.create).toHaveBeenCalledTimes(1);
    const assistant = (prisma.conversation.create as ReturnType<typeof vi.fn>).mock.calls[0][0]
      .data.messages.create.find((m: { role: string }) => m.role === "assistant");
    expect(assistant.content).toBe("完整回复");
  });

  it("终稿替换帧（type:content）覆盖累积正文", () => {
    const run = registerBackgroundChatRun({ workspaceId: "ws", userId: null, userContent: "q" });
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ text: "原始 slides" })}\n\n`);
    appendBackgroundFrame(run.runId, `data: ${JSON.stringify({ type: "content", text: "拼接后的完整 HTML" })}\n\n`);
    expect(backgroundRunView(run).content).toBe("拼接后的完整 HTML");
  });
});
