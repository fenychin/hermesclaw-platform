/**
 * ConfigFaultCode —— 配置类故障码唯一真相源（PR-0 故障可见化）
 *
 * 背景：对话链路多处降级原先只有 `logger.warn`（记忆检索、知识慢道、能力目录、
 * MCP 发现、项目上下文、记忆写入），用户不知道能力已失效，管理员也无从沉淀
 * 底座缺陷。本枚举为这些静默点提供稳定的机读标识。
 *
 * 约束：
 * 1. 新增故障码必须同步补 `CONFIG_FAULT_META`（域 + 用户文案 + 运维文案），
 *    缺失会触发 TS 类型错误——防止"只加码不加文案"的半成品。
 * 2. 业务代码禁止硬编码故障码字符串，必须引用 `ConfigFaultCode` 常量
 *    （对齐 AGENTS.md §3.5 枚举强契约精神）。
 * 3. `userMessage` 面向对话展示，不得包含表名 / 路由 / 环境变量等技术标识
 *    （§6.7），只描述"哪个能力、什么影响"。
 */

export const ConfigFaultCode = {
  /** 记忆检索失败：本轮按无记忆模式回答 */
  MEMORY_RETRIEVAL_FAILED: "CONFIG_MEMORY_RETRIEVAL_FAILED",
  /** 记忆写入失败：本轮对话未沉淀到长期记忆 */
  MEMORY_WRITE_FAILED: "CONFIG_MEMORY_WRITE_FAILED",
  /** 知识慢道管线失败：退化为快道直答，回答缺少知识依据 */
  KNOWLEDGE_PIPELINE_DEGRADED: "CONFIG_KNOWLEDGE_PIPELINE_DEGRADED",
  /** 能力目录 / 技能注入失败：本轮无法调用技能与插件 */
  SKILL_CATALOG_UNAVAILABLE: "CONFIG_SKILL_CATALOG_UNAVAILABLE",
  /** MCP 工具清单发现失败：本轮按无外部工具继续 */
  MCP_DISCOVERY_FAILED: "CONFIG_MCP_DISCOVERY_FAILED",
  /** 项目上下文（Context Capsule）构建失败：本轮缺少项目资料 */
  PROJECT_CONTEXT_UNAVAILABLE: "CONFIG_PROJECT_CONTEXT_UNAVAILABLE",

  // ── 诊断探针专用（PR-1，只读体检发现） ──
  /** workspace.memoryPolicy JSON 缺失/越界（topK 不在 1-50 等） */
  MEMORY_POLICY_INVALID: "CONFIG_MEMORY_POLICY_INVALID",
  /** 记忆库为空：长期记忆尚未沉淀（非故障，仅提示） */
  MEMORY_STORE_EMPTY: "CONFIG_MEMORY_STORE_EMPTY",
  /** 知识资产长期停留在 scanning/parsed，未推进到 indexed */
  KNOWLEDGE_ASSETS_STUCK: "CONFIG_KNOWLEDGE_ASSETS_STUCK",
  /** 知识资产已解析完成但在等待人工审核（正常流程等待，非故障） */
  KNOWLEDGE_ASSETS_PENDING_REVIEW: "CONFIG_KNOWLEDGE_ASSETS_PENDING_REVIEW",
  /** 知识库无 active 资产：检索必然空结果 */
  KNOWLEDGE_INDEX_EMPTY: "CONFIG_KNOWLEDGE_INDEX_EMPTY",
  /** 技能已启用但缺少 SKILL.md 正文 */
  SKILL_CONTENT_MISSING: "CONFIG_SKILL_CONTENT_MISSING",
  /** 技能绑定等待审批（正常等待态，不可当故障修） */
  SKILL_BINDING_PENDING: "CONFIG_SKILL_BINDING_PENDING",
  /** 工作区存在被停用的技能 */
  SKILL_INACTIVE: "CONFIG_SKILL_INACTIVE",
  /** 已连接连接器健康度 degraded/down */
  CONNECTOR_HEALTH_DEGRADED: "CONFIG_CONNECTOR_HEALTH_DEGRADED",
  /** 连接器心跳长期未更新（可能离线） */
  CONNECTOR_HEARTBEAT_STALE: "CONFIG_CONNECTOR_HEARTBEAT_STALE",
  /** 行业包安装记录为 failed */
  PACK_INSTALL_FAILED: "CONFIG_PACK_INSTALL_FAILED",
  /** 行业包已安装但未激活 */
  PACK_INACTIVE: "CONFIG_PACK_INACTIVE",
  /** 外部来源插件（EXTERNAL 技能）被停用 */
  PLUGIN_EXTERNAL_INACTIVE: "CONFIG_PLUGIN_EXTERNAL_INACTIVE",
} as const;

export type ConfigFaultCode = (typeof ConfigFaultCode)[keyof typeof ConfigFaultCode];

/** 大脑六域（与 Config Doctor 诊断域对齐，不含 runtime 等非配置域） */
export type ConfigFaultDomain =
  | "memory"
  | "knowledge"
  | "skill"
  | "plugin"
  | "connector"
  | "industry_pack";

export interface ConfigFaultMeta {
  /** 归属域：供后续诊断探针与反馈聚合按域分组 */
  domain: ConfigFaultDomain;
  /** 用户可见一句话（对话内降级提示，禁止技术标识） */
  userMessage: string;
  /** 运维/诊断用说明（写入 AgentLog.detail，不进对话） */
  opMessage: string;
}

export const CONFIG_FAULT_META: Record<ConfigFaultCode, ConfigFaultMeta> = {
  [ConfigFaultCode.MEMORY_RETRIEVAL_FAILED]: {
    domain: "memory",
    userMessage: "记忆检索本次未生效，本轮按无记忆模式回答",
    opMessage: "retrieveMemoryContext 抛错或超时，记忆上下文未注入 system prompt",
  },
  [ConfigFaultCode.MEMORY_WRITE_FAILED]: {
    domain: "memory",
    userMessage: "本轮对话未能写入长期记忆，后续可能检索不到这段内容",
    opMessage: "writeChatMemory 抛错，本轮问答未沉淀到 Memory 表",
  },
  [ConfigFaultCode.KNOWLEDGE_PIPELINE_DEGRADED]: {
    domain: "knowledge",
    userMessage: "知识库检索本次未生效，回答可能缺少企业知识依据",
    opMessage: "slow-lane pipeline 抛错，已降级为快道直答（answerStatus 非 grounded）",
  },
  [ConfigFaultCode.SKILL_CATALOG_UNAVAILABLE]: {
    domain: "skill",
    userMessage: "技能与插件目录加载失败，本轮可能无法调用相关能力",
    opMessage: "buildChatCapabilityCatalog / 技能注入抛错，工具定义与能力目录为空",
  },
  [ConfigFaultCode.MCP_DISCOVERY_FAILED]: {
    domain: "plugin",
    userMessage: "外部工具发现失败，本轮可能缺少相关工具",
    opMessage: "getMcpToolsManifest / 缓存清单读取抛错，按无 MCP 工具继续",
  },
  [ConfigFaultCode.PROJECT_CONTEXT_UNAVAILABLE]: {
    domain: "knowledge",
    userMessage: "项目资料未能载入，本轮回答可能缺少项目背景",
    opMessage: "buildCapsuleForChat 抛错（Fail Closed），项目指令/文件/知识未注入",
  },

  // ── 诊断探针专用 ──
  [ConfigFaultCode.MEMORY_POLICY_INVALID]: {
    domain: "memory",
    userMessage: "记忆策略参数越界，记忆检索可能不按预期工作",
    opMessage: "workspace.memoryPolicy 缺失或 topK/阈值越界（合法区间 1-50）",
  },
  [ConfigFaultCode.MEMORY_STORE_EMPTY]: {
    domain: "memory",
    userMessage: "记忆库暂时为空，长期记忆尚未沉淀",
    opMessage: "Memory 表该 workspace 无 active 记录（非故障，供诊断解释上下文）",
  },
  [ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK]: {
    domain: "knowledge",
    userMessage: "部分知识资产卡在处理中，暂时检索不到",
    opMessage: "KnowledgeAsset 停留在 scanning/parsed 超过阈值，且未处于待审核状态",
  },
  [ConfigFaultCode.KNOWLEDGE_ASSETS_PENDING_REVIEW]: {
    domain: "knowledge",
    userMessage: "有知识资产在等待审核，审核通过后才会被检索",
    opMessage: "KnowledgeAsset 停在中间态但 approvalStatus=pending（流程等待，非故障）",
  },
  [ConfigFaultCode.KNOWLEDGE_INDEX_EMPTY]: {
    domain: "knowledge",
    userMessage: "知识库尚无生效资料，检索会返回空结果",
    opMessage: "该 workspace 无 status=active 的 KnowledgeAsset",
  },
  [ConfigFaultCode.SKILL_CONTENT_MISSING]: {
    domain: "skill",
    userMessage: "有技能缺少说明内容，调用时可能无法按预期工作",
    opMessage: "Skill.status=active 但 skillMdContent 为空或纯空白",
  },
  [ConfigFaultCode.SKILL_BINDING_PENDING]: {
    domain: "skill",
    userMessage: "有技能绑定正在等待审批，审批通过后才会生效",
    opMessage: "SkillBinding 处于 pending 审批态（正常等待，不作为故障处理）",
  },
  [ConfigFaultCode.SKILL_INACTIVE]: {
    domain: "skill",
    userMessage: "有技能处于停用状态，当前不会参与调用",
    opMessage: "该 workspace 存在 status != active 的 Skill",
  },
  [ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED]: {
    domain: "connector",
    userMessage: "有连接器健康度下降，调用可能失败或变慢",
    opMessage: "Connector.health ∈ {degraded, down}",
  },
  [ConfigFaultCode.CONNECTOR_HEARTBEAT_STALE]: {
    domain: "connector",
    userMessage: "有连接器长时间没有心跳，可能已离线",
    opMessage: "Connector.lastHeartbeatAt 超过陈旧阈值仍未更新",
  },
  [ConfigFaultCode.PACK_INSTALL_FAILED]: {
    domain: "industry_pack",
    userMessage: "行业包曾安装失败，相关能力可能不可用",
    opMessage: "IndustryPackInstallation.status=failed（errorMessage 已记录）",
  },
  [ConfigFaultCode.PACK_INACTIVE]: {
    domain: "industry_pack",
    userMessage: "行业包已安装但未激活，相关能力暂不生效",
    opMessage: "IndustryPackInstallation 存在非 active 的已安装记录",
  },
  [ConfigFaultCode.PLUGIN_EXTERNAL_INACTIVE]: {
    domain: "plugin",
    userMessage: "有外部插件处于停用状态",
    opMessage: "Skill.source=EXTERNAL 且 status != active",
  },
};

/** 全部故障码（供聚合查询、测试遍历、诊断探针引用） */
export const ALL_CONFIG_FAULT_CODES: readonly ConfigFaultCode[] = Object.values(ConfigFaultCode);
