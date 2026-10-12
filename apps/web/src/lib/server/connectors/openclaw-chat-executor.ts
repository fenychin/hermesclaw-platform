/**
 * OpenClaw Chat Executor — Chat 外部 I/O 的 OpenClaw 执行边界
 *
 * P0-006 重构：将 chat 中的 GitHub/URL/搜索/深度研究等外部 I/O 从
 * chat-connector-service 直接调用 connector helper 迁移到 OpenClaw 执行层。
 *
 * 三域归属：OpenClaw Execution Runtime
 * - 接受 ConnectorLease + 执行参数
 * - 执行真实外部 I/O（通过既有 connector helper 函数）
 * - 持久化 ExecutionEvent(started/completed/failed) + ActionReceipt
 * - 返回执行结果 + receipt
 *
 * 禁止 chat-connector-service 绕过此执行器直接调用 connector helper。
 *
 * 相关契约：AGENTS.md §3.1 ConnectorLease、§3.2 Execution Truth Source、
 *           §3.4 幂等与补偿、§6.2 审计必备
 */
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import {
  parseGitHubUrl,
  fetchGitHubRepoContents,
  fetchGitHubRawFallback,
  fetchExternalUrl,
  searchDuckDuckGo,
} from "@/lib/server/connectors/github-connector";
import { executeDeepResearch } from "@/lib/server/search/deep-research-engine";
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine";
import { generateReceiptHash } from "@/lib/server/receipt-store";
import { logger } from "@/lib/logger";

// ─── 执行器输入类型 ──────────────────────────────────────────

export type ChatExecutorAction =
  | "github.repo.fetch"
  | "web.scraper.fetch"
  | "web.search"
  | "web.multi_search"
  | "web.deep_research"
  | "cron.schedule";

export interface OpenClawChatExecuteInput {
  action: ChatExecutorAction;
  connectorId: string;
  /** GitHub 拉取参数 */
  githubInfo?: ReturnType<typeof parseGitHubUrl>;
  cleanUrl?: string;
  /** URL 拉取参数 */
  url?: string;
  /** 搜索参数 */
  query?: string;
  /** 深度研究参数 */
  topic?: string;
  /** Cron 调度参数 */
  cronName?: string;
  cronExpression?: string;
  cronDescription?: string;
  cronWorkspaceId?: string;
}

export interface OpenClawChatExecuteResult {
  /** 执行结果文本 */
  resultText: string;
  /** ActionReceipt receiptId */
  receiptId: string;
  /** ActionReceipt receiptHash */
  receiptHash: string;
  /** 执行耗时 */
  durationMs: number;
  /** 是否成功 */
  success: boolean;
  /** 失败原因（success=false 时） */
  failureReason?: string;
}

// ─── 核心执行函数 ──────────────────────────────────────────

/**
 * 执行 chat 外部 I/O 并持久化 ExecutionEvent + ActionReceipt。
 *
 * 这是 OpenClaw 执行层对 chat 外部检索的唯一入口。
 * chat-connector-service 必须通过此函数执行所有外部 I/O，
 * 禁止直接调用 connector helper 函数。
 */
export async function executeChatConnectorAction(
  lease: ConnectorLease,
  input: OpenClawChatExecuteInput,
  workflowRunId: string,
  idempotencyKey: string,
  traceId: string,
): Promise<OpenClawChatExecuteResult> {
  const { action, connectorId } = input;
  const taskId = lease.taskId;
  const workspaceId = lease.workspaceId;
  const executionTimestamp = new Date();
  const startedEventId = `evt_${connectorId}_${crypto.randomUUID()}`;
  const receiptId = `rcpt_${connectorId}_${crypto.randomUUID()}`;

  // 1. 写入 ExecutionEvent(started) — OpenClaw 执行事实来源
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: startedEventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-runtime",
        eventType: "tool.call.started",
        status: "started",
        timestamp: executionTimestamp,
        payload: { action, connectorId, traceId, leaseId: lease.leaseId },
        version: "1.0.0",
        workspaceId,
        connectorId,
      },
    });
  } catch (evtErr) {
    logger.error("[openclaw-chat-executor] ExecutionEvent(started) 写入失败", {
      action, traceId, error: evtErr instanceof Error ? evtErr.message : String(evtErr),
    });
    // 事件写入失败不阻断执行，但记录结构化日志
  }

  // 2. 执行真实外部 I/O
  const executeStart = Date.now();
  let resultText = "";
  let success = true;
  let failureReason: string | undefined;

  try {
    resultText = await performExternalIO(input, lease, idempotencyKey, workflowRunId);
  } catch (err) {
    success = false;
    failureReason = err instanceof Error ? err.message : String(err);
    logger.error("[openclaw-chat-executor] 外部 I/O 执行失败", {
      action, traceId, error: failureReason,
    });
  }
  const durationMs = Date.now() - executeStart;

  // 3. 计算 receiptHash
  // 2026-10-06 修复：此前自造拼接哈希算法（sha256(receiptId+taskId+outcome+ts) 全量
  // 64 位），与 receipt-store 的 verifyReceiptHash canonical/legacy 双算法均不匹配，
  // 导致连接器自检「回执正确性」对本执行器产出的回执永远核验失败。
  // 改用 generateReceiptHash 单一真相源（canonical、jsonb 键序重排免疫）。
  const outcome = success ? "success" : "failure";
  const executedAt = new Date();
  const receiptResponse = success
    ? { action, durationMs, resultPreview: resultText.substring(0, 500) }
    : { action, error: failureReason };
  const receiptErrorCode = success ? undefined : "CONNECTOR_EXECUTION_ERROR";
  const receiptHash = generateReceiptHash({
    receiptId,
    taskId,
    workflowRunId,
    connectorId,
    outcome,
    executedAt,
    response: receiptResponse,
    errorCode: receiptErrorCode,
  })

  // 4. 写入 ExecutionEvent(completed/failed)
  const finalEventId = `evt_${connectorId}_${crypto.randomUUID()}`;
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: finalEventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-runtime",
        eventType: success ? "tool.call.completed" : "tool.call.failed",
        status: success ? "completed" : "failed",
        timestamp: new Date(),
        payload: {
          action,
          durationMs,
          success,
          error: failureReason ?? undefined,
          resultPreview: success ? resultText.substring(0, 200) : undefined,
        },
        version: "1.0.0",
        workspaceId,
        connectorId,
        receiptHash,
      },
    });
  } catch (evtErr) {
    logger.error("[openclaw-chat-executor] ExecutionEvent(final) 写入失败", {
      action, traceId, error: evtErr instanceof Error ? evtErr.message : String(evtErr),
    });
  }

  // 5. 持久化 ActionReceipt — 外部动作回执（AGENTS.md §3.4）
  // 注意：executedAt / response / errorCode 必须与第 3 步哈希输入逐字段一致，
  // 否则读后核验（verifyReceiptHash）会失败
  try {
    await prisma.actionReceipt.create({
      data: {
        receiptId,
        receiptHash,
        taskId,
        workflowRunId,
        connectorId,
        idempotencyKey,
        outcome,
        executedAt,
        response: receiptResponse,
        errorCode: receiptErrorCode,
        failureReason: success ? undefined : failureReason,
        retryable: false,
        durationMs,
        version: "1.0.0",
        workspaceId,
        traceId,
      },
    });
  } catch (rcptErr) {
    logger.error("[openclaw-chat-executor] ActionReceipt 写入失败", {
      action, traceId, error: rcptErr instanceof Error ? rcptErr.message : String(rcptErr),
    });
  }

  return {
    resultText,
    receiptId,
    receiptHash,
    durationMs,
    success,
    failureReason,
  };
}

// ─── 实际外部 I/O 执行（OpenClaw 执行层内部实现）──────────────

/**
 * 根据动作类型执行对应的外部 I/O。
 * 此函数是 OpenClaw 执行层的内部实现，chat 层不可直接调用。
 */
async function performExternalIO(
  input: OpenClawChatExecuteInput,
  lease: ConnectorLease,
  idempotencyKey: string,
  workflowRunId: string,
): Promise<string> {
  const { action } = input;

  switch (action) {
    case "github.repo.fetch": {
      if (!input.githubInfo || !input.cleanUrl) {
        throw new Error("github.repo.fetch 需要 githubInfo 和 cleanUrl 参数");
      }
      return performGitHubFetch(input.githubInfo, input.cleanUrl, lease, idempotencyKey, workflowRunId);
    }

    case "web.scraper.fetch": {
      if (!input.url) throw new Error("web.scraper.fetch 需要 url 参数");
      const pageText = await fetchExternalUrl({
        url: input.url,
        workspaceId: lease.workspaceId,
        connectorId: input.connectorId,
        lease,
        idempotencyKey,
        workflowRunId,
      });
      return `\n\n【系统已通过物理网页抓取器为您拉取该外部链接的网页纯文本】：\n链接：${input.url}\n内容正文：\n${pageText}\n`;
    }

    case "web.search": {
      if (!input.query) throw new Error("web.search 需要 query 参数");
      const searchResult = await searchDuckDuckGo({
        query: input.query,
        workspaceId: lease.workspaceId,
        connectorId: input.connectorId,
        lease,
        idempotencyKey,
        workflowRunId,
      });
      return `\n\n【系统已通过物理网页搜索连接器为您在互联网上实时检索到以下内容（真实连接成功）】：\n查询关键词：${input.query}\n检索结果如下：\n${searchResult}\n`;
    }

    case "web.multi_search": {
      if (!input.query) throw new Error("web.multi_search 需要 query 参数");
      // fetchContent=false：避免 top 结果二次抓正文拖到 ~60s（Exa 限流 + 目标站慢），必应RSS 摘要已够
      const result = await multiSearch(input.query, 3, false);
      return formatMultiSearchResult(result, input.query);
    }

    case "cron.schedule": {
      if (!input.cronName || !input.cronExpression) {
        throw new Error("cron.schedule 需要 cronName 和 cronExpression 参数");
      }
      const { createScheduleViaOpenClaw } = await import("@/lib/server/adapters/openclaw/cron-adapter");
      const result = await createScheduleViaOpenClaw({
        name: input.cronName,
        cronExpression: input.cronExpression,
        description: input.cronDescription,
        workspaceId: input.cronWorkspaceId || lease.workspaceId,
        enabled: true,
      });
      return `✅ 定时任务「${result.name}」已创建（来源: ${result.source}）。Cron: ${result.cronExpression}。可在 http://localhost:3000/workspace/automations 查看和管理。`;
    }

    case "web.deep_research": {
      if (!input.topic) throw new Error("web.deep_research 需要 topic 参数");
      const result = await executeDeepResearch(input.topic, { workspaceId: lease.workspaceId });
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
        `研究主题：${input.topic}` +
        roundsSummary +
        `\n\n${result.synthesis}` +
        sources;
    }

    default:
      throw new Error(`未知的 chat 执行器动作: ${action}`);
  }
}

// ─── GitHub 拉取（含降级链路）─────────────────────────────────

async function performGitHubFetch(
  githubInfo: NonNullable<ReturnType<typeof parseGitHubUrl>>,
  cleanUrl: string,
  lease: ConnectorLease,
  idempotencyKey: string,
  workflowRunId: string,
): Promise<string> {
  let repoData: unknown = null;
  let isScrapedFallback = false;

  try {
    repoData = await fetchGitHubRepoContents({
      connectorId: "conn-real-github",
      workspaceId: lease.workspaceId,
      repoOwner: githubInfo.owner,
      repoName: githubInfo.repo,
      branch: githubInfo.branch,
      path: githubInfo.path,
      lease,
      idempotencyKey,
      workflowRunId,
    });
  } catch (apiErr) {
    // 降级 1: GitHub Raw
    try {
      const rawText = await fetchGitHubRawFallback({
        owner: githubInfo.owner,
        repo: githubInfo.repo,
        branch: githubInfo.branch,
        path: githubInfo.path,
        workspaceId: lease.workspaceId,
        connectorId: "conn-real-github",
        lease,
        idempotencyKey,
        workflowRunId,
      });
      repoData = rawText;
      isScrapedFallback = true;
    } catch {
      // 降级 2: 通用网页抓取
      try {
        const pageText = await fetchExternalUrl({
          url: cleanUrl,
          workspaceId: lease.workspaceId,
          connectorId: "conn-builtin-web-scraper",
          lease,
          idempotencyKey,
          workflowRunId,
        });
        repoData = pageText;
        isScrapedFallback = true;
      } catch {
        const rawErrMsg = apiErr instanceof Error ? apiErr.message : String(apiErr);
        return `\n\n【系统通过 GitHub 连接器拉取失败】：${rawErrMsg}\n`;
      }
    }
  }

  if (repoData === null) return "";
  return formatGitHubResult(repoData, isScrapedFallback, cleanUrl, githubInfo);
}

function formatGitHubResult(
  repoData: unknown,
  isScrapedFallback: boolean,
  cleanUrl: string,
  githubInfo: NonNullable<ReturnType<typeof parseGitHubUrl>>,
): string {
  try {
    let dataSummary = "";
    if (isScrapedFallback) {
      dataSummary = `【由于 API 访问被限流，系统已自动降级为 Web Scraper 网页抓取技术拉取到的公开项目主页正文】：\n${repoData}`;
    } else if (Array.isArray(repoData)) {
      dataSummary = `目录结构：\n${repoData.map((item) => `- ${item.name} (${item.type})`).join("\n")}`;
    } else if (
      repoData &&
      typeof repoData === "object" &&
      (repoData as { type?: unknown }).type === "file" &&
      typeof (repoData as { content?: unknown }).content === "string"
    ) {
      const fileEntry = repoData as { name?: unknown; content: string };
      const fileContent = Buffer.from(fileEntry.content, "base64").toString("utf-8");
      dataSummary = `文件内容 [${fileEntry.name}]：\n\`\`\`\n${fileContent.substring(0, 3000)}\n\`\`\``;
    } else {
      dataSummary = JSON.stringify(repoData, null, 2);
    }
    return `\n\n【系统已通过真实 GitHub 连接器为您拉取该仓库的内容（真实连接成功）】：\n链接：${cleanUrl}\n仓库：${githubInfo.owner}/${githubInfo.repo}\n分支：${githubInfo.branch}\n内容总结：\n${dataSummary}\n`;
  } catch (err) {
    return `\n\n【系统通过 GitHub 连接器解析数据失败】：${err instanceof Error ? err.message : String(err)}\n`;
  }
}
