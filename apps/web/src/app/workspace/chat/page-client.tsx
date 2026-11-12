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
import { ChatSwarmPanel } from "@/components/pages/new/chat-swarm-panel";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { ConversationArea } from "@/components/pages/new/conversation-area";
import { shouldHandleLoadParam } from "@/lib/chat-history";

import { IndustryPackReminder } from "@/components/pages/new/industry-pack-reminder";
import { ConfigDoctorCard } from "@/components/pages/new/config-doctor-card";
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
import { useUiStore } from "@/stores/ui-store";
import { useAgentStore } from "@/stores/agent-store";
import { useSessionStore } from "@/stores/session-store";
import { useModelPreference } from "@/hooks/use-model-preference";
import { toast } from "sonner";
import { NewAgentDialog } from "@/app/workspace/agents/_components/new-agent-dialog";
import type { AutomationLevel } from "@orrix/agent-os/event-contracts";
import { runSearchChatHandoff } from "@/lib/search-chat-handoff";
import { fetchWithWorkspace } from "@/lib/api-client";
// @智能体 简短中英文标签（与 @提及选中同格式：如「Leon 外贸增长黑客」）
import { formatAgentMentionLabel } from "@/lib/agent-taxonomy";
// 代码框 HTML「眼睛」预览：右侧边栏预览真实网页效果（代码保留在对话框内）
import { HtmlPreviewSidebar } from "@/components/common/html-preview-sidebar";
// 深度研究触发词检测（普通聊天输入「深度研究 …」→ SSE 实时面板路径）
import { detectSearchIntent } from "@/components/pages/new/search-detect";
// 深度研究报告 → 生成演示 PPT：预设/指令构建（systemPrompt 含一次性成稿+预算纪律）
import {
  createPptGenerateHandler,
  type PptGenerationRequest,
} from "@/lib/ppt-generation";
// 深度研究实时过程（SSE）消费
import { useDeepResearchStream } from "@/hooks/use-deep-research-stream";
import { buildDeepResearchReportMarkdown } from "@/lib/deep-research-report";
// 2026-11-03 多话题工作区：每个话题独立 useChat 实例，后台话题持续流式直到完成
import {
  useChatTopicsStore,
  ensureActiveTopicId,
  type ChatTopic,
} from "@/stores/chat-topics-store";
import { X } from "lucide-react";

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
 * v3.44.x：默认仅显示图标，hover 或点击时展开文字说明。
 * 2026-11-05 用户反馈：图标原先位于顶部栏左侧，正压在话题标签「新话题」下方，
 * 易被误点击产生歧义；迁移至对话框右上角，tooltip 改为向左展开（贴右缘不溢出）。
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

      {/* 展开的文字说明（hover 或聚焦/点击时显示；贴右上角 → 向左展开） */}
      <div
        role="tooltip"
        className={cn(
          "pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-2 whitespace-nowrap",
          "rounded-md border border-border/60 bg-background/95 px-2 py-1 text-xs text-muted-foreground shadow-lg",
          "transition-all duration-150",
          expanded
            ? "opacity-100 translate-x-0"
            : "opacity-0 translate-x-1"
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
 *
 * 2026-11-03 多话题工作区改造：
 * - 侧边栏【新对话】右侧【+】/ 页内【+】可随时新增话题框；
 * - 每个话题持有独立 useChat 实例并常驻挂载（隐藏 ≠ 卸载），
 *   后台话题的流式对话继续直到完成为止；
 * - 点击标签随时切换话题查看进度；后台话题完成时打未读点提示。
 */
export default function NewTopicPage() {
  return (
    <Suspense fallback={null}>
      <NewTopicPageInner />
    </Suspense>
  );
}

function NewTopicPageInner() {
  const topics = useChatTopicsStore((s) => s.topics);
  const rawActiveId = useChatTopicsStore((s) => s.activeTopicId);
  const setActiveTopic = useChatTopicsStore((s) => s.setActiveTopic);
  const addTopic = useChatTopicsStore((s) => s.addTopic);
  const removeTopic = useChatTopicsStore((s) => s.removeTopic);

  // 兜底：激活 ID 失效（如刷新后 store 重建）时纠正到最后一个话题
  const activeTopicId = ensureActiveTopicId(topics, rawActiveId);

  const handleAddTopic = useCallback(() => {
    addTopic();
  }, [addTopic]);

  return (
    <PageTransition>
      <div className="h-full flex flex-col min-h-0">
        {/* 话题标签栏：多话题时展示；「+」随时新增话题框 */}
        {topics.length > 1 && (
          <div className="shrink-0 flex items-center gap-1.5 px-4 md:px-8 pt-2 overflow-x-auto">
            {topics.map((topic) => (
              <TopicTab
                key={topic.id}
                topic={topic}
                active={topic.id === activeTopicId}
                onActivate={() => setActiveTopic(topic.id)}
                onClose={() => removeTopic(topic.id)}
              />
            ))}
            <button
              type="button"
              onClick={handleAddTopic}
              title="新增话题（当前对话继续在后台运行）"
              aria-label="新增话题"
              className="shrink-0 flex items-center justify-center size-7 rounded-full border border-dashed border-border/70 text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors"
            >
              <Plus className="size-3.5" />
            </button>
          </div>
        )}

        {/* 话题视图层：所有话题常驻挂载，仅激活话题可见（display:none 保持后台流式不中断） */}
        <div className="flex-1 min-h-0 relative">
          {topics.map((topic) => (
            <div
              key={topic.id}
              className={cn("absolute inset-0 flex flex-col", topic.id !== activeTopicId && "hidden")}
            >
              <ChatTopicView topicId={topic.id} active={topic.id === activeTopicId} />
            </div>
          ))}
        </div>
      </div>
    </PageTransition>
  );
}

/** 单个话题标签：标题 + 状态点（生成中呼吸 / 后台完成未读）+ 关闭 */
function TopicTab({
  topic,
  active,
  onActivate,
  onClose,
}: {
  topic: ChatTopic;
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={0}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") onActivate();
      }}
      title={active ? topic.title : `查看进度：${topic.title}`}
      className={cn(
        "group/tab shrink-0 flex items-center gap-1.5 h-8 pl-3 pr-1.5 rounded-full text-xs cursor-pointer select-none transition-colors",
        active
          ? "bg-accent text-foreground font-medium"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      <span className={cn("size-1.5 rounded-full shrink-0", topic.isStreaming ? "bg-primary animate-pulse" : topic.hasUnread ? "bg-emerald-500" : "bg-border")} />
      <span className="max-w-32 truncate">{topic.title}</span>
      <button
        type="button"
        aria-label={`关闭话题「${topic.title}」`}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="shrink-0 flex items-center justify-center size-4 rounded-full text-muted-foreground/60 opacity-0 group-hover/tab:opacity-100 hover:text-foreground hover:bg-background/80 transition-all"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/**
 * 单话题视图：旧 NewTopicPageInner 主体，改造为多话题实例。
 * - topicId 隔离输入框内容与流式状态上报；
 * - 组件由父级保持挂载（隐藏时 display:none），SSE 流不中断。
 */
function ChatTopicView({ topicId, active }: { topicId: string; active: boolean }) {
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
    setMessages,
    isStreaming,
    streamingContent,
    streamingReasoning,
    streamPhase,
    streamStages,
    error,
    conversationId,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    currentTrace,
    addAssistantMessage,
    addUserMessage,
    appendExternalMessages,
    revealMessage,
    ensureConversation,
    // PR-1.5：配置体检卡片
    configDoctorReport,
    dismissConfigDoctorReport,
  } = useChat({
    // 2026-11-03 服务端任务持久化：服务端为每次对话注册后台运行（X-Bg-Run-Id）。
    // 话题切路由卸载后，重进时凭该 ID 轮询 /api/chat/background 恢复进度。
    onBackgroundRunId: useCallback(
      (runId: string) => {
        useChatTopicsStore.getState().setTopicBackgroundRunId(topicId, runId);
      },
      [topicId],
    ),
    // 2026-11-05【+】失效修复：加载历史对话（?load= / 后台运行落库）后把会话
    // 归属到当前话题——(1) 回填 conversationId，addTopic 防重护栏据此判「已触达」，
    // 不再把满屏对话的话题误判为空话题导致点【+】零响应；(2) 用首条用户消息
    // 命名标签（此前加载历史后标签仍显示「新话题」，多标签时无法区分）。
    onConversationLoaded: useCallback(
      (conversationId: string, msgs: Array<{ role: string; content: string }>) => {
        useChatTopicsStore.getState().setTopicConversationId(topicId, conversationId);
        const firstUser = msgs.find((m) => m.role === "user");
        if (firstUser) {
          useChatTopicsStore.getState().setTopicTitleIfDefault(topicId, firstUser.content);
        }
      },
      [topicId],
    ),
  });

  // ── 2026-11-03 跨路由后台进度恢复 ─────────────────────────────
  // 话题组件因切路由卸载后，服务端后台运行继续生成直到完成。
  // 重新挂载时若本地无消息且该话题有后台运行：轮询 /api/chat/background，
  // running 时实时渲染部分内容；终态后从数据库加载完整对话（含 trace）。
  const topicBackgroundRunId = useChatTopicsStore(
    (s) => s.topics.find((t) => t.id === topicId)?.backgroundRunId ?? null,
  );
  const bgRestoreRunIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!topicBackgroundRunId) return;
    if (messages.length > 0) return; // 本地已有内容（前台从未中断），无需恢复
    if (bgRestoreRunIdRef.current === topicBackgroundRunId) return; // 已在恢复中
    bgRestoreRunIdRef.current = topicBackgroundRunId;

    let stopped = false;
    const bgUserMsgId = `bg-user-${topicBackgroundRunId}`;
    const bgAssistantMsgId = `bg-assistant-${topicBackgroundRunId}`;

    const upsertLive = (userContent: string, assistantContent: string) => {
      setMessages((prev) => {
        let next = prev;
        if (!next.some((m) => m.id === bgUserMsgId) && userContent) {
          next = [
            ...next,
            { id: bgUserMsgId, role: "user", content: userContent, timestamp: new Date() },
          ];
        }
        const existing = next.find((m) => m.id === bgAssistantMsgId);
        if (existing) {
          if (existing.content !== assistantContent) {
            next = next.map((m) =>
              m.id === bgAssistantMsgId ? { ...m, content: assistantContent } : m,
            );
          }
        } else {
          next = [
            ...next,
            {
              id: bgAssistantMsgId,
              role: "assistant",
              content: assistantContent,
              timestamp: new Date(),
            },
          ];
        }
        return next;
      });
    };

    void (async () => {
      while (!stopped) {
        try {
          const res = await fetch(
            `/api/chat/background?runId=${encodeURIComponent(topicBackgroundRunId)}`,
          );
          if (!res.ok) return; // 运行已过期/无权限：放弃恢复（不影响手动对话）
          const json = (await res.json()) as {
            data?: {
              run?: {
                status: "running" | "done" | "error" | "stopped";
                content: string;
                lastError?: string | null;
                userContent: string;
                conversationId: string | null;
              };
            };
          };
          const run = json?.data?.run;
          if (!run) return;
          useChatTopicsStore.getState().setTopicStreaming(topicId, run.status === "running");

          if (run.status === "running") {
            upsertLive(run.userContent, run.content || "…");
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }

          // 终态：优先从数据库加载完整对话（服务端已落库）
          if (run.status === "done" && run.conversationId) {
            await loadConversation(run.conversationId);
          } else if (run.content || run.userContent) {
            // 失败终态携带原因（2026-11-05）：后台 run 的 lastError 不再静默丢弃
            upsertLive(
              run.userContent,
              run.content || `（后台任务未产出内容${run.lastError ? `：${run.lastError}` : ""}）`,
            );
          }
          break;
        } catch {
          return; // 网络异常：放弃本轮恢复
        }
      }
    })();

    return () => {
      stopped = true;
    };
    // 注意：不依赖 messages.length —— upsertLive 写入消息会触发 effect 重跑，
    // 其 cleanup 会误杀轮询循环；重启守卫由 bgRestoreRunIdRef 承担。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicBackgroundRunId, setMessages, loadConversation, topicId]);

  // 动态浏览器入口 hook（独立调用 openLiveSession + openViewer，不依赖搜索流程）
  const { handleOpenLiveBrowser } = useOpenLiveBrowser("chat");
  // Phase 5.8 / 5.8.1：查询浏览器面板 isOpen 状态（用于决定渲染 ResizablePanelGroup 还是单栏）
  // 同时获取 viewerUrl 用于区分 VNC / Screencast / img 轮询模式
  // 【页面级隔离】仅渲染归属本页面（owner="chat"）的浏览器面板，
  //   杜绝主对话框打开的浏览器在项目空间被同时显示（owner 由 openViewer 写入）
  const { isOpen: isLiveBrowserOpen, viewerUrl: liveViewerUrl, owner: liveBrowserOwner, closeViewer } = useLiveBrowserPanel();
  const isLiveBrowserOwned = isLiveBrowserOpen && liveBrowserOwner === "chat";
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

  // 2026-09-06 退役说明：Answer Runtime（/api/conversations/respond）双路径已移除，
  // 统一走 legacy useChat（/api/chat）——生产环境门控本就关闭，此为当前实际运行路径。
  const combinedIsStreaming = isStreaming;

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

  const hasMessages = messages.length > 0;

  const combinedError = error;

  const workflowAutoTriggeredRef = useRef(false);

  // Phase E：持有 handleUpgradeToDeepResearch 的稳定引用，
  // 让 handleSearchSend 在 searchMode.primary === "deep_research" 时能直接委托，
  // 避免 useCallback 之间的顺序依赖（双路径修复）。
  const handleUpgradeToDeepResearchRef = useRef<
    (
      query: string,
      taskId?: string | null,
      selectedConnectorIds?: string[],
      skillIds?: string[],
    ) => void
  >(() => {});

  // 上下文确认卡片状态（URL 参数已清除，从 ref 读取持久化值）
  // 修复 v2：卡片展示 3 秒后自动消失，不再常驻。
  const [workflowContextCard, setWorkflowContextCard] = useState<{
    intent: string;
    workflowRunId: string;
  } | null>(null);

  // B 阶段双速路由：知识增强开关（L1 显式触发，默认关闭）
  const [deepMode, setDeepMode] = useState(false);
  // 2026-10-16 多智能体协作（全自动）：系统识别复杂问题后自动介入；执行中的 swarmId
  const [activeSwarmId, setActiveSwarmId] = useState<string | null>(null);
  // 深度研究实时过程（SSE 消费）：取代旧的假阶段 spinner
  const {
    live: deepResearchLive,
    start: startResearchStream,
    cancel: cancelResearchStream,
    reattach: reattachResearchStream,
  } = useDeepResearchStream();

  // 2026-11-03 新对话闭环修复：研究若在用户跳离页面期间完成（报告暂存在单例
  // pendingResult），重新挂载时立即补投递到当前会话；进行中则重绑投递出口。
  useEffect(() => {
    reattachResearchStream((result) => {
      void addAssistantMessage(buildDeepResearchReportMarkdown(result.topic, result));
    });
    // addAssistantMessage 变化时重绑出口即可；pendingResult 只投递一次（reattach 内清空）
  }, [reattachResearchStream, addAssistantMessage]);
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

  // 2026-11-03 多话题改造：输入态按话题隔离（存 chat-topics-store），
  // 替代原共享的 ui-store.newTopicInput —— 各话题输入互不干扰。
  const input = useChatTopicsStore((s) => s.inputs[topicId] ?? "");
  const setTopicInput = useChatTopicsStore((s) => s.setTopicInput);
  const clearTopicInput = useChatTopicsStore((s) => s.clearTopicInput);
  const setTopicStreaming = useChatTopicsStore((s) => s.setTopicStreaming);
  const setTopicTitleIfDefault = useChatTopicsStore((s) => s.setTopicTitleIfDefault);
  const setInput = useCallback(
    (value: string | ((prev: string) => string)) => setTopicInput(topicId, value),
    [topicId, setTopicInput],
  );
  const pendingSystemPrompt = useUiStore((s) => s.newTopicPendingSystemPrompt);
  const setPendingSystemPrompt = useUiStore((s) => s.setNewTopicPendingSystemPrompt);
  const storeSetModelId = useUiStore((s) => s.setNewTopicModelId);

  // 向话题标签上报流式状态：后台话题完成时由 store 打未读点（可点击查看进度）
  useEffect(() => {
    setTopicStreaming(topicId, combinedIsStreaming);
  }, [topicId, combinedIsStreaming, setTopicStreaming]);

  // 模型选择偏好 Hook：暴露 selectedModelId + handleModelChange 给 CommandBox
  const { selectedModelId, handleModelChange, getApiModelId } = useModelPreference(storeSetModelId);

  // 2026-11-05【+】可见响应：侧栏/页内【+】调用 addTopic 时（含命中防重复用）
  // 递增全局 topicFocusSignal，CommandBox 以其为 focusKey——值变化即聚焦输入框，
  // 保证每次点击【+】都有可见响应（光标落进输入框），不再「点了没反应」。
  // 隐藏话题（display:none）的聚焦 attempt 为 no-op，仅当前可见话题实际聚焦。
  const topicFocusSignal = useChatTopicsStore((s) => s.topicFocusSignal);

  // 任务调度相关状态（Hermes 真实闭环）
  const [automationLevel] = useState<AutomationLevel>("L2");


  // 从 /recent 点击跳转时通过 ?load=conversationId 自动加载历史对话
  //
  // 2026-11-10 P0 修复（上下文丢失）：所有话题常驻挂载（display:none 保流），
  // 该 effect 原先在**每个话题**内执行 —— 点一次最近对话会把所有话题的
  // messages/conversationId 全部覆盖成同一条历史（旧话题上下文被清空，
  // 若旧话题仍在流式，其回包还会写进新会话）。
  // 现收敛为：仅活跃话题消费 ?load=，且同一 loadId 只处理一次；
  // 加载前若本话题仍在流式，先终止旧流，避免跨会话写入。
  const searchParams = useSearchParams();
  const handledLoadIdRef = useRef<string | null>(null);
  useEffect(() => {
    const loadId = searchParams.get("load");
    if (!loadId) {
      handledLoadIdRef.current = null;
      return;
    }
    if (
      !shouldHandleLoadParam({
        loadId,
        active,
        handledLoadId: handledLoadIdRef.current,
      })
    ) {
      return;
    }
    handledLoadIdRef.current = loadId;
    if (isStreaming) stopStreaming();
    void loadConversation(loadId).then(() => {
      // 关键修复：加载成功后清除 URL 中的 load 参数，防止后续 URL 变化时重复加载旧对话
      const url = new URL(window.location.href);
      url.searchParams.delete("load");
      router.replace(url.pathname + url.search + url.hash);
    });
  }, [searchParams, loadConversation, router, active, isStreaming, stopStreaming]);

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
              // 简短中英文前缀（如「@Leon 外贸增长黑客」），与 @提及选中同格式
              const prefix = `@${formatAgentMentionLabel(agent)} `;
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

  // @ 快捷调用：输入框输入 @ 弹出智能体列表（AgentMentionPopover），选中后结构化路由
  // 与 ?agent= 机制同通道：activeAgentId 随 sendMessage 传给 /api/chat，激活边界预检与 AGENT_BOUNDARY 注入
  const handlePickAgent = useCallback((agent: { id: string; name: string }) => {
    setActiveAgentId(agent.id);
    toast.success(`已调用智能体「${agent.name}」`, {
      description: "后续消息将由该智能体处理",
    });
  }, []);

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
      : "无绑定技能";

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

  // ═══ 2026-10-16 聊天蜂群（ruflo 融合）：开关开启时走蜂群流（additive 分支，不影响默认路径） ═══
  const handleSwarmAppend = useCallback(
    (msgs: Parameters<typeof appendExternalMessages>[0]) => {
      const instant = msgs.filter((m) => m.role === "user");
      const streaming = msgs.filter((m) => m.role !== "user");
      if (instant.length) appendExternalMessages(instant);
      for (const m of streaming) {
        revealMessage({
          id: m.id, role: m.role, content: m.content, createdAt: m.createdAt,
          senderUserId: m.senderUserId, senderAgentId: m.senderAgentId, senderName: m.senderName,
        });
      }
    },
    [appendExternalMessages, revealMessage],
  );

  const handleSwarmSubmit = useCallback(async (
    topic: string,
    preferredAgentId?: string | null,
    filesContext?: string,
    pluginSkillIds?: string[],
  ): Promise<boolean> => {
    try {
      const conversationId = await ensureConversation(topic);
      const { fetchWithWorkspace } = await import("@/lib/api-client");
      const res = await fetchWithWorkspace("/api/swarm/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 用户指定的智能体为最高优先级（居首担任综合报告人）；未指定则 Queen 全自动选人
        body: JSON.stringify({
          topic,
          conversationId,
          participants: preferredAgentId ? [{ agentId: preferredAgentId }] : undefined,
          // 2026-11-12 复核修复：此前蜂群路径丢弃上传文件与 + 菜单挂载技能
          filesContext: filesContext || undefined,
          mountedSkillIds: pluginSkillIds && pluginSkillIds.length > 0 ? pluginSkillIds : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = typeof json?.error === "string" ? json.error : json?.error?.message;
        throw new Error(msg || `多智能体协作启动失败（${res.status}）`);
      }
      // 启动成功后才落用户消息：失败回落普通对话时不会产生重复入库
      await addUserMessage(topic);
      clearTopicInput(topicId);
      setTopicTitleIfDefault(topicId, topic);
      setActiveSwarmId(json.data.swarmId as string);
      toast.success(`已分派 ${json.data.agents.length} 位智能体并行处理该任务`);
      return true;
    } catch (err) {
      // 不吞掉失败：返回 false，由 handleSend 继续走普通对话（fail-open）
      toast.error("多智能体协作启动失败，已回退普通对话", { description: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }, [ensureConversation, addUserMessage, clearTopicInput, topicId, setTopicTitleIfDefault]);

  const handleSend = useCallback(async (finalPrompt?: string, filesContext?: string, selectedConnectorIds?: string[], images?: ChatImagePart[], pluginSkillIds?: string[], selectedSkillIds?: string[]) => {
    const promptToSend = typeof finalPrompt === "string" ? finalPrompt : input;
    if (!promptToSend.trim() || combinedIsStreaming) return;

    const trimmedInput = promptToSend.trim();

    // ═══ 意图仲裁顺序（2026-11-12 复核固定）═══
    // 多模态 → 深度研究 → 多智能体协作 → 交付派发 → 普通对话。
    // 此前蜂群判定先于深研触发词，且不区分多模态，导致「深度研究…综合评估…」被
    // 蜂群抢先、带图消息被蜂群劫持（子任务为纯文本调用，图片丢失）。
    const hasImages = Boolean(images && images.length > 0);
    if (!hasImages) {
      // 2026-11-03：普通模式下输入「深度研究 …」触发词 → 直接路由到 SSE 深研实时面板。
      // 此前该路径只在联网搜索模式切换到 deep_research 时启用；普通聊天输入会被服务端
      // intent 命中 research.deliverable 派发 OpenClaw mock 证据的编排器（report.compose
      // JSON 截断 → run failed），而前端还误显示「任务完成」，用户永远等不到报告。
      // 深研 SSE 路径（research-service）为真实搜索引擎 + 实时进度，已真机验证可用。
      const searchIntent = detectSearchIntent(trimmedInput);
      if (searchIntent.kind === "deep_research") {
        stopStreaming();
        useLiveBrowserViewerStore.getState().closeViewer();
        handleUpgradeToDeepResearchRef.current(
          searchIntent.query || trimmedInput,
        );
        clearTopicInput(topicId);
        setTopicTitleIfDefault(topicId, trimmedInput);
        setWorkflowContextCard(null);
        return;
      }

      // 多智能体协作（2026-10-16 全自动）：系统识别复杂问题自动介入，用户零操作。
      // 优先级：用户指定智能体（@/?agent=）为最高——由它领衔并行执行；未指定则 Queen 全自动选人。
      // 判断失败 fail-open 回退普通对话路径。
      // 2026-11-12 复核修复：①多模态消息不走蜂群（子任务为纯文本调用，图片会丢失）；
      // ②启动失败回落普通对话（此前只弹 toast，消息已入库、输入已清空，用户永远等不到回答）。
      try {
        const { fetchWithWorkspace } = await import("@/lib/api-client");
        const shouldRes = await fetchWithWorkspace("/api/swarm/should", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: trimmedInput }),
        });
        if (shouldRes.ok) {
          const sj = await shouldRes.json().catch(() => ({}));
          if (sj?.data?.swarm === true) {
            const started = await handleSwarmSubmit(trimmedInput, activeAgentId, filesContext, pluginSkillIds);
            // 成功：消息已落库并进入蜂群；失败：继续下方普通对话（用户消息尚未入库，不会重复）
            if (started) return;
          }
        }
      } catch { /* 自动判断失败按普通对话处理 */ }
    }
    const liveBrowserSessionIdState = useLiveBrowserSessionStore.getState();
    const liveBrowserSessionId = liveBrowserSessionIdState.controlMode === "ai"
      ? (liveBrowserSessionIdState.sessionId ?? undefined)
      : undefined;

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
    // 连接器勾选（2026-10-30 能力调用闭环）：不再把裸 ID 拼进 systemPrompt，
    // 改由 selectedConnectorIds 结构化透传 —— 后端据此在「能力调用协议」中
    // 标记「用户已勾选，优先使用」并注入 invoke_connector 工具。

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
                onClick: () => router.push(`/approvals?checkpoint=${encodeURIComponent(checkpointId)}`),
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
    sendMessage(trimmedInput, finalSystemPrompt, apiModelId, taskId, workflowRunId, undefined, deepMode ? "deep_mode" : undefined, traceId, liveBrowserSessionId, activeAgentId ?? undefined, images?.map((img) => img.url), mergedSkillIds.length > 0 ? mergedSkillIds : undefined, selectedConnectorIds && selectedConnectorIds.length > 0 ? selectedConnectorIds : undefined);
    clearTopicInput(topicId);
    // 首条消息自动命名话题标签（仅默认标题时生效）
    setTopicTitleIfDefault(topicId, trimmedInput);

    // 关闭工作流上下文确认卡片
    setWorkflowContextCard(null);
  }, [input, combinedIsStreaming, sendMessage, pendingSystemPrompt, getApiModelId, clearTopicInput, topicId, setTopicTitleIfDefault, activeAgentId, deepMode, handleSwarmSubmit]);

  /**
   * 联网搜索模式发送 —— 先派发 /api/search/dispatch → 轮询 status → 注入结果 → 走对话
   * 设计原则（CLAUDE.md §11.7 + §2.2）：
   * - search evidence 拼到 content（不进 systemPrompt，避免污染服务端 governance prompt）
   * - 截断到 9000 字符（与 chat/route.ts:144 的 9500 留余量）
   * - 高风险（requiresApproval=true）→ toast 引导审批，不直接走对话
   * - traceId 前端生成，保证审计双向追溯
   */
  const handleSearchSend = useCallback(
    async (
      finalPrompt: string,
      searchMode: SearchModeValue,
      selectedConnectorIds?: string[],
      pluginSkillIds?: string[],
      selectedSkillIds?: string[],
    ) => {
      if (!finalPrompt.trim() || combinedIsStreaming) return;

      // 2026-09-06 退役说明：Gemini 双栏 studio（openWith）已下线，
      // 深度研究搜索模式直接委托旧深研路径（/api/search/deep-research + spinner + 报告推送）。
      if (searchMode.primary === "deep_research") {
        stopStreaming();
        // 互斥：右栏同时只能开一个面板，深度研究优先时关闭动态浏览器右栏
        useLiveBrowserViewerStore.getState().closeViewer();
        // 2026-11-03：挂载技能随深研透传（插件 + 工作空间技能），此前此路径完全丢弃技能勾选
        const mergedSkillIds = [...(pluginSkillIds ?? []), ...(selectedSkillIds ?? [])]
          .map((s) => s.trim())
          .filter(Boolean);
        handleUpgradeToDeepResearchRef.current(
          finalPrompt,
          undefined,
          undefined,
          mergedSkillIds.length > 0 ? mergedSkillIds : undefined,
        );
        clearTopicInput(topicId);
        setTopicTitleIfDefault(topicId, finalPrompt);
        setWorkflowContextCard(null);
        return;
      }

      const apiModelId = getApiModelId();

      const result = await runSearchChatHandoff({
        query: finalPrompt,
        searchMode,
        baseSystemPrompt: pendingSystemPrompt,
        navigateToApproval: (checkpointId) => router.push(`/approvals?checkpoint=${encodeURIComponent(checkpointId)}`),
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
        clearTopicInput(topicId);
        setTopicTitleIfDefault(topicId, finalPrompt);
        setWorkflowContextCard(null);
      }
    },
    [
      combinedIsStreaming,
      getApiModelId,
      sendMessage,
      pendingSystemPrompt,
      clearTopicInput,
      topicId,
      setTopicTitleIfDefault,
      router,
      activeAgentId,
      deepMode,
    ],
  );

  /**
   * 升级到深度研究：接入 GPT Researcher SSE 实时过程流。
   *
   * 替代旧「阻塞 POST + 假阶段轮播转圈」：start 后通过 /api/search/research/stream
   * 流式推送真实搜索过程（plan_ready / source_found / sub_query_done / aggregator_done），
   * ConversationArea 的 DeepResearchLiveCard 据此实时展示阶段、计时、命中的参考来源。
   * aggregator_done 到达后把完整报告 Markdown 推入对话。
   *
   * 断线自愈：EventSource 自动重连携带 Last-Event-ID，Python 注册表续传不重跑。
   */
  const handleUpgradeToDeepResearch = useCallback(
    (
      query: string,
      _taskId?: string | null,
      _selectedConnectorIds?: string[],
      skillIds?: string[],
    ) => {
      if (!query.trim() || combinedIsStreaming) return;
      // 仅持久化用户输入；实时过程由 DeepResearchLiveCard 呈现，报告在 aggregator_done 时推入
      void addUserMessage(query);
      startResearchStream(query, getApiModelId(), (result) => {
        const fullReport = buildDeepResearchReportMarkdown(query, result);
        // 不传 userContent（user 气泡已在进度消息时推送过）
        void addAssistantMessage(fullReport);
      }, skillIds);
    },
    [combinedIsStreaming, getApiModelId, addUserMessage, addAssistantMessage, startResearchStream],
  );

  // Phase E：同步 ref，让 handleSearchSend 在 deep_research 模式下能委托调用。
  //   react-hooks/refs：不在渲染期写 ref.current，改到 effect 内同步。
  useEffect(() => {
    handleUpgradeToDeepResearchRef.current = handleUpgradeToDeepResearch;
  });

  /**
   * 深度研究报告底部 PPT 指引卡片确认后的生成处理。
   * 直接走 sendMessage（普通对话通道，绕开 dispatch/研究路由），
   * 传入的 userContent 已内嵌报告摘录 + systemPrompt 明确"演示文稿生成"，
   * 从根本上避免"把『生成 PPT』误判为研究主题/丢失上下文"的问题。
   */
  const handleGeneratePpt = useCallback(
    async (req: PptGenerationRequest) => {
      await createPptGenerateHandler({
        isStreaming: combinedIsStreaming,
        getModelId: getApiModelId,
        sendMessage,
        getAgentId: () => activeAgentId ?? undefined,
        // Phase 5.7：透传 liveBrowserSessionId 激活 LLM 工具调用闭环
        getLiveBrowserSessionId: () => {
          const state = useLiveBrowserSessionStore.getState();
          return state.controlMode === "ai" ? (state.sessionId ?? undefined) : undefined;
        },
        onSuccess: () => setWorkflowContextCard(null),
      })(req);
    },
    [combinedIsStreaming, getApiModelId, sendMessage, activeAgentId, setWorkflowContextCard],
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
    clearTopicInput(topicId);
    setTopicTitleIfDefault(topicId, pendingInput);
  }, [confirmationDialog, sendMessage, clearTopicInput, topicId, setTopicTitleIfDefault, activeAgentId]);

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
        key={isLiveBrowserOwned && !isMobileViewport ? "browser-dual" : "single"}
        direction="horizontal"
        className="h-full bg-background"
        storageKey="live-browser-panel-size"
      >
        <ResizablePanel defaultSize={isLiveBrowserOwned && !isMobileViewport ? "60" : "100"} minSize="30" className="min-w-0">
          {/* 左栏：整个中栏设为可滚动 */}
          <div className="h-full min-w-0 min-h-0 overflow-y-auto flex flex-col relative">
              {/* 顶部操作控制栏（常驻，已精简） — 修复 v3.44.03-dev：移除
                  backdrop-blur，避免 sticky 元素 + backdrop-filter 合成层
                  hit-test 错位 bug。修复 v3.44.05-dev：移除 border-b
                  （用户反馈线框干扰视觉），视觉分层仅靠 bg-background/90
                  半透明背景。 */}
          <div className="sticky top-0 flex justify-end items-center gap-2 px-4 md:px-8 py-3 bg-background/90 z-20 shrink-0">
            {/* 2026-11-05 用户反馈（ADMIN）：移除顶部右侧「+ 新对话」按钮——
                与侧栏「新对话」右侧【+】功能重复形成双入口，保留侧栏【+】。
                状态图标保持贴右上角落（原 2026-11-05 迁移位置不变）。 */}
            {/* 轻量状态提示（默认推断，不再暴露选择器） */}
            <StatusHint automationLevel={automationLevel} />
          </div>

          {/* 行业包未安装提醒 — 仅在未安装任何行业包时展示 */}
          <IndustryPackReminder />

          {/* 配置体检卡片（PR-1.5）：仅在 config_doctor 工具成功执行后出现 */}
          <ConfigDoctorCard report={configDoctorReport} onDismiss={dismissConfigDoctorReport} />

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
                {/* 修复 v2：移除 TaskDispatchBanner 与 DeliveryCard 在 chat 内的渲染调用。
                    所有派发动作的 taskId / workflowRunId / ExecutionEvent / ActionReceipt
                    仍写入 AuditLog（AGENTS.md §6.2 必备），
                    用户查看时去 /approvals 或 /workspace/workflows/[id] 独立路由。
                    后端真相链（dispatchTaskFromChat + WorkflowRun + ApprovalCheckpoint）
                    完全保留，仅 UI 投影层隐藏。 */}
                <ConversationArea
                  messages={messages}
                  isStreaming={combinedIsStreaming}
                  streamingContent={streamingContent}
                  streamingReasoning={streamingReasoning}
                  streamPhase={streamPhase}
                  streamStages={streamStages}
                  currentTrace={currentTrace}
                  conversationId={conversationId}
                  onClearMessages={clearMessages}
                  onEditMessage={setInput}
                  onActivateAgent={handleDirectActivateAgent}
                  onRetryAnswer={() => {
                    // 重试：重新发送上一条用户消息（本批最简实现：由用户手动重新发送）
                  }}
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
                  deepResearchLoading={deepResearchLive.status === "running" || deepResearchLive.status === "synth"}
                  deepResearchLive={deepResearchLive}
                  onCancelDeepResearch={cancelResearchStream}
                  onGeneratePpt={handleGeneratePpt}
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
                {/* 2026-09-06 退役说明：Gemini 双栏 DeepResearchCard 已下线，空状态不再渲染。 */}
                {/* 2026-10-16 聊天蜂群：执行进度面板（相位 + 并行思考卡 + 熔断；产物打字机回流上方消息流） */}
                {activeSwarmId && (
                  <ChatSwarmPanel
                    swarmId={activeSwarmId}
                    onAppendMessages={handleSwarmAppend}
                    onDone={() => setActiveSwarmId(null)}
                  />
                )}
                <CommandBox
                  value={input}
                  onChange={setInput}
                  onSubmit={handleSend}
                  onSearchSubmit={handleSearchSend}
                  onStop={stopStreaming}
                  isStreaming={combinedIsStreaming}
                  error={combinedError}
                  selectedModelId={selectedModelId}
                  onModelChange={handleModelChange}
                  onOpenLiveBrowser={handleOpenLiveBrowser}
                  deepMode={deepMode}
                  onDeepModeChange={setDeepMode}
                  onPickAgent={handlePickAgent}
                  focusKey={topicFocusSignal}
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

          {/* 可拖动手柄 + 右栏：桌面端仅本页归属的浏览器面板打开时渲染 */}
          {isLiveBrowserOwned && !isMobileViewport && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel
                defaultSize="35"
                minSize="20"
                className="min-w-0"
              >
                {browserViewport}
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
