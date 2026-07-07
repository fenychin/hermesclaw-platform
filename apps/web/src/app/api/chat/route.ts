/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { ChatMessageSchema, validateBody } from "@/lib/server/validators";
import { buildWorkspaceContext } from "@/lib/workspace";
import { selectModel } from "@/lib/server/model-router";
import { openChatStream } from "@/lib/server/llm-provider";
import { loadIndustryPrompt } from "@hermesclaw/industry-pack-sdk";
import { getGovernanceClause } from "@/lib/server/agents-md";
import { createTrace, addTraceStep, completeTraceStep } from "@/lib/server/reasoning-trace";
import { writeAgentLog } from "@/lib/server/agent-log";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { createSseResponse } from "@hermesclaw/hermes-kernel";
import { isDeliveryReportContent } from "@/lib/server/delivery-report-detector";
import { prisma } from "@/lib/prisma";
import { parseGitHubUrl, fetchGitHubRepoContents, fetchExternalUrl, searchDuckDuckGo, fetchGitHubRawFallback } from "@/lib/server/connectors/github-connector";
// SEARCH-P2-#101：chat composer URL 嗅探 → 自动派发 /api/search/dispatch
import { dispatchSearchCore } from "@/app/api/search/_lib/dispatch-core";

export const runtime = "nodejs";

/**
 * SEARCH-P2-#101：chat composer URL 自动派发配置。
 * 仅在启用 L1/L2 浏览器引擎时才有意义——dev 环境装 playwright-extra 后才能真跑。
 */
const CHAT_URL_AUTODISPATCH_ENABLED =
  (process.env["SEARCH_CHAT_AUTODISPATCH"] ?? "true").toLowerCase() === "true";

const CHAT_URL_AUTODISPATCH_TIMEOUT_MS = 60_000;
const CHAT_URL_AUTODISPATCH_POLL_INTERVAL_MS = 2_000;

/**
 * SEARCH-P2-#101：判断当前 URL 是否为 chat composer 应自动派发搜索任务的源（CF 拦截场景的快速路径）。
 * 排除 GitHub URL（chat/route.ts 已有专门的 GitHub 连接器处理）。
 */
function shouldAutoDispatchUrl(content: string): { url: string } | null {
  if (!CHAT_URL_AUTODISPATCH_ENABLED) return null;
  const urlRegex = /(https?:\/\/[a-zA-Z0-9][-a-zA-Z0-9]{0,62}(?:\.[a-zA-Z0-9][-a-zA-Z0-9]{0,62})+[a-zA-Z0-9_.\/?=&%#+!~*:-]*)/g;
  const matches = content.match(urlRegex);
  if (!matches || matches.length === 0) return null;
  for (const raw of matches) {
    const url = raw.replace(/[.,()]+$/, "");
    if (parseGitHubUrl(url)) continue;
    return { url };
  }
  return null;
}

/**
 * SEARCH-P2-#101：调用 dispatchSearchCore（service-to-service）并轮询 SearchTask 终态，
 * 把最终结果组装成三段化提示模板注入 prompt。
 *
 * 失败：仍走 fetchExternalUrl 兜底（保持向后兼容）。
 */
async function autoDispatchUrlForChat(
  url: string,
  ctx: Awaited<ReturnType<typeof buildWorkspaceContext>>,
): Promise<string> {
  const traceId = `chat-${crypto.randomUUID()}`;
  const startedAt = Date.now();
  try {
    const result = await dispatchSearchCore(
      {
        query: url,
        mode: "direct_url_fetch",
        depth: "standard",
        traceId,
        frontendPrimary: "search",
        triggeredBy: "chat_url_paste",
      },
      ctx,
    );
    const deadline = Date.now() + CHAT_URL_AUTODISPATCH_TIMEOUT_MS;
    let finalStatus: string | null = null;
    let lastError: string | null = null;
    let lastFailureReason: string | null = null;
    let sourceUrls: string[] = [];
    let riskLevel: string | null = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, CHAT_URL_AUTODISPATCH_POLL_INTERVAL_MS));
      const task = await prisma.searchTask.findUnique({
        where: { taskId: result.taskId },
        select: {
          executionStatus: true,
          lastFailureReason: true,
          lastErrorMessage: true,
          riskLevel: true,
          evidence: { select: { sourceUrls: true } },
        },
      });
      if (!task) continue;
      finalStatus = task.executionStatus;
      lastFailureReason = task.lastFailureReason;
      lastError = task.lastErrorMessage;
      riskLevel = task.riskLevel;
      sourceUrls = task.evidence ? safeJsonArray(task.evidence.sourceUrls) : [];
      if (
        finalStatus === "succeeded" ||
        finalStatus === "failed" ||
        finalStatus === "cancelled"
      ) {
        break;
      }
    }
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    if (finalStatus === "succeeded") {
      return `\n\n【系统已通过联网搜索 L0→L1→L2→L3 完整链路成功拉取 ${url}】\n` +
        `耗时：${elapsed}s | 风险等级：${riskLevel ?? "L1"} | 来源数：${sourceUrls.length}\n` +
        `来源：${sourceUrls.length > 0 ? sourceUrls.slice(0, 5).join(", ") : "（无）"}\n`;
    }
    return buildThreePartFailurePrompt(url, lastFailureReason, lastError, elapsed);
  } catch (err) {
    console.warn("[chat/auto-dispatch] 内部派发失败，降级到 fetchExternalUrl", err);
    return "";
  }
}

/**
 * SEARCH-P2-#101：三段化失败提示模板（CLAUDE.md §14.4 业务语言翻译）。
 *   1) 发生了什么 2) 为什么 3) 下一步可做什么（三选一）
 */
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

function safeJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const p = validateBody(await req.json(), ChatMessageSchema);
  if (p instanceof Response) return p;

  let ctx;
  try { ctx = await buildWorkspaceContext(req); }
  catch (e) { throw e; }

  // 实时阻断假象：消息嗅探链接与互联网实时搜索，自动物理拉取数据并注入 Prompt
  const lastMessage = p.messages[p.messages.length - 1];
  if (lastMessage && lastMessage.role === "user") {
    const content = lastMessage.content;
    const urlRegex = /(https?:\/\/[a-zA-Z0-9][-a-zA-Z0-9]{0,62}(?:\.[a-zA-Z0-9][-a-zA-Z0-9]{0,62})+[a-zA-Z0-9_.\/?=&%#+!~*:-]*)/g;
    const urls = content.match(urlRegex);
    let contextInjectText = "";

    // 1. 如果有链接（普通网页或 GitHub），进行物理网页内容抓取
    if (urls && urls.length > 0) {
      for (const url of urls) {
        const cleanUrl = url.replace(/[.,()]+$/, "");
        const githubInfo = parseGitHubUrl(cleanUrl);

        if (githubInfo) {
          let repoData = null;
          let isScrapedFallback = false;
          try {
            repoData = await fetchGitHubRepoContents({
              connectorId: "conn-010",
              workspaceId: ctx.workspaceId,
              repoOwner: githubInfo.owner,
              repoName: githubInfo.repo,
              branch: githubInfo.branch,
              path: githubInfo.path,
            });
          } catch (apiErr) {
            // 如果 API 失败（如限流 403），优先使用 rawusercontent 物理降级下载公开 README/代码
            try {
              const rawText = await fetchGitHubRawFallback(
                githubInfo.owner,
                githubInfo.repo,
                githubInfo.branch,
                githubInfo.path
              );
              repoData = rawText;
              isScrapedFallback = true;
            } catch {
              // 如果 CDN 降级也失败，再尝试抓取公开网页主页
              try {
                const pageText = await fetchExternalUrl(cleanUrl);
                repoData = pageText;
                isScrapedFallback = true;
              } catch {
                // SEARCH-P2-#101：GitHub 失败也走三段化模板（避免诱导 LLM 联想 GitHub Token → DEEPSEEK_API_KEY 等错误例子）
                //   之前硬编码提示「请在输入框左下角点击【+】->【添加连接器】或前往【智慧大脑】连接器中枢完成 GitHub Token 配置授权」
                //   容易让 LLM 在 fetch failed 错误码下自由发挥到「请添加 DEEPSEEK_API_KEY 到 .env」这类误导用户的话。
                const rawErrMsg = apiErr instanceof Error ? apiErr.message : String(apiErr)
                contextInjectText += buildThreePartFailurePrompt(
                  cleanUrl,
                  "engine_unavailable",
                  rawErrMsg,
                  0,
                )
              }
            }
          }

          if (repoData !== null) {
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

              contextInjectText += `\n\n【系统已通过真实 GitHub 连接器为您拉取该仓库的内容（真实连接成功）】：\n链接：${cleanUrl}\n仓库：${githubInfo.owner}/${githubInfo.repo}\n分支：${githubInfo.branch}\n内容总结：\n${dataSummary}\n`;
            } catch (err) {
              contextInjectText += `\n\n【系统通过 GitHub 连接器解析数据失败】：${err instanceof Error ? err.message : String(err)}\n`;
            }
          }
        } else {
          // SEARCH-P2-#101：普通 URL 优先走联网搜索派发（走 L0→L1→L2→L3 完整链路 + CF 识别）
          //   只有派发彻底失败时才回退到 fetchExternalUrl + DuckDuckGo 兜底（保持向后兼容）
          try {
            const dispatchResult = await autoDispatchUrlForChat(cleanUrl, ctx)
            if (dispatchResult) {
              contextInjectText += dispatchResult
              // 派发有结果（成功或 3 段化失败）即不再走 fetchExternalUrl
              continue
            }
            // 派发内部出错（dispatchSearchCore 抛异常）→ 走老路径 fetchExternalUrl
          } catch (autoDispatchErr) {
            console.warn(
              "[chat] auto-dispatch 内部异常，降级到 fetchExternalUrl",
              autoDispatchErr,
            )
          }
          try {
            const pageText = await fetchExternalUrl(cleanUrl);
            contextInjectText += `\n\n【系统已通过物理网页抓取器为您拉取该外部链接的网页纯文本】：\n链接：${cleanUrl}\n内容正文：\n${pageText}\n`;
          } catch (err) {
            const rawErrMsg = err instanceof Error ? err.message : String(err);
            console.warn(`[Scraper] 物理网页直接拉取失败 (${rawErrMsg})，自动启用搜索引擎检索该网址的互联网摘要...`);
            try {
              // 提取域名并自动用搜索引擎进行检索
              const parsedUrl = new URL(cleanUrl);
              const searchResult = await searchDuckDuckGo(parsedUrl.hostname);
              contextInjectText += `\n\n【由于直接访问该链接被云防线阻断/超时，系统已自动通过 Web 浏览器搜索连接器检索到关于该网址的最新即时信息】：\n网址：${cleanUrl}\n最新检索内容如下：\n${searchResult}\n`;
            } catch {
              // SEARCH-P2-#101：兜底级失败也用三段化提示模板，禁止硬编码"creao.ai ..."等具体业务的例子
              //   （之前误把特定行业模板写在通用失败里，违反 §14 业务语言翻译）
              contextInjectText += buildThreePartFailurePrompt(
                cleanUrl,
                "engine_unavailable",
                rawErrMsg,
                0,
              );
            }
          }
        }
      }
    }

    // 2. 检测网络搜索意图 (例如输入含 "搜索"、"查一下"、"互联网查找"，或者是关联了 "conn-builtin-search" 字符串)
    const isSearchQuery = /搜索|查一下|查找|最新消息|时事|关税率/.test(content) || content.includes("Web 浏览器搜索");
    if (isSearchQuery) {
      // 提取核心查询词，移除多余的 tag
      const searchQuery = content
        .replace(/\[🔌 关联连接器: Web 浏览器搜索( \(api\))?\]/gi, "")
        .replace(/搜索|帮我查一下|查一下|查找|找一下/g, "")
        .trim();
      
      if (searchQuery.length > 1) {
        try {
          const searchResult = await searchDuckDuckGo(searchQuery);
          contextInjectText += `\n\n【系统已通过物理网页搜索连接器为您在互联网上实时检索到以下内容（真实连接成功）】：\n查询关键词：${searchQuery}\n检索结果如下：\n${searchResult}\n`;
        } catch (err) {
          contextInjectText += `\n\n【系统发起网络检索失败】：${err instanceof Error ? err.message : String(err)}\n`;
        }
      }
    }

    if (contextInjectText) {
      // ChatMessageSchema.content.max(10000)，拼接后的全文必须留出安全余量
      // （用户原文 + 系统提示前缀 + 抓取结果）以避免触发参数验证失败
      const CHAT_CONTENT_HARD_LIMIT = 9500;
      const SYS_PROMPT_PREFIX =
        "\n\n[系统提示：大模型已通过底层连接器 Tool 自动读取了外部网络的物理内容。请针对以下读取到的真实网页/GitHub/互联网检索结果给出精准分析回答。]";

      let injected = contextInjectText;
      const reservedForUser = content.length + SYS_PROMPT_PREFIX.length;
      const injectBudget = Math.max(0, CHAT_CONTENT_HARD_LIMIT - reservedForUser);
      let truncatedNotice = "";
      if (injected.length > injectBudget) {
        injected = injected.substring(0, injectBudget);
        truncatedNotice = `\n\n…（已截断：抓取的网页内容过长，仅保留前 ${injectBudget} 字符）`;
      }
      lastMessage.content = `${content}${SYS_PROMPT_PREFIX}${injected}${truncatedNotice}`;
    }
  }

  // Chat → Task 审计链路：如果有 taskId，写入关联审计日志
  if (p.taskId) {
    writeAuditLog({
      actor: await actorFromSession(),
      action: "chat.started",
      targetType: "task",
      targetId: p.taskId,
      detail: `Chat 会话已启动，关联任务: ${p.taskId}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        taskId: p.taskId,
        workflowRunId: p.workflowRunId ?? null,
      },
    }).catch((err) => {
      // fire-and-forget，不阻塞 SSE 流
      console.error("[chat/route] chat.started 审计写入失败:", err);
    });
  }

  // SEARCH-P2-#102：深度研究 prompt + frontendPrimary 透传给 chat 流
  //   chat-handler.ts:198-215 的 promptKey 用于 loadIndustryPrompt → deep-research.md
  const chatPromptKey = p.frontendPrimary === "deep_research" ? "deep-research" : "hermes"

  return createSseResponse({ ...p, workspaceId: ctx.workspaceId, industryId: ctx.industryId }, {
    openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
    loadPrompt: (id: any, k: any) => loadIndustryPrompt(id, k),
    loadGovernance: () => getGovernanceClause(),
    // promptKey 透传给 chat-handler
    promptKey: chatPromptKey,
    selectModel: (c: any, t: any) => selectModel({ taskType: c.taskType as "chat", riskLevel: c.riskLevel as "low", estimatedTokens: c.estimatedTokens, workspaceId: c.workspaceId }, t as any),
    createTrace: (tp: any) => createTrace({ workspaceId: tp.workspaceId, conversationId: tp.conversationId }),
    addTraceStep: (tr: any, s: any) => addTraceStep(tr as any, s as any),
    completeTraceStep: (st: any, u: any) => completeTraceStep(st as any, u),
    writeLog: (i: any) => writeAgentLog(i),
    loadLogsSummary: async (workspaceId: string) => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const logs = await prisma.agentLog.findMany({
        where: { workspaceId, createdAt: { gte: since } },
        select: { status: true, taskName: true, source: true }
      });
      const total = logs.length;
      if (total === 0) return "  - 近 24 小时内没有任何运行日志记录。";

      const errors = logs.filter(l => l.status === "failed" || l.status === "error").length;
      const success = total - errors;
      const errorRate = ((errors / total) * 100).toFixed(1);

      const errorTasks: Record<string, number> = {};
      logs.forEach(l => {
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
      logs.forEach(l => {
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
    },
    // 内容类型检测：流结束后判定是否为"交付报告"，
    // 由 chat-handler.ts 调用，返回 "delivery-report" 让前端切换渲染组件
    detectContentType: (content: string) => {
      return isDeliveryReportContent(content) ? "delivery-report" : null;
    },
    SSE_DONE: "data: [DONE]\n\n",
  });
}
