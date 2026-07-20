"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageTransition } from "@/components/common/PageTransition";
import { CommandBox } from "@/components/pages/new/command-box";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { ConversationArea } from "@/components/pages/new/conversation-area";

import { RiskConfirmDialog } from "@/components/pages/new/risk-confirm-dialog";
import { TaskDispatchBanner } from "@/components/pages/new/task-dispatch-banner";
import { DeliveryCard } from "@/components/pages/new/delivery-card";
import { IndustryPackReminder } from "@/components/pages/new/industry-pack-reminder";
import { WorkflowContextConfirmCard } from "@/components/pages/new/workflow-context-confirm-card";
import { useChat } from "@/hooks/useChat";
import { useConversationAnswerRuntime } from "@/hooks/use-conversation-answer-runtime";
import { useUiStore } from "@/stores/ui-store";
import { useAgentStore } from "@/stores/agent-store";
import { useModelPreference } from "@/hooks/use-model-preference";
import { toast } from "sonner";
import { NewAgentDialog } from "@/app/workspace/agents/_components/new-agent-dialog";
import type { AutomationLevel } from "@hermesclaw/event-contracts";
import { runSearchChatHandoff } from "@/lib/search-chat-handoff";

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
          "rounded-md border border-border/60 bg-background/95 px-2 py-1 text-xs text-muted-foreground shadow-sm",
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
    fetch("/api/auth/session")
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
    error,
    conversationId,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    currentTrace,
  } = useChat();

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
  loadLegacyMessagesRef.current = answerRuntime.loadLegacyMessages;
  const renderableMessagesLength = answerRuntime.renderableMessages.length;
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

  // 从其他页面（如智能体仓库）点击对话跳转时通过 ?agent=agentId 自动在输入框最前面引入智能体名称
  useEffect(() => {
    const agentId = searchParams.get("agent");
    if (agentId) {
      fetch(`/api/agents/${agentId}`)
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
  // 定时任务创建模式（从 /workspace/automations 「在对话中创建」进入）
  const [isAutomationMode, setIsAutomationMode] = useState(false);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  // 简易创建表单状态
  const [scheduleForm, setScheduleForm] = useState({ name: "", cron: "0 9 * * *", desc: "" });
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

    const systemPrompt = `你现在已不再是 Hermes 架构专家，你已经是刚刚被用户成功收藏激活的专属外贸智能体「${spec.name}」，你的角色定位是「${spec.role}」。
你当前的配置为：
- 绑定的外贸技能模块：[${skillsText}]
- 绑定的数据连接通道：[${connectorsText}]

请你立即以该智能体的身份在对话中回复。内容必须包含：
1. **【自述与角色定位】**：向用户热情地打个招呼，介绍你的职责和具备的专业外贸能力。
2. **【首步行动计划】**：针对之前提出的业务需求：“${requirement}”，结合你绑定的技能（如 ${skillsText}），告诉用户为了完成这个任务，你将如何具体开展第一步工作（例如：需要用户提供什么询盘或产品数据），并承诺将以最高的效率协助。
3. 表态已做好准备，等待用户的下一步指令。

请直接以极度专业的商务外贸数字员工身份回复，文字流式输出，格式为 Markdown。`;

    const apiModelId = getApiModelId();
    sendMessage(prompt, systemPrompt, apiModelId);
  }, [sendMessage, getApiModelId]);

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
      sendMessage(trimmedInput, systemPrompt, apiModelId);
    },
    [sendMessage, getApiModelId, combinedIsStreaming],
  );

  // 返回卡片列表
  const handleWorkflowBack = useCallback(() => {
    setActiveWorkflowKey(null);
  }, []);

  const handleSend = useCallback(async (finalPrompt?: string, filesContext?: string, selectedConnectorIds?: string[]) => {
    const promptToSend = typeof finalPrompt === "string" ? finalPrompt : input;
    if (!promptToSend.trim() || combinedIsStreaming) return;

    const trimmedInput = promptToSend.trim();

    // ═══ 第 3 批：新 Answer Runtime 路径（feature flag 受控） ═══
    // 直接调用 /api/conversations/respond，不经过 /api/tasks/dispatch
    // conversation-orchestrator 内部完成 intent 判定和阻断
    if (useAnswerRuntimePath) {
      answerRuntime.sendMessage({
        conversationId: conversationId!,
        userQuery: trimmedInput,
        selectedModelId: getApiModelId() || undefined,
      });
      clearNewTopicInput();
      setWorkflowContextCard(null);
      return;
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
    const traceId = crypto.randomUUID();

    let taskId: string | undefined;
    let workflowRunId: string | undefined;

    try {
      const dispatchRes = await fetch("/api/tasks/dispatch", {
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
        // L4 — 硬拒绝（不可降级，必须阻断）
        const json = await dispatchRes.json();
        toast.error("风险过高，无法自动执行", {
          description: json.error || "请简化需求后重试，或通过人工审批通道发起",
        });
        return; // 不发送，保留输入让用户修改
      }
      // 其他错误（500 等）→ 降级继续（纯问答）
    } catch (err) {
      // 网络错误 → 降级继续（仍可对话，只是无 taskId）
      console.warn("[handleSend] /api/tasks/dispatch 网络失败，降级为直接对话:", err);
    }

    // ═══ 阶段 2: 发送对话消息（answer 无 taskId；deliverable 带 taskId/workflowRunId/traceId） ═══
    // P1-9：移除 projectContext 参数（filesContext），后端已显式丢弃该字段
    // 临时上传文件内容由后端 Context Broker 受控路径注入
    sendMessage(trimmedInput, enhancedSystemPrompt, apiModelId, taskId, workflowRunId, undefined, undefined, traceId);
    clearNewTopicInput();

    // 关闭工作流上下文确认卡片
    setWorkflowContextCard(null);
  }, [input, combinedIsStreaming, useAnswerRuntimePath, answerRuntime, conversationId, sendMessage, pendingSystemPrompt, getApiModelId, clearNewTopicInput]);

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
      // 通过 ref 委托给 handleUpgradeToDeepResearch，避免 useCallback 顺序依赖。
      if (searchMode.primary === "deep_research") {
        handleUpgradeToDeepResearchRef.current(finalPrompt, undefined, selectedConnectorIds);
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
          sendMessage(
            content,
            systemPrompt,
            apiModelId,
            taskId,
            workflowRunId,
            undefined, // projectId
            frontendPrimary,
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
      const apiModelId = getApiModelId();
      const hasConnectors = (selectedConnectorIds?.length ?? 0) > 0;
      const toastHint = hasConnectors
        ? `正在执行深度研究，多轮迭代搜索中…（含社交媒体 + 新闻源 + ${selectedConnectorIds!.length} 个连接器）`
        : "正在执行深度研究，多轮迭代搜索中…（含社交媒体 + 新闻源）";
      const toastId = toast.loading(toastHint);

      try {
        const res = await fetch("/api/search/deep-research", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query,
            maxIterations: 3,
            // Phase A：透传对话框勾选的连接器 ID 列表
            ...(hasConnectors ? { connectorIds: selectedConnectorIds } : {}),
          }),
        });
        const json = await res.json();

        if (!res.ok || !json.success || !json.data) {
          toast.dismiss(toastId);
          toast.error("深度研究执行失败", {
            description: json.error || `HTTP ${res.status}`,
          });
          return;
        }

        toast.dismiss(toastId);
        toast.success("深度研究完成，正在生成回答");

        const { synthesis, sourceUrls, totalRounds, mode, connectorSources, socialMediaStats } = json.data;

        // Phase D：把连接器数据源使用情况拼装到 evidenceBlock
        const connectorSummary = Array.isArray(connectorSources) && connectorSources.length > 0
          ? connectorSources
              .map((cs: { connectorId: string; connectorType: string; success: boolean; evidenceCount: number; error?: string }) => {
                const status = cs.success ? `✓ ${cs.evidenceCount} 条证据` : `✗ ${cs.error ?? "失败"}`;
                return `  - ${cs.connectorId} (${cs.connectorType}): ${status}`;
              })
              .join("\n")
          : "  -（未启用连接器数据源）";

        // Phase UX-7.1 修复：把社交媒体平台抓取统计拼装到 evidenceBlock
        // 之前 API route 遗漏 socialMediaStats 字段，前端永远拿不到
        const socialMediaSummary = Array.isArray(socialMediaStats) && socialMediaStats.length > 0
          ? socialMediaStats
              .map((sm: { platform: string; success: boolean; evidenceCount: number; durationMs?: number; error?: string }) => {
                const status = sm.success
                  ? `✓ ${sm.evidenceCount} 条证据${sm.durationMs ? ` (${sm.durationMs}ms)` : ""}`
                  : `✗ ${sm.error ?? "失败"}`;
                return `  - ${sm.platform}: ${status}`;
              })
              .join("\n")
          : "  -（未启用社交媒体抓取）";

        // Phase UX-7.1 修复：追加"研究方法"与"研究局限性"结构化骨架
        // 让 LLM 基于骨架续写而非从零生成，降低章节缺失概率（避免被 maxTokens 截断）
        const socialPlatformsTried = Array.isArray(socialMediaStats) && socialMediaStats.length > 0
          ? socialMediaStats.map((sm: { platform: string }) => sm.platform).join(" / ")
          : "（未启用）";
        const successPlatformCount = Array.isArray(socialMediaStats)
          ? socialMediaStats.filter((sm: { success: boolean }) => sm.success).length
          : 0;
        const totalSocialEvidence = Array.isArray(socialMediaStats)
          ? socialMediaStats.reduce((sum: number, sm: { evidenceCount?: number }) => sum + (sm.evidenceCount ?? 0), 0)
          : 0;
        const methodSection = [
          "## 研究方法",
          "",
          "### 数据采集",
          `- **搜索引擎**：multiSearch 10 引擎聚合（必应RSS国内/国际 / 百度 / 360 / 搜狗 / Google / DuckDuckGo / Brave / Yahoo）`,
          `- **社交媒体平台**：${socialPlatformsTried}（成功 ${successPlatformCount}/${Array.isArray(socialMediaStats) ? socialMediaStats.length : 0}，共 ${totalSocialEvidence} 条证据）`,
          `- **连接器数据源**：${Array.isArray(connectorSources) && connectorSources.length > 0 ? `${connectorSources.length} 个连接器` : "（未启用）"}`,
          `- **迭代轮次**：${totalRounds} 轮`,
          `- **研究模式**：${mode}`,
          "",
          "### 证据分级",
          "- A 级（≥0.9）：官方财报 / 政府数据 / 学术论文",
          "- B 级（0.7-0.9）：权威媒体 / 行业报告",
          "- C 级（0.4-0.7）：社交媒体 / 博客 / 论坛",
          "",
        ].join("\n");

        const limitationsSection = [
          "",
          "## 研究局限性",
          "",
          "- **数据时效性**：部分数据可能未反映最新变化，请核对来源时间戳",
          `- **平台覆盖**：社交媒体覆盖 ${socialPlatformsTried}，未覆盖 TikTok/抖音/快手等视频平台`,
          "- **语言局限**：主要基于中英文证据，其他语种未覆盖",
          "- **方法论局限**：依赖搜索引擎索引与公开 API，可能遗漏未索引或需登录的内容",
          "- **数据冲突**：如正文出现 ⚠️ 标注，表示不同来源数据存在差异，请审慎采纳",
          "",
        ].join("\n");

        // 把深度研究综合报告注入对话上下文
        // Phase UX-7.1 修复：在 synthesis 前后追加"研究方法"和"研究局限性"骨架
        // 若 LLM 已生成这两个章节，骨架会被 LLM 内容覆盖；若 LLM 截断未生成，骨架补全
        const evidenceBlock = [
          "[系统提示：深度研究结果]",
          `【研究主题】: ${query}`,
          `【研究轮次】: ${totalRounds}`,
          `【研究模式】: ${mode}`,
          `【参考来源】: ${sourceUrls?.length > 0 ? sourceUrls.join(", ") : "（无）"}`,
          `【连接器数据源】:\n${connectorSummary}`,
          `【社交媒体抓取统计】:\n${socialMediaSummary}`,
          `【综合报告】:\n${methodSection}\n${synthesis}${synthesis.includes("## 研究局限性") ? "" : limitationsSection}`,
        ].join("\n");

        const truncated =
          evidenceBlock.length > 9000
            ? evidenceBlock.substring(0, 9000) + "\n…（已截断）"
            : evidenceBlock;

        // Phase UX-7.1 修复：evidenceBlock 从 user content 移到 systemPrompt
        // 之前 evidenceBlock 拼到 user content 里，导致：
        //   1. 用户气泡显示一大段系统提示（体验差）
        //   2. LLM 把 evidenceBlock 当作用户输入，二次加工时丢失章节结构
        // 修复后：query 作为 user content（用户气泡只显示 query），
        //        evidenceBlock + 强化指令作为 systemPrompt（不显示，只传给 LLM）
        const enhancedSystemPrompt = [
          pendingSystemPrompt ? `${pendingSystemPrompt}\n\n---\n\n` : "",
          "用户已通过深度研究获取到以下真实数据。请严格基于下方「深度研究结果」回答用户问题，并遵守以下规则：",
          "",
          "## 回答规则（必须遵守）",
          "1. **必须保留章节结构**：回答必须包含「## 研究方法」和「## 研究局限性」两个章节（若下方综合报告已含，原样保留；若缺失，基于下方「研究方法骨架」补全）",
          "2. **必须包含社交媒体抓取统计**：回答中必须出现「【社交媒体抓取统计】」段落或对应的数据摘要（平台名 + 成功/失败 + 证据条数）",
          "3. **必须包含连接器数据源**：若启用了连接器，回答中必须提及连接器数据源的 contribution",
          "4. **数据保真**：不得捏造数据，所有数字/百分比/金额必须来自下方「深度研究结果」",
          "5. **结构化排版**：保留 Markdown 表格、Mermaid 图表、[n] 交叉引用等结构化元素",
          "6. **语言**：使用中文回答",
          "",
          "---",
          "",
          "## 深度研究结果",
          "",
          truncated,
        ].join("\n");

        sendMessage(
          query,
          enhancedSystemPrompt,
          apiModelId,
          _taskId ?? undefined,
          undefined,
          undefined,
          "deep_research",
        );
      } catch (err) {
        toast.dismiss(toastId);
        toast.error("深度研究失败", {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [combinedIsStreaming, getApiModelId, sendMessage, pendingSystemPrompt],
  );

  // Phase E：同步 ref，让 handleSearchSend 在 deep_research 模式下能委托调用
  handleUpgradeToDeepResearchRef.current = handleUpgradeToDeepResearch;

  // L3 确认后重试 dispatch
  const handleConfirmedSend = useCallback(async () => {
    if (!confirmationDialog) return;
    const { pendingInput, pendingSystemPrompt, pendingModelId, pendingFilesContext } = confirmationDialog;
    setConfirmationDialog(null);

    let taskId: string | undefined;
    let workflowRunId: string | undefined;

    try {
      const dispatchRes = await fetch("/api/tasks/dispatch", {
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
    sendMessage(pendingInput, pendingSystemPrompt, pendingModelId, taskId, workflowRunId, undefined, undefined);
    clearNewTopicInput();
  }, [confirmationDialog, sendMessage, clearNewTopicInput]);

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

    // 特殊处理：create_automation 意图 — 修复 v2：
    // 不再进入 chat 内浮动栏 + 弹窗模式，改为 toast 引导到 /workspace/automations 独立页面。
    // 预填文本仍保留到输入框，但 chat 视图内不再出现"定时任务创建浮动栏"。
    if (intent === "create_automation" && !workflowAutoTriggeredRef.current) {
      workflowAutoTriggeredRef.current = true;
      setIsAutomationMode(true);

      const automationPrompt = `我要创建定时任务。请给3个方案（含cron和优势），我选定后说「确认执行」即可。`;

      setInput(automationPrompt);
      toast.message("已为你打开定时任务助手", {
        description: "讨论完成后，请前往自动化页面完成创建",
        action: { label: "前往自动化", onClick: () => router.push("/workspace/automations") },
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
      <div className="h-full flex bg-background">
        {/* 左栏：整个中栏设为可滚动 */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col relative">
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
                />

                {/* 修复 v2：定时任务创建浮动栏在 chat 视图不再出现。
                    用户讨论完成后，前往上 toast 提示的 /workspace/automations 独立页面完成创建。
                    /api/schedules 真实创建能力保留。 */}
              </div>
            </div>
          )}

          {/* 修复 v2：定时任务快速创建弹窗从 chat 视图隐藏（条件改为 false，state 保留）。
                    真实创建走 /workspace/automations 独立页面（POST /api/schedules）。 */}
          {false && showScheduleDialog && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
              <div className="bg-card rounded-2xl border border-border shadow-xl w-full max-w-md mx-4 p-5 space-y-4">
                <h3 className="text-sm font-semibold text-foreground">创建定时任务</h3>
                <div className="space-y-3">
                  <div>
                    <label className="text-[10px] text-muted-foreground">任务名称</label>
                    <input
                      type="text"
                      value={scheduleForm.name}
                      onChange={(e) => setScheduleForm((f) => ({ ...f, name: e.target.value }))}
                      placeholder="如：每日工作汇总"
                      className="w-full mt-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground">触发时间 (Cron)</label>
                    <select
                      value={scheduleForm.cron}
                      onChange={(e) => setScheduleForm((f) => ({ ...f, cron: e.target.value }))}
                      className="w-full mt-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
                    >
                      <option value="0 9 * * *">每天 09:00</option>
                      <option value="0 20 * * *">每天 20:00</option>
                      <option value="0 10 * * 1">每周一 10:00</option>
                      <option value="0 8 * * 1-5">工作日 08:00</option>
                      <option value="0 * * * *">每小时</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground">任务描述（可选）</label>
                    <textarea
                      value={scheduleForm.desc}
                      onChange={(e) => setScheduleForm((f) => ({ ...f, desc: e.target.value }))}
                      placeholder="描述这个定时任务要做什么"
                      rows={2}
                      className="w-full mt-1 rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowScheduleDialog(false)}
                    className="text-xs px-3 py-1.5 rounded-lg border border-border text-foreground hover:bg-accent/40 transition-colors"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!scheduleForm.name.trim()}
                    onClick={async () => {
                      const toastId = toast.loading("正在创建…");
                      try {
                        const res = await fetch("/api/schedules", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            name: scheduleForm.name.trim(),
                            cronExpression: scheduleForm.cron,
                            description: scheduleForm.desc.trim() || null,
                            confirm: true,
                          }),
                        });
                        if (!res.ok) {
                          const err = await res.json().catch(() => ({}));
                          throw new Error(err?.error?.message ?? `HTTP ${res.status}`);
                        }
                        toast.dismiss(toastId);
                        toast.success(`「${scheduleForm.name}」已创建`, {
                          description: "任务已出现在自动化列表中",
                          action: { label: "查看", onClick: () => router.push("/workspace/automations") },
                        });
                        setShowScheduleDialog(false);
                        setScheduleForm({ name: "", cron: "0 9 * * *", desc: "" });
                      } catch (err: any) {
                        toast.dismiss(toastId);
                        toast.error("创建失败", { description: err?.message });
                      }
                    }}
                    className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
                  >
                    确认创建
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 输入框 + 快捷入口 — 使用 sticky 悬浮在底部
              修复 v3.44.03-dev：移除 `backdrop-blur`，避免 sticky 元素
              + backdrop-filter 已知 CSS bug（Chrome ≤110 / Firefox / Safari
              均报告：sticky 合成层 + backdrop-filter 会导致子元素 hit-test
              区域与视觉位置错位，工具栏底部 8-16px 区域点击穿透）。
              修复 v3.44.05-dev：移除 border-t（用户反馈线框干扰视觉）。
              视觉分层：CommandBox 自身 bg-card rounded-2xl border 已提供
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
              <div className="w-full max-w-2xl mx-auto">
                {!hasMessages && (
                  <h1 
                    className="text-center text-xl md:text-2xl text-foreground/90 mb-6 tracking-wide font-medium"
                    style={{ fontFamily: '"Microsoft YaHei", "微软雅黑", -apple-system, sans-serif' }}
                  >
                    {username}, 有什么可以帮你的？
                  </h1>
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

      </div>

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
    </PageTransition>
  );
}
