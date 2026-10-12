import { describe, it, expect, vi, beforeEach } from "vitest"
import { TaskEnvelopeSchema, HarnessBundleSchema } from "@orrix/agent-os/event-contracts"
import { GuardrailError } from "@/lib/server/exceptions"

// ---- Mock Audit ----
const mockWriteAuditLog = vi.fn();
const mockActorFromSession = vi.fn(() => Promise.resolve("test-user"));
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: any) => mockWriteAuditLog(args),
  actorFromSession: () => mockActorFromSession(),
}));

// ---- Mock LLM Provider ----
const mockCallAnthropicStructured = vi.fn();
const mockCallDeepSeekJson = vi.fn();
const mockCallLlmText = vi.fn();
const mockResolveLlmProvider = vi.fn();
const mockIsProviderAvailable = vi.fn();
vi.mock("@/lib/server/llm-provider", () => ({
  callAnthropicStructured: (args: any) => mockCallAnthropicStructured(args),
  callDeepSeekJson: (args: any) => mockCallDeepSeekJson(args),
  callLlmText: (args: any) => mockCallLlmText(args),
  resolveLlmProvider: () => mockResolveLlmProvider(),
  isProviderAvailable: () => mockIsProviderAvailable(),
}));

// ---- Mock OpenClaw Adapter ----
const mockIsTavilyAvailable = vi.fn();
vi.mock("@orrix/agent-os/adapter", () => ({
  isTavilyAvailable: () => mockIsTavilyAvailable(),
}));

// ---- Mock Model Router ----
const mockSelectModel = vi.fn();
vi.mock("@/lib/server/model-router", () => ({
  selectModel: (args: any) => mockSelectModel(args),
}));

// ---- Mock Industry Pack Loader ----
const mockLoadManifest = vi.fn();
vi.mock("@/lib/server/industry-pack-loader", () => ({
  loadManifest: (...args: any[]) => mockLoadManifest(...args),
}));

// ---- Mock Prisma ----
const mockSkillFindMany = vi.fn();
const mockConnectorFindFirst = vi.fn();
const mockConnectorCreate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: { findMany: (args: any) => mockSkillFindMany(args) },
    connector: {
      findFirst: (args: any) => mockConnectorFindFirst(args),
      create: (args: any) => mockConnectorCreate(args),
    },
  },
}));

// ---- Import intent service under test ----
import { parseIntentToTaskEnvelope, generateHarnessBundle, parseWizardIntent, classifyChatIntent } from "@/lib/server/intent-service"

describe("classifyChatIntent — schedule.create 讨论/确认阶段识别 (v3.00.18.04-beta 修复)", () => {
  // 修复背景:用户点击【在对话中创建】后预填提示词包含"创建定时任务",
  // 被 DELIVERABLE_PATTERNS 匹配后误判为 deliverable,导致 dispatchTaskFromChat
  // 创建空 Task+WorkflowRun,LLM 从未被调用,用户看不到方案也无确认入口。
  // 修复后:识别讨论/确认模式,统一走 answer 让 LLM 生成方案 + onComplete 创建 UserSchedule。

  it("规划请求(预填提示词)→ answer,不触发 deliverable 派发", () => {
    const input = "我要创建定时任务。请给3个方案（含 cron 表达式和优势说明），并在末尾明确告知我如何确认执行。"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("chat.answer")
    expect(result.rationale).toContain("schedule.create 讨论阶段")
  })

  it("规划请求(简短)→ answer", () => {
    const input = "请给我3个定时任务方案"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("answer")
  })

  it("确认执行请求 → answer(由 LLM 输出 [SCHEDULE_JSON] + onComplete 创建)", () => {
    // 用户确认时不一定包含"创建定时任务"原文,但 confirm 类关键词命中讨论模式
    const input = "确认执行方案1"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("answer")
  })

  it("采纳方案请求(含创建定时任务)→ answer", () => {
    // 命中 schedule.create + "我决定"讨论模式 → 走 answer 让 LLM 输出 JSON
    const input = "我决定采纳方案2,请创建定时任务"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("answer")
    expect(result.rationale).toContain("schedule.create 讨论阶段")
  })

  it("直接给出 schedule 参数(无讨论关键词)→ deliverable,保留原行为", () => {
    // 用户直接给出完整参数,不经过讨论阶段 → 仍走 deliverable 派发链路
    // 注意:DELIVERABLE_PATTERNS 中 schedule.create 要求"创建"与"定时/任务"相邻
    const input = "创建定时任务,cron=0 9 * * *,任务名=每日新闻摘要"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("deliverable")
    expect(result.actionType).toBe("schedule.create")
  })

  it("非 schedule.create 意图不受影响 → deliverable(email.send)", () => {
    const input = "帮我发送邮件给 user@example.com"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("deliverable")
    expect(result.actionType).toBe("email.send")
  })

  it("纯问答不受影响 → answer", () => {
    const input = "什么是 MOE 架构?"
    const result = classifyChatIntent(input, { automationLevel: "L2" })
    expect(result.decision).toBe("answer")
    expect(result.rationale).toBe("未命中交付型意图关键词，判定为纯问答")
  })

  it("L4 自动化等级下 schedule.create 讨论仍走 answer(不触发 L4 阻断)", () => {
    const input = "请给3个定时任务方案"
    const result = classifyChatIntent(input, { automationLevel: "L4" })
    expect(result.decision).toBe("answer")
    expect(result.riskLevel).toBe("low")
  })

  it("P2 语义倒置修复：同一高风险动作在不同授权等级下 riskLevel 一致为 high", () => {
    // 高危动作（发送邮件）风险由动作本身判定，不随工作区授权等级漂移
    const input = "帮我发送邮件给所有客户"
    ;(["L1", "L3", "L4"] as const).forEach((level) => {
      const result = classifyChatIntent(input, { automationLevel: level })
      expect(result.decision).toBe("deliverable")
      expect(result.riskLevel).toBe("high")
    })
  })

  it("P2 语义倒置修复：普通动作在 L4 下不再被误标 critical，riskLevel 为 low", () => {
    // 普通写代码动作不含高风险模式 → riskLevel=low（原实现 L4 下会被误判为 critical）
    const result = classifyChatIntent("帮我写代码生成一个脚本", { automationLevel: "L4" })
    expect(result.decision).toBe("deliverable")
    expect(result.riskLevel).toBe("low")
    // 但 L4 工作区仍要求审批（授权等级独立决定）
    expect(result.requiresApproval).toBe(true)
  })
})

describe("parseIntentToTaskEnvelope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectModel.mockResolvedValue({
      provider: "deepseek",
      model: "deepseek-chat",
      reason: "Mocked selectModel",
    });
  });

  it("正常意图生成 → 输出合法 TaskEnvelope", async () => {
    const mockOutput = {
      actionType: "email.send",
      input: {
        to: "user@example.com",
        subject: "测试",
        content: "测试内容",
      },
      callbackTarget: "test-callback",
    };

    mockCallDeepSeekJson.mockResolvedValue(mockOutput);

    const context = {
      workspaceId: "ws-test-001",
      agentId: "agent-test-002",
      industryId: "industry-test-003",
      automationLevel: "L3" as const,
      riskLevel: "medium" as const,
    };

    const envelope = await parseIntentToTaskEnvelope("帮我发送邮件给 user@example.com", context);

    // 验证 Zod 校验及字段组装
    expect(envelope.taskId).toBeDefined();
    expect(envelope.workflowRunId).toBeDefined();
    expect(envelope.workspaceId).toBe(context.workspaceId);
    expect(envelope.agentId).toBe(context.agentId);
    expect(envelope.industryId).toBe(context.industryId);
    expect(envelope.actionType).toBe(mockOutput.actionType);
    expect(envelope.input).toEqual(mockOutput.input);
    expect(envelope.automationLevel).toBe(context.automationLevel);
    expect(envelope.riskLevel).toBe(context.riskLevel);
    expect(envelope.callbackTarget).toBe(mockOutput.callbackTarget);
    expect(envelope.idempotencyKey).toBeDefined();
    expect(envelope.version).toBe("1.0.0");

    // 检查是否通过 schema 校验
    expect(() => TaskEnvelopeSchema.parse(envelope)).not.toThrow();

    // 验证大模型和路由调用
    expect(mockSelectModel).toHaveBeenCalledWith({
      taskType: "workflow",
      riskLevel: "medium",
      estimatedTokens: 1000,
      workspaceId: context.workspaceId,
    });
    expect(mockCallDeepSeekJson).toHaveBeenCalledOnce();

    // 验证审计日志被正常记录
    expect(mockWriteAuditLog).toHaveBeenCalledWith({
      actor: "test-user",
      action: "workflow.generate",
      targetType: "task",
      targetId: envelope.taskId,
      detail: `用户意图解析成功: "帮我发送邮件给 user@example.com" -> 动作: "email.send"`,
      riskLevel: "medium",
      workspaceId: context.workspaceId,
      workflowRunId: envelope.workflowRunId,
    });
  });

  it("正常意图生成 (Anthropic) → 输出合法 TaskEnvelope", async () => {
    mockSelectModel.mockResolvedValue({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      reason: "Mocked selectModel for Anthropic",
    });

    const mockOutput = {
      actionType: "inquiry.analyze",
      input: {
        text: "请分析此询盘",
      },
      callbackTarget: "workflow-callback",
    };

    mockCallAnthropicStructured.mockResolvedValue(mockOutput);

    const context = {
      workspaceId: "ws-test-001",
      agentId: "agent-test-002",
      industryId: "industry-test-003",
      automationLevel: "L2" as const,
      riskLevel: "low" as const,
    };

    const envelope = await parseIntentToTaskEnvelope("请分析此询盘", context);

    expect(envelope.actionType).toBe(mockOutput.actionType);
    expect(envelope.input).toEqual(mockOutput.input);
    expect(mockCallAnthropicStructured).toHaveBeenCalledOnce();
  });

  it("测试 automationLevel L4 时抛出 GuardrailError", async () => {
    const context = {
      workspaceId: "ws-test-001",
      agentId: "agent-test-002",
      industryId: "industry-test-003",
      automationLevel: "L4" as const,
      riskLevel: "high" as const,
    };

    await expect(
      parseIntentToTaskEnvelope("高危自动执行意图", context)
    ).rejects.toThrow(GuardrailError);

    // 必须保证第一步拦截，不发生路由和 LLM 调用，也不记录审计日志
    expect(mockSelectModel).not.toHaveBeenCalled();
    expect(mockCallDeepSeekJson).not.toHaveBeenCalled();
    expect(mockCallAnthropicStructured).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).not.toHaveBeenCalled();
  });
});

describe("generateHarnessBundle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("根据 actions 与 humanGates 生成完整 HarnessBundle", async () => {
    mockSkillFindMany.mockResolvedValue([
      {
        id: "skill-email-001",
        name: "自动开发信生成",
        category: "email",
        version: "1.0.0",
      },
      {
        id: "skill-crm-002",
        name: "客户跟进管理",
        category: "crm",
        version: "1.1.0",
      },
    ]);
    mockConnectorFindFirst.mockResolvedValue(null);
    mockConnectorCreate.mockImplementation((args: any) => ({
      id: args.data.id,
      name: args.data.name,
      version: "1.0.0",
    }));

    const taskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "task-001",
      workflowRunId: "run-001",
      workspaceId: "ws-test-001",
      industryId: "ft-trade",
      agentId: "agent-001",
      actionType: "wizard.create",
      input: {
        goal: "自动处理外贸询盘并回复邮件",
        actions: ["email", "crm"],
        humanGates: ["报价折扣超过 5%", "发送邮件前人工确认"],
      },
      automationLevel: "L2",
      riskLevel: "medium",
      idempotencyKey: "idem-001",
      callbackTarget: "workflow-callback",
      policySnapshotVersion: "1.0.0",
      version: "1.0.0",
    });

    const { bundle, dbBindings } = await generateHarnessBundle(taskEnvelope);

    // Bundle 结构合规
    expect(bundle.bundleId).toMatch(/^hb-/);
    expect(bundle.workspaceId).toBe("ws-test-001");
    expect(bundle.workflowTemplates).toHaveLength(1);
    expect(bundle.agentPolicies).toHaveLength(1);
    expect(bundle.skillBindings).toHaveLength(2);
    expect(bundle.connectorPolicies).toHaveLength(2);
    expect(bundle.memoryPolicy).toBeDefined();
    expect(bundle.evalRuleSet).toBeDefined();
    expect(bundle.contextPolicy?.systemPrompt).toContain("ft-trade");

    // 技能按 action 映射
    expect(bundle.skillBindings.map((b) => b.skillId).sort()).toEqual([
      "skill-crm-002",
      "skill-email-001",
    ]);
    expect(dbBindings.skillIds).toEqual(
      expect.arrayContaining(["skill-email-001", "skill-crm-002"])
    );

    // 默认 HTTP + Email 连接器
    expect(dbBindings.connectorIds).toHaveLength(2);
    expect(bundle.connectorPolicies.some((p) => p.requiresApproval)).toBe(true);

    // 工作流为 sequential，且 humanGates 映射为 human-in-loop 节点
    const workflow = bundle.workflowTemplates[0];
    expect(workflow.nodes.some((n: any) => n.kind === "human-approval")).toBe(true);
    expect(workflow.nodes.some((n: any) => n.kind === "skill")).toBe(true);
    expect(workflow.nodes[workflow.nodes.length - 1].id).toBe("end");

    // EvalRuleSet 阈值
    expect(bundle.evalRuleSet?.connectorSuccessRateFloor).toBe(0.85);

    // 可通过 HarnessBundleSchema 基础校验（额外字段 systemPrompt 会被 strip）
    expect(() => HarnessBundleSchema.parse(bundle)).not.toThrow();
  });

  it("actions 未匹配到技能时返回空 skillBindings", async () => {
    mockSkillFindMany.mockResolvedValue([]);
    mockConnectorFindFirst.mockResolvedValue({
      id: "conn-existing",
      name: "HTTP 连接器",
      version: "1.0.0",
    });

    const taskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "task-002",
      workflowRunId: "run-002",
      workspaceId: "ws-test-002",
      industryId: "general",
      agentId: "agent-002",
      actionType: "wizard.create",
      input: {
        goal: "测试空技能",
        actions: ["unknown-action"],
        humanGates: [],
      },
      automationLevel: "L2",
      riskLevel: "low",
      idempotencyKey: "idem-002",
      callbackTarget: "workflow-callback",
      policySnapshotVersion: "1.0.0",
      version: "1.0.0",
    });

    const { bundle, dbBindings } = await generateHarnessBundle(taskEnvelope);

    expect(bundle.skillBindings).toHaveLength(0);
    expect(dbBindings.skillIds).toHaveLength(0);
    // 工作流仍应包含 start / end 节点
    expect(bundle.workflowTemplates[0].nodes.length).toBeGreaterThanOrEqual(2);
  });

  it("已存在 HTTP/Email 连接器时复用，不再创建", async () => {
    mockSkillFindMany.mockResolvedValue([]);
    mockConnectorFindFirst
      .mockResolvedValueOnce({ id: "conn-http", name: "HTTP 连接器", version: "1.2.0" })
      .mockResolvedValueOnce({ id: "conn-email", name: "邮件连接器", version: "1.0.0" });

    const taskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "task-003",
      workflowRunId: "run-003",
      workspaceId: "ws-test-003",
      industryId: "general",
      agentId: "agent-003",
      actionType: "wizard.create",
      input: {
        goal: "复用已有连接器",
        actions: [],
        humanGates: [],
      },
      automationLevel: "L2",
      riskLevel: "low",
      idempotencyKey: "idem-003",
      callbackTarget: "workflow-callback",
      policySnapshotVersion: "1.0.0",
      version: "1.0.0",
    });

    const { dbBindings } = await generateHarnessBundle(taskEnvelope);

    expect(mockConnectorCreate).not.toHaveBeenCalled();
    expect(dbBindings.connectorIds).toEqual(["conn-http", "conn-email"]);
  });
});

describe("parseWizardIntent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActorFromSession.mockResolvedValue("test-user");
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockResolveLlmProvider.mockReturnValue({ provider: "deepseek", model: "deepseek-chat" });
    mockCallLlmText.mockResolvedValue("inquiry-grade");
    mockIsTavilyAvailable.mockReturnValue(true);
    mockIsProviderAvailable.mockReturnValue(true);
  });

  function buildManifest(): any {
    return {
      manifestVersion: "1.0",
      packId: "ft-trade",
      packName: "外贸行业包",
      packVersion: "1.0.0",
      description: "外贸行业包",
      author: "HermesClaw",
      license: "MIT",
      tags: ["foreign-trade"],
      targetIndustry: "foreign-trade",
      capabilities: [
        {
          id: "inquiry-grade",
          type: "skill",
          displayName: "询盘分级",
          description: "对入站询盘进行 A/B/C 分级",
          version: "1.0.0",
          inputSchema: {},
          outputSchema: {},
          tags: ["inquiry", "grade"],
          changelog: "init",
        },
        {
          id: "quote-gen",
          type: "skill",
          displayName: "报价生成",
          description: "根据询盘生成报价单",
          version: "1.0.0",
          inputSchema: {},
          outputSchema: {},
          tags: ["quote", "quotation"],
          changelog: "init",
        },
        {
          id: "customer-profile",
          type: "skill",
          displayName: "客户画像",
          description: "提取客户画像",
          version: "1.0.0",
          inputSchema: {},
          outputSchema: {},
          tags: ["customer", "profile"],
          changelog: "init",
        },
      ],
      dependencies: [],
      minHarnessCoreVersion: "1.0.0",
      changelog: "init",
    };
  }

  it("LLM 可用时返回 ParsedIntent 且 confidence=0.9", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());

    const parsed = await parseWizardIntent({
      goal: "帮我自动分级外贸询盘",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-001",
      industryId: "ft-trade",
    });

    expect(parsed.actionType).toBe("inquiry-grade");
    expect(parsed.riskLevel).toBe("medium");
    expect(parsed.matchedSkills).toHaveLength(1);
    expect(parsed.matchedSkills[0]).toEqual({
      skillId: "inquiry-grade",
      displayName: "询盘分级",
      version: "1.0.0",
    });
    expect(parsed.confidence).toBe(0.9);

    expect(mockCallLlmText).toHaveBeenCalledOnce();
    expect(mockWriteAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "proposal.generation.fallback" })
    );
  });

  it("Tavily 不可用时降级为 Fallback Rule Engine 并写 proposal.generation.fallback 审计", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());
    mockIsTavilyAvailable.mockReturnValue(false);

    const parsed = await parseWizardIntent({
      goal: "帮我自动分级外贸询盘",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-001",
      industryId: "ft-trade",
    });

    expect(parsed.actionType).toBe("inquiry-grade");
    expect(parsed.confidence).toBe(0.5);
    expect(mockCallLlmText).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "proposal.generation.fallback",
        workspaceId: "ws-wizard-001",
      })
    );
  });

  it("LLM Key 不可用时降级为 Fallback Rule Engine 并写 proposal.generation.fallback 审计", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());
    mockIsProviderAvailable.mockReturnValue(false);

    const parsed = await parseWizardIntent({
      goal: "帮我自动分级外贸询盘",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-002",
      industryId: "ft-trade",
    });

    expect(parsed.actionType).toBe("inquiry-grade");
    expect(parsed.confidence).toBe(0.5);
    expect(mockCallLlmText).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "proposal.generation.fallback",
        workspaceId: "ws-wizard-002",
      })
    );
  });

  it("goal 含高风险动词时 riskLevel 强制为 high", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());

    const parsed = await parseWizardIntent({
      goal: "自动发送付款确认邮件",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-003",
      industryId: "ft-trade",
    });

    expect(parsed.riskLevel).toBe("high");
  });

  it("goal 不含高风险动词时 riskLevel 为 medium", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());

    const parsed = await parseWizardIntent({
      goal: "帮我自动分级外贸询盘",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-004",
      industryId: "ft-trade",
    });

    expect(parsed.riskLevel).toBe("medium");
  });

  it("不存在的 selectedSkillId 直接报错", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());

    await expect(
      parseWizardIntent({
        goal: "帮我自动分级外贸询盘",
        selectedSkillIds: ["not-exist-skill"],
        humanGates: [],
        workspaceId: "ws-wizard-005",
        industryId: "ft-trade",
      })
    ).rejects.toThrow(/not-exist-skill/);
  });

  it("manifest 未安装时回退到默认 actionType", async () => {
    mockLoadManifest.mockResolvedValue(null);

    const parsed = await parseWizardIntent({
      goal: "任意目标",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-wizard-006",
      industryId: "unknown-pack",
    });

    expect(parsed.actionType).toBe("general.task");
    expect(parsed.matchedSkills).toHaveLength(0);
    expect(parsed.riskLevel).toBe("medium");
  });

  it("LLM 返回显示名时通过 partial match 映射到 skill id", async () => {
    mockLoadManifest.mockResolvedValue(buildManifest());
    mockCallLlmText.mockResolvedValue("报价生成");

    const parsed = await parseWizardIntent({
      goal: "生成报价",
      selectedSkillIds: ["quote-gen"],
      humanGates: [],
      workspaceId: "ws-wizard-007",
      industryId: "ft-trade",
    });

    expect(parsed.actionType).toBe("quote-gen");
    expect(parsed.matchedSkills[0].skillId).toBe("quote-gen");
  });
});
