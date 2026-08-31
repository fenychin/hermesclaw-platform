"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useParams } from "next/navigation";
import { CommandBox } from "@/components/pages/new/command-box";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { ConversationArea } from "@/components/pages/new/conversation-area";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { AnimatePresence, motion } from "framer-motion";
import { useChat } from "@/hooks/useChat";
import { SELECTABLE_MODELS } from "@/config/models";
import { useUiStore } from "@/stores/ui-store";
import { useModelPreference } from "@/hooks/use-model-preference";
import { useProjectContext } from "@/hooks/use-project-context";
import { useOpenLiveBrowser } from "@/hooks/use-open-live-browser";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel";
import { cn } from "@/lib/utils";
import { runSearchChatHandoff } from "@/lib/search-chat-handoff";
import { toast } from "sonner";
import { fetchWithWorkspace } from "@/lib/api-client";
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
  // P1-8：instruction/files 不再在前端构造 projectContext，由后端 Context Broker 注入
  // 仅解构 skills/connections 用于 enhancedSystemPrompt 的技能清单与 user message 末尾 URL 追加
  const { skills, connections } = context;

  const {
    messages,
    isStreaming,
    streamingContent,
    streamingReasoning,
    error,
    conversationId,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    currentTrace,
    addAssistantMessage,
    addUserMessage,
  } = useChat();

  // 动态浏览器入口 hook（与 /new 主页面同构，独立调用 openLiveSession + openViewer）
  // owner="project"：浏览器会话归属项目空间页面，不占用主对话框（chat）的浏览器状态
  const { handleOpenLiveBrowser } = useOpenLiveBrowser("project");
  // 动态浏览器面板状态：本页归属的浏览器打开时右侧「项目上下文」面板已被浏览器接管，
  // 顶部折叠按钮隐藏，避免出现无效按钮（与主对话框行为一致）
  const { isOpen: isLiveBrowserOpen, owner: liveBrowserOwner } = useLiveBrowserPanel();
  const isLiveBrowserOwned = isLiveBrowserOpen && liveBrowserOwner === "project";

  // Phase E：持有 handleUpgradeToDeepResearch 的稳定引用，
  // 让 handleSearchSend 在 searchMode.primary === "deep_research" 时能直接委托，
  // 避免 useCallback 之间的顺序依赖。
  const handleUpgradeToDeepResearchRef = useRef<
    (query: string, taskId?: string | null, selectedConnectorIds?: string[]) => void
  >(() => {});

  // Phase UX-10：深度研究动态 spinner 状态
  // deepResearchLoading=true 时在对话区显示旋转的 spinner 气泡
  // deepResearchStage 显示当前阶段（定时器更新，模拟流式信息流）
  const [deepResearchLoading, setDeepResearchLoading] = useState(false);
  const [deepResearchStage, setDeepResearchStage] = useState("");
  const deepResearchTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // B 阶段双速路由：知识增强开关（L1 显式触发，默认关闭）— 与 /new 主对话框一致
  const [deepMode, setDeepMode] = useState(false);
  // 空状态快捷工作流表单选中的卡片（复用 /new 主对话框同一套入口模板）
  const [activeWorkflowKey, setActiveWorkflowKey] = useState<string | null>(null);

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

  // 1. 项目上下文构建已移除（P1-8 清理死参数）
  // 原因：后端 /api/chat/route.ts 已显式设置 `projectContext: undefined`（P0 上下文安全边界），
  // 前端构造的 projectContext 在后端被全部丢弃，造成带宽浪费（每次最多 45KB）与认知负担。
  // 项目上下文经 Context Broker 受控路径注入（R-01 方案 A + P1 扩展），无需前端传递。
  // 4 类资源（指令/文件/技能/优先链接）由后端 projectContextDispatcher 统一检索。
  //
  // 保留 enhancedSystemPrompt 构造（pendingSystemPrompt / 命令 / @提及 / #项目引用 / 技能清单）
  // 这些不依赖 projectContext 字段，仍通过 systemPrompt 参数传递。
  // 注意：systemPrompt 在后端会被 chatPromptKey 覆盖，仅作为 fallback 兜底。

  const handleSend = useCallback((finalPrompt?: string, filesContextForSystem?: string, _selectedConnectorIds?: string[], _images?: unknown[], pluginSkillIds?: string[], selectedSkillIds?: string[]) => {
    const activePrompt = typeof finalPrompt === "string" ? finalPrompt : input.trim();
    if (!activePrompt || isStreaming) return;
    const apiModelId = getApiModelId();

    // 解析输入中的 @智能体、#项目、/命令（与 /new 页面一致）
    const agentMentions = activePrompt.match(/@(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const projectRefs = activePrompt.match(/#(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const slashCommands = activePrompt.match(/\/ft-\S+/g) ?? [];

    // 2. 构建增强的 system prompt（合并命令、智能体上下文、项目引用）
    // P1-8：项目上下文不再通过 projectContext 参数传递，由后端 Context Broker 受控注入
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
    // 注：此 systemPrompt 在后端会被 chatPromptKey 覆盖，仅作为 fallback
    // 真实项目上下文（含技能清单）经 Context Broker projectSkillRetriever 受控注入
    if (skills && skills.length > 0) {
      enhancedSystemPrompt += `\n【项目绑定技能 — 以下技能可直接调用】\n${skills.map((sk) => `- /${sk.name}：${sk.description}`).join("\n")}\n`;
      enhancedSystemPrompt += `当用户需求与上述技能匹配时，请主动建议用户使用 /技能名 触发，或在回答中按技能职责进行处理。\n\n`;
    }

    // 修复（2026-08-04）：恢复临时上传文件内容注入 LLM 上下文
    // P1-8 清理 projectContext 时错误地连 filesContextForSystem 一起忽略，但 Context Broker
    // 的 projectFileRetriever 只查 relatedProjectId = projectId 的文件，对话临时上传的文件无 projectId，
    // 永远不会被注入。现将 filesContextForSystem 拼接到 systemPrompt，确保 LLM 能看到文件内容。
    const finalSystemPrompt = filesContextForSystem
      ? `${enhancedSystemPrompt}\n\n[用户上传的文件内容]\n${filesContextForSystem}`
      : enhancedSystemPrompt;

    // Fix 4: 优先连接真正生效 — 追加到用户消息，让服务端 injectExternalContext 自动抓取
    // 注：优先链接同时也由后端 projectPriorityLinkRetriever 经 Context Broker 注入 system prompt
    // 这里保留 user message 末尾追加作为补充路径（双轨制，向后兼容）
    let finalUserPrompt = activePrompt;
    if (connections && connections.length > 0) {
      const validConns = connections.filter(c => c.url && c.url !== "https://" && c.url !== "https://example.com");
      if (validConns.length > 0) {
        finalUserPrompt = `${activePrompt}\n\n[项目优先连接 — 系统已自动读取以下链接内容作为参考]\n${validConns.map(c => c.url).join("\n")}`;
      }
    }

    // P1-8：调用 useChat sendMessage 时不再传 projectContext（后端已显式丢弃该字段）
    // Phase 5.7：从 useLiveBrowserSessionStore 读取当前右侧动态浏览器 sessionId，
    // 透传给 /api/chat 激活 LLM 工具调用闭环（navigate/screenshot/extract_text/click）
    const liveBrowserSessionId = useLiveBrowserSessionStore.getState().sessionId ?? undefined;
    // 技能挂载：与插件 skillId 同属 skill 表，合并传递以便后端注入 SKILL.md
    const mergedSkillIds = [...(pluginSkillIds ?? []), ...(selectedSkillIds ?? [])];
    sendMessage(finalUserPrompt, finalSystemPrompt || undefined, apiModelId, undefined, undefined, projectId, deepMode ? "deep_mode" : undefined, undefined, liveBrowserSessionId, undefined, undefined, mergedSkillIds.length > 0 ? mergedSkillIds : undefined);
    clearNewTopicInput();
  }, [
    input,
    isStreaming,
    sendMessage,
    pendingSystemPrompt,
    getApiModelId,
    clearNewTopicInput,
    projectId,
    skills,
    connections,
    deepMode,
  ]);

  /**
   * 联网搜索模式发送（与 /new 页面 handleSearchSend 等价，额外透传 projectId）
   * —— 先派发 /api/search/dispatch → 轮询 status → 注入结果 → 走对话
   *
   * Phase E：双路径修复 —— 搜索模式下拉选"深度研究"时直接走 deep-research API，
   * 不走 dispatch + status 轮询路径，确保触发增强后的 executeDeepResearch 引擎。
   * 通过 ref 委托给 handleUpgradeToDeepResearch，避免 useCallback 顺序依赖。
   */
  const handleSearchSend = useCallback(
    async (finalPrompt: string, searchMode: SearchModeValue, selectedConnectorIds?: string[]) => {
      if (!finalPrompt.trim() || isStreaming) return;

      // Phase E：双路径修复 —— 用户选"深度研究"时直接走 deep-research API
      if (searchMode.primary === "deep_research") {
        handleUpgradeToDeepResearchRef.current(finalPrompt, undefined, selectedConnectorIds);
        clearNewTopicInput();
        return;
      }

      const apiModelId = getApiModelId();

      const result = await runSearchChatHandoff({
        query: finalPrompt,
        searchMode,
        baseSystemPrompt: pendingSystemPrompt,
        navigateToApproval: (checkpointId) => window.location.assign(`/approvals/${checkpointId}`),
        // Fix 4: 技能注入 — 搜索路径同样告知模型可用技能
        extendSystemPrompt: (base) =>
          skills && skills.length > 0
            ? `${base}\n\n【项目绑定技能 — 可调用指令】\n${skills.map((sk) => `- /${sk.name}：${sk.description}`).join("\n")}`
            : base,
        // Fix 4: 优先连接注入 — 搜索路径追加连接 URL 到注入消息
        extendContent: (injected) => {
          if (!connections || connections.length === 0) return injected;
          const validConns = connections.filter(
            (c) => c.url && c.url !== "https://" && c.url !== "https://example.com",
          );
          return validConns.length > 0
            ? `${injected}\n\n[项目优先连接]\n${validConns.map((c) => c.url).join("\n")}`
            : injected;
        },
        sendChat: ({ content, systemPrompt, taskId, workflowRunId, frontendPrimary }) => {
          // G1 修复：taskId/workflowRunId 为 dispatch 返回的真实值（不再是 search-task-<random>）
          // P1-8：移除 searchProjectContext 构造与截断逻辑（后端已显式丢弃 projectContext 字段）
          // 项目上下文经 Context Broker 受控路径注入，搜索路径同样适用
          // Phase 5.7：搜索路径同样透传 liveBrowserSessionId 激活 LLM 工具调用闭环
          const liveBrowserSessionId = useLiveBrowserSessionStore.getState().sessionId ?? undefined;
          sendMessage(
            content,
            systemPrompt,
            apiModelId,
            taskId,
            workflowRunId,
            projectId,
            deepMode ? "deep_mode" : frontendPrimary,
            undefined,
            liveBrowserSessionId,
          );
        },
      });

      if (result.ok) {
        clearNewTopicInput();
      }
    },
    [isStreaming, getApiModelId, sendMessage, pendingSystemPrompt, clearNewTopicInput, projectId, skills, connections, deepMode],
  );

  // ─── 空状态快捷工作流入口（复用 /new 主对话框同一套入口模板） ───
  // 与 page-client 保持一致：4 个快捷卡片本质是带表单字段的增强 prompt，
  // 直接 sendMessage 走普通 chat，不经过 Hermes Task 派发链路。
  const handleWorkflowSelect = useCallback((cardKey: string) => {
    setActiveWorkflowKey(cardKey);
  }, []);

  const handleWorkflowBack = useCallback(() => {
    setActiveWorkflowKey(null);
  }, []);

  const handleWorkflowSubmit = useCallback(
    async (prompt: string, systemPrompt?: string) => {
      if (!prompt.trim() || isStreaming) return;
      const apiModelId = getApiModelId();
      setActiveWorkflowKey(null);
      // 复用项目对话链路：透传 projectId + liveBrowserSessionId（与 handleSend 同构）
      const liveBrowserSessionId = useLiveBrowserSessionStore.getState().sessionId ?? undefined;
      sendMessage(
        prompt.trim(),
        systemPrompt,
        apiModelId,
        undefined,
        undefined,
        projectId,
        deepMode ? "deep_mode" : undefined,
        undefined,
        liveBrowserSessionId,
      );
    },
    [isStreaming, getApiModelId, setActiveWorkflowKey, sendMessage, projectId, deepMode],
  );

  /**
   * 升级到深度研究：调用 /api/search/deep-research 执行多轮迭代搜索，把综合报告注入对话。
   *
   * Phase A：透传 selectedConnectorIds 到 API，引擎内并行调用连接器数据源。
   * Phase E：搜索模式下拉选"深度研究"时也走此路径（双路径修复）。
   * Phase UX-10：动态 spinner 视觉提示 + 阶段文字更新。
   */
  const handleUpgradeToDeepResearch = useCallback(
    async (query: string, _taskId?: string | null, selectedConnectorIds?: string[]) => {
      if (!query.trim() || isStreaming) return;
      // Phase R: 连接器暂不启用（用户要求"先用其中一个，连接器暂不启用"）
      // selectedConnectorIds 仍接收但不透传到 Python 服务
      const hasConnectors = (selectedConnectorIds?.length ?? 0) > 0;
      const toastHint = hasConnectors
        ? `正在执行深度研究，连接器暂未启用，仅使用 URL 数据源…`
        : `正在执行深度研究，多轮搜索 + 综合分析中…`;
      const toastId = toast.loading(toastHint);

      // Persist only the user turn. Progress is owned by the temporary card
      // below; the final report or error is appended when the terminal state
      // is known. This prevents a static Markdown preamble from remaining.
      // 注意：不向用户暴露底层技术栈（GPT Researcher/DuckDuckGo/DeepSeek 等实现细节）
      await addUserMessage(query);

      // 启动动态 spinner + 定时器更新阶段
      const stages = [
        "正在拆解研究问题…",
        "正在并行搜索多个来源…",
        "正在对每个来源做摘要与相关性评估…",
        "正在过滤聚合高质量证据…",
        "正在综合分析生成完整报告…",
      ];
      let stageIndex = 0;
      setDeepResearchStage(stages[0]);
      setDeepResearchLoading(true);
      deepResearchTimerRef.current = setInterval(() => {
        stageIndex = Math.min(stageIndex + 1, stages.length - 1);
        setDeepResearchStage(stages[stageIndex]);
      }, 5000);

      try {
        const res = await fetchWithWorkspace("/api/search/deep-research", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query,
            maxIterations: 3,
            // 2026-08-31 Phase 1 模型透传：前端选中模型作为研究模型（Python 端 DeepSeek 兜底）
            model: getApiModelId(),
            ...(hasConnectors ? { connectorIds: selectedConnectorIds } : {}),
          }),
        });
        const json = await res.json();

        if (!res.ok || !json.success || !json.data) {
          // 停止 spinner
          if (deepResearchTimerRef.current) {
            clearInterval(deepResearchTimerRef.current);
            deepResearchTimerRef.current = null;
          }
          setDeepResearchLoading(false);
          toast.dismiss(toastId);
          toast.error("深度研究执行失败", {
            description: json.error || `HTTP ${res.status}`,
          });
          return;
        }

        // 停止 spinner
        if (deepResearchTimerRef.current) {
          clearInterval(deepResearchTimerRef.current);
          deepResearchTimerRef.current = null;
        }
        setDeepResearchLoading(false);
        toast.dismiss(toastId);
        toast.success("深度研究完成，正在生成回答");

        const { synthesis, sourceUrls, totalDurationMs } = json.data;

        // Phase R 简化：synthesis 已经是完整的 Markdown 长篇报告
        // 报告头部只保留用户关心的元信息（主题/来源数/耗时），不泄露底层技术栈
        const reportHeader = [
          `# 深度研究报告：${query}`,
          "",
          `> **研究主题**：${query}  `,
          `> **参考来源**：${sourceUrls?.length > 0 ? `${sourceUrls.length} 个来源` : "（无）"}  `,
          `> **耗时**：${totalDurationMs ? `${Math.round(totalDurationMs / 1000)}s` : "未知"}`,
          "",
          "---",
          "",
        ].join("\n");

        // 参考来源列表：使用 Markdown 标准链接格式 [文本](URL)，渲染为可点击超链接
        // 之前用反引号包 URL 会渲染成代码块，无法点击溯源，不符合深度研究的数据溯源验证本质
        const sourceList = Array.isArray(sourceUrls) && sourceUrls.length > 0
          ? [
              "",
              "## 参考来源",
              "",
              ...sourceUrls.slice(0, 30).map((url: string, i: number) => {
                // 提取域名作为显示文本，完整 URL 作为链接目标
                let displayText = url;
                try {
                  const parsed = new URL(url);
                  displayText = parsed.hostname + (parsed.pathname !== "/" ? parsed.pathname : "");
                } catch {
                  // URL 解析失败时用原始 URL 作为显示文本
                }
                return `${i + 1}. [${displayText}](${url})`;
              }),
              ...(sourceUrls.length > 30 ? [`…（共 ${sourceUrls.length} 个来源，已截断显示前 30 个）`] : []),
              "",
            ].join("\n")
          : "";

        const fullReport = `${reportHeader}${synthesis}${sourceList}`;

        const truncatedReport =
          fullReport.length > 15000
            ? fullReport.substring(0, 15000) + "\n\n…（报告已截断，完整内容请查看深度研究结果）"
            : fullReport;

        // 推送完整报告到对话（user 气泡已在进度消息时推送过）
        await addAssistantMessage(truncatedReport);
      } catch (err) {
        // 停止 spinner
        if (deepResearchTimerRef.current) {
          clearInterval(deepResearchTimerRef.current);
          deepResearchTimerRef.current = null;
        }
        setDeepResearchLoading(false);
        toast.dismiss(toastId);
        toast.error("深度研究失败", {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [isStreaming, addAssistantMessage, addUserMessage],
  );

  // Phase E：同步 ref，让 handleSearchSend 在 deep_research 模式下能委托调用
  handleUpgradeToDeepResearchRef.current = handleUpgradeToDeepResearch;

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (deepResearchTimerRef.current) {
        clearInterval(deepResearchTimerRef.current);
        deepResearchTimerRef.current = null;
      }
    };
  }, []);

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
        {/* 左侧：折叠按钮（模型选择器已移入 CommandBox 工具栏，与 /new 主对话框一致） */}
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
        </div>

        {/* 右侧：折叠按钮（本页归属的动态浏览器打开时隐藏 — 右栏已被浏览器接管） */}
        {setRightCollapsed && !isLiveBrowserOwned && (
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
              streamingReasoning={streamingReasoning}
              currentTrace={currentTrace}
              conversationId={conversationId}
              onClearMessages={clearMessages}
              onEditMessage={setInput}
              deepResearchLoading={deepResearchLoading}
              deepResearchStage={deepResearchStage}
            />
          </div>
        </div>
      )}

      {/* 输入区 — 与 /new 主对话框完全一致：
          空状态 = greeting 标题 + CommandBox + 快捷入口卡片（QuickCards/QuickWorkflowForm）
          有消息 = sticky 底部仅保留 CommandBox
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
            : "flex-1 flex flex-col items-center justify-center min-h-full",
        )}
      >
        <>
          <div className="w-full max-w-2xl mx-auto">
            {!hasMessages && (
              <h1
                className="text-center text-xl md:text-2xl text-foreground/90 mb-6 tracking-wide font-medium"
                style={{ fontFamily: '"Microsoft YaHei", "微软雅黑", -apple-system, sans-serif' }}
              >
                在此项目空间，有什么可以帮你的？
              </h1>
            )}
            <CommandBox
              value={input}
              onChange={setInput}
              onSubmit={handleSend}
              onSearchSubmit={handleSearchSend}
              onStop={stopStreaming}
              isStreaming={isStreaming}
              error={error}
              selectedModelId={selectedModelId}
              onModelChange={handleModelChange}
              onOpenLiveBrowser={handleOpenLiveBrowser}
              deepMode={deepMode}
              onDeepModeChange={setDeepMode}
            />
          </div>

          {/* 快捷入口：仅空状态展示，置于输入框下方（与 /new 主对话框同一套模板） */}
          {!hasMessages && (
            <div className="w-full max-w-2xl mx-auto mt-5 space-y-4">
              <AnimatePresence mode="wait">
                {activeWorkflowKey ? (
                  <motion.div
                    key="workflow-form"
                    initial={{ opacity: 0, y: 16, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -8, scale: 0.97 }}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <QuickWorkflowForm
                      cardKey={activeWorkflowKey}
                      onSubmit={handleWorkflowSubmit}
                      onBack={handleWorkflowBack}
                    />
                  </motion.div>
                ) : (
                  <motion.div
                    key="quick-cards"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -12, scale: 0.96 }}
                    transition={{ duration: 0.2 }}
                  >
                    <QuickCards onWorkflowSelect={handleWorkflowSelect} />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </>
      </div>
    </div>
  );
}
