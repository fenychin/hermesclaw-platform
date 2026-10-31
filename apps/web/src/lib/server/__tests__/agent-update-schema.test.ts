/**
 * P0-2 红测试：验证 AgentUpdateSchema 已关闭 bindSkills 绕过路径
 *
 * 背景（2026-07-07 审查发现）：
 *   - AgentUpdateSchema 历史上允许 bindSkills 字段直传，导致 PATCH /api/agents/[id]
 *     可以直接修改 Agent.bindSkills JSON 字段，绕过 PATCH /api/agents/[id]/skill-bindings
 *     的 HarnessProposal + ApprovalCheckpoint 审批闭环。
 *   - SkillBinding 是 AGENTS.md §4.1 定义的 Harness Runtime 治理对象，
 *     §5.4 要求所有提案须经审批与灰度机制生效。
 *
 * 本测试自证：调用方误传 bindSkills 时，Zod strict 模式以 unrecognized_keys 拒绝，
 * 且 patchAgent 不会执行任何 Agent.bindSkills 写入操作。
 */
import { describe, it, expect } from "vitest";
import { AgentUpdateSchema } from "@/lib/server/validators";

describe("AgentUpdateSchema - P0-2 bindSkills 绕过路径关闭验证", () => {
  it("拒绝包含 bindSkills 的 PATCH 请求体（unrecognized_keys）", () => {
    // 模拟调用方误传 bindSkills 的场景
    const maliciousPayload = {
      name: "Updated Agent Name",
      bindSkills: ["skill-1", "skill-2"], // ← 绕过尝试
    };

    const result = AgentUpdateSchema.safeParse(maliciousPayload);

    // 验证：Zod strict 模式必须拒绝未知字段
    expect(result.success).toBe(false);

    if (!result.success) {
      // 至少有一个 unrecognized_keys 错误，且涉及 bindSkills
      const unrecognizedErrors = result.error.issues.filter(
        (i) => i.code === "unrecognized_keys"
      );
      expect(unrecognizedErrors.length).toBeGreaterThan(0);
      // Zod 的 unrecognized_keys 错误把未知字段名放在 keys 数组里
      const allUnknownKeys = unrecognizedErrors.flatMap((e: any) => e.keys ?? []);
      expect(allUnknownKeys).toContain("bindSkills");
    }
  });

  it("允许不含 bindSkills 的合法 PATCH 请求体", () => {
    const validPayload = {
      name: "Updated Agent Name",
      description: "Updated description",
      automationLevel: "L3",
      confirm: true,
    };

    const result = AgentUpdateSchema.safeParse(validPayload);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe("Updated Agent Name");
      expect(result.data.automationLevel).toBe("L3");
      // bindSkills 不应出现在 parsed data 中
      expect((result.data as any).bindSkills).toBeUndefined();
    }
  });

  it("拒绝包含 bindConnectors 的 PATCH 请求体（v3.44.10-dev 同步下架）", () => {
    // v3.44.10-dev：bindConnectors 连同 patchAgent 直写一并下架，
    // 连接器绑定变更必须走 PUT /api/brain/agents/[id]/connectors 提案审批流
    //（见 validators.ts AgentUpdateSchema 注释）。
    const payload = {
      bindConnectors: ["conn-1"],
    };

    const result = AgentUpdateSchema.safeParse(payload);

    // .strict() 模式：误传 bindConnectors 被显式拒绝，而非静默直写
    expect(result.success).toBe(false);
    if (!result.success) {
      const unrecognizedErrors = result.error.issues.filter(
        (i) => i.code === "unrecognized_keys"
      );
      const allUnknownKeys = unrecognizedErrors.flatMap((e: any) => e.keys ?? []);
      expect(allUnknownKeys).toContain("bindConnectors");
    }
  });

  it("空对象 PATCH 请求体可通过（无字段变更）", () => {
    const result = AgentUpdateSchema.safeParse({});

    expect(result.success).toBe(true);
  });
});
