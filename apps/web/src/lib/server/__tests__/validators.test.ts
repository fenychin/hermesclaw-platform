// @vitest-environment node
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { validateBody } from "../validators";

// mock logger 防止 validateBody 内的 logger.warn 触发副作用
import { vi } from "vitest";
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const TrimSchema = z.object({
  content: z.string().min(1).max(10),
  label: z.string().max(5).optional(),
});

describe("validateBody — 成功路径", () => {
  it("合法 body 直接返回解析后的数据", async () => {
    const body = { content: "ok", label: "x" };
    const result = validateBody(body, TrimSchema);
    expect(result).not.toBeInstanceOf(Response);
    expect(result).toEqual({ content: "ok", label: "x" });
  });
});

describe("validateBody — 错误三段式（CLAUDE.md §14.4）", () => {
  it("字符串超长返回 400 且包含 message / reason / nextStep", async () => {
    const body = { content: "x".repeat(50) };
    const result = validateBody(body, TrimSchema);
    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(400);

    const json = (await res.json()) as {
      success: boolean;
      error: string;
      message?: string;
      reason?: string;
      nextStep?: string;
      details?: Array<{ path: string; message: string }>;
    };
    // 兼容旧字段
    expect(json.success).toBe(false);
    expect(json.error).toBe("参数验证失败");
    // 新三段式
    expect(json.message).toBeTruthy();
    expect(json.reason).toMatch(/长度超过上限|最大 10/);
    expect(json.nextStep).toMatch(/精简|拆分/);
    // details 仍存在，便于前端程序化处理
    expect(json.details?.[0].path).toBe("content");
  });

  it("必填字段缺失返回 400 + 字段名提示", async () => {
    const result = validateBody({}, TrimSchema);
    const res = result as Response;
    expect(res.status).toBe(400);

    const json = (await res.json()) as { message: string; reason: string; nextStep: string };
    expect(json.message).toContain("不满足接口要求");
    expect(json.reason).toContain("「content」");
    expect(json.nextStep).toContain("「content」");
  });

  it("未知字段类型错误仍返回通用 400", async () => {
    const result = validateBody({ content: 123 }, TrimSchema);
    const res = result as Response;
    expect(res.status).toBe(400);

    const json = (await res.json()) as { message: string };
    expect(json.message).toBeTruthy();
  });
});

describe("validateBody — 旧调用方兼容性", () => {
  it("保持 error 字段为「参数验证失败」（pending-conversations.ts:110 依赖）", async () => {
    const result = validateBody({ content: "x".repeat(50) }, TrimSchema);
    const res = result as Response;
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("参数验证失败");
  });

  it("保持 details 数组结构（多 issue 全部暴露）", async () => {
    const result = validateBody({ content: "" }, TrimSchema);
    const res = result as Response;
    const json = (await res.json()) as { details?: Array<{ path: string; message: string; code: string }> };
    expect(Array.isArray(json.details)).toBe(true);
    expect(json.details?.[0]).toHaveProperty("code");
  });
});
// ==============================
// 消息内容按角色差异化上限（2026-11-04 PPT 交付物落库修复）
// ==============================
import {
  ConversationMessageSchema,
  ConversationCreateSchema,
  USER_MESSAGE_MAX_CHARS,
  ASSISTANT_MESSAGE_MAX_CHARS,
} from "../validators";

describe("消息内容按角色差异化上限", () => {
  const base = { trace: null, taskId: null, workflowRunId: null, traceId: null, senderAgentId: null };

  it("assistant 消息可落库 100K-400K（拼接模板后的完整 PPT 交付物）", () => {
    const len = 120000; // 旧统一上限会拒掉的尺寸（瑞士风 deck 实际 105-120K 字符）
    const result = validateBody(
      { role: "assistant", content: "x".repeat(len), ...base },
      ConversationMessageSchema,
    );
    expect(result).not.toBeInstanceOf(Response);
  });

  it("assistant 消息超过 400K 仍拒绝", async () => {
    const result = validateBody(
      { role: "assistant", content: "x".repeat(ASSISTANT_MESSAGE_MAX_CHARS + 1), ...base },
      ConversationMessageSchema,
    );
    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(400);
    const json = (await res.json()) as { reason: string };
    expect(json.reason).toContain("400000");
  });

  it("user 消息维持 100K 输入护栏（不受 assistant 放宽影响）", async () => {
    const result = validateBody(
      { role: "user", content: "x".repeat(USER_MESSAGE_MAX_CHARS + 1), ...base },
      ConversationMessageSchema,
    );
    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(400);
    const json = (await res.json()) as { reason: string };
    expect(json.reason).toContain("100000");
  });

  it("批量导入路径同样按角色校验（user 100K / assistant 400K）", () => {
    const ok = validateBody(
      {
        title: "t",
        messages: [
          { role: "user", content: "q" },
          { role: "assistant", content: "x".repeat(150000) },
        ],
      },
      ConversationCreateSchema,
    );
    expect(ok).not.toBeInstanceOf(Response);

    const bad = validateBody(
      {
        title: "t",
        messages: [
          { role: "user", content: "q" },
          { role: "assistant", content: "x".repeat(ASSISTANT_MESSAGE_MAX_CHARS + 1) },
        ],
      },
      ConversationCreateSchema,
    );
    expect(bad).toBeInstanceOf(Response);
  });
});

// ── /api/chat 输入历史按角色差异化上限（2026-11-05：PPT 交付物作为历史回传）──
import { ChatMessageSchema as ChatMsgSchema } from "../validators";

describe("ChatMessageSchema 历史消息角色化上限", () => {
  it("assistant 历史 120K（完整 PPT 交付物）放行", () => {
    const result = validateBody(
      {
        messages: [
          { role: "user", content: "生成 PPT" },
          { role: "assistant", content: "<!DOCTYPE html>" + "x".repeat(120000) },
          { role: "user", content: "下一句" },
        ],
      },
      ChatMsgSchema,
    );
    expect(result).not.toBeInstanceOf(Response);
  });

  it("user 历史超 100K 仍拒绝（输入护栏不变）", () => {
    const result = validateBody(
      {
        messages: [
          { role: "user", content: "y".repeat(USER_MESSAGE_MAX_CHARS + 1) },
          { role: "assistant", content: "ok" },
          { role: "user", content: "下一句" },
        ],
      },
      ChatMsgSchema,
    );
    expect(result).toBeInstanceOf(Response);
  });

  it("assistant 历史超 400K 拒绝", () => {
    const result = validateBody(
      {
        messages: [
          { role: "assistant", content: "z".repeat(ASSISTANT_MESSAGE_MAX_CHARS + 1) },
          { role: "user", content: "下一句" },
        ],
      },
      ChatMsgSchema,
    );
    expect(result).toBeInstanceOf(Response);
  });
});
