"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams, useParams } from "next/navigation";
import { CommandBox } from "@/components/pages/new/command-box";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { ConversationArea } from "@/components/pages/new/conversation-area";
import { useChat } from "@/hooks/useChat";
import { SELECTABLE_MODELS } from "@/config/models";
import { useUiStore } from "@/stores/ui-store";
import { ModelSelectorInline } from "@/components/workspace/ModelSelectorInline";
import { useModelPreference } from "@/hooks/use-model-preference";
import { useProjectContext } from "@/hooks/use-project-context";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  PanelLeftOpen,
  PanelLeftClose,
  PanelRightOpen,
  PanelRightClose,
} from "lucide-react";



/**
 * 项目空间对话组件
 * —— 复用 CommandBox + useChat + ConversationArea，与 /new 页面保持一致
 * —— 支持 ?load=conversationId 自动加载从 /new 关联的对话
 */
export function ProjectChat({
  leftCollapsed,
  setLeftCollapsed,
  rightCollapsed,
  setRightCollapsed,
}: {
  leftCollapsed?: boolean;
  setLeftCollapsed?: (c: boolean) => void;
  rightCollapsed?: boolean;
  setRightCollapsed?: (c: boolean) => void;
}) {
  return (
    <Suspense fallback={null}>
      <ProjectChatInner
        leftCollapsed={leftCollapsed}
        setLeftCollapsed={setLeftCollapsed}
        rightCollapsed={rightCollapsed}
        setRightCollapsed={setRightCollapsed}
      />
    </Suspense>
  );
}

function ProjectChatInner({
  leftCollapsed = false,
  setLeftCollapsed,
  rightCollapsed = false,
  setRightCollapsed,
}: {
  leftCollapsed?: boolean;
  setLeftCollapsed?: (c: boolean) => void;
  rightCollapsed?: boolean;
  setRightCollapsed?: (c: boolean) => void;
}) {
  const params = useParams();
  const projectId = params?.id as string;
  const { context } = useProjectContext(projectId);
  const { instruction, files, skills, connections } = context;

  const {
    messages,
    isStreaming,
    streamingContent,
    error,
    conversationId,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    currentTrace,
  } = useChat();

  const input = useUiStore((s) => s.newTopicInput);
  const setInput = useUiStore((s) => s.setNewTopicInput);
  const pendingSystemPrompt = useUiStore((s) => s.newTopicPendingSystemPrompt);
  const clearNewTopicInput = useUiStore((s) => s.clearNewTopicInput);
  const storeSetModelId = useUiStore((s) => s.setNewTopicModelId);

  // 模型选择偏好 Hook（localStorage 恢复 + 持久化，同步到 Zustand ui-store）
  const { selectedModelId, handleModelChange, getApiModelId } = useModelPreference(
    storeSetModelId,
  );

  // 从 /new 跳转时通过 ?load=conversationId 自动加载关联对话，并传入 projectId 执行自动转存
  const searchParams = useSearchParams();
  const loadId = searchParams.get("load");
  const prevLoadIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (loadId) {
      loadConversation(loadId, projectId);
    } else if (prevLoadIdRef.current !== null) {
      // 只有当之前加载了历史对话，且现在的 loadId 被清空（用户点击了开启新对话）时，才重置对话状态
      clearMessages();
    }
    prevLoadIdRef.current = loadId;
  }, [loadId, loadConversation, projectId, clearMessages]);

  // 1. 构建该项目的系统级上下文 (Project Context) —— 打通右侧配置面板
  // 抽到 useMemo 让 handleSend 和 handleSearchSend 都能读取（避免重复字符串拼接）
  const projectContextPrompt = useMemo(() => {
    let s = `你目前正在协助用户处理该项目。以下是当前项目的配置和上下文信息，它是指导你本次会话的最高规则与规范：\n`;
    if (instruction?.content) s += `【项目指令】\n${instruction.content}\n\n`;
    if (files && files.length > 0) {
      s += `【项目文件】\n`;
      for (const f of files) {
        s += `--- ${f.name} (大小: ${f.size}B, 类型: ${f.type}) ---\n`;
        if (f.content) {
          s += `${f.content}\n`;
        } else {
          s += `（文件内容尚未提取或无法提取）\n`;
        }
        s += `\n`;
      }
    }
    if (skills && skills.length > 0) s += `【绑定技能】\n${skills.map((sk) => `- ${sk.name}: ${sk.description}`).join("\n")}\n\n`;
    if (connections && connections.length > 0) s += `【优先连接】\n${connections.map((c) => `- ${c.title} (${c.url})`).join("\n")}\n\n`;
    return s;
  }, [instruction, files, skills, connections]);

  const handleSend = useCallback((finalPrompt?: string, filesContextForSystem?: string) => {
    const activePrompt = typeof finalPrompt === "string" ? finalPrompt : input.trim();
    if (!activePrompt || isStreaming) return;
    const apiModelId = getApiModelId();

    // 解析输入中的 @智能体、#项目、/命令（与 /new 页面一致）
    const agentMentions = activePrompt.match(/@(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const projectRefs = activePrompt.match(/#(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const slashCommands = activePrompt.match(/\/ft-\S+/g) ?? [];

    // 2. 构建增强的 system prompt（合并命令、智能体上下文、项目引用）
    // 注：项目上下文（projectContextPrompt）通过 projectContext 参数传递，不再走 systemPrompt
    // （systemPrompt 在后端会被 chatPromptKey 覆盖，见 /api/chat/route.ts）
    let enhancedSystemPrompt = "";
    if (pendingSystemPrompt) {
      enhancedSystemPrompt += `${pendingSystemPrompt}\n\n`;
    }
    if (slashCommands.length > 0) {
      enhancedSystemPrompt += `用户触发了以下技能命令: ${slashCommands.join(", ")}。请按对应技能的职责处理请求。\n\n`;
    }
    if (agentMentions.length > 0) {
      enhancedSystemPrompt += `用户 @提及了以下智能体: ${agentMentions.join(", ")}。请以协作模式与这些智能体配合。\n\n`;
    }
    if (projectRefs.length > 0) {
      enhancedSystemPrompt += `用户引用了以下项目空间: ${projectRefs.join(", ")}。请将结果关联至对应项目。\n\n`;
    }

    // Fix 4: 技能真正生效 — 绑定技能注入为可调用指令，明确告知模型使用方式
    if (skills && skills.length > 0) {
      enhancedSystemPrompt += `\n【项目绑定技能 — 以下技能可直接调用】\n${skills.map((sk) => `- /${sk.name}：${sk.description}`).join("\n")}\n`;
      enhancedSystemPrompt += `当用户需求与上述技能匹配时，请主动建议用户使用 /技能名 触发，或在回答中按技能职责进行处理。\n\n`;
    }

    // Fix 2: 智能截断 — projectContext 后端限制 50,000 字符，前端预留安全余量
    const PROJECT_CONTEXT_MAX = 45_000;
    // Fix 3: 合并输入框上传文件内容（之前被静默丢弃）到项目上下文首部
    let finalProjectContext = projectContextPrompt;
    if (filesContextForSystem) {
      finalProjectContext = `【本次会话上传的临时文件】\n${filesContextForSystem}\n\n` + finalProjectContext;
    }
    if (finalProjectContext.length > PROJECT_CONTEXT_MAX) {
      // 截断策略：从末尾开始截断（优先保留：指令 > 本次上传 > 项目文件 > 技能 > 连接）
      const trimmed = finalProjectContext.substring(0, PROJECT_CONTEXT_MAX);
      const lastBoundary = Math.max(
        trimmed.lastIndexOf("\n\n"),
        trimmed.lastIndexOf("\n"),
      );
      finalProjectContext = trimmed.substring(0, lastBoundary > 0 ? lastBoundary : PROJECT_CONTEXT_MAX);
      finalProjectContext += `\n\n…（项目上下文已截断，原长 ${finalProjectContext.length + (finalProjectContext.length - trimmed.length)} 字符。建议精简项目文件或指令后重试）`;
    }

    // Fix 4: 优先连接真正生效 — 追加到用户消息，让服务端 injectExternalContext 自动抓取
    let finalUserPrompt = activePrompt;
    if (connections && connections.length > 0) {
      const validConns = connections.filter(c => c.url && c.url !== "https://" && c.url !== "https://example.com");
      if (validConns.length > 0) {
        finalUserPrompt = `${activePrompt}\n\n[项目优先连接 — 系统已自动读取以下链接内容作为参考]\n${validConns.map(c => c.url).join("\n")}`;
      }
    }

    // 调用 useChat sendMessage 并透传 projectId + projectContext
    sendMessage(finalUserPrompt, enhancedSystemPrompt || undefined, apiModelId, undefined, undefined, projectId, undefined, finalProjectContext);
    clearNewTopicInput();
  }, [
    input,
    isStreaming,
    sendMessage,
    pendingSystemPrompt,
    getApiModelId,
    clearNewTopicInput,
    projectContextPrompt,
    projectId,
    skills,
    connections,
  ]);

  /**
   * 联网搜索模式发送（与 /new 页面 handleSearchSend 等价，额外透传 projectId）
   * —— 先派发 /api/search/dispatch → 轮询 status → 注入结果 → 走对话
   */
  const handleSearchSend = useCallback(
    async (finalPrompt: string, searchMode: SearchModeValue) => {
      if (!finalPrompt.trim() || isStreaming) return;
      const apiModelId = getApiModelId();
      const traceId = crypto.randomUUID();
      const dispatchToastId = toast.loading("正在派发联网搜索任务…");

      try {
        const dispatchRes = await fetch("/api/search/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: finalPrompt,
            mode: searchMode.fine || undefined,
            depth: searchMode.depth,
            frontendPrimary:
              (["search", "deep_research", "model_committee", "step_by_step"] as const).includes(
                searchMode.primary as "search" | "deep_research" | "model_committee" | "step_by_step",
              )
                ? searchMode.primary
                : "search",
            traceId,
          }),
        });
        const json = await dispatchRes.json();
        if (!dispatchRes.ok || !json.success || !json.data) {
          toast.dismiss(dispatchToastId);
          toast.error("搜索任务派发失败", {
            description: json.error || `派发失败 (HTTP ${dispatchRes.status})`,
          });
          return;
        }
        const { taskId, policy, approvalCheckpointId } = json.data as {
          taskId: string;
          policy: { riskLevel: string; requiresApproval: boolean };
          approvalCheckpointId?: string;
        };

        if (policy.requiresApproval) {
          toast.dismiss(dispatchToastId);
          toast.warning("该搜索任务需要您审批", {
            description: `风险等级 ${policy.riskLevel}，请前往审批中心授权。`,
            action: approvalCheckpointId
              ? { label: "前往审批", onClick: () => window.location.assign(`/approvals/${approvalCheckpointId}`) }
              : undefined,
          });
          return;
        }

        // 轮询 status
        const maxAttempts = 20;
        const pollIntervalMs = 3_000;
        let finalStatus: string | null = null;
        let finalSourceUrls: string[] = [];
        let finalRiskLevel: string | null = policy.riskLevel;
        let lastError: string | null = null;

        for (let i = 0; i < maxAttempts; i += 1) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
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
            // ignore single poll failure
          }
        }

        if (finalStatus !== "completed" && finalStatus !== "succeeded") {
          toast.dismiss(dispatchToastId);
          toast.error("联网搜索未完成", {
            description: lastError || "等待搜索结果超时，请稍后重试。",
          });
          return;
        }

        toast.dismiss(dispatchToastId);
        toast.success("联网搜索完成，正在生成回答");

        const evidenceBlock = [
          "\n\n[系统提示：联网搜索结果]",
          `【用户查询】: ${finalPrompt}`,
          `【任务 ID】: ${taskId}`,
          `【风险等级】: ${finalRiskLevel ?? "L2"}`,
          `【命中来源】: ${finalSourceUrls.length > 0 ? finalSourceUrls.join(", ") : "（无）"}`,
        ].join("\n");

        const INJECT_BUDGET = 9_000;
        const truncated = evidenceBlock.length > INJECT_BUDGET
          ? evidenceBlock.substring(0, INJECT_BUDGET) + "\n…（已截断）"
          : evidenceBlock;
        const injected = `${finalPrompt}${truncated}`;

        let searchSystemPrompt =
          (pendingSystemPrompt ? `${pendingSystemPrompt}\n\n` : "") +
          "用户已在前置环节通过联网搜索拉取到上述真实数据，请基于真实数据回答。";

        // Fix 4: 技能注入 — 搜索路径同样告知模型可用技能
        if (skills && skills.length > 0) {
          searchSystemPrompt += `\n\n【项目绑定技能 — 可调用指令】\n${skills.map((sk) => `- /${sk.name}：${sk.description}`).join("\n")}`;
        }

        const searchTaskId = `search-task-${crypto.randomUUID()}`;
        const searchWorkflowRunId = `run-${crypto.randomUUID()}`;
        const chatFrontendPrimary: "search" | "deep_research" =
          searchMode.primary === "deep_research" ? "deep_research" : "search";

        // Fix 2: 搜索路径同样对 projectContext 做智能截断
        const SEARCH_CONTEXT_MAX = 40_000;
        let searchProjectContext = projectContextPrompt;
        if (searchProjectContext.length > SEARCH_CONTEXT_MAX) {
          const trimmed2 = searchProjectContext.substring(0, SEARCH_CONTEXT_MAX);
          const lastBoundary2 = Math.max(trimmed2.lastIndexOf("\n\n"), trimmed2.lastIndexOf("\n"));
          searchProjectContext = trimmed2.substring(0, lastBoundary2 > 0 ? lastBoundary2 : SEARCH_CONTEXT_MAX);
          searchProjectContext += `\n\n…（项目上下文已截断，原长超出限制。建议精简项目文件或指令后重试）`;
        }

        // Fix 4: 优先连接注入 — 搜索路径追加连接 URL 到注入消息
        let searchInjected = injected;
        if (connections && connections.length > 0) {
          const validConns2 = connections.filter(c => c.url && c.url !== "https://" && c.url !== "https://example.com");
          if (validConns2.length > 0) {
            searchInjected = `${injected}\n\n[项目优先连接]\n${validConns2.map(c => c.url).join("\n")}`;
          }
        }

        sendMessage(
          searchInjected,
          searchSystemPrompt,
          apiModelId,
          searchTaskId,
          searchWorkflowRunId,
          projectId,
          chatFrontendPrimary,
          searchProjectContext,
        );
        clearNewTopicInput();
      } catch (err) {
        toast.dismiss(dispatchToastId);
        toast.error("联网搜索失败", {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [isStreaming, getApiModelId, sendMessage, pendingSystemPrompt, clearNewTopicInput, projectId, projectContextPrompt, skills, connections],
  );

  const hasMessages = messages.length > 0;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto relative bg-background">
      {/* 顶部操作控制栏（常驻） — 修复 v3.44.03-dev：移除 backdrop-blur
          避免 sticky 元素 + backdrop-filter 合成层 hit-test 错位 bug。
          修复 v3.44.05-dev：移除 border-b（用户反馈线框干扰视觉），
          视觉分层仅靠 bg-background/90 半透明背景。
          注：底部 sticky 输入框 line 322 仍保留 border-t，因为输入框
          本身没有 bg-card 边框，需要 border-t 与对话历史分层。 */}
      <div className="sticky top-0 flex justify-between items-center px-4 md:px-8 py-3 bg-background/90 z-20 shrink-0">
        {/* 左侧：折叠按钮 + 模型选择器 */}
        <div className="flex items-center gap-2">
          {setLeftCollapsed && (
            <button
              onClick={() => setLeftCollapsed(!leftCollapsed)}
              className="p-1.5 rounded-xl border border-border/30 bg-background hover:bg-accent text-hint hover:text-foreground shadow-2xs transition-all duration-150 active:scale-95 cursor-pointer flex items-center justify-center"
              title={leftCollapsed ? "展开会话列表" : "收起会话列表"}
            >
              {leftCollapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            </button>
          )}
          <ModelSelectorInline
            value={selectedModelId}
            onChange={handleModelChange}
            disabled={isStreaming}
          />
        </div>

        {/* 右侧：折叠按钮 */}
        {setRightCollapsed && (
          <button
            onClick={() => setRightCollapsed(!rightCollapsed)}
            className="p-1.5 rounded-xl border border-border/30 bg-background hover:bg-accent text-hint hover:text-foreground shadow-2xs transition-all duration-150 active:scale-95 cursor-pointer flex items-center justify-center"
            title={rightCollapsed ? "展开项目配置" : "收起项目配置"}
          >
            {rightCollapsed ? <PanelRightOpen className="size-4" /> : <PanelRightClose className="size-4" />}
          </button>
        )}
      </div>

      {/* 对话历史 — 移除内部滚动，改为由外层容器滚动 */}
      {hasMessages && (
        <div className="flex-1 px-4 md:px-8 pt-6 pb-2">
          <div className="max-w-2xl mx-auto">
            <ConversationArea
              messages={messages}
              isStreaming={isStreaming}
              streamingContent={streamingContent}
              currentTrace={currentTrace}
              conversationId={conversationId}
              onClearMessages={clearMessages}
              onEditMessage={setInput}
            />
          </div>
        </div>
      )}

      {/* 空状态引导 */}
      {!hasMessages && (
        <div className="flex-1 flex flex-col items-center justify-center px-4 md:px-8">
          <div className="w-full max-w-2xl text-center space-y-3">
            <div className="size-12 rounded-xl bg-primary/10 flex items-center justify-center mx-auto">
              <span className="text-primary text-sm font-bold">H</span>
            </div>
            <p className="text-foreground text-sm font-semibold">
              在此项目空间开始会话
            </p>
            <p className="text-muted-foreground text-xs max-w-[280px] mx-auto leading-relaxed">
              下方输入框与【新话题】完全一致，支持文件上传、语音、URL 解析、@智能体、#项目、/命令。
            </p>
          </div>
        </div>
      )}

      {/* 输入框 — 固定在底部，与 /new 完全一致
          修复 v3.44.03-dev：移除 `backdrop-blur`，避免 sticky 元素
          + backdrop-filter 已知 CSS bug（sticky 合成层 hit-test 错位，
          工具栏底部 8-16px 区域点击穿透）。
          修复 v3.44.05-dev：移除 border-t（用户反馈线框干扰视觉），
          视觉分层由 CommandBox 自身 bg-card rounded-2xl border 提供。 */}
      <div
        className={cn(
          "px-4 md:px-8 w-full",
          hasMessages
            ? "sticky bottom-0 shrink-0 pb-6 pt-2 bg-background/90 z-10"
            : "shrink-0 pb-4 pt-2",
        )}
      >
        <div className="max-w-2xl mx-auto">
          <CommandBox
            value={input}
            onChange={setInput}
            onSubmit={handleSend}
            onSearchSubmit={handleSearchSend}
            onStop={stopStreaming}
            isStreaming={isStreaming}
            error={error}
          />
        </div>
      </div>
    </div>
  );
}
