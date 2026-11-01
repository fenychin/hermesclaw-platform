/**
 * Chat 能力调用服务 —— 纯函数单测（斜杠命令解析 / 连接器动作映射）
 *
 * 背景（2026-10-30）：对话中 `/技能名` 调用技能时，旧实现只在客户端 prompt
 * 追加一句「用户触发了以下技能命令」，从未加载 SKILL.md，模型无法按技能执行。
 * 本服务把斜杠命令解析为真实 Skill 并注入完整 SKILL.md。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  extractSlashSkillNames,
  extractQuotedSkillNames,
  buildConnectorActions,
  canInvokeConnector,
  inferConnectorKind,
} from "../chat-capability-service";

// ensureConnectorApproval 复用链单测需要隔离 createApprovalCheckpoint（不真建单）；
// 保留其余真实导出（connector-automation 等模块同图加载不受影响）
vi.mock("@/lib/server/approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/approval")>();
  return { ...actual, createApprovalCheckpoint: vi.fn() };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

describe("extractSlashSkillNames", () => {
  it("[长期红线] 解析 /技能名 并归一化为小写", () => {
    expect(extractSlashSkillNames("/ft-inquiry-grading 帮我评级")).toEqual([
      "ft-inquiry-grading",
    ]);
    expect(extractSlashSkillNames("请用 /FT-Inquiry-Grading 处理")).toEqual([
      "ft-inquiry-grading",
    ]);
  });

  it("支持中文全角斜杠与中文标点分隔", () => {
    expect(extractSlashSkillNames("你好，／ft-quote-generator：帮我报价")).toEqual([
      "ft-quote-generator",
    ]);
  });

  it("支持多个技能、去重、保持出现顺序", () => {
    expect(
      extractSlashSkillNames("/ft-inquiry-grading 和 /ft-quote-generator，再来一次 /ft-inquiry-grading"),
    ).toEqual(["ft-inquiry-grading", "ft-quote-generator"]);
  });

  it("不把 URL 解析为技能候选", () => {
    expect(extractSlashSkillNames("参考 https://github.com/owner/repo 安装")).toEqual([]);
  });

  it("空文本 / 无斜杠命令返回空数组", () => {
    expect(extractSlashSkillNames("")).toEqual([]);
    expect(extractSlashSkillNames("普通对话，没有命令")).toEqual([]);
  });

  it("最多返回 5 个候选（单轮自动加载上限）", () => {
    const text = ["/a-skill", "/b-skill", "/c-skill", "/d-skill", "/e-skill", "/f-skill"].join(" ");
    expect(extractSlashSkillNames(text)).toHaveLength(5);
  });

  it("2026-11-01：支持中文技能名斜杠命令（/多语种翻译）", () => {
    expect(extractSlashSkillNames("/多语种翻译 把这句话译成日语")).toEqual([
      "多语种翻译",
    ]);
  });

  it("中文技能名与英文技能名可混合提取", () => {
    expect(
      extractSlashSkillNames("/多语种翻译 和 /ft-quote-generator"),
    ).toEqual(["多语种翻译", "ft-quote-generator"]);
  });
});

describe("extractQuotedSkillNames", () => {
  it("提取「」直角引号内的技能名", () => {
    expect(extractQuotedSkillNames("请使用「询盘深度分析」技能分析这条询盘")).toEqual([
      "询盘深度分析",
    ]);
  });

  it("支持多个引号提及并去重", () => {
    expect(
      extractQuotedSkillNames("先「询盘深度分析」，再「询盘深度分析」，最后「报价策略生成」"),
    ).toEqual(["询盘深度分析", "报价策略生成"]);
  });

  it("空内容引号被过滤", () => {
    expect(extractQuotedSkillNames("「」「  」")).toEqual([]);
  });

  it("无引号返回空数组", () => {
    expect(extractQuotedSkillNames("普通对话没有引号")).toEqual([]);
  });

  it("超长引号内容（>30 字符）不作为候选", () => {
    expect(extractQuotedSkillNames(`「${"长".repeat(31)}」`)).toEqual([]);
  });
});

describe("buildConnectorActions", () => {
  it("http / email / github 提供可执行动作", () => {
    expect(buildConnectorActions("http").map((a) => a.name)).toEqual(["http.request"]);
    expect(buildConnectorActions("email").map((a) => a.name)).toEqual(["email.send"]);
    expect(buildConnectorActions("github").map((a) => a.name)).toEqual(["github.fetch"]);
  });

  it("[长期红线] zoho-mail 提供 accounts（只读验连）+ send（发信）两个动作", () => {
    expect(buildConnectorActions("zoho-mail").map((a) => a.name)).toEqual([
      "zoho-mail.accounts",
      "zoho-mail.send",
    ]);
  });

  it("[长期红线] zoho-crm 提供 modules（只读验连）动作", () => {
    expect(buildConnectorActions("zoho-crm").map((a) => a.name)).toEqual(["zoho-crm.modules"]);
  });

  it("无执行通道的连接器返回空数组（prompt 会明确告知暂无通道）", () => {
    expect(buildConnectorActions(null)).toEqual([]);
  });
});

describe("inferConnectorKind", () => {
  it("[长期红线] registryType=zoho-mail 映射专属 kind（不再借道 email/SMTP 口径）", () => {
    expect(
      inferConnectorKind({
        registryType: "zoho-mail",
        name: "Zoho Mail（企业邮箱）",
        category: "email",
      }),
    ).toBe("zoho-mail");
  });

  it("[长期红线] 无 registryType 的存量 zoho mail 行按名称兜底识别（防止误入 SMTP 口径）", () => {
    expect(
      inferConnectorKind({
        registryType: null,
        name: "Zoho Mail（企业邮箱）",
        category: "email",
      }),
    ).toBe("zoho-mail");
  });

  it("[长期红线] registryType=zoho-crm 映射专属 kind（不再返回 null 无通道）", () => {
    expect(
      inferConnectorKind({
        registryType: "zoho-crm",
        name: "Zoho CRM",
        category: "crm",
      }),
    ).toBe("zoho-crm");
    expect(
      inferConnectorKind({
        registryType: null,
        name: "Zoho CRM",
        category: "crm",
      }),
    ).toBe("zoho-crm");
  });

  it("[长期红线] gmail/outlook/sendgrid 为专属 REST kind（#031：不再借道 email/SMTP 口径）", () => {
    expect(
      inferConnectorKind({ registryType: "gmail", name: "Gmail", category: "email" }),
    ).toBe("gmail");
    expect(
      inferConnectorKind({ registryType: "outlook", name: "Microsoft Graph (Outlook)", category: "email" }),
    ).toBe("outlook");
    expect(
      inferConnectorKind({ registryType: "sendgrid", name: "SendGrid", category: "email" }),
    ).toBe("sendgrid");
    // 真 SMTP 型（registryType=email / 无 registryType 的邮件行）语义不变
    expect(
      inferConnectorKind({ registryType: "email", name: "Email (SMTP)", category: "email" }),
    ).toBe("email");
    expect(
      inferConnectorKind({ registryType: null, name: "企业 SMTP 邮件", category: "email" }),
    ).toBe("email");
  });

  it("无命中时返回 null（无执行通道）", () => {
    expect(
      inferConnectorKind({ registryType: "stripe", name: "Stripe", category: "payment" }),
    ).toBeNull();
    expect(
      inferConnectorKind({ registryType: "gitlab", name: "GitLab", category: "devops" }),
    ).toBeNull();
  });

  it("[长期红线] 行业包自定义 API 族映射（#032 通用执行器）", () => {
    // 外贸邮件群发器 → sendgrid（SendGrid 适配器复用 #031 执行器）
    expect(
      inferConnectorKind({ registryType: null, name: "外贸邮件群发器", category: "邮件" }),
    ).toBe("sendgrid");
    expect(
      inferConnectorKind({ registryType: null, name: "外贸物流运费跟踪器", category: "物流" }),
    ).toBe("logistics");
    expect(
      inferConnectorKind({ registryType: null, name: "外贸海关关税计算器", category: "数据" }),
    ).toBe("customs-data");
    expect(
      inferConnectorKind({ registryType: null, name: "海关数据分析器", category: "数据" }),
    ).toBe("customs-analytics");
    expect(
      inferConnectorKind({ registryType: null, name: "外贸报价计算引擎", category: "API" }),
    ).toBe("price-engine");
    expect(
      inferConnectorKind({ registryType: null, name: "外贸多语种合同解析器", category: "文档" }),
    ).toBe("doc-ai");
    // conn-crm（gateway webhook）与 conn-crm-customer（salesforce stub）可区分：
    expect(
      inferConnectorKind({ registryType: null, name: "客户关系管理(CRM)连接器", category: "CRM" }),
    ).toBe("crm-gateway");
    // conn-email（gateway apikey）在通用「邮件」启发式之前命中
    expect(
      inferConnectorKind({ registryType: null, name: "外贸邮件连接器", category: "邮件" }),
    ).toBe("email-gateway");
  });

  it("[长期红线] conn-erp-factory / conn-crm-customer 维持 stub（无执行通道，诚实口径）", () => {
    // ERP OAuth / Salesforce 凭据契约不完备（缺 username/password/token URL 等），
    // 平台不虚构 OAuth 流程——维持 null，待按实际供应商接入方式设计（#032）
    expect(
      inferConnectorKind({ registryType: null, name: "外贸工厂 ERP 同步器", category: "ERP" }),
    ).toBeNull();
    expect(
      inferConnectorKind({ registryType: null, name: "外贸客户管理(CRM)连接器", category: "CRM" }),
    ).toBeNull();
  });
});

describe("canInvokeConnector RBAC", () => {
  it("[长期红线] HTTP 外发仅 ADMIN/OWNER 可用（对齐 /execute 路由）", () => {
    expect(canInvokeConnector("ADMIN", "http")).toBe(true);
    expect(canInvokeConnector("OWNER", "http")).toBe(true);
    expect(canInvokeConnector("MEMBER", "http")).toBe(false);
    expect(canInvokeConnector("VIEWER", "http")).toBe(false);
  });

  it("[长期红线] 邮件/GitHub 需要 MEMBER 及以上（对齐 email/send 路由）", () => {
    expect(canInvokeConnector("MEMBER", "email")).toBe(true);
    expect(canInvokeConnector("MEMBER", "github")).toBe(true);
    expect(canInvokeConnector("VIEWER", "email")).toBe(false);
    expect(canInvokeConnector("VIEWER", "github")).toBe(false);
  });

  it("[长期红线] zoho-mail 与 email 同为 MEMBER 及以上（发信类动作不放宽到 VIEWER）", () => {
    expect(canInvokeConnector("MEMBER", "zoho-mail")).toBe(true);
    expect(canInvokeConnector("ADMIN", "zoho-mail")).toBe(true);
    expect(canInvokeConnector("VIEWER", "zoho-mail")).toBe(false);
    expect(canInvokeConnector(undefined, "zoho-mail")).toBe(false);
  });

  it("非法/缺失角色按 VIEWER 保守处理", () => {
    expect(canInvokeConnector(undefined, "email")).toBe(false);
    expect(canInvokeConnector("SUPERUSER", "http")).toBe(false);
    expect(canInvokeConnector("", "github")).toBe(false);
  });

  it("无执行通道的连接器一律不可调用", () => {
    expect(canInvokeConnector("OWNER", null)).toBe(false);
  });
});

describe("ensureConnectorApproval 检查点自动复用（2026-10-31 消反复审批）", () => {
  const baseInput = {
    workspaceId: "ws-test",
    connectorId: "conn-x",
    action: "zoho-crm.modules",
    params: {} as Record<string, unknown>,
    taskId: "task-1",
    workflowRunId: "run-1",
    traceId: "trace-1",
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("[长期红线] 有效期内已批准检查点 → 复用放行（reused=true，不新建）", async () => {
    const prev = prisma.approvalCheckpoint.findFirst;
    prisma.approvalCheckpoint.findFirst = async () => ({
      checkpointId: "acp-approved-1",
      decision: "approved",
    });
    try {
      const { ensureConnectorApproval } = await import("../chat-capability-service");
      const result = await ensureConnectorApproval({
        input: { ...baseInput },
        connectorName: "Zoho CRM",
        automationLevel: "L3",
      });
      expect(result).toEqual({
        kind: "approved",
        checkpointId: "acp-approved-1",
        reused: true,
      });
    } finally {
      prisma.approvalCheckpoint.findFirst = prev;
    }
  });

  it("[长期红线] 待审批检查点 → 复用同一编号（不再重复创建 pending 单）", async () => {
    const prev = prisma.approvalCheckpoint.findFirst;
    prisma.approvalCheckpoint.findFirst = async () => ({
      checkpointId: "acp-pending-1",
      decision: "pending",
    });
    try {
      const { ensureConnectorApproval } = await import("../chat-capability-service");
      const result = await ensureConnectorApproval({
        input: { ...baseInput },
        connectorName: "Zoho CRM",
        automationLevel: "L3",
      });
      expect(result).toEqual({
        kind: "pending",
        checkpointId: "acp-pending-1",
        reused: true,
      });
    } finally {
      prisma.approvalCheckpoint.findFirst = prev;
    }
  });

  it("[长期红线] 无可复用 → 落到 createApprovalCheckpoint 新建（审批字段确定性可查）", async () => {
    const prev = prisma.approvalCheckpoint.findFirst;
    prisma.approvalCheckpoint.findFirst = async () => null;
    const approvalModule = await import("@/lib/server/approval");
    const createSpy = approvalModule.createApprovalCheckpoint as unknown as ReturnType<typeof vi.fn>;
    createSpy.mockResolvedValue({ checkpointId: "acp-new-1", decision: "pending" });
    try {
      const { ensureConnectorApproval } = await import("../chat-capability-service");
      const result = await ensureConnectorApproval({
        input: { ...baseInput },
        connectorName: "Zoho CRM",
        automationLevel: "L3",
      });
      expect(result).toEqual({ kind: "pending", checkpointId: "acp-new-1" });
      expect(createSpy).toHaveBeenCalledTimes(1);
      const arg = createSpy.mock.calls[0][0] as Record<string, unknown>;
      expect(arg.actionSummary).toBe("连接器调用: Zoho CRM → zoho-crm.modules");
      expect(arg.policySnapshotVersion).toBe("chat-capability-v1");
    } finally {
      prisma.approvalCheckpoint.findFirst = prev;
    }
  });

  it("[长期红线] 复用查询必须按 connectorId 精确过滤（同名连接器跨实例碰撞防线）", async () => {
    const prev = prisma.approvalCheckpoint.findFirst;
    let capturedWhere: Record<string, unknown> | null = null;
    prisma.approvalCheckpoint.findFirst = async (args: { where: Record<string, unknown> }) => {
      capturedWhere = args.where;
      // 模拟：同名连接器 A 实例的已批准检查点——B 实例（不同 connectorId）不得命中
      return { checkpointId: "acp-other-instance", decision: "approved" };
    };
    try {
      const { ensureConnectorApproval } = await import("../chat-capability-service");
      await ensureConnectorApproval({
        input: { ...baseInput },
        connectorName: "Zoho Mail",
        automationLevel: "L3",
      });
      const where = capturedWhere as Record<string, unknown>;
      // 精确过滤三要素：workspace + connectorId（inputSnapshot JSON path）+ 策略版本
      const snapshot = where.inputSnapshot as { path: string[]; equals: string };
      expect(snapshot.path).toEqual(["connectorId"]);
      expect(snapshot.equals).toBe("conn-x");
      expect(where.actionSummary).toBe("连接器调用: Zoho Mail → zoho-crm.modules");
      expect(where.policySnapshotVersion).toBe("chat-capability-v1");
      expect(where.workspaceId).toBe("ws-test");
    } finally {
      prisma.approvalCheckpoint.findFirst = prev;
    }
  });
});
