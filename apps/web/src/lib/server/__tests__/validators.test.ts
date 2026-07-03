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