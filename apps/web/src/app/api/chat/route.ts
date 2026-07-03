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
import { prisma } from "@/lib/prisma";
import { parseGitHubUrl, fetchGitHubRepoContents, fetchExternalUrl, searchDuckDuckGo, fetchGitHubRawFallback } from "@/lib/server/connectors/github-connector";

export const runtime = "nodejs";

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
                // 均失败了，作为系统指引附加进上下文发给 AI 告知，绝不 throw 抛出崩溃
                const rawErrMsg = apiErr instanceof Error ? apiErr.message : String(apiErr);
                contextInjectText += `\n\n【系统拉取 GitHub 链接失败】：${rawErrMsg}。匿名访问额度可能已超限，请在输入框左下角点击【+】->【添加连接器】或前往【智慧大脑】连接器中枢完成 GitHub Token 配置授权，以获得每小时 5000 次的高频访问额度。\n`;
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
              // 如果搜索引擎也失败，则降级为原来的背景知识与复制提示
              contextInjectText += `\n\n【系统拉取网页内容失败】：${rawErrMsg}。提示：如果该网站是关于 AI、智能体编排（如 creao.ai 或是 agent.creao.ai），你可以使用你已有的行业宏观背景知识为用户提供具有针对性的分析解释和预测（例如介绍 Creao.ai 是一个 AI 智能体开发、外贸数字员工工作流编排与托管系统），并极其礼貌体贴地提示用户可手动拷贝该网页上的正文文本粘贴在对话框内，以便进行更准确细致的深度分析与代码解读。`;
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

  return createSseResponse({ ...p, workspaceId: ctx.workspaceId, industryId: ctx.industryId }, {
    openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
    loadPrompt: (id: any, k: any) => loadIndustryPrompt(id, k),
    loadGovernance: () => getGovernanceClause(),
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
    SSE_DONE: "data: [DONE]\n\n",
  });
}
