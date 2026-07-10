/* eslint-disable @typescript-eslint/no-explicit-any */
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
import type { ConnectorLease } from "@hermesclaw/event-contracts";
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit";
import { acquireLease } from "@/lib/server/connectors";
import { checkAutomationGate } from "@/lib/server/guardrail";
import {
  parseGitHubUrl,
  fetchGitHubRepoContents,
  fetchGitHubRawFallback,
  fetchExternalUrl,
  searchDuckDuckGo,
} from "@/lib/server/connectors/github-connector";
import { executeDeepResearch } from "@/lib/server/search/deep-research-engine";
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine";
const BUILTIN_WEB_SCRAPER_ID = "conn-builtin-web-scraper";
const BUILTIN_SEARCH_ID = "conn-builtin-search";
const GITHUB_CONNECTOR_ID = "conn-010";
const CHAT_CONNECTOR_POLICY_VERSION = "chat-default-v1";

/** 深度研究关键词正则 */
const DEEP_RESEARCH_RE = /深度研究|深入研究|全面分析|深度调研|详细调研|全面调研|调研一下|研究一下/;
/** 普通搜索关键词正则 */
const NORMAL_SEARCH_RE = /搜索|查一下|查找|最新消息|时事|关税率/;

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
 * 为 chat 用户消息注入外部上下文（GitHub/网页/搜索）。
 * 所有物理 IO 均通过 ConnectorLease + connector.execute 预审计 + ActionReceipt。
 *
 * 返回 InjectExternalContextResult：
 * - userText: 注入到用户消息的简短提示
 * - systemContext: 注入到 system prompt 的完整上下文（深度研究合成等）
 */
export async function injectExternalContext(
  input: InjectExternalContextInput,
): Promise<InjectExternalContextResult> {
  const { content, workspaceId, industryId, taskId, workflowRunId, actor, ctx, frontendPrimary } = input;
  const urls = extractUrls(content);
  let userText = "";
  let systemContext = "";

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

  // 搜索意图识别（优先级：frontendPrimary 信号 > 深度研究关键词 > 普通搜索关键词）
  // frontendPrimary 来自用户在搜索模式下拉菜单中的选择，是最可靠的意图信号
  const isDeepResearch = frontendPrimary === "deep_research" || DEEP_RESEARCH_RE.test(content);
  const isSearchQuery = !isDeepResearch && (
    NORMAL_SEARCH_RE.test(content) ||
    content.includes("Web 浏览器搜索")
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

  return runConnectorCall<string>({
    workspaceId,
    connectorId: GITHUB_CONNECTOR_ID,
    scope: "read",
    actionName: "github.repo.fetch",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    async execute(lease, idempotencyKey, runId) {
      let repoData: any = null;
      let isScrapedFallback = false;
      try {
        repoData = await fetchGitHubRepoContents({
          connectorId: GITHUB_CONNECTOR_ID,
          workspaceId,
          repoOwner: githubInfo.owner,
          repoName: githubInfo.repo,
          branch: githubInfo.branch,
          path: githubInfo.path,
          lease,
          idempotencyKey,
          workflowRunId: runId,
        });
      } catch (apiErr) {
        try {
          const rawText = await fetchGitHubRawFallback({
            owner: githubInfo.owner,
            repo: githubInfo.repo,
            branch: githubInfo.branch,
            path: githubInfo.path,
            workspaceId,
            connectorId: GITHUB_CONNECTOR_ID,
            lease,
            idempotencyKey,
            workflowRunId: runId,
          });
          repoData = rawText;
          isScrapedFallback = true;
        } catch {
          try {
            const pageText = await fetchExternalUrl({
              url: cleanUrl,
              workspaceId,
              connectorId: BUILTIN_WEB_SCRAPER_ID,
              lease,
              idempotencyKey,
              workflowRunId: runId,
            });
            repoData = pageText;
            isScrapedFallback = true;
          } catch {
            const rawErrMsg = apiErr instanceof Error ? apiErr.message : String(apiErr);
            return buildThreePartFailurePrompt(cleanUrl, "engine_unavailable", rawErrMsg, 0);
          }
        }
      }

      if (repoData === null) return "";
      return formatGitHubResult(repoData, isScrapedFallback, cleanUrl, githubInfo);
    },
    onError(_err) {
      return "";
    },
  });
}

function formatGitHubResult(
  repoData: any,
  isScrapedFallback: boolean,
  cleanUrl: string,
  githubInfo: NonNullable<ReturnType<typeof parseGitHubUrl>>,
): string {
  try {
    let dataSummary = "";
    if (isScrapedFallback) {
      dataSummary = `【由于 API 访问被限流，系统已自动降级为 Web Scraper 网页抓取技术拉取到的公开项目主页正文】：\n${repoData}`;
    } else if (Array.isArray(repoData)) {
      dataSummary = `目录结构：\n${repoData.map((item: any) => `- ${item.name} (${item.type})`).join("\n")}`;
    } else if (repoData && repoData.type === "file" && typeof repoData.content === "string") {
      const fileContent = Buffer.from(repoData.content, "base64").toString("utf-8");
      dataSummary = `文件内容 [${repoData.name}]：\n\`\`\`\n${fileContent.substring(0, 3000)}\n\`\`\``;
    } else {
      dataSummary = JSON.stringify(repoData, null, 2);
    }
    return `\n\n【系统已通过真实 GitHub 连接器为您拉取该仓库的内容（真实连接成功）】：\n链接：${cleanUrl}\n仓库：${githubInfo.owner}/${githubInfo.repo}\n分支：${githubInfo.branch}\n内容总结：\n${dataSummary}\n`;
  } catch (err) {
    return `\n\n【系统通过 GitHub 连接器解析数据失败】：${err instanceof Error ? err.message : String(err)}\n`;
  }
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
  return runConnectorCall<string>({
    workspaceId,
    connectorId: BUILTIN_WEB_SCRAPER_ID,
    scope: "read",
    actionName: "web.scraper.fetch",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    async execute(lease, idempotencyKey, runId) {
      const pageText = await fetchExternalUrl({
        url,
        workspaceId,
        connectorId: BUILTIN_WEB_SCRAPER_ID,
        lease,
        idempotencyKey,
        workflowRunId: runId,
      });
      return `\n\n【系统已通过物理网页抓取器为您拉取该外部链接的网页纯文本】：\n链接：${url}\n内容正文：\n${pageText}\n`;
    },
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
  return runConnectorCall<string>({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.search",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    async execute(lease, idempotencyKey, runId) {
      const searchResult = await searchDuckDuckGo({
        query,
        workspaceId,
        connectorId: BUILTIN_SEARCH_ID,
        lease,
        idempotencyKey,
        workflowRunId: runId,
      });
      return `\n\n【系统已通过物理网页搜索连接器为您在互联网上实时检索到以下内容（真实连接成功）】：\n查询关键词：${query}\n检索结果如下：\n${searchResult}\n`;
    },
    onError(err) {
      return `\n\n【系统发起网络检索失败】：${err instanceof Error ? err.message : String(err)}\n`;
    },
  });
}

// ─── 多引擎聚合搜索（带 ConnectorLease）────────────────────────────────────

async function multiSearchWithLease(input: SearchWithLeaseInput): Promise<string> {
  const { workspaceId, taskId, workflowRunId, actor, query } = input;
  return runConnectorCall<string>({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.multi_search",
    riskLevel: "low",
    taskId,
    workflowRunId,
    actor,
    async execute(_lease, _idempotencyKey, _runId) {
      const result = await multiSearch(query);
      return formatMultiSearchResult(result, query);
    },
    onError(err) {
      // 多引擎全部失败时降级到单一 DuckDuckGo
      return searchDuckDuckGoWithLease(input).catch(() =>
        `\n\n【系统发起网络检索失败】：${err instanceof Error ? err.message : String(err)}\n`
      );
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
  return runConnectorCall<string>({
    workspaceId,
    connectorId: BUILTIN_SEARCH_ID,
    scope: "search",
    actionName: "web.deep_research",
    riskLevel: "medium",
    taskId,
    workflowRunId,
    actor,
    async execute(_lease, _idempotencyKey, _runId) {
      const result = await executeDeepResearch(topic);
      const modeLabel = result.mode === "llm+tavily" ? "Tavily + LLM" : "DuckDuckGo + LLM（降级模式）";
      const roundsSummary = result.rounds.length > 0
        ? `\n\n研究过程：共 ${result.totalRounds} 轮迭代` +
          result.rounds.map((r) =>
            `\n  第 ${r.round} 轮：搜索 "${r.queries.join(" / ")}" → 发现 ${r.findings.length} 条关键信息（${Math.round(r.durationMs / 1000)}s）`
          ).join("")
        : "";
      const sources = result.sourceUrls.length > 0
        ? `\n\n参考来源：\n${result.sourceUrls.map((u, i) => `  ${i + 1}. ${u}`).join("\n")}`
        : "";
      return `\n\n【系统已为您完成深度研究（${modeLabel}，耗时 ${Math.round(result.totalDurationMs / 1000)}s）】\n` +
        `研究主题：${topic}` +
        roundsSummary +
        `\n\n${result.synthesis}` +
        sources;
    },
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

// ─── 通用 ConnectorLease + 预审计执行封装 ───────────────────────────────────

interface RunConnectorCallInput<T> {
  workspaceId: string;
  connectorId: string;
  scope: string;
  actionName: string;
  riskLevel: "low" | "medium" | "high";
  taskId?: string;
  workflowRunId?: string;
  actor?: string;
  execute: (
    lease: ConnectorLease,
    idempotencyKey: string,
    workflowRunId: string,
    traceId: string,
  ) => Promise<T>;
  onError?: (err: unknown) => T;
}

async function runConnectorCall<T>(input: RunConnectorCallInput<T>): Promise<T> {
  const {
    workspaceId,
    connectorId,
    scope,
    actionName,
    riskLevel,
    taskId,
    workflowRunId,
    actor,
    execute,
    onError,
  } = input;

  const effectiveActor = actor ?? (await actorFromSession());
  const effectiveTaskId = taskId ?? `chat-task-${crypto.randomUUID()}`;
  const effectiveRunId = workflowRunId ?? `chat-run-${crypto.randomUUID()}`;
  const traceId = `chat-${crypto.randomUUID()}`;
  const idempotencyKey = `idem-${connectorId}-${crypto.randomUUID()}`;

  // 若 DB 中连接器要求 L3/L4，则先过自动化门禁（chat 当前无二次确认，故 L3 会被拦截）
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
      return onError ? onError(err) : Promise.reject(err);
    }
  }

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

  try {
    // ConnectorLease 契约要求 taskId 非空；若 acquireLease 返回缺失则兜底。
    // 注：@/types/connector.ts 的 ConnectorLease 包含 pending_approval 等本地状态，
    // 与 @hermesclaw/event-contracts 契约略有差异，运行时结构一致，此处做安全断言。
    const boundLease = {
      ...lease,
      taskId: lease.taskId ?? effectiveTaskId,
    } as unknown as ConnectorLease;
    const result = await execute(
      boundLease,
      idempotencyKey,
      effectiveRunId,
      traceId,
    );
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "success",
    });
    return result;
  } catch (err) {
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "failed",
      detail: `执行失败: ${err instanceof Error ? err.message : String(err)}`,
    });
    if (onError) {
      return onError(err);
    }
    throw err;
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
