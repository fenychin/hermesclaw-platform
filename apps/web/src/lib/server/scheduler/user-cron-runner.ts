/**
 * 用户级定时任务调度执行器（M11.3 Phase 2 v3.43.00-dev）
 *
 * 三域归属：OpenClaw Execution Runtime
 * —— 本模块负责「按 cron 表达式触发用户级定时任务」，
 *    属于执行面，不承担策略决策（属 Hermes Control Kernel）。
 *
 * 治理依据：
 *   - AGENTS.md §3.6 v3.43.00-dev：Serverless 超时统一委托给 Cron 巡检补偿器
 *   - AGENTS.md §3.5.1 v3.28.00-dev：workflowRunId 必须为顶层字段
 *   - AGENTS.md §6.2：schedule.execution.* 审计动作
 *
 * 调用入口：
 *   - 系统级 Cron：/api/cron/user-cron-tick（每分钟由 Vercel/阿里云 Cron 触发）
 *   - 手动触发：/api/schedules/[id]/trigger（需 RBAC MEMBER + 二次确认）
 *
 * 执行流程（每 tick）：
 *   1. SELECT 全部 enabled && (nextRunAt <= now || nextRunAt is null) 的 UserSchedule
 *   2. 对每条：
 *      a. INSERT ScheduleExecution(status=pending, triggerType=cron)
 *      b. 标记 status=running + 更新 schedule.lastRunAt
 *      c. 调用 workflow runtime（若有 targetWorkflowTemplateId）或仅记录
 *      d. 成功 → status=success + 更新 schedule.nextRunAt（下次 cron 触发时间）
 *      e. 失败 → status=failed + errorMessage
 *      f. 审计：schedule.execution.started / completed / failed
 *
 * 安全约束：
 *   - 单 tick 最大执行数限制（MAX_TASKS_PER_TICK=50），防雪崩
 *   - 单任务执行超时 30s（Serverless 友好）
 *   - cron 表达式解析失败 → 标记 skipped，不阻塞其他任务
 */

import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { logger } from "@/lib/logger";
import { callDeepSeekText } from "@/lib/server/llm-provider";
import { findTemplate } from "@/lib/server/scheduler/automation-templates";
// T-R3 修复：cron 解析复用 cron-utils 共享实现，消除本文件的双份解析器副本
import { parseCronExpression } from "@/lib/server/scheduler/cron-utils";
import { searchWeb, isTavilyAvailable } from "@orrix/agent-os/adapter";
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine";
import { searchDuckDuckGo } from "@/lib/server/connectors/github-connector";
import { env } from "@/lib/env";

/** 单 tick 最多处理的任务数（防雪崩） */
const MAX_TASKS_PER_TICK = 50;

function extractErrorMessage(err: unknown): string | undefined {
  const msg = (err as { message?: unknown } | null | undefined)?.message;
  return typeof msg === "string" ? msg : undefined;
}

/**
 * Phase R 决议落地（最高指令 — 复用上游能力）：
 * 自动化任务复用会话框【深度研究】同款 Python research-service（planner + execution agents + aggregator 三阶段）。
 * 与会话框 /api/search/deep-research 路由保持同链路,避免双轨维护。
 *
 * 上游服务地址:env.researchServiceUrl (默认 http://localhost:8100)
 * 上游超时:env.researchServiceTimeoutMs（T-R4 统一收敛，此前 330s 硬编码于两处）
 */

interface ResearchServiceResponse {
  topic: string;
  synthesis: string;
  source_urls: string[];
  costs: Record<string, unknown>;
  total_duration_ms: number;
  mode: string;
  degraded: boolean;
  error: string | null;
}

/**
 * 调用上游 Python research-service 执行深度研究。
 *
 * 与 /api/search/deep-research/route.ts 保持完全一致的契约：
 *   POST {researchServiceUrl}/research
 *   body: { query, report_type?, language? }
 *
 * 失败时返回 null,由调用方降级到 multiSearch + LLM 摘要路径。
 */
async function callResearchService(query: string): Promise<ResearchServiceResponse | null> {
  const serviceUrl = env.researchServiceUrl;
  try {
    const res = await fetch(`${serviceUrl}/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        // 自动化场景默认生成研究报告,与会话框默认值对齐
        report_type: "research_report",
        // 跟随查询内容语言,空值让 Python 服务自判
        language: "zh-CN",
      }),
      signal: AbortSignal.timeout(env.researchServiceTimeoutMs),
    });

    if (!res.ok) {
      logger.warn("[user-cron-runner] research-service 返回非 OK", {
        status: res.status,
        statusText: res.statusText,
        serviceUrl,
      });
      return null;
    }

    return (await res.json()) as ResearchServiceResponse;
  } catch (err) {
    // Python 服务不可达是常见情况(本地未启动),降级到 multiSearch
    logger.warn("[user-cron-runner] research-service 不可达,降级到 multiSearch 路径", {
      serviceUrl,
      error: extractErrorMessage(err) ?? "未知错误",
    });
    return null;
  }
}

/**
 * 获取 workspace 中 OWNER 用户的邮箱（任务结果通知首选渠道）。
 *
 * 数据链:UserSchedule.workspaceId → WorkspaceMember(role=OWNER) → User.email
 * 一个 workspace 可能有多个 OWNER,全部发送。
 * 无 OWNER 时返回空数组,调用方跳过邮件发送(不阻塞主流程)。
 */
export async function getWorkspaceOwnerEmails(workspaceId: string): Promise<string[]> {
  try {
    const owners = await prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        role: "OWNER",
      },
      select: {
        user: {
          select: { email: true },
        },
      },
    });
    return owners
      .map((o) => o.user?.email)
      .filter((email): email is string => typeof email === "string" && email.length > 0);
  } catch (err) {
    logger.warn("[user-cron-runner] 获取 workspace owner 邮箱失败", {
      workspaceId,
      error: extractErrorMessage(err) ?? "未知错误",
    });
    return [];
  }
}

/**
 * 发送任务执行结果通知(支持多通道分发)。
 *
 * v3.00.18.04-beta:从原 notifyTaskResultViaEmail 升级为多通道分发,
 * 复用 webhook-alarm-dispatcher 的 dispatchToChannels 能力。
 *
 * 通道列表来自 UserSchedule.notifyChannels(JSON 数组):
 *   - null/undefined → 默认 ["email"](向后兼容第一步行为)
 *   - ["email", "webhook", "feishu", "wecom"] → 多通道并行分发
 *   - [] → 不发送任何通知(用户显式禁用)
 *
 * 复用的上游能力:
 *   - mail-service.sendMail (email 通道)
 *   - WorkspaceSettings.webhookUrl (webhook 通道)
 *   - WorkspaceSettings.feishuWebhookUrl (feishu 通道,未来字段)
 *   - WorkspaceSettings.wecomWebhookUrl (wecom 通道,未来字段)
 *
 * 失败不阻塞主流程,只记日志 + 审计。
 */
export async function notifyTaskResult(params: {
  workspaceId: string;
  taskName: string;
  taskDescription?: string | null;
  status: "success" | "failed";
  output?: string | null;
  errorMessage?: string;
  scheduleId: string;
  executionId: string;
  notifyChannels?: unknown; // UserSchedule.notifyChannels JSON 字段(未解析)
}): Promise<void> {
  const { workspaceId, taskName, taskDescription, status, output, errorMessage, scheduleId, executionId, notifyChannels } = params;

  // 解析通道配置(null/undefined 默认 email)
  const { parseNotifyChannels, createWebhookAlarmDispatcher } = await import("@/lib/server/webhook-alarm-dispatcher");
  const explicitChannels = parseNotifyChannels(notifyChannels);
  if (explicitChannels.length === 0) {
    logger.info("[user-cron-runner] 用户显式禁用通知(notifyChannels=[])", { workspaceId, scheduleId });
    return;
  }

  // v3.00.27 闭环修复：自动化页「通知渠道」条的连接是工作区级投递意图（连接弹窗明确
  // 承诺「已连接飞书，任务结果将推送到你的账号」「已接入 WhatsApp…通知将通过网关推送」），
  // 但分发此前只看每个 schedule 自己的 notifyChannels（模板默认 ["email"]，且连接动作
  // 不回写存量任务）——用户连接了 WhatsApp/飞书后，存量任务永远不分发到新渠道（用户投诉：
  // WhatsApp 已接入但收不到自动化任务）。分发通道改为：显式通道 ∪ 工作区已连接渠道。
  // schedule 显式设为 []（全不选）视为完全禁用通知，上方已提前返回，尊重不并入。
  let channels = explicitChannels;
  try {
    const { ensureLoaded, listBindings } = await import("@/lib/server/notification-channels/store");
    await ensureLoaded(workspaceId);
    const connectedTypes = listBindings(workspaceId)
      .filter((b) => b.status === "connected")
      .map((b) => b.type);
    channels = [...new Set([...explicitChannels, ...connectedTypes])];
  } catch (err) {
    // store 读取失败时保持显式通道，不阻塞通知主流程
    logger.warn("[user-cron-runner] 通知渠道 store 读取失败，回退显式通道", {
      workspaceId,
      scheduleId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const statusLabel = status === "success" ? "执行成功" : "执行失败";
  const subject = `[ORRIX 自动化任务 ${statusLabel}] ${taskName}`;

  // 通知正文(纯文本版,用于 webhook/feishu/wecom)
  const reportBody = status === "success"
    ? (output ?? "(无输出内容)")
    : `错误信息:\n${errorMessage ?? "未知错误"}\n\n任务描述:\n${taskDescription ?? "(无描述)"}`;

  // 邮件 HTML 正文(email 通道专用)
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 720px; margin: 0 auto; padding: 24px;">
      <h2 style="color: ${status === "success" ? "#10b981" : "#ef4444"}; border-bottom: 2px solid ${status === "success" ? "#10b981" : "#ef4444"}; padding-bottom: 8px;">
        自动化任务 ${statusLabel}
      </h2>
      <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold; width: 120px;">任务名称</td><td style="padding: 8px 12px;">${taskName}</td></tr>
        ${taskDescription ? `<tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">任务描述</td><td style="padding: 8px 12px;">${taskDescription}</td></tr>` : ""}
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">执行时间</td><td style="padding: 8px 12px;">${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</td></tr>
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">执行 ID</td><td style="padding: 8px 12px; font-family: monospace; font-size: 12px;">${executionId}</td></tr>
      </table>
      <h3 style="color: #374151; margin-top: 24px;">执行结果</h3>
      <pre style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 16px; white-space: pre-wrap; word-wrap: break-word; font-size: 13px; line-height: 1.6; max-height: 600px; overflow-y: auto;">${reportBody.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #6b7280; font-size: 12px;">
        本邮件由 ORRIX 自动化任务调度器自动发送,请勿直接回复。<br/>
        登录 <a href="${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/workspace/automations" style="color: #6d5ef9;">ORRIX 控制台</a> 查看完整执行历史。
      </p>
    </div>
  `;

  // 移动端摘要 digest(飞书卡片/企微 markdown/通用纯文本),供 IM 渠道社交化排版
  const { buildMobileDigest } = await import("@/lib/server/notification-channels/mobile-digest");
  const digest = buildMobileDigest({
    taskName,
    status,
    output: status === "success" ? output : null,
    errorMessage: status === "failed" ? (errorMessage ?? null) : null,
    timestamp: new Date(),
    detailUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/workspace/automations`,
  });

  // 多通道并行分发
  const dispatcher = createWebhookAlarmDispatcher();
  const results = await dispatcher.dispatchToChannels(
    {
      workspaceId,
      severity: status === "success" ? "low" : "medium",
      title: subject,
      body: reportBody,
      incidentId: `schedule-${scheduleId}-${executionId}`,
      html,
      digest,
    },
    channels,
  );

  const successCount = results.filter((r) => r.delivered).length;
  const failedChannels = results.filter((r) => !r.delivered).map((r) => `${r.channel}:${r.error}`).join(", ");

  logger.info("[user-cron-runner] 任务结果多通道通知完成", {
    scheduleId,
    status,
    channels,
    successCount,
    failedChannels: failedChannels || null,
  });
}

/**
 * 从模板 description/title 中提炼搜索关键词。
 *
 * 当 inputTemplate 中无 topic/searchQuery/keywords 字段时，
 * 从 description 中提取核心搜索词（去除"自动/定期/生成/输出"等动作动词），
 * 避免用整句描述作为搜索词导致搜索引擎无结果。
 */
function extractSearchQueryFromDescription(description: string, title: string): string {
  // 优先用 title（通常更简短、更聚焦）
  const base = title || description;

  // 去除常见动作动词和模板化后缀
  const cleaned = base
    .replace(/自动|定期|定时|生成|输出|汇总|搜集|追踪|监控|扫描|分析|发现|补充|发送|通知|邮件|简报|周报|日报|报告|摘要/g, "")
    .replace(/并.*$/g, "") // 去除"并发送邮件通知"等后缀
    .replace(/[，。、；：]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 如果清理后太短，回退到原始 title
  if (cleaned.length < 3) return title || description;
  return cleaned;
}

/**
 * 剥离创建弹窗追加的挂载标注行（【挂载连接器】/【挂载技能】），
 * 还原用户的纯指令文本（前后端同款语义，避免标注行混入检索词）。
 */
function stripMountLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*【挂载(连接器|技能)】/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 从用户自由指令提炼搜索关键词（自动化「新准快」执行链第一步）。
 * 复用 extractSearchQueryFromDescription 的动作词清洗，并截断到 120 字符内
 * 适配多引擎搜索查询长度。
 */
function deriveSearchQueryFromInstruction(instruction: string): string {
  const cleaned = extractSearchQueryFromDescription(instruction, "");
  return cleaned.length > 120 ? cleaned.slice(0, 120).trim() : cleaned;
}

/**
 * 聚合实时检索（多引擎 → Tavily → DuckDuckGo 三级降级）。
 *
 * v3.00.25 从模板执行路径中抽出共享：模板任务降级路径与自定义指令任务
 * 共用同一检索管线，保证「新建自动化」与模板自动化的执行能力一致（真实性落地）。
 *
 * @returns searchContext（拼好检索结果头的上下文文本）与 searchMode（实际使用的引擎，供日志）
 * @throws 所有引擎均失败时向上抛出，由调用方决定降级方式
 */
async function gatherSearchContext(
  searchQuery: string,
  scheduleId: string,
): Promise<{ searchContext: string; searchMode: string }> {
  try {
    // 多引擎聚合（与会话框普通搜索一致，10 引擎）
    const multiResult = await multiSearch(searchQuery, 10, false);
    return {
      searchMode: `multiSearch(${multiResult.enginesUsed.join("+")})`,
      searchContext: formatMultiSearchResult(multiResult, searchQuery),
    };
  } catch (multiErr) {
    // multiSearch 全部引擎失败 → 降级到 Tavily → DuckDuckGo
    logger.warn("[schedule-executor] multiSearch 全部引擎失败，降级到 Tavily/DDG", {
      scheduleId,
      error: extractErrorMessage(multiErr),
    });

    if (isTavilyAvailable()) {
      try {
        const tavilyResult = await searchWeb({
          query: searchQuery,
          topic: "news",
          days: 1,
          maxResults: 8,
          searchDepth: "basic",
          includeAnswer: true,
          timeoutMs: 15000,
        });
        const items = tavilyResult.results.map((r, i) =>
          `${i + 1}. [${r.title}](${r.url})\n   ${r.content?.slice(0, 200) ?? ""}`
        ).join("\n\n");
        let tavilyContext = `## 搜索结果（${tavilyResult.results.length} 条，来源：Tavily）\n\n${items}`;
        if (tavilyResult.answer) {
          tavilyContext = `## AI 摘要\n${tavilyResult.answer}\n\n${tavilyContext}`;
        }
        return { searchMode: "Tavily", searchContext: tavilyContext };
      } catch (tavilyErr) {
        logger.warn("[schedule-executor] Tavily 也失败，最终降级到 DuckDuckGo", {
          scheduleId,
          error: extractErrorMessage(tavilyErr),
        });
      }
    }

    const ddgRaw = await searchDuckDuckGo(searchQuery);
    return {
      searchMode: "DuckDuckGo",
      searchContext: `## 搜索结果（来源：DuckDuckGo）\n\n${ddgRaw}`,
    };
  }
}

/**
 * 定时任务业务执行核心（v3.00.23 重构：cron 定时与手动触发共用同一实现）。
 *
 * 此前 /api/schedules/[id]/trigger 路由内联了一份旧执行实现（multiSearch(3 引擎) +
 * callLlmText(maxTokens 800)，无 research-service、不读 brandKeywords），与 cron 路径
 * 双轨漂移：手动触发只产出 33 字节兜底文案，而定时路径产出 13KB 完整报告
 * （2026-09-10 用户实测事故）。现抽出本函数，两条入口共用。
 *
 * 执行链（模板路径）：
 *   research-service 深度研究（与会话框【深度研究】同链路）
 *   → 降级 multiSearch(10 引擎) + DeepSeek 合成（maxTokens 4000，防拦腰截断）
 *   → 降级 Tavily → DuckDuckGo
 *   检索词优先级：brandKeywords > 用户自定义指令（与模板 instructionPrompt 不同时）
 *   > inputTemplate.topic/searchQuery/keywords > 模板 description 提炼
 *
 * 执行链（自定义任务路径，v3.00.25 真实性落地）：
 *   指令提炼检索词 → 同款共享检索管线 → DeepSeek 按用户完整指令合成成品内容
 *   （替代旧「仅生成 200 字执行摘要」的空转路径）
 *
 * @returns workflowRunId（启动失败时为 null，降级为记录模式）与 executionOutput
 * @throws 意外错误向上抛出，由调用方的执行级 catch 兜底
 */
export interface ScheduleTaskRef {
  id: string;
  workspaceId: string;
  name: string;
  description?: string | null;
  targetWorkflowTemplateId?: string | null;
  templateId?: string | null;
  brandKeywords?: string | null;
}

export async function executeScheduleTaskBusinessLogic(
  task: ScheduleTaskRef,
  opts: {
    executionId: string;
    triggeredBy: string;
    triggerType: "cron" | "manual";
  },
): Promise<{ workflowRunId: string | null; executionOutput: string | null }> {
  let workflowRunId: string | null = null;
  let executionOutput: string | null = null;

  // Phase 3：始终创建 WorkflowRun（无显式关联时用 auto-schedule-default）
  const resolvedWfId = task.targetWorkflowTemplateId || "auto-schedule-default";
  try {
    const { startWorkflowRun } = await import("@/lib/server/workflow/runtime-engine");
    const run = await startWorkflowRun({
      workflowId: resolvedWfId,
      workspaceId: task.workspaceId,
      triggeredBy: opts.triggeredBy,
      triggerType: opts.triggerType === "cron" ? "scheduled" : "manual",
      inputContext: {
        scheduleId: task.id,
        scheduleName: task.name,
        templateId: task.templateId,
        description: task.description,
      },
    });
    workflowRunId = run?.runId ?? null;
    await prisma.scheduleExecution.update({
      where: { id: opts.executionId },
      data: { workflowRunId },
    }).catch(() => {});
  } catch (wfErr) {
    logger.warn("[schedule-executor] WorkflowRun 启动失败，降级为记录模式", {
      scheduleId: task.id,
      error: extractErrorMessage(wfErr),
    });
  }

  // v3.00.25：模板查不到（如已下线的开发类模板）时降级为自定义指令真实执行路径，
  // 避免存量任务执行产出空输出
  const tpl = task.templateId ? findTemplate(task.templateId) : null;
  if (tpl) {
    // Phase R 决议落地（最高指令 — 复用上游能力）：
    // 自动化任务与会话框【深度研究】同链路 → 优先调用 Python research-service
    // (planner + execution agents + aggregator 三阶段,生成 2000-4000 字研究报告)
    //
    // 失败降级链路（保持原有兜底）:
    //   research-service 不可达 → multiSearch 10 引擎聚合 + LLM 摘要
    //   multiSearch 全失败 → Tavily → DuckDuckGo
    try {
      // v3.00.25 真实性落地：用户在创建弹窗自定义的指令优先于模板默认检索词。
      // 弹窗始终把指令文本写入 UserSchedule.description；当指令与模板
      // instructionPrompt 不同（用户改过）时，以用户指令提炼检索词，保证「配置即执行」。
      const instruction = stripMountLines(task.description ?? "");
      const customizedInstruction =
        instruction.length > 0 && instruction !== (tpl.instructionPrompt ?? "").trim();
      // 检索词优先级:brandKeywords > 用户自定义指令提炼 > topic > searchQuery > keywords > 模板 description 提炼
      //   （v3.00.18.04-beta 根因 #1:品牌舆情模板未配置品牌名 → brandKeywords 兜底）
      const input = tpl.inputTemplate as Record<string, unknown>;
      const searchQuery = (task.brandKeywords && task.brandKeywords.trim().length > 0
            ? task.brandKeywords.trim()
            : null)
        ?? (customizedInstruction ? (deriveSearchQueryFromInstruction(instruction) || null) : null)
        ?? (input?.topic as string)
        ?? (input?.searchQuery as string)
        ?? (input?.keywords as string)
        ?? extractSearchQueryFromDescription(tpl.description ?? "", tpl.title ?? "");

      // Step 1 (优先): 调用上游 Python research-service,与会话框深度研究同链路
      const researchResult = await callResearchService(searchQuery);
      if (researchResult && researchResult.synthesis) {
        // 上游已生成完整 Markdown 报告,直接作为执行输出
        const sourceList = (researchResult.source_urls ?? [])
          .slice(0, 30)
          .map((url, i) => `${i + 1}. ${url}`)
          .join("\n");
        executionOutput = [
          `# ${tpl.title ?? task.name}\n`,
          `> **执行模式**:深度研究(research-service)`,
          `> **耗时**:${Math.round(researchResult.total_duration_ms / 1000)}s`,
          `> **参考来源**:${researchResult.source_urls?.length ?? 0} 个\n`,
          researchResult.synthesis,
          sourceList ? `\n\n## 参考来源\n${sourceList}` : "",
        ].join("\n");
        logger.info("[schedule-executor] research-service 执行成功", {
          scheduleId: task.id,
          durationMs: researchResult.total_duration_ms,
          sourceCount: researchResult.source_urls?.length ?? 0,
          degraded: researchResult.degraded,
        });
      } else {
        // Step 2 (降级): research-service 不可达,走共享检索管线（多引擎 → Tavily → DDG）
        logger.info("[schedule-executor] 降级到 multiSearch 路径", { scheduleId: task.id });
        const { searchContext } = await gatherSearchContext(searchQuery, task.id);

        // LLM 基于真实搜索结果按用户指令合成简报
        const systemPrompt = `你是一个自动化任务执行引擎。基于提供的真实搜索结果，按任务指令生成结构化中文简报。
要求：
- 只基于提供的搜索结果撰写，不编造不存在的信息
- 按任务指令要求的结构与风格组织内容（指令未指明时采用「要点分组 + 每条一句话概括」）
- 每条信息注明来源和链接
- 如果搜索结果为空或不可用，明确标注"搜索不可用"并说明原因`;
        const userPrompt = `执行定时任务「${task.name}」\n\n任务指令：${instruction || tpl.description}\n\n${searchContext}`;
        // maxTokens 4000（2026-09-10）：800 会把分节简报在 token 边界拦腰截断
        // （事故：简报停在「《88 小时，AI」）；放开后正常简报约 1-2k token。
        executionOutput = await callDeepSeekText({
          systemPrompt,
          userPrompt,
          maxTokens: 4000,
        });
      }
      // 不截断输出，保留完整内容供弹窗查看
    } catch (llmErr) {
      logger.warn("[schedule-executor] LLM 调用失败，降级为模板描述", {
        scheduleId: task.id,
        error: extractErrorMessage(llmErr),
      });
      executionOutput = `任务已触发：${tpl.description}`;
    }
  } else {
    // v3.00.25 真实性落地：自定义任务与模板任务同能力 ——
    // 真实检索（多引擎聚合 → Tavily → DDG）+ 按用户完整指令合成成品内容，
    // 替代旧「仅生成 200 字执行摘要」的空转路径（用户配置的指令必须真实执行）。
    try {
      const instruction = stripMountLines(task.description ?? "");
      const searchQuery = (task.brandKeywords && task.brandKeywords.trim().length > 0
            ? task.brandKeywords.trim()
            : null)
        ?? (deriveSearchQueryFromInstruction(instruction) || null)
        ?? task.name;

      let searchContext = "";
      try {
        const gathered = await gatherSearchContext(searchQuery, task.id);
        searchContext = gathered.searchContext;
        logger.info("[schedule-executor] 自定义任务实时检索完成", {
          scheduleId: task.id,
          searchMode: gathered.searchMode,
          searchQuery,
        });
      } catch (searchErr) {
        // 检索全链路不可用：降级为纯指令执行（LLM 明确标注未经联网核实），不阻塞任务
        logger.warn("[schedule-executor] 自定义任务检索不可用，降级为纯指令执行", {
          scheduleId: task.id,
          searchQuery,
          error: extractErrorMessage(searchErr),
        });
      }

      const systemPrompt = `你是一个自动化任务执行引擎。用户预先设定了一条定时任务指令，本次是你的定时执行。
请真实执行该指令：优先基于提供的实时检索资料输出成品结果；资料不足的部分用你的知识谨慎补齐，不得编造具体数据或链接。
输出为面向用户的中文成品内容本身（不是执行计划，不是"我将要去做什么"）。`;
      const userPrompt = `执行定时任务「${task.name}」\n\n任务指令：\n${instruction || task.name}\n\n${
        searchContext
          ? `以下是刚检索到的实时资料：\n\n${searchContext}`
          : "（本次实时检索不可用，请基于你的知识谨慎完成，并在开头注明「本次内容未经联网核实」。）"
      }`;
      executionOutput = await callDeepSeekText({
        systemPrompt,
        userPrompt,
        maxTokens: 4000,
      });
    } catch (llmErr) {
      logger.warn("[schedule-executor] 自定义任务执行失败", {
        scheduleId: task.id,
        error: extractErrorMessage(llmErr),
      });
      executionOutput = `定时任务「${task.name}」本次执行失败：${extractErrorMessage(llmErr) ?? "未知错误"}`;
    }
  }

  return { workflowRunId, executionOutput };
}

/** cron 表达式解析：复用 cron-utils 共享实现（见顶部 import，T-R3 消除双份副本） */

export interface TickResult {
  scanned: number;
  triggered: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

/**
 * 执行一次 cron tick —— 由 /api/cron/user-cron-tick 调用
 *
 * 注意：本函数不抛出异常，所有错误被捕获并记入审计。
 * 返回 TickResult 供调用方写 maintenance.* 审计。
 */
export async function tickUserCronSchedules(now: Date = new Date()): Promise<TickResult> {
  const result: TickResult = {
    scanned: 0,
    triggered: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
  };

  try {
    // 查找所有需要触发的任务
    const dueTasks = await prisma.userSchedule.findMany({
      where: {
        enabled: true,
        OR: [
          { nextRunAt: { lte: now } },
          { nextRunAt: null },
        ],
      },
      take: MAX_TASKS_PER_TICK,
      orderBy: { nextRunAt: "asc" },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        cronExpression: true,
        nextRunAt: true,
        targetWorkflowTemplateId: true,
        templateId: true,
        // v3.00.18.04-beta: 新增字段,用于多通道通知与品牌关键词
        notifyChannels: true,
        brandKeywords: true,
      },
    });

    result.scanned = dueTasks.length;

    // v3.00.18.04-beta: 僵尸执行检测
    // 查找所有 status=running 且 lastHeartbeatAt 过期的 ScheduleExecution,标记为 failed
    // 场景:Vercel Cron 强杀超 300s 的 tick,execution 永远停留 running
    try {
      const zombieTimeoutMs = 600_000; // 10 分钟无心跳视为僵尸
      const zombieThreshold = new Date(now.getTime() - zombieTimeoutMs);
      const zombies = await prisma.scheduleExecution.findMany({
        where: {
          status: "running",
          lastHeartbeatAt: { lt: zombieThreshold },
        },
        take: 20, // 单 tick 最多回收 20 个僵尸,防雪崩
        select: { id: true, scheduleId: true, workspaceId: true, triggeredAt: true },
      });

      for (const zombie of zombies) {
        try {
          await prisma.scheduleExecution.update({
            where: { id: zombie.id },
            data: {
              status: "failed",
              finishedAt: now,
              lastHeartbeatAt: now,
              errorMessage: `心跳超时:超过 ${zombieTimeoutMs / 1000}s 未更新心跳,被 tick 回收`,
            },
          });

          void writeAuditLog({
            actor: "system",
            action: AuditAction.SCHEDULE_EXECUTION_FAILED,
            targetType: "userSchedule",
            targetId: zombie.scheduleId,
            detail: `定时任务执行被标记为僵尸(心跳超 ${zombieTimeoutMs / 1000}s),已自动回收`,
            riskLevel: "medium",
            workspaceId: zombie.workspaceId,
            contextSnapshot: {
              executionId: zombie.id,
              triggeredAt: zombie.triggeredAt.toISOString(),
              recoveredAt: now.toISOString(),
            },
          });

          logger.warn("[user-cron-runner] 回收僵尸执行", {
            executionId: zombie.id,
            scheduleId: zombie.scheduleId,
            triggeredAt: zombie.triggeredAt,
          });
        } catch (recoverErr) {
          logger.warn("[user-cron-runner] 僵尸回收失败", {
            executionId: zombie.id,
            error: extractErrorMessage(recoverErr) ?? "未知错误",
          });
        }
      }

      if (zombies.length > 0) {
        logger.info("[user-cron-runner] 僵尸执行检测完成", { recovered: zombies.length });
      }
    } catch (zombieScanErr) {
      // 僵尸检测失败不影响主 tick 流程
      logger.warn("[user-cron-runner] 僵尸检测扫描失败", {
        error: extractErrorMessage(zombieScanErr) ?? "未知错误",
      });
    }

    // T-R3 修复：dueTasks 由纯串行改为有界并发（默认 4，可经 CRON_TICK_CONCURRENCY 调整）。
    // 单任务最长可跑 330s（research-service 超时），串行 50 任务最坏可阻塞 tick 数小时。
    const CRON_TICK_CONCURRENCY = Math.max(
      1,
      Math.min(Number(process.env.CRON_TICK_CONCURRENCY ?? 4) || 4, 10),
    );
    const taskQueue = [...dueTasks];
    const processDueTask = async (task: (typeof dueTasks)[number]): Promise<void> => {
      // ── 原子认领（P1 修复 2026-10-31：防重叠 tick 双触发）──
      // busybox crond 每分钟起新 tick，上一 tick 的长任务（单任务最长 330s）未完成时，
      // 本 tick 会重扫到同一批 due 任务：无认领机制会导致 execution/审计/业务执行
      // 全量重复（重复外发邮件/IM）。以「扫描时读到的 nextRunAt」为乐观锁做 CAS
      // 认领，仅认领成功的 tick 有权执行；失败路径沿用原语义（nextRunAt 已推进，不重试）。
      const cronParser = parseCronExpression(task.cronExpression);
      if (!cronParser) {
        // cron 表达式无效：无可执行副作用，无双发风险；不推进 nextRunAt（与原实现
        // 一致，每 tick 记一次 skipped 便于运维发现坏表达式）
        try {
          await prisma.scheduleExecution.create({
            data: {
              scheduleId: task.id,
              workspaceId: task.workspaceId,
              status: "skipped",
              triggerType: "cron",
              finishedAt: new Date(),
              errorMessage: `Invalid cron expression: ${task.cronExpression}`,
            },
          });
          result.skipped++;

          void writeAuditLog({
            actor: "system",
            action: AuditAction.SCHEDULE_EXECUTION_SKIPPED,
            targetType: "userSchedule",
            targetId: task.id,
            detail: `定时任务 "${task.name}" 被跳过：cron 表达式无效`,
            riskLevel: "low",
            workspaceId: task.workspaceId,
            contextSnapshot: {
              cronExpression: task.cronExpression,
            },
          });
        } catch (invalidCronErr) {
          logger.warn("[user-cron-runner] 无效 cron 表达式 skipped 记录失败", {
            scheduleId: task.id,
            error: extractErrorMessage(invalidCronErr) ?? "未知错误",
          });
        }
        return;
      }

      // CAS 认领：where 带上扫描值（Date 或 null 皆可精确匹配），值已变 = 已被其他 tick 认领
      const plannedNextRunAt = cronParser.next(now);
      const claim = await prisma.userSchedule.updateMany({
        where: { id: task.id, nextRunAt: task.nextRunAt },
        data: { nextRunAt: plannedNextRunAt, lastRunAt: now },
      });
      if (claim.count === 0) {
        logger.info("[user-cron-runner] 任务已被其他 tick 认领，本 tick 跳过", {
          scheduleId: task.id,
          name: task.name,
        });
        return;
      }

      // execution 声明在 try 外,使 catch 块也能访问(用于失败邮件通知的 executionId)
      let execution: { id: string } | null = null;
      try {
        // 创建执行记录
        // v3.00.18.04-beta: 初始化 lastHeartbeatAt,用于 tick 超时检测僵尸执行
        // （lastRunAt / nextRunAt 已在上方 CAS 认领中一并推进，此处不再单独更新）
        execution = await prisma.scheduleExecution.create({
          data: {
            scheduleId: task.id,
            workspaceId: task.workspaceId,
            status: "running",
            triggerType: "cron",
            lastHeartbeatAt: new Date(),
          },
        });

        result.triggered++;

        // 审计：开始执行
        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_STARTED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 被 cron 触发`,
          riskLevel: "low",
          workspaceId: task.workspaceId,
          contextSnapshot: {
            executionId: execution.id,
            cronExpression: task.cronExpression,
          },
        });

        // Phase 3：始终创建 WorkflowRun + 执行业务逻辑
        // v3.00.23 重构：业务执行抽至 executeScheduleTaskBusinessLogic，与手动触发路由共用
        const { workflowRunId, executionOutput } = await executeScheduleTaskBusinessLogic(
          task,
          { executionId: execution.id, triggeredBy: "system", triggerType: "cron" },
        );

        // 标记成功
        // v3.00.18.04-beta: 同时更新 lastHeartbeatAt,标记执行结束时间
        await prisma.scheduleExecution.update({
          where: { id: execution.id },
          data: {
            status: "success",
            finishedAt: new Date(),
            lastHeartbeatAt: new Date(),
            ...(workflowRunId ? { workflowRunId } : {}),
            ...(executionOutput ? { output: executionOutput } : {}),
          },
        });
        result.succeeded++;

        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_COMPLETED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 执行完成${workflowRunId ? `（WorkflowRun: ${workflowRunId}）` : ""}`,
          riskLevel: "low",
          workspaceId: task.workspaceId,
          contextSnapshot: {
            executionId: execution.id,
            nextRunAt: plannedNextRunAt.toISOString(),
          },
          ...(workflowRunId ? { workflowRunId } : {}),
        });

        // 任务结果多通道通知(v3.00.18.04-beta:复用 webhook-alarm-dispatcher.dispatchToChannels)
        // 通道来自 UserSchedule.notifyChannels,默认 ["email"]
        // fire-and-forget,失败不阻塞主流程(内部已有 try/catch + 日志)
        void notifyTaskResult({
          workspaceId: task.workspaceId,
          taskName: task.name,
          taskDescription: task.description,
          status: "success",
          output: executionOutput,
          scheduleId: task.id,
          executionId: execution.id,
          notifyChannels: task.notifyChannels,
        }).catch((err: unknown) => {
          logger.warn("[user-cron-runner] 多通道通知失败(成功路径)", {
            scheduleId: task.id,
            error: extractErrorMessage(err) ?? "未知错误",
          });
        });
      } catch (err) {
        result.failed++;
        logger.error("[user-cron-runner] 任务执行失败", {
          scheduleId: task.id,
          error: extractErrorMessage(err) ?? "未知错误",
        });

        // v3.00.18.04-beta: 失败时更新 ScheduleExecution 状态为 failed
        // 原代码只写 AuditLog,execution 表会永远停留 running 状态(僵尸执行)
        if (execution) {
          try {
            await prisma.scheduleExecution.update({
              where: { id: execution.id },
              data: {
                status: "failed",
                finishedAt: new Date(),
                lastHeartbeatAt: new Date(),
                errorMessage: extractErrorMessage(err) ?? "未知错误",
              },
            });
          } catch (updateErr) {
            logger.warn("[user-cron-runner] 失败状态更新失败,可能已被超时检测标记", {
              scheduleId: task.id,
              executionId: execution.id,
              error: extractErrorMessage(updateErr) ?? "未知错误",
            });
          }
        }

        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_FAILED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 执行失败：${extractErrorMessage(err) ?? "未知错误"}`,
          riskLevel: "medium",
          workspaceId: task.workspaceId,
        });

        // 失败也发多通道通知(让用户知道任务失败了,便于及时干预)
        void notifyTaskResult({
          workspaceId: task.workspaceId,
          taskName: task.name,
          taskDescription: task.description,
          status: "failed",
          errorMessage: extractErrorMessage(err) ?? "未知错误",
          scheduleId: task.id,
          executionId: execution?.id ?? "unknown",
          notifyChannels: task.notifyChannels,
        }).catch((mailErr: unknown) => {
          logger.warn("[user-cron-runner] 多通道通知失败(失败路径)", {
            scheduleId: task.id,
            error: extractErrorMessage(mailErr) ?? "未知错误",
          });
        });
      }
    };

    // 有界并发 worker 池：每个 worker 依次从队列取任务，直到清空
    await Promise.all(
      Array.from({ length: Math.min(CRON_TICK_CONCURRENCY, taskQueue.length) }, async () => {
        let task = taskQueue.shift();
        while (task) {
          await processDueTask(task);
          task = taskQueue.shift();
        }
      }),
    );
  } catch (err) {
    logger.error("[user-cron-runner] tick 整体失败", {
      error: extractErrorMessage(err) ?? "未知错误",
    });
  }

  return result;
}
