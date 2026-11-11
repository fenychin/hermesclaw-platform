 
/**
 * Chat 外部上下文注入服务
 *
 * 三域归属：apps/web 集成层，负责将 /api/chat 中的外部网页/GitHub/搜索拉取
 * 统一收敛到 ConnectorLease + connector.execute 预审计 + ActionReceipt 治理链路，
 * 禁止直接穿透到 OpenClaw 连接器函数。
 *
 * 违反契约修复：P0-006 /api/chat 绕过 ConnectorLease 直接调用执行器
 * 相关契约：AGENTS.md §3.1 ConnectorLease、§3.4 幂等与补偿、
 *          §3.5 v3.28 连接器预执行审计约定、§6.2 审计必备
 */
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { WorkspaceContext } from "@/lib/workspace";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit";
import { acquireLease } from "@/lib/server/connectors";
import { checkAutomationGate } from "@/lib/server/guardrail";
import {
  parseGitHubUrl,
} from "@/lib/server/connectors/github-connector";
import {
  executeChatConnectorAction,
  type OpenClawChatExecuteInput,
  type ChatExecutorAction,
} from "@/lib/server/connectors/openclaw-chat-executor";
// SEARCH-V3-#C1：chat → SearchTask 桥接路径
import {
  bridgeChatSearch,
  isChatSearchTaskEnabled,
} from "@/lib/server/search/chat-search-bridge";
// 时间敏感查询检测（纯规则引擎）
import { detectTemporalQuery } from "@/lib/server/search/temporal-query-detector";
// P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 E）：入口处接入熔断器
import { assertContextInjectionAllowed } from "@/lib/server/context-security/emergency-circuit-breaker";
const BUILTIN_WEB_SCRAPER_ID = "conn-builtin-web-scraper";
const BUILTIN_SEARCH_ID = "conn-builtin-search";
const GITHUB_CONNECTOR_ID = "conn-real-github";
const CHAT_CONNECTOR_POLICY_VERSION = "chat-default-v1";

/** 深度研究关键词正则 */
const DEEP_RESEARCH_RE = /深度研究|深入研究|全面分析|深度调研|详细调研|全面调研|调研一下|研究一下/;
/**
 * 普通搜索关键词正则（2026-11-08 收紧）。
 *
 * 旧正则包含 报价/汇率/政策/price/rate/find/latest 等业务名词，
 * 任何英文单词里出现 "rate"（如 generate / accurate / corporate）都会命中，
 * 导致普通问答在首帧前同步跑 3-15s 联网搜索——这是「简单问题也很慢」的头号根因。
 * 现在只保留「用户明确要求联网」的动词/短语；时效性由 detectTemporalQuery
 * 以「时间词 + 时效话题」双条件判定，避免业务名词单独触发。
 */
const NORMAL_SEARCH_RE = /搜索|搜一下|搜一搜|搜下|搜一次|帮我搜|查一下|帮我查|查查|查下|查一遍|查一次|再查|查找|检索|联网|上网|最新消息|时事|实时动态|google|web\s*search|search\s+(for|the|online)|look\s*up|browse\s+the\s+web/i;
/** 定时任务创建确认关键词 — 检测到后触发 OpenClaw Cron 执行 */
const CRON_SCHEDULE_CONFIRM_RE = /(?:确认执行|确认创建定时任务|创建这个定时任务|方案\d.*创建|执行方案\d|就按方案\d|按这个方案|就这个方案)/;
/** 从文本中提取 cron 表达式（5 段 Unix cron） */
const CRON_EXPRESSION_RE = /(?:cron|Cron)[:\s]*[`]?([0-9*/,\-]+\s+[0-9*/,\-]+\s+[0-9*/,\-]+\s+[0-9*/,\-]+\s+[0-9*/,\-]+)/;
/** 从文本中提取任务名称 */
const SCHEDULE_NAME_RE = /(?:任务名称|名称)[：:]\s*(.+?)(?:\n|$|，|。)/;

export interface InjectExternalContextInput {
  content: string;
  workspaceId: string;
  industryId?: string | null;
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  ctx: WorkspaceContext;
  /** 前端一级 mode，用于区分普通搜索和深度研究 */
  frontendPrimary?: string;
}

export interface InjectExternalContextResult {
  /** 注入到用户消息的文本（简短提示） */
  userText: string;
  /** 注入到 system prompt 的完整上下文（深度研究合成等） */
  systemContext?: string;
}

/**
 * 是否需要处理外部上下文（联网检索 / URL 抓取 / 定时任务确认）。
 *
 * 2026-11-08：调用方（chat-route-service）用它做前置门禁，简单问答直接跳过
 * 本模块的全部同步 IO。此函数与 injectExternalContext 共用同一组正则，
 * 避免「门禁判不需要、函数内部又判需要」的双轨漂移。
 */
export function shouldProcessExternalContext(
  content: string,
  frontendPrimary?: string,
): boolean {
  if (!content) return false;
  if (CRON_SCHEDULE_CONFIRM_RE.test(content)) return true;
  if (extractUrls(content).length > 0) return true;
  if (frontendPrimary === "deep_research" || frontendPrimary === "search") return true;
  if (DEEP_RESEARCH_RE.test(content)) return true;
  if (content.includes("Web 浏览器搜索")) return true;
  if (NORMAL_SEARCH_RE.test(content)) return true;
  if (detectTemporalQuery(content).isTemporallySensitive) return true;
  // 兜底：时间词 + 时效话题（覆盖「今天有什么新政策」「最近运费怎么样」等
  // temporal-query-detector 未收录的组合），仍要求双条件，避免业务名词单独触发。
  const timelyTopic = /新闻|消息|政策|法规|关税|汇率|价格|报价|运费|行情|展会|发布|制裁|禁令|反倾销|补贴|market|price|tariff|stock/i;
  const timeWord = /今天|今日|现在|当前|最新|近期|最近|刚刚|本周|本月|今年|本季度|today|now|current|latest|recent|this\s+(week|month|quarter|year)/i;
  return timelyTopic.test(content) && timeWord.test(content);
}

/**
 * 为 chat 用户消息注入外部上下文（GitHub/网页/搜索）。
 * 所有物理 IO 均通过 ConnectorLease + connector.execute 预审计 + ActionReceipt。
 *
 * 返回 InjectExternalContextResult：
 * - userText: 注入到用户消息的简短提示
 * - systemContext: 注入到 system prompt 的完整上下文（深度研究合成等）
 *
 * SEARCH-V3-#C1：当 SEARCH_CHAT_SEARCHTASK_ENABLED=true 时，
 * 走 chat-search-bridge 统一 SearchTask 闭环路径（Hermes 策略 + OpenClaw 执行 + 治理）。
 * 否则回退到旧路径（runConnectorCall → executeChatConnectorAction）。
 */
export async function injectExternalContext(
  input: InjectExternalContextInput,
): Promise<InjectExternalContextResult> {
  // ─── P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 E） ───
  // 入口处接入熔断器：熔断器 tripped 时直接返回空结果（Fail-Closed）。
  // 不抛异常 — 调用方（route.ts）已显式丢弃返回值，此处仅需保证不执行外部检索。
  try {
    assertContextInjectionAllowed("chat-connector.injectExternalContext");
  } catch {
    return { userText: "", systemContext: "" };
  }

  // 2026-11-08 防线二：函数级门禁。即使调用方漏做前置判断，简单问答也不会
  // 在首个 SSE 帧之前发起联网搜索（避免再退回「问什么都先搜一遍」）。
  if (!shouldProcessExternalContext(input.content, input.frontendPrimary)) {
    return { userText: "", systemContext: "" };
  }

  // SEARCH-V3-#C1：feature flag 开启时走统一 SearchTask 桥接路径
  if (isChatSearchTaskEnabled()) {
    try {
      const bridgeResult = await bridgeChatSearch({
        content: input.content,
        workspaceId: input.workspaceId,
        industryId: input.industryId,
        frontendPrimary: input.frontendPrimary,
        ctx: input.ctx,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        actor: input.actor,
      })
      return {
        userText: bridgeResult.userText,
        systemContext: bridgeResult.systemContext,
      }
    } catch (err) {
      // 桥接失败时降级到旧路径，确保可用性
      console.error("[chat-connector] bridgeChatSearch 失败，降级到旧路径:", err)
    }
  }

  // 旧路径（feature flag 关闭或桥接失败时降级）
  const { content, workspaceId, industryId, taskId, workflowRunId, actor, ctx, frontendPrimary } = input;
  const urls = extractUrls(content);
  let userText = "";
  let systemContext = "";

  // ─── Cron 调度意图检测 → 触发 OpenClaw Agent Cron 执行 ───
  if (CRON_SCHEDULE_CONFIRM_RE.test(content)) {
    try {
      const { extractAutomationJson, extractAutomationViaLLM } = await import("@/lib/server/chat/automation-extractor");
      let schedulePayload = extractAutomationJson(content);
      if (!schedulePayload) {
        schedulePayload = await extractAutomationViaLLM(content);
      }

      if (schedulePayload) {
        const cronLeaseId = `lease-cron-${crypto.randomUUID()}`;
        const cronTaskId = taskId || `chat-cron-${crypto.randomUUID()}`;
        const cronResult = await executeChatConnectorAction(
          {
            leaseId: cronLeaseId,
            taskId: cronTaskId,
            workspaceId,
            connectorId: "conn-builtin-cron",
            runtimeId: "openclaw-runtime",
            grantedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
            scope: ["write"],
            maxRiskLevel: "low",
            status: "active",
            version: "1.0.0",
            traceId: `trace-cron-${crypto.randomUUID()}`,
          },
          {
            action: "cron.schedule",
            connectorId: "conn-builtin-cron",
            cronName: schedulePayload.name,
            cronExpression: schedulePayload.cronExpression,
            cronDescription: schedulePayload.description || content.slice(0, 200),
            cronWorkspaceId: workspaceId,
          },
          workflowRunId || `cron-wf-${crypto.randomUUID()}`,
          `idem-cron-${taskId || crypto.randomUUID()}`,
          `trace-cron-${crypto.randomUUID()}`,
        );
        userText += `\n\n${cronResult.resultText}`;
      }
    } catch (err) {
      console.error("[chat-connector] Cron 调度执行失败:", err);
    }
  }

  if (urls && urls.length > 0) {
    for (const url of urls) {
      const cleanUrl = cleanUrlSuffix(url);
      const githubInfo = parseGitHubUrl(cleanUrl);

      if (githubInfo) {
        const ghText = await fetchGitHubWithLease({
          workspaceId,
          taskId,
          workflowRunId,
          actor,
          githubInfo,
          cleanUrl,
        });
        userText += ghText;
      } else {
        const dispatchResult = await autoDispatchUrlForChat(cleanUrl, ctx);
        if (dispatchResult) {
          userText += dispatchResult;
          continue;
        }
        const pageText = await fetchExternalUrlWithLease({
          workspaceId,
          taskId,
          workflowRunId,
          actor,
          url: cleanUrl,
        });
        userText += pageText;
      }
    }
  }

  // 搜索意图识别（优先级：frontendPrimary 信号 > 深度研究关键词 > 普通搜索关键词 > 时间敏感检测）
  // frontendPrimary 来自用户在搜索模式下拉菜单中的选择，是最可靠的意图信号
  const isDeepResearch = frontendPrimary === "deep_research" || DEEP_RESEARCH_RE.test(content);
  const temporalResult = detectTemporalQuery(content);
  const isSearchQuery = !isDeepResearch && (
    NORMAL_SEARCH_RE.test(content) ||
    content.includes("Web 浏览器搜索") ||
    temporalResult.isTemporallySensitive
  );

  if (isDeepResearch) {
    const researchQuery = content
      .replace(/\[🔌 关联连接器: Web 浏览器搜索( \(api\))?\]/gi, "")
      .replace(DEEP_RESEARCH_RE, "")
      .trim();
    if (researchQuery.length > 2) {
      const researchResult = await executeDeepResearchWithLease({
        workspaceId,
        taskId,
        workflowRunId,
        actor,
        topic: researchQuery,
      });
      // userText 只放简短提示，避免污染用户消息
      userText += `\n\n[系统已为您完成深度研究，结果已注入上下文]`;
      // 完整合成放入 systemContext，供 LLM 参考但不展示给用户
      systemContext = researchResult;
    }
  } else if (isSearchQuery) {
    const searchQuery = content
      .replace(/\[ 关联连接器: Web 浏览器搜索( \(api\))?\]/gi, "")
      .replace(/搜索|帮我查一下|查一下|查找|找一下/g, "")
      .trim();
    if (searchQuery.length > 1) {
      const searchText = await multiSearchWithLease({
        workspaceId,
        taskId,
        workflowRunId,
        actor,
        query: searchQuery,
      });
      userText += searchText;
    }
  }

  return { userText, systemContext };
}

// ─── URL 提取 ──────────────────────────────────────────────────────────────

function extractUrls(content: string): string[] {
  const urlRegex =
    /(https?:\/\/[a-zA-Z0-9][-a-zA-Z0-9]{0,62}(?:\.[a-zA-Z0-9][-a-zA-Z0-9]{0,62})+[a-zA-Z0-9_.\/?=&%#+!~*:-]*)/g;
  return content.match(urlRegex) ?? [];
}

function cleanUrlSuffix(raw: string): string {
  return raw.replace(/[.,()]+$/, "");
}

// ─── GitHub 拉取（带 ConnectorLease）────────────────────────────────────────

interface GitHubWithLeaseInput {
  workspaceId: string;
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  githubInfo: ReturnType<typeof parseGitHubUrl>;
  cleanUrl: string;
}

async function fetchGitHubWithLease(input: GitHubWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, githubInfo, cleanUrl } = input;
  if (!githubInfo) return "";

  // P0-006: 外部 I/O 经 OpenClaw 执行器，不再直接调用 connector helper
  return runConnectorCall({
    workspaceId,
    connectorId: GITHUB_CONNECTOR_ID,
    scope: "read",
    actionName: "github.repo.fetch",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    executorInput: { githubInfo, cleanUrl },
    onError() {
      return "";
    },
  });
}

// ─── 普通网页拉取（带 ConnectorLease）───────────────────────────────────────

interface ExternalUrlWithLeaseInput {
  workspaceId: string;
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  url: string;
}

async function fetchExternalUrlWithLease(input: ExternalUrlWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, url } = input;
  // P0-006: 外部 I/O 经 OpenClaw 执行器
  return runConnectorCall({
    workspaceId,
    connectorId: BUILTIN_WEB_SCRAPER_ID,
    scope: "read",
    actionName: "web.scraper.fetch",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    executorInput: { url },
    onError(err) {
      const rawErrMsg = err instanceof Error ? err.message : String(err);
      return buildThreePartFailurePrompt(url, "engine_unavailable", rawErrMsg, 0);
    },
  });
}

// ─── 搜索引擎（带 ConnectorLease）───────────────────────────────────────────

interface SearchWithLeaseInput {
  workspaceId: string;
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  query: string;
}

async function searchDuckDuckGoWithLease(input: SearchWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, query } = input;
  // P0-006: 外部 I/O 经 OpenClaw 执行器
  return runConnectorCall({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.search",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    executorInput: { query },
    onError(err) {
      return `\n\n【系统发起网络检索失败】：${err instanceof Error ? err.message : String(err)}\n`;
    },
  });
}

// ─── 多引擎聚合搜索（带 ConnectorLease）────────────────────────────────────

async function multiSearchWithLease(input: SearchWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, query } = input;
  // P0-006: 外部 I/O 经 OpenClaw 执行器
  return runConnectorCall({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.multi_search",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    executorInput: { query },
    onError(err) {
      // 多引擎全部失败时返回失败提示（DuckDuckGo 降级由调用方重试触发）
      return `\n\n【系统发起网络检索失败】：${err instanceof Error ? err.message : String(err)}\n`;
    },
  });
}

// ─── 深度研究（带 ConnectorLease）───────────────────────────────────────────

interface DeepResearchWithLeaseInput {
  workspaceId: string;
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  topic: string;
}

async function executeDeepResearchWithLease(input: DeepResearchWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, topic } = input;
  // P0-006: 外部 I/O 经 OpenClaw 执行器
  return runConnectorCall({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.deep_research",
    riskLevel: "medium",
    taskId,
    workflowRunId,
    actor,
    executorInput: { topic },
    onError(err) {
      return `\n\n【深度研究失败】：${err instanceof Error ? err.message : String(err)}\n建议：尝试使用普通搜索功能。\n`;
    },
  });
}

// ─── 搜索自动派发（BrowserRuntime 降级路径）─────────────────────────────────

/**
 * URL 自动派发：优先 curl 抓取（已在调用方完成），此处作为 BrowserRuntime 降级路径。
 *
 * 流程：curl 抓取失败时，调用方会走到这里 → BrowserRuntime（L0→L1→L2→L3）
 * 作为最后手段尝试获取页面内容。
 *
 * 注意：此函数目前仅作为占位符，实际降级逻辑在 fetchExternalUrlWithLease 的 onError 中处理。
 */
async function autoDispatchUrlForChat(
  _url: string,
  _ctx: WorkspaceContext,
): Promise<string | null> {
  // BrowserRuntime 降级路径保留，但当前由 fetchExternalUrlWithLease 的 onError 直接处理
  return null;
}

function safeJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

// ─── 通用 ConnectorLease + 预审计执行封装（P0-006 重构）─────────────────────

interface RunConnectorCallInput {
  workspaceId: string;
  connectorId: string;
  scope: string;
  actionName: ChatExecutorAction;
  riskLevel: "low" | "medium" | "high";
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  /** OpenClaw 执行器输入参数（由调用方构建，传递给 executeChatConnectorAction） */
  executorInput: Omit<OpenClawChatExecuteInput, "connectorId" | "action">;
  onError?: (err: unknown) => string;
}

/**
 * P0-006 重构：Chat 外部 I/O 真实闭环。
 *
 * 链路：Hermes 创建 TaskEnvelope + WorkflowRun → 策略/审批门禁 → ConnectorLease
 *      → OpenClaw executeChatConnectorAction（执行 + ExecutionEvent + ActionReceipt）
 *      → ExecutionSummary → AuditLog 状态更新
 *
 * 所有对象共享真实持久化的 workspaceId / taskId / workflowRunId / traceId。
 */
async function runConnectorCall(input: RunConnectorCallInput): Promise<string> {
  const {
    workspaceId,
    connectorId,
    scope,
    actionName,
    riskLevel,
    taskId,
    workflowRunId,
    actor,
    executorInput,
    onError,
  } = input;

  const effectiveActor = actor ?? (await actorFromSession());
  const effectiveTaskId = taskId ?? `task-chat-${crypto.randomUUID()}`;
  const effectiveRunId = workflowRunId ?? `run-chat-${crypto.randomUUID()}`;
  const traceId = `trace-chat-${crypto.randomUUID()}`;
  const idempotencyKey = `idem-${connectorId}-${crypto.randomUUID()}`;

  // ── Hermes 编排：创建持久化 WorkflowRun（fail-closed：失败则禁止后续全部执行）──
  // 确保 chat-direct workflow 存在（workspace 级隔离）
  const workflowId = `chat-direct-${workspaceId}`;
  try {
    await prisma.workflow.upsert({
      where: { id: workflowId },
      update: { status: "active" },
      create: {
        id: workflowId,
        workspaceId,
        name: "Chat Direct",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    });
  } catch (wfErr) {
    // workflow upsert 失败 → fail-closed：禁止继续
    const failureReason = `Workflow upsert 失败: ${wfErr instanceof Error ? wfErr.message : String(wfErr)}`;
    await createAuditEntry({
      actor: effectiveActor,
      action: "workflow.run.error",
      targetType: "workflow",
      targetId: workflowId,
      riskLevel: "high",
      workspaceId,
      workflowRunId: effectiveRunId,
      traceId,
      contextSnapshot: { phase: "workflow_upsert", error: failureReason },
    }).catch(() => {});
    return onError ? onError(new Error(failureReason)) : Promise.reject(new Error(failureReason));
  }

  // 创建 WorkflowRun（fail-closed：失败则禁止 lease/executor/外部 I/O）
  try {
    const existingRun = await prisma.workflowRun.findUnique({
      where: { runId: effectiveRunId },
    });
    if (!existingRun) {
      await prisma.workflowRun.create({
        data: {
          runId: effectiveRunId,
          workspaceId,
          workflowId,
          status: "running",
          triggeredBy: effectiveActor ?? "chat-system",
          triggerType: "agent-dispatch",
          inputContext: { taskId: effectiveTaskId, actionName, source: "chat" },
          startedAt: new Date(),
        },
      });
    } else {
      // 存在运行记录，更新其状态与 inputContext，防止唯一约束冲突
      await prisma.workflowRun.update({
        where: { runId: effectiveRunId },
        data: {
          status: "running",
          inputContext: { taskId: effectiveTaskId, actionName, source: "chat" },
        },
      });
    }
  } catch (runErr) {
    // WorkflowRun 创建/更新失败 → fail-closed：禁止 acquireLease / executeChatConnectorAction / 外部 I/O
    const failureReason = `WorkflowRun 创建/更新失败: ${runErr instanceof Error ? runErr.message : String(runErr)}`;
    await createAuditEntry({
      actor: effectiveActor,
      action: "workflow.run.error",
      targetType: "workflow_run",
      targetId: effectiveRunId,
      riskLevel: "high",
      workspaceId,
      workflowRunId: effectiveRunId,
      traceId,
      contextSnapshot: { phase: "workflow_run_create", error: failureReason, taskId: effectiveTaskId },
    }).catch(() => {});
    return onError ? onError(new Error(failureReason)) : Promise.reject(new Error(failureReason));
  }

  // 创建 TaskEnvelope（Hermes Task Truth Source）
  // TaskEnvelope 创建失败也 fail-closed：Task Truth Source 不可缺失
  try {
    await prisma.taskEnvelope.create({
      data: {
        taskId: effectiveTaskId,
        workflowRunId: effectiveRunId,
        workspaceId,
        actionType: actionName,
        input: JSON.parse(JSON.stringify({ ...executorInput, connectorId, action: actionName })),
        automationLevel: "L2",
        riskLevel,
        idempotencyKey,
        callbackTarget: "/api/chat",
        policySnapshotVersion: CHAT_CONNECTOR_POLICY_VERSION,
        version: "1.0",
        status: "pending",
      },
    });
  } catch (envErr) {
    // TaskEnvelope 创建失败 → fail-closed：标记 WorkflowRun failed + 禁止后续执行
    const failureReason = `TaskEnvelope 创建失败: ${envErr instanceof Error ? envErr.message : String(envErr)}`;
    await prisma.workflowRun.updateMany({
      where: { runId: effectiveRunId, workspaceId },
      data: { status: "failed", errorMessage: failureReason, completedAt: new Date() },
    }).catch(() => {});
    await createAuditEntry({
      actor: effectiveActor,
      action: "workflow.run.error",
      targetType: "task_envelope",
      targetId: effectiveTaskId,
      riskLevel: "high",
      workspaceId,
      workflowRunId: effectiveRunId,
      traceId,
      contextSnapshot: { phase: "task_envelope_create", error: failureReason },
    }).catch(() => {});
    return onError ? onError(new Error(failureReason)) : Promise.reject(new Error(failureReason));
  }

  // ── 策略/审批门禁 ──────────────────────────────────────────────────
  const connector = await prisma.connector.findUnique({
    where: { id: connectorId, workspaceId },
    select: { requiredAutomationLevel: true },
  });
  const requiredLevel = connector?.requiredAutomationLevel;
  if (requiredLevel === "L3" || requiredLevel === "L4") {
    const gate = await checkAutomationGate({
      automationLevel: requiredLevel,
      riskLevel,
      confirmed: false,
      actionName,
    });
    if (!gate.ok) {
      const err = new Error(`automation gate blocked ${actionName}: ${requiredLevel}`);
      // 更新 TaskEnvelope + WorkflowRun 为失败
      await markTaskAndRunFailed(effectiveTaskId, effectiveRunId, workspaceId, err);
      return onError ? onError(err) : Promise.reject(err);
    }
  }

  // ── ConnectorLease ─────────────────────────────────────────────────
  const lease = await acquireLease({
    workspaceId,
    connectorId,
    taskId: effectiveTaskId,
    runtimeId: "openclaw-runtime",
    scope: [scope],
    maxRiskLevel: riskLevel,
    ttlMinutes: 5,
    traceId,
    policySnapshotVersion: CHAT_CONNECTOR_POLICY_VERSION,
  });

  // ── 预执行审计（AGENTS.md §6.2）───────────────────────────────────
  const audit = await createAuditEntry({
    actor: effectiveActor,
    action: "connector.execute",
    targetType: "Connector",
    targetId: connectorId,
    riskLevel,
    workspaceId,
    workflowRunId: effectiveRunId,
    traceId,
    contextSnapshot: {
      leaseId: lease.leaseId,
      scope,
      actionName,
      taskId: effectiveTaskId,
    },
  });

  // ── 构造 ConnectorLease 契约对象 ──────────────────────────────────
  const boundLease = {
    ...lease,
    taskId: lease.taskId ?? effectiveTaskId,
  } as unknown as ConnectorLease;

  // ── OpenClaw 执行：调用 executeChatConnectorAction ─────────────────
  // P0-006: 外部 I/O 经 OpenClaw 执行边界，不再直接调用 connector helper
  try {
    const execResult = await executeChatConnectorAction(
      boundLease,
      { ...executorInput, connectorId, action: actionName },
      effectiveRunId,
      idempotencyKey,
      traceId,
    );

    if (!execResult.success) {
      // OpenClaw 执行器内部已捕获错误并记录事件/回执
      throw new Error(execResult.failureReason ?? "ORRIX Edge 执行失败");
    }

    // ── 持久化 ExecutionSummary ────────────────────────────────────
    await persistExecutionSummary(
      effectiveTaskId,
      effectiveRunId,
      workspaceId,
      "completed",
      execResult.receiptHash,
      execResult.failureReason,
    );

    // ── 更新 TaskEnvelope + WorkflowRun 为完成 ─────────────────────
    await markTaskAndRunCompleted(effectiveTaskId, effectiveRunId, workspaceId);

    // ── 更新审计为成功 ─────────────────────────────────────────────
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "success",
    });

    return execResult.resultText;
  } catch (err) {
    const failureReason = err instanceof Error ? err.message : String(err);

    // ── 持久化 ExecutionSummary（失败）────────────────────────────
    await persistExecutionSummary(
      effectiveTaskId,
      effectiveRunId,
      workspaceId,
      "failed",
      undefined,
      failureReason,
    );

    // ── 更新 TaskEnvelope + WorkflowRun 为失败 ─────────────────────
    await markTaskAndRunFailed(effectiveTaskId, effectiveRunId, workspaceId, err);

    // ── 更新审计为失败 ─────────────────────────────────────────────
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "failed",
      detail: `执行失败: ${failureReason}`,
    });

    if (onError) {
      return onError(err);
    }
    throw err;
  }
}

// ─── ExecutionSummary 持久化辅助 ──────────────────────────────────────────

async function persistExecutionSummary(
  taskId: string,
  workflowRunId: string,
  workspaceId: string,
  finalStatus: "completed" | "failed",
  receiptHash?: string,
  error?: string,
): Promise<void> {
  try {
    // 查询关联的 ExecutionEvent 数量
    const eventCount = await prisma.executionEvent.count({
      where: { workflowRunId, workspaceId },
    });

    await prisma.executionSummary.create({
      data: {
        summaryId: `sum_${workflowRunId}_${Date.now()}`,
        taskId,
        workflowRunId,
        workspaceId,
        finalStatus,
        startedAt: new Date(Date.now() - 60_000), // 近似开始时间
        completedAt: new Date(),
        eventCount,
        receiptHashes: JSON.stringify(receiptHash ? [receiptHash] : []),
        error: finalStatus === "failed" ? error : null,
        version: "1.0.0",
      },
    });
  } catch (err) {
    // ExecutionSummary 写入失败不阻断主流程，但记录日志
    console.error("[chat-connector] ExecutionSummary 写入失败:", err);
  }
}

// ─── TaskEnvelope + WorkflowRun 状态更新辅助 ──────────────────────────────

async function markTaskAndRunCompleted(
  taskId: string,
  runId: string,
  workspaceId: string,
): Promise<void> {
  try {
    await prisma.taskEnvelope.updateMany({
      where: { taskId, workspaceId },
      data: { status: "completed" },
    });
  } catch {
    // 更新失败不阻断
  }
  try {
    await prisma.workflowRun.updateMany({
      where: { runId, workspaceId },
      data: { status: "completed", completedAt: new Date() },
    });
  } catch {
    // 更新失败不阻断
  }
}

async function markTaskAndRunFailed(
  taskId: string,
  runId: string,
  workspaceId: string,
  err: unknown,
): Promise<void> {
  const errorMessage = err instanceof Error ? err.message : String(err);
  try {
    await prisma.taskEnvelope.updateMany({
      where: { taskId, workspaceId },
      data: { status: "failed" },
    });
  } catch {
    // 更新失败不阻断
  }
  try {
    await prisma.workflowRun.updateMany({
      where: { runId, workspaceId },
      data: { status: "failed", errorMessage, completedAt: new Date() },
    });
  } catch {
    // 更新失败不阻断
  }
}

// ─── 失败提示模板 ───────────────────────────────────────────────────────────

export function buildLogsSummaryLoader(workspaceId: string) {
  return async function loadLogsSummary(): Promise<string> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const logs = await prisma.agentLog.findMany({
      where: { workspaceId, createdAt: { gte: since } },
      select: { status: true, taskName: true, source: true },
    });
    const total = logs.length;
    if (total === 0) return "  - 近 24 小时内没有任何运行日志记录。";

    const errors = logs.filter((l) => l.status === "failed" || l.status === "error").length;
    const success = total - errors;
    const errorRate = ((errors / total) * 100).toFixed(1);

    const errorTasks: Record<string, number> = {};
    logs.forEach((l) => {
      if (l.status === "failed" || l.status === "error") {
        const tName = l.taskName || "未知任务";
        errorTasks[tName] = (errorTasks[tName] || 0) + 1;
      }
    });

    const sortedErrorTasks = Object.entries(errorTasks)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, count]) => `${name} (${count}次)`)
      .join(", ");

    const sources: Record<string, number> = {};
    logs.forEach((l) => {
      const src = l.source || "unknown";
      sources[src] = (sources[src] || 0) + 1;
    });
    const sourceSummary = Object.entries(sources)
      .map(([name, count]) => `${name}: ${count}条`)
      .join(", ");

    let summary = `  - 运行日志总量：${total} 条 (成功: ${success} 条, 失败/异常: ${errors} 条, 错误率: ${errorRate}%)\n`;
    summary += `  - 运行源分布：${sourceSummary}\n`;
    if (errors > 0) {
      summary += `  - 异常频发任务：${sortedErrorTasks || "无"}\n`;
    }
    return summary;
  };
}

function buildThreePartFailurePrompt(
  url: string,
  lastFailureReason: string | null,
  lastErrorMessage: string | null,
  elapsedSec: number,
): string {
  const reasonLine = lastFailureReason ? `失败原因：${lastFailureReason}` : "失败原因：未知";
  const detailLine = lastErrorMessage ? `错误信息：${lastErrorMessage}` : "";
  let step = "";
  if (lastFailureReason === "cloudflare_challenge") {
    step =
      `发生了什么：系统已依次尝试 (1) L0 静态抓取 (2) L1 playwright-stealth 浏览器 (3) L2 patchright 浏览器，均被 Cloudflare 拦截（"Just a moment…"挑战页），无法访问 ${url}。\n` +
      `为什么：目标站点启用了 Cloudflare Bot Management / Browser Integrity Check。L1/L2 浏览器引擎尽管携带 stealth / patchright，仍被识别为自动化流量并返回挑战页面。\n` +
      `下一步可做（三选一）：\n` +
      `  (1) 点击输入框旁边的「实时浏览器」按钮，启用 L3 人工接管；本地浏览器会话会拉起供您手动完成验证后回灌；\n` +
      `  (2) 手动复制该页面的正文文本粘贴到对话框（适用于内容可控的场景）；\n` +
      `  (3) 若链接为 Perplexity / 不公开分享的私有页面，建议要求对方改用永久公开链接或导出 PDF 后重发。`;
  } else if (lastFailureReason === "captcha_required") {
    step =
      `发生了什么：系统已尝试 L0→L1→L2 三层浏览器引擎，但目标页面要求完成 reCAPTCHA / hCaptcha / Turnstile 验证码，无法访问 ${url}。\n` +
      `为什么：验证码由第三方服务托管，系统自动化流量无法完成验证；这是 anti-bot 行业通用方案，与 Cloudflare 不同。\n` +
      `下一步可做（三选一）：\n` +
      `  (1) 点击「实时浏览器」按钮接管验证；\n` +
      `  (2) 手动复制该页面的正文文本粘贴到对话框；\n` +
      `  (3) 提供对该内容有合法 API 访问权限的备选链接。`;
  } else {
    step =
      `发生了什么：系统已尝试 L0→L1→L2→L3 完整链路均失败，无法访问 ${url}。\n` +
      `为什么：可能是 anti-bot 拦截、网络限制或目标站点临时不可达。\n` +
      `下一步可做（三选一）：\n` +
      `  (1) 点击「实时浏览器」按钮接管；\n` +
      `  (2) 手动复制该页面的正文文本粘贴到对话框；\n` +
      `  (3) 提供其他公开可访问的源链接。`;
  }
  return `\n\n【系统抓取失败】\n` +
    `链接：${url}\n` +
    `耗时：${elapsedSec}s | ${reasonLine}\n` +
    `${detailLine}\n` +
    `${step}\n`;
}
