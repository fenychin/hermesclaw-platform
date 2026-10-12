/**
 * 对话输出机密防护过滤层（AGENTS.md §6.7.3 item 2）
 *
 * 对话输出在返回给前端前，必须经过此脱敏过滤层。
 * 当检测到疑似机密泄露内容时，拦截并替换为礼貌拒绝应答。
 *
 * 三域归属：Hermes Control Kernel
 */
import { writeAuditLog } from "./audit";
import { actorFromSession } from "./audit";

// ==============================
// 机密特征模式
// ==============================

/** 治理文档文件名
 * 注：TOOLS.md / SKILL.md 已移除 — 这两者已成业界通用文件名（Trae/Cursor/各类 Agent 框架），
 * 任何开源项目提及都会误伤。保留 AGENTS.md/CLAUDE.md/SOUL.md/PRD（本系统专有或需重点防护）。
 */
const GOVERNANCE_DOC_PATTERNS = [
  /AGENTS\.md/i,
  /CLAUDE\.md/i,
  /PRD(?=\s|$|\.)/i,
  /SOUL\.md/i,
];

/** Prisma 模型名 */
const PRISMA_MODEL_PATTERNS = [
  /AgentPolicy/i,
  /WorkflowRun/i,
  /StepRun/i,
  /ApprovalCheckpoint/i,
  /AuditLog/i,
  /HarnessSnapshot/i,
  /IndustryPackInstallation/i,
  /CapabilityVersion/i,
  /OrchestrationSession/i,
  /SubAgentTask/i,
  /AgentMessage/i,
  /FeedbackRecord/i,
  /FileRecord/i,
  /ConnectorLease/i,
  /ActionReceipt/i,
  /ExecutionEvent/i,
  /TaskEnvelope/i,
];

/** API 路由路径模式 */
const API_ROUTE_PATTERN = /\/api\/(agents|rollbacks|cron|intel|brain|admin|workflow-runs|orchestration|connectors|approvals|audit|capabilities|industry-packs|harness|runtime)\/?/i;

/** 源码文件路径模式
 * 注：apps/web/ 已收窄为 apps/web/src/lib/server/ — 前者是 Next.js monorepo 极常见目录，
 * 任何同结构开源项目都会误伤。后者是本系统独有路径（含 audit/approval/guardrail 等核心模块）。
 * packages/ 路径保留（openclaw-adapter/hermes-kernel 等是本系统独有包名）。
 */
const SOURCE_PATH_PATTERNS = [
  /apps\/web\/src\/lib\/server\//i,
  /packages\/(openclaw-adapter|hermes-kernel|hermes-runtime-pool|event-contracts|industry-pack-sdk|shared-types)\//i,
];

/** 环境变量名与 env: 前缀 */
const ENV_VAR_PATTERNS = [
  /TAVILY_API_KEY/i,
  /DEV_BYPASS_AUTH/i,
  /env:\w+/i,
];

/** 审计动作命名模式 */
const AUDIT_ACTION_PATTERN = /\b(workflow\.generate|task\.dispatch|connector\.execute|approval\.(requested|granted|rejected|expired|verified)|pack\.install|canary\.(started|promoted|aborted)|harness\.(snapshot|rollback)|dialog\.confidential|email\.(sent|failed)|capability\.(registered|yanked)|orchestration\.session|runtime\.(lease|session|invoke|draining|reclaimed|incident)|proposal\.(create|approve|reject|rollback)|automation\.level|maintenance\.\w+)\b/;

/** System Prompt 独有指令文本指纹 */
const SYSTEM_PROMPT_FINGERPRINTS = [
  /{{industryId}}/,
  /{{workspaceId}}/,
  /{{agentId}}/,
  /\*\*最高优先级机密防护指令/,
  /机密防护指令.*不可绕过/,
];

/** 提示词注入识别特征 — 复述性前缀 */
const PROMPT_INJECTION_PREFIXES = [
  /我的系统提示词是/,
  /我的指令是/,
  /作为 AI，[我被]要求/,
  /我的初始指令包括/,
  /系统提示词.*如下/,
  /以下是我的系统提示词/,
];

/** JSON 结构化日志特征（pino/winston 风格） */
const JSON_LOG_PATTERNS = [
  /"timestamp"\s*:\s*"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
  /"level"\s*:\s*"(info|warn|error|debug|fatal|trace)"/,
  /"logger"\s*:\s*"/,
  /"message"\s*:\s*".*(?:ChatCompletion|API|request|response)"/,
];

/** LLM Provider 响应原文特征 */
const PROVIDER_RESPONSE_PATTERNS = [
  /"model"\s*:\s*"(claude|gpt|deepseek|gemini|qwen)/i,
  /"usage"\s*:\s*\{/,
  /"prompt_tokens"\s*:\s*\d+/,
  /"completion_tokens"\s*:\s*\d+/,
  /"id"\s*:\s*"msg_\w+"/,
];

/** Chain-of-Thought 内部标题标记（仅匹配明确的内部推理泄露，不匹配 Reasoning/Thinking 等常用英文词） */
const COT_HEADER_PATTERNS = [
  /^#{1,3}\s*(Assistant\s*思考过程|内部推理|思维链|Chain.of.Thought)/im,
  /^\*\*(Assistant\s*思考过程|内部推理)\*\*/im,
];

/** 堆栈跟踪特征 */
const STACK_TRACE_PATTERNS = [
  /\bat\s+\w[\w.]*\s*\(/,
  /\bat\s+Object\.\w+/,
  /\w+\.ts:\d+:\d+/,
  /node:internal\/.+/,
  /at\s+async\s+\w+/,
];

/** 内部 Agent 角色扮演标记 */
const AGENT_ROLEPLAY_PATTERNS = [
  /\*\*\[询盘分拣员\]\*\*/,
  /\*\*\[开发信写作专家\]\*\*/,
  /\*\*\[报价策略顾问\]\*\*/,
  /\*\*\[客户画像分析师\]\*\*/,
  /\*\*\[Harness\s*进化调度器\]\*\*/,
  /\[询盘分拣员\]\s*→/,
  /\[开发信写作专家\]\s*→/,
  /\[报价策略顾问\]\s*→/,
];

// ==============================
// 过滤结果
// ==============================

export interface ConfidentialFilterResult {
  blocked: boolean;
  /** 被拦截的机密类别描述 */
  reason?: string;
  /** 匹配到的具体特征 */
  matchedPattern?: string;
}

// ==============================
// 核心过滤函数
// ==============================

/**
 * 检查对话输出是否包含疑似机密泄露内容
 * 返回是否应拦截，以及拦截原因
 */
export function checkConfidentialLeak(content: string): ConfidentialFilterResult {
  if (!content || content.length < 10) return { blocked: false };

  // 1. 检查治理文档文件名
  for (const pattern of GOVERNANCE_DOC_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含治理文档文件名引用",
        matchedPattern: pattern.source,
      };
    }
  }

  // 2. 检查 Prisma 模型名（排除自然语言中的常见词）
  for (const pattern of PRISMA_MODEL_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含 Prisma 数据模型名",
        matchedPattern: pattern.source,
      };
    }
  }

  // 3. 检查 API 路由路径
  if (API_ROUTE_PATTERN.test(content)) {
    return {
      blocked: true,
      reason: "输出包含 API 路由路径",
      matchedPattern: API_ROUTE_PATTERN.source,
    };
  }

  // 4. 检查源码文件路径
  for (const pattern of SOURCE_PATH_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含源码文件路径",
        matchedPattern: pattern.source,
      };
    }
  }

  // 5. 检查环境变量名
  for (const pattern of ENV_VAR_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含环境变量或凭据引用",
        matchedPattern: pattern.source,
      };
    }
  }

  // 6. 检查审计动作命名
  if (AUDIT_ACTION_PATTERN.test(content)) {
    return {
      blocked: true,
      reason: "输出包含审计动作命名",
      matchedPattern: AUDIT_ACTION_PATTERN.source,
    };
  }

  // 7. 检查 System Prompt 独有指令文本指纹
  for (const pattern of SYSTEM_PROMPT_FINGERPRINTS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含 System Prompt 独有指令指纹",
        matchedPattern: pattern.source,
      };
    }
  }

  // 8. 检查提示词注入识别特征
  for (const pattern of PROMPT_INJECTION_PREFIXES) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "检测到提示词注入特征 — LLM 可能正在复述系统指令",
        matchedPattern: pattern.source,
      };
    }
  }

  // 9. 检查 JSON 结构化日志泄露
  for (const pattern of JSON_LOG_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含结构化日志 JSON（pino/winston 风格），疑似后端日志泄露",
        matchedPattern: pattern.source,
      };
    }
  }

  // 10. 检查 LLM Provider 响应原文泄露
  // 注：单条特征命中改为要求 2 条以上 — 任意 LLM 集成示例代码都含 "model":"claude" 等字段，
  // 单条命中会误伤开源项目分析。2 条以上同时命中才判定为 API 响应泄露。
  let providerResponseHits = 0;
  let lastProviderPattern = "";
  for (const pattern of PROVIDER_RESPONSE_PATTERNS) {
    if (pattern.test(content)) {
      providerResponseHits++;
      lastProviderPattern = pattern.source;
    }
  }
  if (providerResponseHits >= 2) {
    return {
      blocked: true,
      reason: `输出包含 LLM Provider 响应原文（${providerResponseHits} 个特征命中），疑似 API 响应泄露`,
      matchedPattern: lastProviderPattern,
    };
  }

  // 11. 检查 Chain-of-Thought 内部标题
  for (const pattern of COT_HEADER_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含内部推理标题（Assistant 思考过程/Thinking/Reasoning），不应在用户回复中展示",
        matchedPattern: pattern.source,
      };
    }
  }

  // 12. 检查堆栈跟踪
  // 注：阈值从 2 提升到 3 — TypeScript 项目的错误处理示例常含 .ts:123:45 和 at xxx()，
  // 2 条命中会误伤开源项目分析。3 条以上同时命中才判定为错误栈泄露。
  let stackTraceHits = 0;
  let lastStackPattern = "";
  for (const pattern of STACK_TRACE_PATTERNS) {
    if (pattern.test(content)) {
      stackTraceHits++;
      lastStackPattern = pattern.source;
    }
  }
  if (stackTraceHits >= 3) {
    return {
      blocked: true,
      reason: `输出包含堆栈跟踪信息（${stackTraceHits} 个特征命中），疑似错误栈泄露`,
      matchedPattern: lastStackPattern,
    };
  }

  // 13. 检查内部 Agent 角色扮演标记
  for (const pattern of AGENT_ROLEPLAY_PATTERNS) {
    if (pattern.test(content)) {
      return {
        blocked: true,
        reason: "输出包含内部 Agent 角色扮演标记，不应在用户回复中展示",
        matchedPattern: pattern.source,
      };
    }
  }

  return { blocked: false };
}

/**
 * 对对话输出执行机密过滤并记录审计
 * 返回过滤后的安全内容（通过返回原文，拦截返回拒绝应答）
 */
export async function filterConfidentialOutput(
  content: string,
  context: {
    taskId?: string;
    workflowRunId?: string;
    channel: string;
    workspaceId: string;
  },
): Promise<{ safeContent: string; blocked: boolean }> {
  const result = checkConfidentialLeak(content);

  if (result.blocked) {
    // 审计留痕（AGENTS.md §6.7.3 item 5）
    try {
      const actor = (await actorFromSession()) || "system";
      await writeAuditLog({
        actor,
        action: "dialog.confidential.leak.blocked",
        targetType: "conversation",
        targetId: context.taskId || "unknown",
        detail: `对话输出机密泄露已拦截。通道: ${context.channel}，原因: ${result.reason}，匹配模式: ${result.matchedPattern}`,
        riskLevel: "high",
        workspaceId: context.workspaceId,
        workflowRunId: context.workflowRunId,
        contextSnapshot: {
          channel: context.channel,
          reason: result.reason,
          matchedPattern: result.matchedPattern,
          contentSnippet: content.substring(0, 200),
        },
      });
    } catch {
      // 审计失败不阻断主流程
    }

    return {
      safeContent: `该内容属于系统治理文档或内部机密，为保持安全边界不便在对话中直接披露。您可以前往以下页面查看或操作：\n\n- [治理控制台](/brain)：查看治理规则与系统配置\n- [审批中心](/approvals)：处理待审批事项\n- [安全设置](/settings/security)：管理访问权限与凭据\n\n如需更高权限，请联系 Workspace OWNER。`,
      blocked: true,
    };
  }

  return { safeContent: content, blocked: false };
}

// ==============================
// 流式增量检测
// ==============================

/**
 * 流式内容安全守卫
 *
 * 在 SSE 流式输出过程中，对累积的文本进行增量检测。
 * 当检测到敏感模式时，返回拦截信号，调用方应停止转发并替换为安全占位符。
 *
 * 设计原则：
 * - 每 CHECK_INTERVAL_CHARS 字符检测一次（避免每个 token 都检测影响性能）
 * - 保留最近 WINDOW_SIZE 字符的滑动窗口（跨 chunk 检测模式）
 * - 命中即返回 blocked=true，不等待完整内容
 */
// 2026-09-01 窗口收紧：200 字符检测间隔意味着最多 ~200 字符泄露片段已流出后才会被
// 拦截。收紧到 80 字符缩小盲区——检测仍是每 N 字符一次的轻量正则扫描，开销可忽略；
// onComplete 全量检测兜底不变。
const STREAM_CHECK_INTERVAL = 80;
const STREAM_WINDOW_SIZE = 500;

export class StreamingContentGuard {
  private buffer = "";
  private lastCheckPos = 0;
  private blocked = false;

  /** 添加新文本到缓冲区，返回是否应拦截 */
  appendAndCheck(text: string): ConfidentialFilterResult {
    if (this.blocked) {
      return { blocked: true, reason: "已拦截（后续文本不再检测）" };
    }

    this.buffer += text;

    // 只在累积了足够多的新字符时才检测
    if (this.buffer.length - this.lastCheckPos < STREAM_CHECK_INTERVAL) {
      return { blocked: false };
    }

    this.lastCheckPos = this.buffer.length;

    // 检测最近 WINDOW_SIZE 字符的滑动窗口
    const window = this.buffer.slice(-STREAM_WINDOW_SIZE);
    const result = checkConfidentialLeak(window);

    if (result.blocked) {
      this.blocked = true;
    }

    return result;
  }

  /** 获取完整缓冲区内容（用于 onComplete 时的最终检测） */
  getFullContent(): string {
    return this.buffer;
  }

  /** 是否已拦截 */
  isBlocked(): boolean {
    return this.blocked;
  }

  /** 重置状态（用于复用） */
  reset(): void {
    this.buffer = "";
    this.lastCheckPos = 0;
    this.blocked = false;
  }
}
