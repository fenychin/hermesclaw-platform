"use client";

import { toast } from "sonner";
import type { SearchModeValue } from "@/components/pages/new/search-popover";

/**
 * 搜索 → 对话 移交共享链路（G1/G2 修复）
 *
 * 统一 page-client 与 project-chat 双份复制的搜索后续对话逻辑：
 *   /api/search/dispatch → 审批拦截 → 轮询 status → 拼 evidenceBlock → /api/chat
 *
 * 数据链闭环原则：
 *   - 后续对话必须使用 dispatch 返回的真实 SearchTask taskId（禁止再生成
 *     `search-task-<random>` 假 ID），使 chat.started / chat.completed /
 *     ExecutionEvent 审计可直接关联到 SearchTask 记录。
 *   - workflowRunId 透传 dispatch 返回值；独立搜索任务为 null 时传 undefined，
 *     由服务端统一合成并记录 originalTaskId（禁止前端伪造 `run-<random>`）。
 */

export type SearchChatFrontendPrimary = "search" | "deep_research";

export interface SearchChatHandoffPayload {
  /** 拼接 evidence 后的最终 content */
  content: string;
  /** 拼接搜索提示后的 systemPrompt */
  systemPrompt: string;
  /** 真实 SearchTask taskId */
  taskId: string;
  /** dispatch 返回的 workflowRunId（独立搜索任务为 undefined） */
  workflowRunId?: string;
  frontendPrimary: SearchChatFrontendPrimary;
}

export interface RunSearchChatHandoffOptions {
  /** 用户原始查询 */
  query: string;
  searchMode: SearchModeValue;
  /** 调用方已有的 pendingSystemPrompt（可选） */
  baseSystemPrompt?: string | null;
  /** 审批跳转实现（page-client: router.push；project-chat: location.assign） */
  navigateToApproval: (checkpointId: string) => void;
  /** 调用方扩展注入 content（如 project-chat 追加优先连接） */
  extendContent?: (injected: string) => string;
  /** 调用方扩展 systemPrompt（如 project-chat 追加绑定技能） */
  extendSystemPrompt?: (systemPrompt: string) => string;
  /** 发送对话（调用方封装自己的 sendMessage，可附带 projectId/projectContext 等） */
  sendChat: (payload: SearchChatHandoffPayload) => void;
}

export interface SearchChatHandoffResult {
  ok: boolean;
  /** 派发成功的真实 SearchTask taskId（失败时为 undefined） */
  taskId?: string;
}

const SEARCH_FRONTEND_PRIMARY_VALUES = [
  "search",
  "deep_research",
  "model_committee",
  "step_by_step",
] as const;
type SearchFrontendPrimaryLiteral = (typeof SEARCH_FRONTEND_PRIMARY_VALUES)[number];

function toFrontendPrimary(p: string): SearchFrontendPrimaryLiteral {
  return (SEARCH_FRONTEND_PRIMARY_VALUES as readonly string[]).includes(p)
    ? (p as SearchFrontendPrimaryLiteral)
    : "search";
}

/** evidence 注入预算（与 chat/route.ts 9500 留余量） */
const INJECT_BUDGET = 9_000;
const POLL_MAX_ATTEMPTS = 20; // 60s 上限
const POLL_INTERVAL_MS = 3_000;

export async function runSearchChatHandoff(
  options: RunSearchChatHandoffOptions,
): Promise<SearchChatHandoffResult> {
  const {
    query,
    searchMode,
    baseSystemPrompt,
    navigateToApproval,
    extendContent,
    extendSystemPrompt,
    sendChat,
  } = options;

  const traceId = crypto.randomUUID();
  const dispatchToastId = toast.loading("正在派发联网搜索任务…");

  try {
    // 1. 派发搜索任务
    const dispatchRes = await fetch("/api/search/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        mode: searchMode.fine || undefined,
        depth: searchMode.depth,
        frontendPrimary: toFrontendPrimary(searchMode.primary),
        traceId,
        // workflowRunId 不传：独立搜索任务无需父工作流（dispatch-core 允许 null）
      }),
    });

    const json = await dispatchRes.json();
    if (!dispatchRes.ok || !json.success || !json.data) {
      toast.dismiss(dispatchToastId);
      toast.error("搜索任务派发失败", {
        description: json.error || `派发失败 (HTTP ${dispatchRes.status})`,
      });
      return { ok: false };
    }

    const { taskId, workflowRunId, policy, approvalCheckpointId } = json.data as {
      taskId: string;
      workflowRunId?: string | null;
      policy: { riskLevel: string; requiresApproval: boolean };
      approvalCheckpointId?: string;
    };

    // 2. 高风险审批降级：不再阻断对话，改为提示 + 降级走 quick search
    //    原行为：弹 toast 引导用户去审批中心 → return，对话被截断
    //    新行为：弹 toast 告知已降级为快速搜索 → 继续走后续 quick search + 对话流
    //    用户仍可点击"前往审批"补全审批流程（提升搜索深度），但对话不再被阻断
    if (policy.requiresApproval) {
      toast.dismiss(dispatchToastId);
      toast.info("已降级为快速搜索", {
        description: `风险等级 ${policy.riskLevel}，跳过审批直接执行轻量搜索。点击前往审批可提升搜索深度。`,
        duration: 6000,
        action: approvalCheckpointId
          ? { label: "前往审批", onClick: () => navigateToApproval(approvalCheckpointId) }
          : undefined,
      });
      // 不 return，继续走 quick search + status 轮询路径（降级搜索深度）
    }

    // 3. 同时执行快速搜索（获取真实搜索摘要）和轮询 status（保留审计链路）
    // quick search 返回含 snippet 的搜索结果，弥补 executeSearchTask 只返回 URL 的缺口
    const quickSearchPromise = fetch("/api/search/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    }).then((res) => res.json()).catch(() => null);

    let finalStatus: string | null = null;
    let finalSourceUrls: string[] = [];
    let finalRiskLevel: string | null = policy.riskLevel;
    let lastError: string | null = null;

    for (let i = 0; i < POLL_MAX_ATTEMPTS; i += 1) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      try {
        const statusRes = await fetch(`/api/search/status/${encodeURIComponent(taskId)}`);
        if (!statusRes.ok) continue;
        const statusJson = await statusRes.json();
        if (!statusJson.success || !statusJson.data) continue;
        const d = statusJson.data;
        finalStatus = d.executionStatus;
        finalSourceUrls = d.evidencePackLinks?.sourceUrls ?? [];
        finalRiskLevel = d.riskLevel ?? finalRiskLevel;
        if (finalStatus === "completed" || finalStatus === "succeeded") break;
        if (finalStatus === "failed" || finalStatus === "cancelled") {
          lastError = d.executionSummary?.lastErrorMessage ?? "搜索执行失败";
          break;
        }
      } catch {
        // 单次轮询失败忽略，继续下一轮
      }
    }

    // 等待快速搜索结果（不阻塞 status 轮询，两者并行）
    const quickResult = await quickSearchPromise;
    const quickResults: Array<{ title: string; url: string; snippet: string; engine: string }> =
      quickResult?.success ? quickResult.data.results : [];
    const quickFormattedText: string = quickResult?.success ? quickResult.data.formattedText : "";

    // 4. 拼装注入 content
    // 如果快速搜索有结果，使用含 snippet 的格式化文本；否则回退到原有的 URL 列表格式
    if (finalStatus !== "completed" && finalStatus !== "succeeded" && quickResults.length === 0) {
      toast.dismiss(dispatchToastId);
      toast.error("联网搜索未完成", {
        description: lastError || "等待搜索结果超时，请稍后重试。",
      });
      return { ok: false, taskId };
    }

    toast.dismiss(dispatchToastId);
    toast.success("联网搜索完成，正在生成回答");

    let evidenceBlock: string;
    if (quickResults.length > 0) {
      // 使用含真实搜索摘要的格式化文本
      evidenceBlock = [
        "\n\n[系统提示：联网搜索结果]",
        `【用户查询】: ${query}`,
        `【任务 ID】: ${taskId}`,
        `【风险等级】: ${finalRiskLevel ?? "L2"}`,
        `【搜索引擎】: ${quickResult.data.enginesUsed.join(", ")}`,
        `【搜索结果】 (${quickResults.length} 条):`,
        quickFormattedText,
      ].join("\n");
    } else {
      // 回退：只有 URL 列表（executeSearchTask 的结果）
      evidenceBlock = [
        "\n\n[系统提示：联网搜索结果]",
        `【用户查询】: ${query}`,
        `【任务 ID】: ${taskId}`,
        `【风险等级】: ${finalRiskLevel ?? "L2"}`,
        `【命中来源】: ${finalSourceUrls.length > 0 ? finalSourceUrls.join(", ") : "（无）"}`,
      ].join("\n");
    }

    const truncated =
      evidenceBlock.length > INJECT_BUDGET
        ? evidenceBlock.substring(0, INJECT_BUDGET) + "\n…（已截断）"
        : evidenceBlock;
    const injected = `${query}${truncated}`;

    // 5. 走对话流 —— 使用真实 SearchTask taskId / dispatch workflowRunId（数据链闭环）
    const basePrompt = baseSystemPrompt
      ? `${baseSystemPrompt}\n\n用户已在前置环节通过联网搜索拉取到上述真实数据，请基于真实数据回答。`
      : "用户已在前置环节通过联网搜索拉取到上述真实数据，请基于真实数据回答。";

    sendChat({
      content: extendContent ? extendContent(injected) : injected,
      systemPrompt: extendSystemPrompt ? extendSystemPrompt(basePrompt) : basePrompt,
      taskId,
      workflowRunId: workflowRunId ?? undefined,
      frontendPrimary: searchMode.primary === "deep_research" ? "deep_research" : "search",
    });

    return { ok: true, taskId };
  } catch (err) {
    toast.dismiss(dispatchToastId);
    toast.error("联网搜索失败", {
      description: err instanceof Error ? err.message : String(err),
    });
    return { ok: false };
  }
}
