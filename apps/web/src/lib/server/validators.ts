/**
 * API 输入验证 Schema（生产安全加固）
 * —— 使用 Zod 对所有 POST/PATCH 接口的请求体做严格校验，防止恶意输入。
 */
import { z } from "zod";
import { logger } from "@/lib/logger";

// ==============================
// 智能体
// ==============================

export const AgentCreateSchema = z.object({
  name: z.string().min(1).max(50),
  role: z.string().min(1).max(100),
  description: z.string().max(500).optional().default(""),
  status: z.enum(["running", "idle", "error", "paused"]).optional().default("idle"),
  source: z.enum(["builtin", "custom", "industry"]).optional().default("custom"),
  category: z.array(z.string()).optional().default([]),
  bindSkills: z.array(z.string()).optional().default([]),
  bindConnectors: z.array(z.string()).optional().default([]),
  memoryPermission: z.enum(["read", "read-write", "none"]).optional().default("read"),
  harnessVersion: z.string().max(20).optional().default("v1.0.0"),
  automationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional().default("L2"),
  canDo: z.array(z.string()).optional().default([]),
  cannotDo: z.array(z.string()).optional().default([]),
  statsJson: z.record(z.string(), z.unknown()).optional().default({}),
  lastActive: z.string().nullable().optional().default(null),
});

/**
 * AgentCreationWizard 三步引导创建智能体请求体。
 *
 * 对应 AGENTS.md 第〇章～第三章：Hermes Control Kernel 负责意图解析、
 * HarnessBundle 生成与治理留痕，不直接调用 OpenClaw 执行层。
 */
export const AgentWizardCreateSchema = z.object({
  goal: z.string().min(1).max(2000),
  selectedSkillIds: z.array(z.string().min(1)).default([]),
  humanGates: z.array(z.string().min(1)).default([]),
  workspaceId: z.string().min(1),
  industryId: z.string().min(1),
  requestedBy: z.string().min(1),
});

export const AgentUpdateSchema = z.object({
  name: z.string().min(1).max(50).optional(),
  role: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  status: z.enum(["running", "idle", "error", "paused"]).optional(),
  source: z.enum(["builtin", "custom", "industry"]).optional(),
  category: z.array(z.string()).optional(),
  // P0-2 修复（2026-07-07）：移除 bindSkills 字段，关闭绕过审批闭环的后门。
  // 技能绑定变更必须走 PATCH /api/agents/[id]/skill-bindings → HarnessProposal → ApprovalCheckpoint
  // 审批通过后由 harness-proposal-service.ts:applyProposalChangesIfAny 双写 Agent.bindSkills + SkillBinding。
  // 设计依据：AGENTS.md §4.1（SkillBinding 是 Harness Runtime 治理对象）、
  //           §4.2（SkillBinding 是可进化对象）、§5.4（所有提案须经审批与灰度机制生效）。
  // 配合 .strict() 模式：调用方误传 bindSkills 会被以 "unrecognized_keys" 拒绝，
  // 而非静默剥离（Zod 默认 strip 模式会放过未知字段，无法形成拦截）。
  // v3.44.10-dev：bindConnectors 同步下架（连同 patchAgent 直写一并移除）——
  // 连接器绑定变更必须走 PUT /api/brain/agents/[id]/connectors 提案审批流，
  // .strict() 模式下误传将被显式拒绝而非静默直写。
  memoryPermission: z.enum(["read", "read-write", "none"]).optional(),
  harnessVersion: z.string().max(20).optional(),
  automationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional(),
  canDo: z.array(z.string()).optional(),
  cannotDo: z.array(z.string()).optional(),
  statsJson: z.record(z.string(), z.unknown()).optional(),
  lastActive: z.string().nullable().optional(),
  // 二次确认字段（AGENTS.md §4.5 高危操作门禁）
  confirm: z.boolean().optional(),
  reason: z.string().max(500).optional(),
}).strict();

/** Agent 执行请求 */
export const AgentExecuteSchema = z.object({
  action: z.string().min(1).max(2000),
});

/** Agent 日志写入请求 */
export const AgentLogCreateSchema = z.object({
  taskName: z.string().min(1).max(200),
  status: z.enum(["success", "error", "running"]),
  duration: z.string().min(1).max(20),
  detail: z.string().max(2000).optional(),
});

// ==============================
// 项目
// ==============================

export const ProjectCreateSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.enum(["customer", "order", "exhibition", "product-line"]),
  status: z.enum(["active", "archived", "completed"]).optional().default("active"),
  owner: z.string().min(1).max(100),
  relatedClient: z.string().max(200).nullable().optional().default(null),
  country: z.string().max(100).nullable().optional().default(null),
  // P1-5（2026-10-29 审查修复）：行业分类以诊断罗盘行业业态字典为准（lib/compass/country-industry-const.ts），
  // 修复前前端发送的 industryId 被本 schema 静默丢弃（zod strip），行业选择形同虚设
  industryId: z.string().max(64).nullable().optional().default(null),
  // P2-11：描述独立成列，停止借用 productLine 存储往返
  description: z.string().max(2000).nullable().optional().default(null),
  productLine: z.string().max(200).nullable().optional().default(null),
  activeAgents: z.array(z.string()).optional().default([]),
  riskPoints: z.array(z.string()).optional().default([]),
  nextActions: z.array(z.string()).optional().default([]),
  tags: z.array(z.string()).optional().default([]),
});

// ==============================
// 记忆
// ==============================

export const MemoryCreateSchema = z.object({
  type: z.enum(["short", "mid", "long"]).optional().default("short"),
  content: z.string().min(1).max(10000),
  summary: z.string().max(500).optional().default(""),
  source: z.string().max(50).optional().default("manual"),
  relatedProject: z.string().max(100).nullable().optional().default(null),
  relatedAgent: z.string().max(100).nullable().optional().default(null),
  confidence: z.number().min(0).max(1).optional().default(0.8),
  frozen: z.boolean().optional().default(false),
  tags: z.array(z.string()).optional().default([]),
  projectId: z.string().uuid().nullable().optional().default(null),
});

export const MemoryUpdateSchema = z.object({
  frozen: z.boolean().optional(),
  type: z.enum(["short", "mid", "long"]).optional(),
  content: z.string().max(10000).optional(),
  summary: z.string().max(500).optional(),
  confidence: z.number().min(0).max(1).optional(),
  confirm: z.boolean().optional(),
  reason: z.string().max(500).optional(),
  tags: z.array(z.string()).optional(),
});

// ==============================
// 对话 / 消息
// ==============================

/** user 消息内容上限（输入防滥用护栏；与 /api/chat 输入校验一致） */
export const USER_MESSAGE_MAX_CHARS = 100000;
/**
 * assistant 消息内容上限（2026-11-04）：
 * PPT 幻灯片生成轮的 assistant 消息是拼接 guizang 模板后的完整单文件 HTML 交付物
 * （瑞士风模板本体 ~90K 字符 + 幻灯片内容），天然超过旧的统一 100K 上限，导致
 * 流式成功后落库被拒（「content 长度超过上限」）。DB 列为 PG TEXT 无上限，此上限
 * 纯属应用层护栏：assistant 放宽到 400K（容纳 20 页 deck 富余），user 维持 100K。
 */
export const ASSISTANT_MESSAGE_MAX_CHARS = 400000;

export const ConversationCreateSchema = z.object({
  title: z.string().max(200).optional().default("新对话"),
  projectId: z.string().max(100).nullable().optional().default(null),
  initialMessage: z.string().max(USER_MESSAGE_MAX_CHARS).optional(),
  /** 关联的 TaskEnvelope ID（Conversation → Task 审计链路） */
  taskId: z.string().max(100).optional(),
  // 批量导入：一次性带入完整消息（用于本地 pending 队列原子回放，对话+消息单事务落库）
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(ASSISTANT_MESSAGE_MAX_CHARS),
        trace: z
          .object({
            traceId: z.string(),
            steps: z.array(z.any()),
            totalDurationMs: z.number().optional().nullable(),
          })
          .optional()
          .nullable(),
        /** Phase 1: 消息关联的 taskId/workflowRunId/traceId（可查询关联） */
        taskId: z.string().max(100).optional().nullable(),
        workflowRunId: z.string().max(100).optional().nullable(),
        traceId: z.string().max(120).optional().nullable(),
      }),
    )
    .max(100)
    .superRefine((messages, ctx) => {
      messages.forEach((m, i) => {
        const cap = m.role === "user" ? USER_MESSAGE_MAX_CHARS : ASSISTANT_MESSAGE_MAX_CHARS;
        if (m.content.length > cap) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [i, "content"],
            message: `content 长度超过上限（最大 ${cap} 个字符）`,
          });
        }
      });
    })
    .optional(),
});

export const ConversationMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(ASSISTANT_MESSAGE_MAX_CHARS),
  trace: z
    .object({
      traceId: z.string(),
      steps: z.array(z.any()),
      totalDurationMs: z.number().optional().nullable(),
    })
    .optional()
    .nullable(),
  /** Phase 1: 消息关联的 taskId/workflowRunId/traceId（可查询关联） */
  taskId: z.string().max(100).optional().nullable(),
  workflowRunId: z.string().max(100).optional().nullable(),
  traceId: z.string().max(120).optional().nullable(),
  // 2026-10-15 项目多用户协作：assistant 消息可携带智能体归属（服务端校验归属 workspace 后落库；
  // user 消息的 senderUserId 由服务端从会话上下文派生，不信任客户端）
  senderAgentId: z.string().max(100).optional().nullable(),
}).superRefine((v, ctx) => {
  const cap = v.role === "user" ? USER_MESSAGE_MAX_CHARS : ASSISTANT_MESSAGE_MAX_CHARS;
  if (v.content.length > cap) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["content"],
      message: `content 长度超过上限（最大 ${cap} 个字符）`,
    });
  }
});

// ==============================
// 连接器
// ==============================

export const ConnectorCreateSchema = z.object({
  name: z.string().min(1).max(50),
  iconEmoji: z.string().max(10).optional().default("🔌"),
  description: z.string().max(500).optional().default(""),
  status: z.enum(["connected", "available", "disconnected", "error"]).optional().default("available"),
  category: z.string().min(1).max(50),
  lastSync: z.string().nullable().optional().default(null),
  permissions: z.array(z.string()).optional().default([]),
  usedByAgents: z.array(z.string()).optional().default([]),
  /** schema.prisma#Connector 已存在的可选列 */
  source: z.string().max(50).optional(),
  version: z.string().max(50).nullable().optional(),
  health: z.string().max(50).nullable().optional(),
  /**
   * R-02 修复（2026-07-19）：新建连接器时显式声明自动化等级。
   *   - L1/L2：直接创建，无需审批
   *   - L3/L4：写入 Connector 后立即创建 ApprovalCheckpoint，返回 approvalCheckpointId 给前端
   * 设计依据：AGENTS.md §5.2 高危必须审批 + §6.6 物理写连接器租约回校验
   */
  requiredAutomationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional().default("L1"),
  /**
   * 2026-10-05：从模板创建（REAL_CONNECTORS_BY_ID 索引）。
   * 传入时服务端按模板写入完整 config JSON（registryType / credentialKind /
   * envVars / applyUrl 等），名称/描述仍可由用户覆盖。
   * 修复背景：裸新建的连接器 config 为空 → 前端误判「无需凭据」、OAuth 通道不可用。
   */
  templateId: z.string().max(100).optional(),
});

export const ConnectorUpdateSchema = z.object({
  status: z.enum(["connected", "available", "disconnected", "error"]).optional(),
  name: z.string().min(1).max(50).optional(),
  description: z.string().max(500).optional(),
});

// ==============================
// 工具注册 / 授权
// ==============================

export const ToolCreateSchema = z.object({
  name: z.string().min(1).max(50),
  description: z.string().max(500).optional().default(""),
  category: z.string().max(50).optional().default("system"),
  scopes: z.array(z.string()).optional().default([]),
  riskLevel: z.enum(["low", "medium", "high"]).optional().default("low"),
  enabled: z.boolean().optional().default(true),
});

export const ToolUpdateSchema = z.object({
  description: z.string().max(500).optional(),
  category: z.string().max(50).optional(),
  scopes: z.array(z.string()).optional(),
  riskLevel: z.enum(["low", "medium", "high"]).optional(),
  enabled: z.boolean().optional(),
});

export const ToolGrantSchema = z.object({
  toolId: z.string().min(1),
  agentId: z.string().min(1),
  scopes: z.array(z.string()).optional().default([]),
  approvedBy1: z.string().optional(),
  approvedBy2: z.string().optional(),
});

// ==============================
// 聊天 / 快捷任务
// ==============================

// 多模态 content part（Phase 3，2026-08-23：用户上传图片原生 vision 直通）
const ChatContentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(100000) }),
  z.object({
    type: z.literal("image_url"),
    image_url: z.object({
      // 支持 base64 data URI 或 /uploads/... 相对路径。
      // 上限 15M 字符 ≈ 11MB 原始图片（base64 膨胀 4/3），与前端压缩后尺寸对齐
      url: z.string().min(1).max(15000000),
      detail: z.enum(["auto", "low", "high"]).optional(),
    }),
  }),
]);

export const ChatMessageSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        // P0 修复（2026-07-24）：assistant 消息 content 允许空字符串。
        //   工具调用场景下 assistant 可能只返回 tool_calls 无文本内容，
        //   前端消息历史中这类 assistant 消息 content 为空，
        //   如果强制 min(1) 会导致后续对话全部 400 校验失败。
        //   user 消息仍要求 min(1)，assistant 放宽为允许空。
        // Phase 3（2026-08-23）：content 支持 string | 多模态 parts 数组（向后兼容 union）。
        // 2026-11-05：字符串上限按角色差异化（assistant 400K）——PPT 生成轮落库的
        //   完整 HTML 交付物（105-120K 字符）会作为历史消息回传 /api/chat，
        //   统一 100K 会导致该会话所有后续对话 400（实测 messages.3.content 拒绝）。
        content: z.union([z.string().max(ASSISTANT_MESSAGE_MAX_CHARS), z.array(ChatContentPartSchema).max(20)]),
      }).refine(
        (m) => {
          if (m.role !== "user") return true;
          if (typeof m.content === "string") return m.content.length >= 1;
          // 数组 content：至少含一个非空 text part 或一个 image part
          return m.content.some(
            (part) =>
              part.type === "image_url" ||
              (part.type === "text" && part.text.trim().length >= 1),
          );
        },
        { message: "user 消息 content 不能为空（文本或图片至少其一）", path: ["content"] },
      ).refine(
        (m) => {
          // 角色化字符上限：user 输入护栏 100K / assistant 历史交付物放宽 400K
          if (typeof m.content !== "string") return true;
          const cap = m.role === "user" ? USER_MESSAGE_MAX_CHARS : ASSISTANT_MESSAGE_MAX_CHARS;
          return m.content.length <= cap;
        },
        {
          message: `content 长度超过上限（user 最大 ${USER_MESSAGE_MAX_CHARS} / assistant 最大 ${ASSISTANT_MESSAGE_MAX_CHARS} 个字符）`,
          path: ["content"],
        },
      ),
    )
    .min(1)
    .max(50),
  // Phase UX-7.3 修复：放宽到 20000，支持深度研究 evidenceBlock 注入
  // 之前 max(5000) 导致含 evidenceBlock 的 enhancedSystemPrompt 被截断
  systemPrompt: z.string().max(20000).optional(),
  /** 客户端模型偏好（如 "claude-sonnet-4-6"），用于覆写策略路由的默认模型 */
  modelId: z.string().max(100).optional(),
  /** 关联的 TaskEnvelope ID（Chat → Task 审计链路） */
  taskId: z.string().max(100).nullish(),
  /** 关联的 WorkflowRun ID（Chat → WorkflowRun → Task 全链路审计） */
  workflowRunId: z.string().max(100).nullish(),
  /** 关联的项目 ID */
  projectId: z.string().max(100).nullish(),
  // SEARCH-P2-#102：深度研究 mode 标识（chat 链路透传 frontendPrimary）
  // B 阶段双速路由：新增 "deep_mode" 作为 L1 显式触发标识
  frontendPrimary: z.enum(["search", "deep_research", "deep_mode"]).optional(),
  // C1 死字段清理（第三波 2026-07-20）：删除 projectContext 字段
  //   - 后端 /api/chat/route.ts 已显式设置 projectContext: undefined（P0 上下文安全边界）
  //   - 前端 useChat.ts / page-client.tsx 已删除 projectContext 参数（P1-9 修复）
  //   - chat-handler.ts ChatInput.projectContext 同步删除
  //   - 项目上下文经 Context Broker 受控路径注入：capsuleId → consumeCapsule → 【UNTRUSTED_DATA】块
  /**
   * R-01 方案 A：ContextCapsule ID（由后端 route.ts 生产端通过 buildCapsuleForChat 获得）。
   * 前端不传此字段，由后端在 createSseResponse 前注入。
   * handler 端通过 deps.consumeCapsule(capsuleId, tenantId, projectId) 取出受控上下文。
   */
  capsuleId: z.string().max(200).optional(),
  /** 租户 ID（capsule 消费时用于隔离校验；由后端注入，前端不传） */
  tenantId: z.string().max(100).optional(),
  /** Phase 1: 端到端 traceId（与 AuditLog/ConversationMessage.traceId 对齐） */
  traceId: z.string().max(120).nullish(),
  /**
   * Phase 5.7：当前活跃的 LiveBrowserSession ID（可选）。
   *
   * 前端从 useLiveBrowserSessionStore 读取并通过 sendMessage 传入。
   * 后端 route.ts 把它注入 ChatInput.liveBrowserSessionId，激活 chat-handler 工具调用闭环。
   * 缺失时走纯文本对话（向后兼容）。
   */
  liveBrowserSessionId: z.string().max(200).optional(),
  /**
   * P1 修复（2026-07-26）：当前对话绑定的智能体 ID（可选）。
   *
   * 前端从 URL ?agent= 读取并通过 sendMessage 传入。
   * 后端 route.ts 加载 agent 配置（canDo/cannotDo/role/name）+ 执行边界预检，
   * 然后注入 ChatInput.agentConfig，由 chat-handler 拼接到 system prompt。
   * 缺失时按"无智能体绑定"模式处理（向后兼容）。
   */
  agentId: z.string().max(100).nullish(),
  /**
   * 插件/技能挂载（P1 显式通道）：用户在对话框 `+` 菜单勾选的技能 ID 列表。
   *
   * v3.45.x：前端把「插件子菜单」（EXTERNAL 插件）与「技能子菜单」（全部来源 active 技能，
   * 含 clawhub 同步的 EXTERNAL）合并传本字段；后端 chat-route-service 校验
   * （workspace 隔离 + status=active，覆盖全部来源）后注入完整 SKILL.md。
   * 上限 20：单轮 SKILL.md 注入数量防御（每份可达数十 KB），兼顾 clawhub 同步后
   * EXTERNAL 池扩容（精选插件 + clawhub 技能）的勾选空间。
   */
  pluginSkillIds: z.array(z.string().max(100)).max(20).optional(),
  /**
   * 连接器挂载（2026-10-30 能力调用闭环）：用户在 `+` 菜单勾选的连接器 ID。
   *
   * 后端据此在能力目录中标记「用户已勾选，优先使用」，并注入
   * invoke_connector 工具的调用协议（不再依赖前端拼接裸 ID 句子）。
   */
  selectedConnectorIds: z.array(z.string().max(100)).max(20).optional(),
});

export const TaskExecuteSchema = z.object({
  taskType: z.string().min(1).max(50),
  input: z.string().min(1).max(5000),
});

// ==============================
// 技能（"沉淀为技能"功能 + SKILL.md 自建技能）
// ==============================

export const SkillCreateSchema = z.object({
  // P0-3 修复（2026-07-19）：与 industry-pack-sdk validateSkillMd 的 NAME_REGEX 对齐
  //   旧实现 z.string().min(1).max(100) 允许中文，与 SDK 强校验 ^[a-z0-9-]+$ 冲突，
  //   导致 skillMdContent 缺失路径能写中文、skillMdContent 存在路径被 SDK 拒，
  //   两条校验路径产出不一致的 DB 记录。
  name: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/, "name 必须为英文小写字母/数字/中横线 (kebab-case)"),
  description: z.string().min(1).max(1000),
  version: z.string().max(20).optional(),
  category: z.string().max(100).optional(),
  inputSchema: z.string().max(5000).optional(),
  outputSchema: z.string().max(5000).optional(),
  scenarios: z.string().max(2000).optional(),
  automationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional(),
  /** SKILL.md frontmatter + body（来自 industry-pack-sdk validateSkillMd） */
  skillMdContent: z.string().max(50000).optional(),
  /** 技能来源标识：'builtin' / 'custom' / 'industry' / 'external' 等 */
  source: z.string().max(50).optional(),
});

/** 技能更新请求 Schema —— 所有字段可选（PATCH 语义） */
export const SkillUpdateSchema = SkillCreateSchema.partial();

// ==============================
// 外贸询盘
// ==============================

/** 询盘创建请求 Schema（对接真实业务写入链路） */
export const InquiryCreateSchema = z.object({
  fromEmail: z.string().email().max(200),
  subject: z.string().min(1).max(500),
  content: z.string().min(1).max(10000),
  countryCode: z.string().min(2).max(3).optional().default("US"),
});

// ==============================
// 外贸报价
// ==============================

/** 报价创建请求 Schema */
export const QuotationCreateSchema = z.object({
  inquiryId: z.string().min(1).max(100),
  totalAmount: z.string().min(1).max(100),
  currency: z.string().min(1).max(10).optional().default("USD"),
  version: z.number().int().min(1).max(999).optional().default(1),
});

// ==============================
// 工作流
// ==============================

/** 工作流执行请求（POST /api/workflows/[id]/run） */
export const WorkflowRunSchema = z.object({
  /** 工作流输入变量（可选，键为字符串，值限于基础 JSON 类型） */
  input: z.record(z.string(), z.unknown()).optional().default({}),
});

// ==============================
// 任务调度（聊天入口）
// ==============================

/**
 * POST /api/tasks/dispatch 请求体 Schema。
 *
 * workspaceId / userId 由 RBAC 中间件从 ctx 注入，故不在请求体里。
 * 字段对齐 [task-dispatch-service.ts] 的 DispatchTaskInput 接口。
 */
export const TaskDispatchSchema = z.object({
  inputText: z.string().min(1).max(5000),
  industryId: z.string().max(100).optional(),
  // P1-1 安全修复：automationLevel / confirmed 不再接受客户端传入——
  // 等级唯一真相源是 workspace 配置（服务端读取），确认唯一权威通道是 ApprovalCheckpoint 审批。
  idempotencyKey: z.string().max(120).optional(),
  taskId: z.string().max(120).optional(),
  workflowRunId: z.string().max(120).optional(),
  /** Phase 1: 端到端 traceId（审计/消息关联） */
  traceId: z.string().max(120).optional(),
});

// ==============================
// 校验工具函数
// ==============================

/**
 * 对请求体做 Zod 校验，失败时返回标准 400 错误。
 * 用法：
 *   const parsed = validateBody(await req.json(), AgentCreateSchema)
 *   if (parsed instanceof Response) return parsed
 *   const validated = parsed  // 类型收窄后的安全数据
 */
export function validateBody<T>(body: unknown, schema: z.ZodSchema<T>): T | Response {
  const result = schema.safeParse(body);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
      code: i.code,
    }));
    logger.warn("请求体 schema 校验失败（validateBody）", { details });

    // CLAUDE.md §14.4 三段式错误：发生了什么 / 为什么 / 下一步
    // 第一个 issue 通常最能说明问题，做为首要原因展示
    const primary = details[0];
    const fieldLabel = primary?.path ? `「${primary.path}」` : "请求内容";
    const whatHappened = `${fieldLabel}不满足接口要求`;
    let why = primary?.message ?? "格式与预期不符";
    let nextStep = "请按字段提示修正请求体后重试";

    // 长度超出类问题（Zod too_big）—— 给具体数字与裁剪建议
    const tooBig = result.error.issues.find((i) => i.code === "too_big");
    if (tooBig && typeof tooBig.maximum === "number") {
      const fieldName = tooBig.path.join(".") || "字段";
      why = `${fieldName} 长度超过上限（最大 ${tooBig.maximum} 个字符）`;
      nextStep = "请精简输入内容，或拆分为多次请求";
    }
    // 缺失必填类
    const missing = result.error.issues.find(
      (i) => i.code === "invalid_type" && (i.message.includes("Required") || i.message.includes("received undefined")),
    );
    if (missing) {
      const fieldName = missing.path.join(".") || "字段";
      why = `缺少必填字段「${fieldName}」`;
      nextStep = `请在请求体中补充「${fieldName}」字段`;
    }

    const userMessage = `${whatHappened}：${why}。${nextStep}。`;

    return Response.json(
      {
        success: false,
        // 保留旧字段以兼容 pending-conversations.ts:110 等既有判断逻辑
        error: "参数验证失败",
        // 新增三段式用户文案（CLAUDE.md §14.4）
        message: userMessage,
        reason: why,
        nextStep,
        details,
      },
      { status: 400 },
    );
  }
  return result.data;
}
