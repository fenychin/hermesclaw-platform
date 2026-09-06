"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageTransition } from "@/components/common/PageTransition";
import { CommandBox, type ChatImagePart } from "@/components/pages/new/command-box";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { ConversationArea } from "@/components/pages/new/conversation-area";

import { IndustryPackReminder } from "@/components/pages/new/industry-pack-reminder";
import { WorkflowContextConfirmCard } from "@/components/pages/new/workflow-context-confirm-card";
import { LiveBrowserPanel } from "@/components/browser/live-browser-panel";
// Phase 5.8：VncBrowserPanel 使用 noVNC（纯客户端库，依赖 DOM/WebSocket），
// 用 next/dynamic ssr:false 避免服务端解析 @novnc/novnc 模块
const VncBrowserPanel = dynamic(
  () => import("@/components/browser/vnc-browser-panel").then((m) => m.VncBrowserPanel),
  { ssr: false },
);
// Phase 5.8.1：ScreencastBrowserPanel 使用原生 WebSocket + canvas（无外部依赖），
// 用 next/dynamic ssr:false 避免服务端渲染
const ScreencastBrowserPanel = dynamic(
  () => import("@/components/browser/screencast-browser-panel").then((m) => m.ScreencastBrowserPanel),
  { ssr: false },
);
import { useOpenLiveBrowser } from "@/hooks/use-open-live-browser";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";
import { useLiveBrowserPanel, useLiveBrowserViewerStore } from "@/hooks/use-live-browser-panel";
import { useMediaQuery } from "@/hooks/use-media-query";
// Phase 5.8：可拖动分割线组件
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
// Phase 5.8：查询浏览器面板 isOpen 状态（用于决定是否渲染 ResizablePanelGroup）
import { useChat } from "@/hooks/useChat";
import { useConversationAnswerRuntime } from "@/hooks/use-conversation-answer-runtime";
import { useUiStore } from "@/stores/ui-store";
import { useAgentStore } from "@/stores/agent-store";
import { useSessionStore } from "@/stores/session-store";
import { useModelPreference } from "@/hooks/use-model-preference";
import { toast } from "sonner";
import { NewAgentDialog } from "@/app/workspace/agents/_components/new-agent-dialog";
import type { AutomationLevel } from "@orrix/agent-os/event-contracts";
import { runSearchChatHandoff } from "@/lib/search-chat-handoff";
import { fetchWithWorkspace } from "@/lib/api-client";
// Deep Research（Gemini 双栏版式 · 2026-08-30）
// - DeepResearchCard：左栏对话流交互卡（承载 盘问/方案，可作答）
// - ResearchStudio：右栏 ResizablePanel（仅展示 检索/报告，无输入）
import { DeepResearchCard } from "@/components/research/deep-research-card";
import { ResearchStudio } from "@/components/research/research-studio";
import { useResearchStudioStore } from "@/stores/research-studio-store";
import { buildReportCardBlock } from "@/lib/research-report-card-block";
// 代码框 HTML「眼睛」预览：右侧边栏预览真实网页效果（代码保留在对话框内）
import { HtmlPreviewSidebar } from "@/components/common/html-preview-sidebar";

// 已推送的深研报告指纹（模块级，跨 DeepResearchCard 实例共享，防止 hasMessages 翻转导致重复推送"两份报告"）
const researchPushedSet = new Set<string>();

// 翻译用的能力常量映射
const AVAILABLE_SKILLS = [
  { id: "ft-inquiry-sorter", label: "邮件解析与询盘分拣" },
  { id: "ft-inquiry-grading", label: "询盘智能分级" },
  { id: "ft-inquiry-priority", label: "询盘优先级评估" },
  { id: "ft-outreach-email", label: "自动开发信生成" },
  { id: "ft-customer-profiling", label: "客户画像分析" },
  { id: "ft-cost-accounting", label: "产品参数提取与成本核算" },
  { id: "ft-quote-generator", label: "外贸报价生成与优化" },
  { id: "ft-document-parsing", label: "单证解析与合规检查" },
  { id: "ft-follow-up-crm", label: "客户跟进管理与 CRM 同步" },
  { id: "ft-competitor-analysis", label: "竞品分析与市场画像" }
];

const AVAILABLE_CONNECTORS = [
  { id: "email-connector", label: "邮件收发连接器" }
];

/**
 * 当前运行状态提示（默认推断 + 轻量展示）
 * v3.44.x：默认仅显示图标，hover 或点击时展开文字说明，避免长期占据左侧顶部视觉焦点。
 */
function StatusHint({ automationLevel }: { automationLevel: AutomationLevel }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className="group relative inline-flex items-center"
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      <button
        type="button"
        aria-label="系统默认运行状态"
        title="系统默认 > L2 半自动"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center justify-center size-7 rounded-full border border-border/60 bg-background/60 text-primary hover:bg-accent/50 transition-colors"
      >
        <Bot className="size-3.5" />
      </button>

      {/* 展开的文字说明（hover 或聚焦/点击时显示） */}
      <div
        role="tooltip"
        className={cn(
          "pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 whitespace-nowrap",
          "rounded-md border border-border/60 bg-background/95 px-2 py-1 text-xs text-muted-foreground shadow-lg",
          "transition-all duration-150",
          expanded
            ? "opacity-100 translate-x-0"
            : "opacity-0 -translate-x-1"
        )}
      >
        系统默认 &gt; L2 半自动
      </div>
    </div>
  );
}

/**
 * 新话题页面（超级入口）— PRD §10.2
 * —— 简约居中布局：输入框 + 双排快捷入口 | 右侧 AI 建议
 * —— 支持 ?load=conversationId 自动加载历史对话（从 /recent 跳转）
 */
export default function NewTopicPage() {
  return (
    <Suspense fallback={null}>
      <NewTopicPageInner />
    </Suspense>
  );
}

function NewTopicPageInner() {
  const router = useRouter();
  const [username, setUsername] = useState("管理员");

  useEffect(() => {
    fetchWithWorkspace("/api/auth/session")
      .then((r) => {
        if (!r.ok) return null;
        return r.json();
      })
      .then((data) => {
        if (data?.user?.name) {
          setUsername(data.user.name);
        }
      })
      .catch(() => {
        // 静默吞掉错误，回退到默认的“管理员”，不弹红屏报错！
      });
  }, []);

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

  // 动态浏览器入口 hook（独立调用 openLiveSession + openViewer，不依赖搜索流程）
  const { handleOpenLiveBrowser } = useOpenLiveBrowser("chat");
  // Phase 5.8 / 5.8.1：查询浏览器面板 isOpen 状态（用于决定渲染 ResizablePanelGroup 还是单栏）
  // 同时获取 viewerUrl 用于区分 VNC / Screencast / img 轮询模式
  // 【页面级隔离】仅渲染归属本页面（owner="chat"）的浏览器面板，
  //   杜绝主对话框打开的浏览器在项目空间被同时显示（owner 由 openViewer 写入）
  const { isOpen: isLiveBrowserOpen, viewerUrl: liveViewerUrl, owner: liveBrowserOwner, closeViewer } = useLiveBrowserPanel();
  const isLiveBrowserOwned = isLiveBrowserOpen && liveBrowserOwner === "chat";
  // Deep Research Gemini 双栏（2026-08-30）
  // - isResearchStudioOpen：Studio 已启动（DeepResearchCard 显示在左栏）
  // - isResearchStudioExpanded：右栏是否打开（= 已进入 stream/preview 阶段）
  const isResearchStudioOpen = useResearchStudioStore((s) => s.isOpen);
  const isResearchStudioExpanded = useResearchStudioStore((s) => s.expanded);
  const isMobileViewport = useMediaQuery("(max-width: 767px)");
  // Phase 5.8 / 5.8.1：根据 viewerUrl 协议 + query 判断模式
  // 修复（2026-08-05）：支持相对路径 /api/browser/screencast/ws?sessionId=xxx
  //   - ws:// 或 wss:// 开头 → 交互模式（VNC 或 Screencast）
  //   - /api/browser/screencast/ws 开头 → Screencast 模式（相对路径，前端自动转 wss://）
  //   - 带 ?sessionId= query → Screencast 模式（CDP 双向转发）
  //   - 不带 query 的 ws:// → VNC 模式（noVNC RFB）
  // 其他 → img 轮询模式（原有 Playwright 截图）
  const isWsMode =
    isLiveBrowserOwned &&
    !!liveViewerUrl &&
    (liveViewerUrl.startsWith("ws://") ||
      liveViewerUrl.startsWith("wss://") ||
      liveViewerUrl.startsWith("/api/browser/screencast/ws"));
  const isScreencastMode = isWsMode && liveViewerUrl.includes("sessionId=");
  const isVncMode = isWsMode && !isScreencastMode;
  const browserViewport = isScreencastMode ? (
    <ScreencastBrowserPanel className="w-full" />
  ) : isVncMode ? (
    <VncBrowserPanel className="w-full" />
  ) : (
    <LiveBrowserPanel className="w-full" />
  );

  // ─── 第 3 批：新 Answer Runtime Hook（feature flag 受控） ───
  // 当 isEnabled=true 且 conversationId 存在时，发送走 /api/conversations/respond
  // 否则回退到 legacy useChat（/api/chat），两者永不同时调用
  const answerRuntime = useConversationAnswerRuntime(conversationId);
  const useAnswerRuntimePath = answerRuntime.isEnabled && !!conversationId;

  // 修复 v2：当 gate 关闭导致走 legacy 路径时，开发环境显示一行小字提示。
  // 生产环境永远不显示（避免污染用户视觉）。
  const isLegacyFallback = !answerRuntime.isEnabled && !!conversationId;
  const showLegacyBanner =
    isLegacyFallback && process.env.NODE_ENV !== "production";

  // 合并 isStreaming：任一路径活跃时为 true
  const combinedIsStreaming = isStreaming || (useAnswerRuntimePath && answerRuntime.isStreaming);

  // 发布「当前对话是否正在生成」到全局 store，供版本横幅等全局组件无打扰判定
  // （通过 getState 写副作用，不订阅 → 不触发本组件重渲染循环）
  useEffect(() => {
    useSessionStore.getState().actions.setIsStreaming(combinedIsStreaming);
    return () => {
      useSessionStore.getState().actions.setIsStreaming(false);
    };
  }, [combinedIsStreaming]);

  // 【页面级浏览器隔离】主对话框卸载时清理全局浏览器状态（面板 + session 元数据）。
  // 根因：useLiveBrowserViewerStore / useLiveBrowserSessionStore 是模块级全局单例，
  //   无页面作用域。若不清空，主对话框打开的动态浏览器会在切换到项目空间后
  //   继续显示/被对话透传（同一浏览器双页面渲染，浪费资源且造成数据隔离疑虑）。
  // 清理后：切到项目空间时 isOpen=false 且 sessionId=null，项目空间重新开独立会话。
  useEffect(() => {
    return () => {
      useLiveBrowserViewerStore.getState().closeViewer();
      useLiveBrowserSessionStore.getState().clearLiveBrowserSession();
    };
  }, []);

  // 合并 hasMessages：新路径使用 renderableMessages
  const hasMessages = useAnswerRuntimePath
    ? answerRuntime.renderableMessages.length > 0
    : messages.length > 0;

  // 合并 error：优先新路径错误
  const combinedError = useAnswerRuntimePath && answerRuntime.error
    ? answerRuntime.error.message
    : error;

  // ─── 第 3 批：历史消息同步 ───
  // 当新路径启用但 renderableMessages 为空、legacy messages 不为空时，
  // 将 legacy messages 转换为 LegacyChatMessage[] 加载到新路径
  // 场景：用户打开历史对话时 feature flag 已开启
  // 修复：answerRuntime 是 hook 返回的新对象（每次渲染引用都不同），
  //   把它放进 useEffect 依赖数组会导致 "Maximum update depth exceeded"。
  //   用 ref 持有稳定方法引用（loadLegacyMessages 内部已 useCallback），
  //   renderableMessages.length 也只读不写，单独提取。
  const legacySyncedRef = useRef(false);
  const loadLegacyMessagesRef = useRef(answerRuntime.loadLegacyMessages);
  const renderableMessagesLength = answerRuntime.renderableMessages.length;
  // P1 修复：answerRuntime 每次渲染都是新对象、不能进依赖数组，而 loadLegacyMessages 内部已 useCallback 稳定。
  //   渲染期写 ref.current 会触发 react-hooks/refs，改到 effect 内同步（随每次渲染刷新稳定引用）。
  useEffect(() => {
    loadLegacyMessagesRef.current = answerRuntime.loadLegacyMessages;
  });
  useEffect(() => {
    if (!useAnswerRuntimePath || legacySyncedRef.current) return;
    if (renderableMessagesLength > 0) return;
    if (messages.length === 0) return;

    const legacyMessages = messages.map((m) => ({
      kind: "legacy-chat" as const,
      id: m.id,
      role: m.role as "user" | "assistant",
      content: m.content,
      contentType: (m.contentType === "delivery-report" ? "delivery-report" : null) as "delivery-report" | null,
      trace: m.trace,
      timestamp: m.timestamp,
    }));
    loadLegacyMessagesRef.current(legacyMessages);
    legacySyncedRef.current = true;
  }, [useAnswerRuntimePath, renderableMessagesLength, messages]);

  // 切换对话时重置同步标记
  useEffect(() => {
    legacySyncedRef.current = false;
  }, [conversationId]);

  const workflowAutoTriggeredRef = useRef(false);

  // Phase E：持有 handleUpgradeToDeepResearch 的稳定引用，
  // 让 handleSearchSend 在 searchMode.primary === "deep_research" 时能直接委托，
  // 避免 useCallback 之间的顺序依赖（双路径修复）。
  const handleUpgradeToDeepResearchRef = useRef<
    (query: string, taskId?: string | null, selectedConnectorIds?: string[]) => void
  >(() => {});

  // 上下文确认卡片状态（URL 参数已清除，从 ref 读取持久化值）
  // 修复 v2：卡片展示 3 秒后自动消失，不再常驻。
  const [workflowContextCard, setWorkflowContextCard] = useState<{
    intent: string;
    workflowRunId: string;
  } | null>(null);

  // Phase UX-10：深度研究动态 spinner 状态
  // deepResearchLoading=true 时在对话区显示旋转的 spinner 气泡
  // deepResearchStage 显示当前阶段（定时器更新，模拟流式信息流）
  const [deepResearchLoading, setDeepResearchLoading] = useState(false);
  const [deepResearchStage, setDeepResearchStage] = useState("");
  // B 阶段双速路由：知识增强开关（L1 显式触发，默认关闭）
  const [deepMode, setDeepMode] = useState(false);
  const deepResearchTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const workflowContextFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!workflowContextCard) return;
    // 3 秒后自动 fade-out；不再常驻。
    if (workflowContextFadeTimerRef.current) {
      clearTimeout(workflowContextFadeTimerRef.current);
    }
    workflowContextFadeTimerRef.current = setTimeout(() => {
      setWorkflowContextCard(null);
      workflowContextFadeTimerRef.current = null;
    }, 3000);
    return () => {
      if (workflowContextFadeTimerRef.current) {
        clearTimeout(workflowContextFadeTimerRef.current);
        workflowContextFadeTimerRef.current = null;
      }
    };
  }, [workflowContextCard]);

  // 从 Zustand ui-store 读取/写入输入态（PRD §10.2 要求）
  const input = useUiStore((s) => s.newTopicInput);
  const setInput = useUiStore((s) => s.setNewTopicInput);
  const pendingSystemPrompt = useUiStore((s) => s.newTopicPendingSystemPrompt);
  const setPendingSystemPrompt = useUiStore((s) => s.setNewTopicPendingSystemPrompt);
  const clearNewTopicInput = useUiStore((s) => s.clearNewTopicInput);
  const storeSetModelId = useUiStore((s) => s.setNewTopicModelId);

  // 模型选择偏好 Hook：暴露 selectedModelId + handleModelChange 给 CommandBox
  const { selectedModelId, handleModelChange, getApiModelId } = useModelPreference(storeSetModelId);

  // 任务调度相关状态（Hermes 真实闭环）
  const [automationLevel] = useState<AutomationLevel>("L2");


  // 从 /recent 点击跳转时通过 ?load=conversationId 自动加载历史对话
  const searchParams = useSearchParams();
  useEffect(() => {
    const loadId = searchParams.get("load");
    if (loadId) {
      loadConversation(loadId).then(() => {
        // 关键修复：加载成功后清除 URL 中的 load 参数，防止后续 URL 变化时重复加载旧对话
        const url = new URL(window.location.href);
        url.searchParams.delete("load");
        router.replace(url.pathname + url.search + url.hash);
      });
    }
  }, [searchParams, loadConversation, router]);

  // P1 修复（2026-07-26）：当前对话绑定的智能体 ID（从 URL ?agent= 读取）
  //   不仅做 cosmetic @name 前缀，还结构化传递到 /api/chat，激活：
  //   1. assertWithinBoundary 边界预检（cannotDo 越界拒绝）
  //   2. chat-handler AGENT_BOUNDARY 块注入（让 LLM 知道 canDo/cannotDo）
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);

  // 从其他页面（如智能体仓库）点击对话跳转时通过 ?agent=agentId 自动在输入框最前面引入智能体名称
  useEffect(() => {
    const agentId = searchParams.get("agent");
    if (agentId) {
      // P1 修复：保存 agentId 到 state，供 sendMessage 结构化传递。
      //   react-hooks/set-state-in-effect：不在 effect 体内同步 setState，延迟到宏任务执行。
      setTimeout(() => setActiveAgentId(agentId), 0);
      fetchWithWorkspace(`/api/agents/${agentId}`)
        .then((res) => res.json())
        .then((json) => {
          if (json.success) {
            const agent = json.data?.agent || json.agent;
            if (agent && agent.name) {
              const prefix = `@${agent.name} `;
              setInput((prev) => {
                if (!prev.startsWith(prefix)) {
                  return prefix + prev;
                }
                return prev;
              });
            }
          }
        })
        .catch((err) => console.error("获取智能体详情失败", err));
    }
  }, [searchParams, setInput]);

  const [activeWorkflowKey, setActiveWorkflowKey] = useState<string | null>(null);

  // L3 风险确认弹窗状态
  const [confirmationDialog, setConfirmationDialog] = useState<{
    open: boolean;
    riskLevel: string;
    automationLevel: string;
    message: string;
    pendingInput: string;
    pendingSystemPrompt?: string;
    pendingModelId?: string;
    pendingFilesContext?: string;
  } | null>(null);

  // 当前任务上下文（dispatch 返回后用于 UI 回显）
  const [currentTaskContext, setCurrentTaskContext] = useState<{
    taskId: string;
    /**
     * §L.17：部分 dispatch 路径（fallback / 简单 chat 消息）API 不创建 WorkflowRun，
     * 该字段可能为 null。TaskDispatchBanner 仅在有值时显示「执行」ID 按钮。
     */
    workflowRunId: string | null;
    actionType: string;
    riskLevel: string;
    automationLevel: string;
    fallback?: boolean;
    durationMs?: number;
  } | null>(null);

  // 手动关闭 banner 后隐藏
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // 智能体自进化向导 Dialog（保留 DOM 占位以备历史 URL 唤起，状态默认为关）
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const wizardDescription = "";
  const handleDirectActivateAgent = useCallback(async (
    spec: { name: string; role: string; description: string; bindSkills: string[]; bindConnectors: string[] },
    requirement: string
  ) => {
    // 1. 调用 useAgentStore 创建智能体，保存至数据库中
    const agentPayload = {
      name: spec.name,
      role: spec.role,
      description: spec.description,
      status: "idle" as const,
      source: "custom" as const,
      category: ["外贸定制"],
      bindSkills: spec.bindSkills,
      bindConnectors: spec.bindConnectors,
      memoryPermission: "read" as const,
      automationLevel: "L2" as const,
      canDo: [],
      cannotDo: [],
      statsJson: {}
    };

    await useAgentStore.getState().createAgent(agentPayload);
    const newAgentId = useAgentStore.getState().selectedAgentId;
    if (!newAgentId) {
      throw new Error("创建智能体失败，未能获得智能体 ID");
    }

    // 2. 翻译绑定的技能和连接器
    const skillsText = spec.bindSkills.length > 0
      ? spec.bindSkills.map(sid => {
          const matched = AVAILABLE_SKILLS.find(s => s.id === sid);
          return matched ? matched.label : sid;
        }).join("、")
      : "无外部技能";

    const connectorsText = spec.bindConnectors.length > 0
      ? spec.bindConnectors.map(cid => {
          const matched = AVAILABLE_CONNECTORS.find(c => c.id === cid);
          return matched ? matched.label : cid;
        }).join("、")
      : "无外部通道";

    // 3. 在当前会话中“接棒”对话，自动发送指令触发新创建智能体的首次工作计划流式输出
    const prompt = `🎉 智能体「${spec.name}」已收藏并成功激活！请你正式接管后续对话，自我介绍并提供第一步实操工作计划。`;

    const systemPrompt = `你现在已不再是 ORRIX 架构专家，你已经是刚刚被用户成功收藏激活的专属外贸智能体「${spec.name}」，你的角色定位是「${spec.role}」。
你当前的配置为：
- 绑定的外贸技能模块：[${skillsText}]
- 绑定的数据连接通道：[${connectorsText}]

请你立即以该智能体的身份在对话中回复。内容必须包含：
1. **【自述与角色定位】**：向用户热情地打个招呼，介绍你的职责和具备的专业外贸能力。
2. **【首步行动计划】**：针对之前提出的业务需求：“${requirement}”，结合你绑定的技能（如 ${skillsText}），告诉用户为了完成这个任务，你将如何具体开展第一步工作（例如：需要用户提供什么询盘或产品数据），并承诺将以最高的效率协助。
3. 表态已做好准备，等待用户的下一步指令。

请直接以极度专业的商务外贸数字员工身份回复，文字流式输出，格式为 Markdown。`;

    const apiModelId = getApiModelId();
    // Phase 5.7：透传 liveBrowserSessionId 激活 LLM 工具调用闭环
    const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    // Phase 5.8：人工介入模式下不传 liveBrowserSessionId，暂停 LLM 工具调用
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;
    sendMessage(prompt, systemPrompt, apiModelId, undefined, undefined, undefined, undefined, undefined, liveBrowserSessionId, activeAgentId ?? undefined);
  }, [sendMessage, getApiModelId, activeAgentId]);

  // 点击卡片时触发工作流表单
  const handleWorkflowSelect = useCallback((cardKey: string) => {
    setActiveWorkflowKey(cardKey);
  }, []);

  // 工作流表单提交：修复 v2+v3 ——
  // 4 个工作流卡片（分析询盘/生成开发信/生成报价单/客户画像）本质是带表单字段的增强 prompt，
  // 不需要通过 Hermes Task 派发链路。直接 sendMessage 走普通 chat。
  // 已通过 prompt[触发工作流] 标记自动命中 LLM 的 skill 认知，不需要 dispatch。
  const handleWorkflowSubmit = useCallback(
    async (prompt: string, systemPrompt?: string) => {
      if (!prompt.trim() || combinedIsStreaming) return;
      const trimmedInput = prompt.trim();
      const apiModelId = getApiModelId();

      setActiveWorkflowKey(null);
      // 不传 taskId/workflowRunId，/api/chat 视作普通对话
      // Phase 5.7：透传 liveBrowserSessionId 激活 LLM 工具调用闭环
      const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    // Phase 5.8：人工介入模式下不传 liveBrowserSessionId，暂停 LLM 工具调用
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;
      sendMessage(trimmedInput, systemPrompt, apiModelId, undefined, undefined, undefined, undefined, undefined, liveBrowserSessionId, activeAgentId ?? undefined);
    },
    [sendMessage, getApiModelId, combinedIsStreaming, activeAgentId],
  );

  // 返回卡片列表
  const handleWorkflowBack = useCallback(() => {
    setActiveWorkflowKey(null);
  }, []);

  const handleSend = useCallback(async (finalPrompt?: string, filesContext?: string, selectedConnectorIds?: string[], images?: ChatImagePart[], pluginSkillIds?: string[], selectedSkillIds?: string[]) => {
    const promptToSend = typeof finalPrompt === "string" ? finalPrompt : input;
    if (!promptToSend.trim() || combinedIsStreaming) return;

    const trimmedInput = promptToSend.trim();
    const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;
    const legacyOnlyCapabilities = [
      filesContext?.trim() && "文件上下文",
      selectedConnectorIds?.length && "连接器",
      images?.length && "图片",
      pluginSkillIds?.length && "插件",
      selectedSkillIds?.length && "技能",
      liveBrowserSessionId && "动态浏览器",
      activeAgentId && "智能体绑定",
      deepMode && "深度模式",
    ].filter((item): item is string => Boolean(item));
    const requiresLegacyRuntime = legacyOnlyCapabilities.length > 0;

    // ═══ 第 3 批：新 Answer Runtime 路径（feature flag 受控） ═══
    // 直接调用 /api/conversations/respond，不经过 /api/tasks/dispatch
    // conversation-orchestrator 内部完成 intent 判定和阻断
    if (useAnswerRuntimePath && !requiresLegacyRuntime) {
      // 修复（2026-08-04）：临时上传文件内容注入 LLM 上下文
      // answerRuntime.sendMessage 无 systemPrompt 参数，将文件内容拼到 userQuery
      // 之前 P1-9 清理时错误丢弃了 filesContext，导致 LLM 看不到上传文件内容
      const userQueryWithFiles = filesContext
        ? `${trimmedInput}\n\n[用户上传的文件内容]\n${filesContext}`
        : trimmedInput;
      answerRuntime.sendMessage({
        conversationId: conversationId!,
        userQuery: userQueryWithFiles,
        selectedModelId: getApiModelId() || undefined,
      });
      clearNewTopicInput();
      setWorkflowContextCard(null);
      return;
    }

    // Answer Runtime V1 尚未覆盖执行上下文。显式走旧通道，避免插件、浏览器、
    // 图片、文件或智能体绑定被静默丢弃。
    if (useAnswerRuntimePath && requiresLegacyRuntime) {
      toast.info("已使用兼容通道处理本轮消息", {
        description: `包含：${legacyOnlyCapabilities.join("、")}`,
      });
    }

    // ═══ 旧路径：/api/tasks/dispatch → /api/chat ═══
    const apiModelId = getApiModelId();

    // 解析输入中的 @智能体、#项目、/命令
    const agentMentions = promptToSend.match(/@(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const projectRefs = promptToSend.match(/#(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const slashCommands = promptToSend.match(/\/ft-\S+/g) ?? [];

    // 构建增强的 system prompt（合并命令、智能体上下文）
    let enhancedSystemPrompt = pendingSystemPrompt;
    if (slashCommands.length > 0) {
      const cmdContext = `用户触发了以下技能命令: ${slashCommands.join(", ")}。请按对应技能的职责处理请求。`;
      enhancedSystemPrompt = enhancedSystemPrompt
        ? `${enhancedSystemPrompt}\n\n${cmdContext}`
        : cmdContext;
    }
    if (agentMentions.length > 0) {
      const agentCtx = `用户 @提及了以下智能体: ${agentMentions.join(", ")}。请以协作模式与这些智能体配合。`;
      enhancedSystemPrompt = enhancedSystemPrompt
        ? `${enhancedSystemPrompt}\n\n${agentCtx}`
        : agentCtx;
    }
    if (projectRefs.length > 0) {
      const projectCtx = `用户引用了以下项目空间: ${projectRefs.join(", ")}。请将结果关联至对应项目。`;
      enhancedSystemPrompt = enhancedSystemPrompt
        ? `${enhancedSystemPrompt}\n\n${projectCtx}`
        : projectCtx;
    }
    // Phase UX-7.2 修复：透传对话框勾选的连接器 ID 到 dispatch 请求
    // 之前 handleSend 第 3 个参数 selectedConnectorIds 被静默丢弃
    // 普通对话路径也需要让后端感知用户选了哪些连接器（用于上下文增强、审计等）
    if (selectedConnectorIds && selectedConnectorIds.length > 0) {
      const connectorCtx = `用户勾选了以下连接器: ${selectedConnectorIds.join(", ")}。请结合连接器上下文处理请求。`;
      enhancedSystemPrompt = enhancedSystemPrompt
        ? `${enhancedSystemPrompt}\n\n${connectorCtx}`
        : connectorCtx;
    }

    // ═══ Phase 1: 意图分流 — 经 Hermes /api/tasks/dispatch 分类 ═══
    // answer（纯问答）→ 不创建任务，直接走 chat 流
    // deliverable（交付型）→ Hermes 创建 Task/WorkflowRun，前端仅展示
    const clientTaskId = `task-${crypto.randomUUID()}`;
    const clientWorkflowRunId = `run-${crypto.randomUUID()}`;
    // Phase UX-7.4 修复：traceId 加前缀，与后端 /api/chat 的 `trace-${randomUUID()}` 格式一致
    // 之前用纯 UUID，后端生成另一个 `trace-${UUID}`，导致前端查 /api/reasoning-traces/[id] 时 404
    const traceId = `trace-${crypto.randomUUID()}`;

    let taskId: string | undefined;
    let workflowRunId: string | undefined;

    try {
      const dispatchRes = await fetchWithWorkspace("/api/tasks/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputText: trimmedInput,
          taskId: clientTaskId,
          workflowRunId: clientWorkflowRunId,
          traceId,
        }),
      });

      if (dispatchRes.ok) {
        const json = await dispatchRes.json();
        const data = json.data;
        if (json.success && data) {
          // answer：纯问答，不设 task context，不带 taskId 走 chat
          if (data.intent?.decision === "answer" || data.dispatched === false) {
            taskId = undefined;
            workflowRunId = undefined;
          } else {
            // deliverable：展示结构化派发结果，前端不执行
            taskId = data.taskId;
            workflowRunId = data.workflowRunId;
            setCurrentTaskContext({
              taskId: data.taskId,
              workflowRunId: data.workflowRunId,
              actionType: data.intent?.actionType || data.actionType || "chat.fallback",
              riskLevel: data.intent?.riskLevel || data.riskLevel || "low",
              automationLevel: data.intent?.automationLevel || data.automationLevel || "L2",
              fallback: data.fallback,
              durationMs: data.durationMs,
            });
            setBannerDismissed(false);
          }
        }
      } else if (dispatchRes.status === 409) {
        // 修复 v3：L3 高风险不再阻断对话，降级为纯问答继续执行。
        // 原行为：弹 toast + return，对话被截断，用户无路可走
        // 新行为：弹 toast 告知已降级为纯问答 + 继续走 sendMessage，让 LLM 基于自身知识回答
        //         用户仍可点击"前往审批"补全审批流程（之后可重发获取更深入结果）
        const json = await dispatchRes.json();
        const checkpointId =
          (typeof json?.data?.checkpointId === "string" && json.data.checkpointId) ||
          (typeof json?.checkpointId === "string" && json.checkpointId) ||
          null;
        toast.info("已降级为纯问答", {
          description: json.error || "高风险任务已跳过审批，基于已有知识回答。前往审批可解锁更深入执行。",
          duration: 6000,
          action: checkpointId
            ? {
                label: "前往审批",
                onClick: () => router.push(`/approvals/${checkpointId}`),
              }
            : {
                label: "审批中心",
                onClick: () => router.push("/approvals"),
              },
        });
        // 不 return，继续走 sendMessage 降级为纯问答
      } else if (dispatchRes.status === 403) {
        // 403 有两种来源，必须区分处理：
        //   1. RBAC_DENIED — withRBAC 守卫拒绝（用户角色为 VIEWER，常见于缓存污染）
        //      → 降级为纯问答继续对话（/api/chat 不检查角色，VIEWER 也能直接对话）
        //   2. L4_FORBIDDEN — checkAutomationGate 硬拒绝（真正的高风险动作）
        //      → 阻断并提示"风险过高"
        const json = await dispatchRes.json();
        const errorCode = json?.error || json?.code || "";
        if (errorCode === "RBAC_DENIED") {
          // RBAC 角色不足（VIEWER）→ 降级为纯问答，不阻断用户对话
          // 常见原因：workspaceCtxCache 缓存污染（dev 模式 10s TTL 后自动恢复）
          toast.warning("权限不足，已降级为纯问答", {
            description: "任务派发需要 MEMBER 角色，当前角色为 VIEWER。如需完整功能请重新登录。",
            duration: 6000,
          });
          // 不 return，继续走 sendMessage 降级为纯问答
        } else {
          // L4_FORBIDDEN 或其他 403 — 硬拒绝（不可降级，必须阻断）
          toast.error("风险过高，无法自动执行", {
            description: json.error || json.message || "请简化需求后重试，或通过人工审批通道发起",
          });
          return; // 不发送，保留输入让用户修改
        }
      }
      // 其他错误（500 等）→ 降级继续（纯问答）
    } catch (err) {
      // 网络错误 → 降级继续（仍可对话，只是无 taskId）
      console.warn("[handleSend] /api/tasks/dispatch 网络失败，降级为直接对话:", err);
    }

    // ═══ 阶段 2: 发送对话消息（answer 无 taskId；deliverable 带 taskId/workflowRunId/traceId） ═══
    // 修复（2026-08-04）：恢复临时上传文件内容注入 LLM 上下文
    // P1-9 清理 projectContext 时错误地连 filesContext 一起删除，但 Context Broker 的
    // projectFileRetriever 只查 relatedProjectId = projectId 的文件，临时上传文件无 projectId，
    // 永远不会被注入。现将 filesContext 拼接到 systemPrompt，确保 LLM 能看到文件内容。
    const finalSystemPrompt = filesContext
      ? `${enhancedSystemPrompt}\n\n[用户上传的文件内容]\n${filesContext}`
      : enhancedSystemPrompt;
    // 技能挂载：/api/skills/list 的 Skill.id 与插件 skillId 同属 skill 表，合并传递以便后端注入 SKILL.md
    const mergedSkillIds = [...(pluginSkillIds ?? []), ...(selectedSkillIds ?? [])];
    sendMessage(trimmedInput, finalSystemPrompt, apiModelId, taskId, workflowRunId, undefined, deepMode ? "deep_mode" : undefined, traceId, liveBrowserSessionId, activeAgentId ?? undefined, images?.map((img) => img.url), mergedSkillIds.length > 0 ? mergedSkillIds : undefined);
    clearNewTopicInput();

    // 关闭工作流上下文确认卡片
    setWorkflowContextCard(null);
  }, [input, combinedIsStreaming, useAnswerRuntimePath, answerRuntime, conversationId, sendMessage, pendingSystemPrompt, getApiModelId, clearNewTopicInput, activeAgentId, deepMode]);

  /**
   * 联网搜索模式发送 —— 先派发 /api/search/dispatch → 轮询 status → 注入结果 → 走对话
   * 设计原则（CLAUDE.md §11.7 + §2.2）：
   * - search evidence 拼到 content（不进 systemPrompt，避免污染服务端 governance prompt）
   * - 截断到 9000 字符（与 chat/route.ts:144 的 9500 留余量）
   * - 高风险（requiresApproval=true）→ toast 引导审批，不直接走对话
   * - traceId 前端生成，保证审计双向追溯
   */
  const handleSearchSend = useCallback(
    async (finalPrompt: string, searchMode: SearchModeValue, selectedConnectorIds?: string[]) => {
      if (!finalPrompt.trim() || combinedIsStreaming) return;

      // Phase E：双路径修复 —— 搜索模式下拉选"深度研究"时直接走 deep-research API，
      // 不走 dispatch + status 轮询路径，确保触发增强后的 executeDeepResearch 引擎。
      // Gemini 双栏（2026-08-30）：触发前先结束进行中的对话流（防 combinedIsStreaming 卡死），
      // 再调 openWith 启动左栏盘问 + 右栏展示。
      if (searchMode.primary === "deep_research") {
        stopStreaming();
        if (useAnswerRuntimePath) answerRuntime.cancel();
        // 互斥：右栏同时只能开一个面板，深度研究优先时关闭动态浏览器右栏
        useLiveBrowserViewerStore.getState().closeViewer();
        useResearchStudioStore.getState().openWith({ topic: finalPrompt, model: getApiModelId() });
        // 持久化用户消息（创建会话）：确保后续报告能追加到会话并出现在【最近】历史。
        // 否则仅 openWith 不落库，handleResearchReportReady 里 addAssistantMessage(report)
        // 会因 conversationIdRef 为空只改 React state，报告刷新/回【最近】即丢失。
        if (useAnswerRuntimePath) {
          await answerRuntime.addUserMessage(finalPrompt);
        } else {
          await addUserMessage(finalPrompt);
        }
        clearNewTopicInput();
        setWorkflowContextCard(null);
        return;
      }

      const apiModelId = getApiModelId();

      const result = await runSearchChatHandoff({
        query: finalPrompt,
        searchMode,
        baseSystemPrompt: pendingSystemPrompt,
        navigateToApproval: (checkpointId) => router.push(`/approvals/${checkpointId}`),
        sendChat: ({ content, systemPrompt, taskId, workflowRunId, frontendPrimary }) => {
          // G1 修复：taskId/workflowRunId 为 dispatch 返回的真实值（不再是 search-task-<random>）
          // Phase 5.7：搜索路径同样透传 liveBrowserSessionId 激活 LLM 工具调用闭环
          const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    // Phase 5.8：人工介入模式下不传 liveBrowserSessionId，暂停 LLM 工具调用
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;
          sendMessage(
            content,
            systemPrompt,
            apiModelId,
            taskId,
            workflowRunId,
            undefined, // projectId
            deepMode ? "deep_mode" : frontendPrimary,
            undefined,
            liveBrowserSessionId,
            activeAgentId ?? undefined,
          );
        },
      });

      if (result.ok) {
        clearNewTopicInput();
        setWorkflowContextCard(null);
      }
    },
    [
      combinedIsStreaming,
      getApiModelId,
      sendMessage,
      pendingSystemPrompt,
      clearNewTopicInput,
      router,
      activeAgentId,
      deepMode,
    ],
  );

  /**
   * 升级到深度研究：普通搜索完成后，用户点击"升级深度研究"按钮触发。
   * 调用 /api/search/deep-research 执行多轮迭代搜索，把综合报告注入对话。
   *
   * Phase A：透传 selectedConnectorIds 到 API，引擎内并行调用连接器数据源。
   * Phase E：搜索模式下拉选"深度研究"时也走此路径（双路径修复）。
   */
  const handleUpgradeToDeepResearch = useCallback(
    async (query: string, _taskId?: string | null, selectedConnectorIds?: string[]) => {
      if (!query.trim() || combinedIsStreaming) return;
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
      if (useAnswerRuntimePath) {
        await answerRuntime.addUserMessage(query);
      } else {
        await addUserMessage(query);
      }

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

      // 前端超时控制：与后端 maxDuration=330s + Python AbortSignal 330s 对齐
      // 浏览器 fetch 默认无超时，长时间等待会让用户以为卡死
      const FRONTEND_TIMEOUT_MS = 340_000; // 340s，略大于后端 330s 留出响应传输时间
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), FRONTEND_TIMEOUT_MS);

      try {
        const res = await fetchWithWorkspace("/api/search/deep-research", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query,
            maxIterations: 3,
            // 2026-08-31 Phase 1 模型透传：前端选中模型作为研究模型（Python 端 DeepSeek 兜底）
            model: getApiModelId(),
            // Phase A：透传对话框勾选的连接器 ID 列表（Phase R: Python 服务暂不消费）
            ...(hasConnectors ? { connectorIds: selectedConnectorIds } : {}),
          }),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const json = await res.json();

        if (!res.ok || !json.success || !json.data) {
          // 停止 spinner
          if (deepResearchTimerRef.current) {
            clearInterval(deepResearchTimerRef.current);
            deepResearchTimerRef.current = null;
          }
          setDeepResearchLoading(false);
          toast.dismiss(toastId);
          const errMsg = json.error || `HTTP ${res.status}`;
          toast.error("深度研究执行失败", { description: errMsg });
          // 在对话中推送错误消息（替代进度消息），让用户明确看到失败原因
          // —— 之前只显示 toast，用户可能误以为"还在研究中"
          const errorReport = [
            `> ⚠️ **深度研究执行失败**`,
            `> ${errMsg}`,
            "",
            "请稍后重试，或检查深度研究服务是否正常运行。",
          ].join("\n");
          if (useAnswerRuntimePath) {
            await answerRuntime.addAssistantMessage(errorReport);
          } else {
            await addAssistantMessage(errorReport);
          }
          return;
        }

        // 停止 spinner
        if (deepResearchTimerRef.current) {
          clearInterval(deepResearchTimerRef.current);
          deepResearchTimerRef.current = null;
        }
        setDeepResearchLoading(false);
        toast.dismiss(toastId);
        toast.success("深度研究完成，报告已推送");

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

        // 修复（2026-08-30）：截断只作用于「报告头 + 正文」，参考来源列表无条件保留到末尾，
        // 否则超长报告 substring 会把"## 参考来源"整段切掉，来源溯源丢失。
        const body = `${reportHeader}${synthesis}`;
        const truncatedBody =
          body.length > 15000
            ? body.substring(0, 15000) + "\n\n…（报告正文已截断，完整内容请查看深度研究结果）"
            : body;

        const fullReport = `${truncatedBody}${sourceList}`;

        // Phase UX-8：根据 useAnswerRuntimePath 分流推送完整报告
        // 注意：不传 userContent（user 气泡已在进度消息时推送过）
        if (useAnswerRuntimePath) {
          await answerRuntime.addAssistantMessage(fullReport);
        } else {
          await addAssistantMessage(fullReport);
        }
      } catch (err) {
        clearTimeout(timeoutId);
        // 停止 spinner
        if (deepResearchTimerRef.current) {
          clearInterval(deepResearchTimerRef.current);
          deepResearchTimerRef.current = null;
        }
        setDeepResearchLoading(false);
        toast.dismiss(toastId);
        const errMsg = err instanceof Error ? err.message : String(err);
        toast.error("深度研究失败", { description: errMsg });
        // 在对话中推送错误消息（替代进度消息），让用户明确看到失败原因
        // —— 网络错误/服务不可达/超时时，用户仍能在对话中看到失败原因
        const isAbortError =
          err instanceof Error && (err.name === "AbortError" || errMsg.includes("aborted"));
        const isNetworkError =
          err instanceof TypeError &&
          (err.message.includes("Failed to fetch") ||
            err.message.includes("NetworkError") ||
            err.message.includes("Load failed"));
        const errorReport = isAbortError
          ? [
              "> ⚠️ **深度研究超时**",
              `> 研究在 ${Math.round(FRONTEND_TIMEOUT_MS / 1000)}s 内未完成。`,
              "",
              "可能原因：研究主题过于复杂，或深度研究服务响应过慢。",
              "请缩小研究范围后重试，或稍后再试。",
            ].join("\n")
          : isNetworkError
          ? [
              "> ⚠️ **深度研究服务不可达**",
              `> ${errMsg || "无法连接到深度研究服务"}`,
              "",
              "请稍后重试，或联系管理员检查深度研究服务状态。",
            ].join("\n")
          : [
              "> ⚠️ **深度研究失败**",
              `> ${errMsg}`,
              "",
              "请稍后重试。",
            ].join("\n");
        if (useAnswerRuntimePath) {
          await answerRuntime.addAssistantMessage(errorReport);
        } else {
          await addAssistantMessage(errorReport);
        }
      }
    },
    [combinedIsStreaming, getApiModelId, addAssistantMessage, addUserMessage, answerRuntime, useAnswerRuntimePath],
  );

  // Phase E：同步 ref，让 handleSearchSend 在 deep_research 模式下能委托调用。
  //   react-hooks/refs：不在渲染期写 ref.current，改到 effect 内同步。
  useEffect(() => {
    handleUpgradeToDeepResearchRef.current = handleUpgradeToDeepResearch;
  });

  // 深研右栏报告就绪 → 推送为对话消息（2026-08-30 可找回修复）
  // 右栏 Studio 保留内存态实时展示，同时镜像到对话消息（agent in ConversationMessage），
  // 这样右栏关闭后用户能从未对话历史找回完整报告（含来源）。
  // 防重复（三层防御，2026-08-31）：
  //   1. 模块级 reportedSet（跨 DeepResearchCard 实例共享）——若 hasMessages 翻转导致组件
  //      重挂载，reportedRef 会重置触发第二次 → 产生两份报告；这里用全局 Set 去重。
  //   2. 会话恢复时（research-report-card → restoreFromReport，_restored=true）报告本来
  //      就已持久化在消息里，再次推送会立刻复制出一条一模一样的报告（历史 bug：每点击
  //      一次卡片就多存一份 45KB 消息，刷爆上下文 token），恢复链路直接跳过镜像。
  //   3. 写库前按 fingerprint 查询会话内是否已有相同报告消息（跨页面加载/多标签页兜底，
  //      因 reportedSet 只活在当前 JS 上下文，刷新后清空）。
  const handleResearchReportReady = useCallback(
    async (report: { synthesis: string; sourceUrls: string[]; topic: string; model?: string }) => {
      if (!report.synthesis.trim()) return;
      // 防重复第 2 层：从「报告折叠卡片」恢复的会话不镜像推送——报告已经在消息历史里
      if (useResearchStudioStore.getState().session?._restored === true) return;
      const fingerprint = report.synthesis.slice(0, 120);
      if (researchPushedSet.has(fingerprint)) return;
      researchPushedSet.add(fingerprint);
      // 2026-08-30 持久化修复：在报告消息末尾附加「报告折叠卡片」代码块。
      // 该代码块被 StreamdownRenderer 识别后渲染为可点击卡片，点击即可
      // restoreFromReport() 重建深研会话并重新打开右栏 HTML 报告（刷新后依然可找回）。
      // 2026-08-31 模型路由修复：必须把本次使用的模型写进 payload，否则从【最近】恢复会话时
      // session.model 为 undefined → render-html 无 model → callLlmJson 回退到 MiniMax（超时）。
      const model = report.model ?? useResearchStudioStore.getState().session?.model;
      const cardBlock = buildReportCardBlock({
        topic: report.topic,
        synthesis: report.synthesis,
        sourceUrls: Array.isArray(report.sourceUrls) ? report.sourceUrls : [],
        ...(model ? { model } : {}),
      });
      const reportMd = `> 📄 **深度研究报告**\n\n${report.synthesis}\n\n---\n\n${cardBlock}`;
      // 防重复第 3 层：写库前查询当前会话是否已存在同一报告（同一 synthesis 会产出
      // 同一 reportMd）。消息级指纹 = reportMd 首段（含 base64 卡片头）。
      // reportedSet 只活在当前页面 JS 上下文（刷新即清空、多标签页互不可见），
      // 会话消息里的持久化指纹才是跨页面加载的可靠真相。
      const convId = useAnswerRuntimePath
        ? answerRuntime.conversationId
        : conversationId;
      if (convId) {
        try {
          const res = await fetchWithWorkspace(`/api/conversations/${convId}`);
          const json = await res.json();
          const existing = (json?.data?.conversation?.messages ?? json?.conversation?.messages ?? []) as Array<{ role: string; content: string }>;
          if (existing.some((m) => m.role === "assistant" && m.content === reportMd)) {
            console.info("[deep-research] 同一报告消息已存在于会话，跳过重复镜像推送");
            return;
          }
        } catch (err) {
          // 查重失败不阻断推送（宁可推送也不丢报告），仅记录
          console.warn("[deep-research] 报告查重失败，继续推送:", err);
        }
      }
      if (useAnswerRuntimePath) {
        void answerRuntime.addAssistantMessage(reportMd);
      } else {
        void addAssistantMessage(reportMd);
      }
    },
    // 注意：本回调为 async（含写库前查重 fetch），DeepResearchCard 的 fire-and-forget
    // 调用方式（onReportReady?.(...)）不受影响。
    [addAssistantMessage, answerRuntime, useAnswerRuntimePath, conversationId],
  );

  // L3 确认后重试 dispatch
  const handleConfirmedSend = useCallback(async () => {
    if (!confirmationDialog) return;
    const { pendingInput, pendingSystemPrompt, pendingModelId, pendingFilesContext } = confirmationDialog;
    setConfirmationDialog(null);

    let taskId: string | undefined;
    let workflowRunId: string | undefined;

    try {
      const dispatchRes = await fetchWithWorkspace("/api/tasks/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inputText: pendingInput, confirmed: true }),
      });

      if (dispatchRes.ok) {
        const json = await dispatchRes.json();
        if (json.success && json.data) {
          taskId = json.data.taskId;
          workflowRunId = json.data.workflowRunId;
          setCurrentTaskContext({
            taskId: taskId!,
            workflowRunId: workflowRunId!,
            actionType: json.data.envelope.actionType,
            riskLevel: json.data.envelope.riskLevel,
            automationLevel: json.data.envelope.automationLevel,
            fallback: json.data.fallback,
          });
          setBannerDismissed(false);
        }
      } else {
        const json = await dispatchRes.json().catch(() => ({}));
        toast.error(json.error || "任务分发失败", {
          description: "将降级为直接对话模式",
        });
      }
    } catch (err) {
      console.warn("[handleConfirmedSend] dispatch 重试失败:", err);
    }

    // P1-9：移除 projectContext 参数（pendingFilesContext），后端已显式丢弃该字段
    // Phase 5.7：透传 liveBrowserSessionId 激活 LLM 工具调用闭环
    const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    // Phase 5.8：人工介入模式下不传 liveBrowserSessionId，暂停 LLM 工具调用
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;
    sendMessage(pendingInput, pendingSystemPrompt, pendingModelId, taskId, workflowRunId, undefined, undefined, undefined, liveBrowserSessionId, activeAgentId ?? undefined);
    clearNewTopicInput();
  }, [confirmationDialog, sendMessage, clearNewTopicInput, activeAgentId]);

  // ═══════════════════════════════════════════════════════════════
  // [Hermes] 工作流聊天桥接：从 URL 参数 ?workflowRunId=&intent=
  // 预填提示词到输入框 → 清除 URL 参数 → 等待用户确认并手动发送
  //
  // 设计原则：绝不自动发送！必须等用户确认上下文并手动点击发送。
  // ═══════════════════════════════════════════════════════════════


  // Effect: 读取 URL 参数 → 预填提示词 → 展示确认卡片 → 清除 URL
  useEffect(() => {
    const workflowRunId = searchParams.get("workflowRunId");
    const intent = searchParams.get("intent");

    // 特殊处理：create_automation 意图 — v3.00.18.04-beta 闭环优化:
    //   1. 预填引导文本,让用户与 AI 讨论方案
    //   2. 用户说"确认执行方案X"后,后端 chat/route.ts 通过 extractAutomationJson
    //      提取 LLM 输出的 [SCHEDULE_JSON]/```json``` 块并创建 UserSchedule
    //   3. 前端通过 toast 引导用户回到 /workspace/automations 查看已创建的任务
    //   4. 任务以 enabled=false 创建,在"任务模板"tab 的"AI 建议"区等待用户确认启用
    //   修复 v3.00.18.04-beta: 提示词明确告知 LLM 在末尾输出确认机制说明,
    //     让用户清楚地知道下一步如何确认执行(原提示词仅说「我选定后说确认执行」,
    //     LLM 可能不输出明确指引,导致用户"不知道下一步怎么办")
    //   修复 v3.00.18.04-beta.2: 注入 SCHEDULE_AUTOMATION_SYSTEM_PROMPT 强制 LLM
    //     在用户确认时输出 [SCHEDULE_JSON] 块,防止 LLM 虚构执行报告(如编造
    //     "CRON-20260726-DSYNC-5M-001"、同步 1238 条记录等不存在的内容)
    if (intent === "create_automation" && !workflowAutoTriggeredRef.current) {
      workflowAutoTriggeredRef.current = true;

      const automationPrompt = `我要创建定时任务。请给3个方案（含 cron 表达式和优势说明），并在末尾明确告知我如何确认执行（例如：回复「确认执行方案1」即可创建该任务）。`;

      // 专用 systemPrompt:引导 LLM 走"方案→确认→[SCHEDULE_JSON]"闭环
      // 关键约束:禁止虚构执行报告,确认时必须输出结构化 JSON 块
      const scheduleSystemPrompt = `你正在协助用户创建定时自动化任务（ORRIX Schedule）。请严格遵守以下规则：

【流程阶段】
- 阶段1（规划）：用户请求方案时,输出 3 个不同 cron 的方案,每个方案包含：方案编号、任务名称、cron 表达式（5 段 Unix cron）、优势说明。在末尾告知用户：「回复「确认执行方案N」即可创建该任务」。
- 阶段2（确认）：用户回复"确认执行方案N"或类似确认意图时,从已输出的方案中选取对应的一项,在回答末尾必须输出 [SCHEDULE_JSON] 块,格式如下：
[SCHEDULE_JSON]
{"name":"任务名称","cronExpression":"0 9 * * *","description":"任务描述"}
[/SCHEDULE_JSON]

【硬性约束】
1. 禁止虚构执行结果：不得编造"任务已执行""同步N条记录""执行ID:CRON-XXX""RUN-XXX"等任何执行报告。任务实际执行由后端 cron 调度器在到点后触发,本对话仅完成"创建任务"动作。
2. 必须输出结构化标记：用户确认时如不输出 [SCHEDULE_JSON] 块,后端将无法创建任务,用户将看不到任何结果。
3. 任务以 enabled=false 创建：创建后用户需在「自动化」面板的"任务模板"tab 中手动启用,任务才会按 cron 自动触发。
4. cron 必须是 5 段 Unix cron（分 时 日 月 周）。例如每天9:00 → "0 9 * * *"。
5. 任务名称简洁（≤30字）,描述清晰（≤100字）,便于用户在任务列表中识别。

【输出风格】
- 方案阶段：直接列出 3 个方案,每个方案独立成段。
- 确认阶段：简短确认后立即输出 [SCHEDULE_JSON] 块,块外不输出多余说明。`;

      setInput(automationPrompt);
      setPendingSystemPrompt(scheduleSystemPrompt);
      toast.message("已为你打开定时任务助手", {
        description: "讨论完成后,任务将自动创建。请回到「自动化」主板块的「任务模板」tab 确认启用",
        action: { label: "前往自动化", onClick: () => router.push("/workspace/automations") },
        duration: 8000,
      });

      // 清除 URL 参数
      const nextParams = new URLSearchParams(searchParams.toString());
      nextParams.delete("intent");
      const qs = nextParams.toString();
      router.replace(`/workspace/chat${qs ? `?${qs}` : ""}`);
      return;
    }

    // 常规工作流桥接
    if (!workflowRunId || workflowAutoTriggeredRef.current) return;

    workflowAutoTriggeredRef.current = true;

    // 构建预填提示词 — 不包含"请直接开始"，用户可编辑
    const autoPrompt = `请执行工作流 [${
      intent ?? "未指定"
    }]。工作流运行实例：${workflowRunId}`;

    setInput(autoPrompt);

    // 展示上下文确认卡片
    setWorkflowContextCard({
      intent: intent ?? "未指定",
      workflowRunId,
    });

    // 清除 URL 参数防止刷新重新预填
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("workflowRunId");
    nextParams.delete("intent");
    const qs = nextParams.toString();
    router.replace(`/workspace/chat${qs ? `?${qs}` : ""}`);
  }, [searchParams, setInput, setPendingSystemPrompt, router]);

  // 用户手动发送后关闭确认卡片（在 handleSend 内部 setWorkflowContextCard(null)）

  // L3 确认取消 — 保留输入
  const handleCancelConfirmation = useCallback(() => {
    setConfirmationDialog(null);
  }, []);

  const handleQuickActionSelect = useCallback(
    (prompt: string, systemPrompt?: string) => {
      setInput(prompt);
      setPendingSystemPrompt(systemPrompt);
    },
    [setInput, setPendingSystemPrompt],
  );



  return (
    <PageTransition>
      {/* Phase 5.8：可拖动分割线布局
          - 始终用 ResizablePanelGroup，浏览器面板关闭时只渲染左栏（独占 100%）
          - 浏览器面板打开时渲染左栏 + 手柄 + 右栏（65/35 比例，可拖动调整）
          - 移动端浏览器改为全屏抽屉，避免聊天正文被水平分栏挤压
          - key 随 isLiveBrowserOpen 变化 → PanelGroup 重新挂载，重新计算布局
          - 宽度比例持久化到 localStorage（autoSaveId） */}
      <ResizablePanelGroup
        // Gemini 双栏（2026-08-30）：
        // - 深度研究展开右栏时用独立 key "research-dual" + 不传 storageKey（不持久化布局），
        //   避免浏览器遗留的单栏 layout 覆盖右栏 defaultSize 导致右栏被拦为 0 宽度。
        // - 浏览器右栏用 "browser-dual" + 持久化 key（可拖动记住比例）。
        key={
          (isResearchStudioOpen && isResearchStudioExpanded && !isLiveBrowserOwned)
            ? "research-dual"
            : isLiveBrowserOwned && !isMobileViewport
            ? "browser-dual"
            : "single"
        }
        direction="horizontal"
        className="h-full bg-background"
        storageKey={
          isResearchStudioOpen && isResearchStudioExpanded && !isLiveBrowserOwned
            ? undefined
            : "live-browser-panel-size"
        }
      >
        <ResizablePanel defaultSize={(isLiveBrowserOwned || (isResearchStudioOpen && isResearchStudioExpanded)) && !isMobileViewport ? "60" : "100"} minSize="30" className="min-w-0">
          {/* 左栏：整个中栏设为可滚动 */}
          <div className="h-full min-w-0 min-h-0 overflow-y-auto flex flex-col relative">
              {/* 顶部操作控制栏（常驻，已精简） — 修复 v3.44.03-dev：移除
                  backdrop-blur，避免 sticky 元素 + backdrop-filter 合成层
                  hit-test 错位 bug。修复 v3.44.05-dev：移除 border-b
                  （用户反馈线框干扰视觉），视觉分层仅靠 bg-background/90
                  半透明背景。 */}
          <div className="sticky top-0 flex justify-between items-center px-4 md:px-8 py-3 bg-background/90 z-20 shrink-0">
            {/* 左侧：轻量状态提示（默认推断，不再暴露选择器） */}
            <div className="flex items-center gap-2">
              <StatusHint automationLevel={automationLevel} />
              {/* 修复 v2：dev 环境兼容模式一行小字提示。
                  仅 process.env.NODE_ENV !== "production" 时出现。
                  提示用户当前走 legacy /api/chat，便于排查 gate flag 配置。 */}
              {showLegacyBanner && (
                <span
                  data-testid="legacy-fallback-hint"
                  className="text-[10px] text-muted-foreground/70 hidden md:inline"
                  title="回答运行时未启用，当前走 /api/chat 兼容通道"
                >
                  兼容模式
                </span>
              )}
            </div>

            {/* 右侧：有对话消息时显示新对话按钮 */}
            {hasMessages && (
              <Button onClick={() => {
                clearMessages();
                if (useAnswerRuntimePath) answerRuntime.clearMessages();
              }} variant="outline" size="sm" className="gap-1.5 rounded-full">
                <Plus className="size-3.5" />
                新对话
              </Button>
            )}
          </div>

          {/* 行业包未安装提醒 — 仅在未安装任何行业包时展示 */}
          <IndustryPackReminder />

          {/* 工作流上下文确认卡片 — 预填模式下展示，3 秒后自动 fade-out（v2） */}
          <AnimatePresence>
            {workflowContextCard && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.25 }}
              >
                <WorkflowContextConfirmCard
                  intent={workflowContextCard.intent}
                  workflowRunId={workflowContextCard.workflowRunId}
                />
              </motion.div>
            )}
          </AnimatePresence>

          {/* 对话历史 — 移除内部滚动，改为由外层容器滚动 */}
          {hasMessages && (
            <div className="flex-1 px-4 md:px-8 pt-6 pb-2">
              <div className="max-w-2xl mx-auto">
                {/* Deep Research Gemini 双栏（2026-08-30）：
                    左栏对话流顶部常驻 DeepResearchCard —— 承载 盘问/方案 交互（可作答）。
                    右栏 ResearchStudio 仅展示 检索/报告，由 expanded 控制开关。 */}
                <DeepResearchCard onReportReady={handleResearchReportReady} />

                {/* 修复 v2：移除 TaskDispatchBanner 与 DeliveryCard 在 chat 内的渲染调用。
                    所有派发动作的 taskId / workflowRunId / ExecutionEvent / ActionReceipt
                    仍写入 AuditLog（AGENTS.md §6.2 必备），
                    用户查看时去 /approvals 或 /workspace/workflows/[id] 独立路由。
                    后端真相链（dispatchTaskFromChat + WorkflowRun + ApprovalCheckpoint）
                    完全保留，仅 UI 投影层隐藏。 */}
                <ConversationArea
                  messages={messages}
                  renderableMessages={useAnswerRuntimePath ? answerRuntime.renderableMessages : undefined}
                  isStreaming={combinedIsStreaming}
                  streamingContent={streamingContent}
                  streamingReasoning={streamingReasoning}
                  currentTrace={currentTrace}
                  conversationId={conversationId}
                  onClearMessages={() => {
                    clearMessages();
                    if (useAnswerRuntimePath) answerRuntime.clearMessages();
                  }}
                  onEditMessage={setInput}
                  onActivateAgent={handleDirectActivateAgent}
                  onRetryAnswer={() => {
                    // 重试：重新发送上一条用户消息（answerRuntime 内部会处理）
                    // 本批最简实现：由用户手动重新发送
                  }}
                  onCancelAnswer={useAnswerRuntimePath ? answerRuntime.cancel : undefined}
                  onOpenTrace={(traceId) => {
                    router.push(`/workspace/traces/${encodeURIComponent(traceId)}`);
                  }}
                  onOpenWorkflow={(workflowRunId) => {
                    router.push(`/workspace/workflows/${encodeURIComponent(workflowRunId)}`);
                  }}
                  onOpenTask={(taskId) => {
                    router.push(`/workspace/tasks/${encodeURIComponent(taskId)}`);
                  }}
                  onUpgradeToDeepResearch={handleUpgradeToDeepResearch}
                  deepResearchLoading={deepResearchLoading}
                  deepResearchStage={deepResearchStage}
                />

                {/* 修复 v2：定时任务创建浮动栏在 chat 视图不再出现。
                    用户讨论完成后，前往上 toast 提示的 /workspace/automations 独立页面完成创建。
                    /api/schedules 真实创建能力保留。 */}
              </div>
            </div>
          )}

          {/* 输入框 + 快捷入口 — 使用 sticky 悬浮在底部
              修复 v3.44.03-dev：移除 `backdrop-blur`，避免 sticky 元素
              + backdrop-filter 已知 CSS bug（Chrome ≤110 / Firefox / Safari
              均报告：sticky 合成层 + backdrop-filter 会导致子元素 hit-test
              区域与视觉位置错位，工具栏底部 8-16px 区域点击穿透）。
              修复 v3.44.05-dev：移除 border-t（用户反馈线框干扰视觉）。
              视觉分层：CommandBox 自身 bg-card rounded-lg border 已提供
              足够视觉边界，sticky 外层不再需要 border。 */}
          <div
            className={cn(
              "px-4 md:px-8 w-full",
              hasMessages
                ? "sticky bottom-0 shrink-0 pb-6 pt-2 bg-background/90 z-10"
                : "flex-1 flex flex-col items-center justify-center min-h-full",
            )}
          >
            <>
              {/* 2026-09-01 修复：移除 my-auto。原写法（my-auto + 无 justify-center）下，
                  flex 空闲空间被 my-auto 的下边距全部吸收，把「快捷入口」作为第二个子元素
                  推到容器最底边——矮视口下整体折叠在屏幕外，看起来像"四个入口消失了"。
                  现对齐项目空间空状态的正确模式：justify-center 整组居中，卡片紧跟输入框。 */}
              <div className="w-full max-w-2xl mx-auto">
                {!hasMessages && (
                  <h1
                    className="text-center text-xl md:text-2xl text-foreground/90 mb-6 tracking-wide font-medium"
                    style={{ fontFamily: '"Microsoft YaHei", "微软雅黑", -apple-system, sans-serif' }}
                  >
                    {username}, 有什么可以帮你的？
                  </h1>
                )}
                {/* 空状态也渲染 DeepResearchCard（openWith 后即显示盘问卡，无需先有历史消息）。
                    仅当无历史消息时在此渲染，避免与对话流顶部（hasMessages 块内）的
                    DeepResearchCard 重复出现。 */}
                {!hasMessages && (
                  <DeepResearchCard onReportReady={handleResearchReportReady} />
                )}
                <CommandBox
                  value={input}
                  onChange={setInput}
                  onSubmit={handleSend}
                  onSearchSubmit={handleSearchSend}
                  onStop={() => {
                    if (useAnswerRuntimePath) {
                      answerRuntime.cancel();
                    } else {
                      stopStreaming();
                    }
                  }}
                  isStreaming={combinedIsStreaming}
                  error={combinedError}
                  selectedModelId={selectedModelId}
                  onModelChange={handleModelChange}
                  onOpenLiveBrowser={handleOpenLiveBrowser}
                  deepMode={deepMode}
                  onDeepModeChange={setDeepMode}
                />
              </div>

              {/* 快捷入口：仅空状态展示，置于输入框下方 */}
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
                        <QuickCards
                          onSelect={handleQuickActionSelect}
                          onWorkflowSelect={handleWorkflowSelect}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
            </>
          </div>
        </div>
          </ResizablePanel>

          {/* 可拖动手柄 + 右栏：桌面端仅本页归属的浏览器面板或深度研究面板打开时渲染
               （深度研究 vs 浏览器互斥：右栏同一时刻只渲染一个，避免宽度争抢） */}
          {(isLiveBrowserOwned || (isResearchStudioOpen && isResearchStudioExpanded)) && !isMobileViewport && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel
                defaultSize={isResearchStudioOpen && isResearchStudioExpanded && !isLiveBrowserOwned ? "40" : "35"}
                minSize="20"
                className="min-w-0"
              >
                {isResearchStudioOpen && isResearchStudioExpanded && !isLiveBrowserOwned ? (
                  <ResearchStudio />
                ) : (
                  browserViewport
                )}
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>

      {/* Mobile keeps the live browser in a full-screen drawer because a 65/35
          horizontal split leaves too little width for Markdown tables and code. */}
      {isLiveBrowserOwned && isMobileViewport && (
        <div className="fixed inset-0 z-50 flex flex-col bg-background">
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
            <span className="text-sm font-medium">实时浏览器</span>
            <Button type="button" variant="outline" size="sm" onClick={closeViewer}>
              返回对话
            </Button>
          </header>
          <div className="min-h-0 flex-1">{browserViewport}</div>
        </div>
      )}

      {/* 修复 v2：RiskConfirmDialog 在 chat 内不再渲染。
          L3 高风险统一走 toast → /approvals 流程（AGENTS.md §6.5）。
          state / handler 保留以防御未来扩展。 */}
{/* <RiskConfirmDialog ... /> 保留注释备查 */}

      {/* 智能体自进化向导弹窗 */}
      <NewAgentDialog
        open={isWizardOpen}
        onOpenChange={setIsWizardOpen}
        defaultDescription={wizardDescription}
      />

      {/* 代码框 HTML「眼睛」预览侧边栏（非模态浮层，负责全屏/下载/关闭） */}
      <HtmlPreviewSidebar />
    </PageTransition>
  );
}
