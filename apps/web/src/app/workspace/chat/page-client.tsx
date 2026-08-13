"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageTransition } from "@/components/common/PageTransition";
import { CommandBox } from "@/components/pages/new/command-box";
import { SearchEntryBoard } from "@/components/pages/new/search-entry-board";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { ConversationArea } from "@/components/pages/new/conversation-area";

import { RiskConfirmDialog } from "@/components/pages/new/risk-confirm-dialog";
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
 * SEARCH-P2-#100：前端一级 mode 字面量（与 event-contracts SearchFrontendPrimarySchema 对齐）。
 * 4 个合法值；page-client 收到 SearchModeValue.primary 时窄化为这 4 个之一，
 * 避免 freeform string 进入 dispatch 端点。
 */
const SEARCH_FRONTEND_PRIMARY_VALUES = [
  "search",
  "deep_research",
  "model_committee",
  "step_by_step",
] as const;
type SearchFrontendPrimaryLiteral = typeof SEARCH_FRONTEND_PRIMARY_VALUES[number];

function toFrontendPrimary(p: string): SearchFrontendPrimaryLiteral {
  return (SEARCH_FRONTEND_PRIMARY_VALUES as readonly string[]).includes(p)
    ? (p as SearchFrontendPrimaryLiteral)
    : "search";
}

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
  const legacySyncedRef = useRef(false);
  useEffect(() => {
    if (!useAnswerRuntimePath || legacySyncedRef.current) return;
    if (answerRuntime.renderableMessages.length > 0) return;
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
    answerRuntime.loadLegacyMessages(legacyMessages);
    legacySyncedRef.current = true;
  }, [useAnswerRuntimePath, answerRuntime, messages]);

  // 切换对话时重置同步标记
  useEffect(() => {
    legacySyncedRef.current = false;
  }, [conversationId]);

  const workflowAutoTriggeredRef = useRef(false);

  // 上下文确认卡片状态（URL 参数已清除，从 ref 读取持久化值）
  const [workflowContextCard, setWorkflowContextCard] = useState<{
    intent: string;
    workflowRunId: string;
  } | null>(null);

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

  // 工作流表单提交：与 handleSend 一致，先调用 /api/tasks/dispatch 派发，
  // 再把 taskId/workflowRunId/traceId 透传给 sendMessage。
  // 修正 v3.44.x-dev：原实现直接 sendMessage 跳过 dispatch，导致 prompt 中的
  //   "触发工作流" 匹配 deliverable 模式后 useChat 创建空消息（taskId=null）。
  //   现在先 dispatch 拿到真实 ID，再交给 useChat 持久化与下游 projection 渲染。
  const handleWorkflowSubmit = useCallback(
    async (prompt: string, systemPrompt?: string) => {
      if (!prompt.trim() || combinedIsStreaming) return;
      const trimmedInput = prompt.trim();
      const apiModelId = getApiModelId();

      // 第 3 批：新 Answer Runtime 路径（feature flag 受控）——
      // 新路径由 /api/conversations/respond 内部完成 intent 判定，
      //   不需要在客户端提前 dispatch。这里直接交给 answerRuntime.sendMessage。
      if (useAnswerRuntimePath && conversationId) {
        setActiveWorkflowKey(null);
        await answerRuntime.sendMessage({
          conversationId,
          userQuery: trimmedInput,
          selectedModelId: apiModelId || undefined,
        });
        return;
      }

      // 旧路径：先 dispatch 获取 taskId/workflowRunId/traceId
      const clientTaskId = `task-${crypto.randomUUID()}`
      const clientWorkflowRunId = `run-${crypto.randomUUID()}`
      const traceId = crypto.randomUUID()

      let taskId: string | undefined
      let workflowRunId: string | undefined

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
        })
        if (dispatchRes.ok) {
          const json = await dispatchRes.json()
          const data = json.data
          if (json.success && data) {
            if (data.intent?.decision === "answer" || data.dispatched === false) {
              taskId = undefined
              workflowRunId = undefined
            } else {
              taskId = data.taskId
              workflowRunId = data.workflowRunId
              setCurrentTaskContext({
                taskId: data.taskId,
                workflowRunId: data.workflowRunId,
                actionType: data.intent?.actionType || data.actionType || "chat.fallback",
                riskLevel: data.intent?.riskLevel || data.riskLevel || "low",
                automationLevel: data.intent?.automationLevel || data.automationLevel || "L2",
                fallback: data.fallback,
                durationMs: data.durationMs,
              })
              setBannerDismissed(false)
            }
          }
        }
        // 409/403 等状态由后端处理，dispatch 失败时降级为无 task context 的对话
      } catch (err) {
        console.warn("[handleWorkflowSubmit] /api/tasks/dispatch 网络失败，降级为直接对话:", err)
      }

      setActiveWorkflowKey(null)
      sendMessage(trimmedInput, systemPrompt, apiModelId, taskId, workflowRunId, undefined, undefined, undefined, traceId)
    },
    [sendMessage, getApiModelId, combinedIsStreaming, useAnswerRuntimePath, conversationId, answerRuntime],
  );

  // 返回卡片列表
  const handleWorkflowBack = useCallback(() => {
    setActiveWorkflowKey(null);
  }, []);

  const handleSend = useCallback(async (finalPrompt?: string, filesContext?: string) => {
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
        // L3 — 需用户确认
        const json = await dispatchRes.json();
        setConfirmationDialog({
          open: true,
          riskLevel: json.riskLevel || "L3",
          automationLevel: json.automationLevel || "L3",
          message: json.error || "该操作存在高风险，确认后将立即生效且无法撤销",
          pendingInput: trimmedInput,
          pendingSystemPrompt: enhancedSystemPrompt,
          pendingModelId: apiModelId,
          pendingFilesContext: filesContext,
        });
        return; // 保留输入，等用户确认/取消
      } else if (dispatchRes.status === 403) {
        // L4 — 硬拒绝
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
    sendMessage(trimmedInput, enhancedSystemPrompt, apiModelId, taskId, workflowRunId, undefined, undefined, filesContext, traceId);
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
    async (finalPrompt: string, searchMode: SearchModeValue) => {
      if (!finalPrompt.trim() || combinedIsStreaming) return;
      const apiModelId = getApiModelId();
      const traceId = crypto.randomUUID();
      const dispatchToastId = toast.loading("正在派发联网搜索任务…");

      try {
        // 1. 派发搜索任务
        const dispatchRes = await fetch("/api/search/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: finalPrompt,
            mode: searchMode.fine || undefined,
            depth: searchMode.depth,
            // SEARCH-P2-#100：把 SearchModeValue.primary 透传到 dispatch
            //   4 个 enum 之一（"search" / "deep_research" / "model_committee" / "step_by_step"）
            frontendPrimary: toFrontendPrimary(searchMode.primary),
            traceId,
            // workflowRunId 由 chat/route.ts:91 接收为可空（独立搜索任务无需父工作流）
          }),
        });

        const json = await dispatchRes.json();
        if (!dispatchRes.ok || !json.success || !json.data) {
          toast.dismiss(dispatchToastId);
          const errMsg = json.error || `派发失败 (HTTP ${dispatchRes.status})`;
          toast.error("搜索任务派发失败", { description: errMsg });
          return;
        }

        const { taskId, policy, approvalCheckpointId, workflowRunId: dispatchWorkflowRunId } = json.data as {
          taskId: string;
          workflowRunId?: string | null;
          policy: { riskLevel: string; requiresApproval: boolean };
          approvalCheckpointId?: string;
        };

        // P2-2.3 修复(2026-07-17):补全 setCurrentTaskContext, 与 handleConfirmedSend 对齐。
        //   此前 handleSearchSend 派发成功后未设置 currentTaskContext, 导致 TaskDispatchBanner
        //   不显示搜索任务的执行 ID 按钮, 用户无法通过 banner 查看任务状态/追溯。
        //   actionType 根据 searchMode.primary 窄化; workflowRunId 可空(独立搜索任务)。
        setCurrentTaskContext({
          taskId,
          workflowRunId: dispatchWorkflowRunId ?? null,
          actionType: toFrontendPrimary(searchMode.primary),
          riskLevel: policy.riskLevel,
          automationLevel: "L2",
          fallback: false,
        });
        setBannerDismissed(false);

        // 2. 高风险：显示审批入口，不直接对话
        if (policy.requiresApproval) {
          toast.dismiss(dispatchToastId);
          toast.warning("该搜索任务需要您审批", {
            description: `风险等级 ${policy.riskLevel}，请前往审批中心授权。`,
            action: approvalCheckpointId
              ? {
                  label: "前往审批",
                  onClick: () => router.push(`/approvals/${approvalCheckpointId}`),
                }
              : undefined,
          });
          return;
        }

        // 3. 轮询 status（useSearchStatus hook 行为在生产等价）
        //    这里直接手写轻量轮询以避免在 callback 内引入 hook
        const maxAttempts = 20; // 60s 上限
        const pollIntervalMs = 3_000;
        let finalStatus: string | null = null;
        let finalSourceUrls: string[] = [];
        // P1-1.3 修复(2026-07-17):消费 resultSnippets 页面正文摘要(非仅 URL)
        // 后端 /api/search/status/:id 现已补全 resultSnippets 字段
        let finalResultSnippets: Array<{ url?: string; title?: string; snippet?: string }> = [];
        let finalRiskLevel: string | null = policy.riskLevel;
        let lastError: string | null = null;

        for (let i = 0; i < maxAttempts; i += 1) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          try {
            const statusRes = await fetch(
              `/api/search/status/${encodeURIComponent(taskId)}`,
            );
            if (!statusRes.ok) continue;
            const statusJson = await statusRes.json();
            if (!statusJson.success || !statusJson.data) continue;
            const d = statusJson.data;
            finalStatus = d.executionStatus;
            finalSourceUrls = d.evidencePackLinks?.sourceUrls ?? [];
            // 读取页面正文摘要(含 url/title/snippet)
            finalResultSnippets = d.evidencePackLinks?.resultSnippets ?? [];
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

        // 4. 拼装注入 content
        if (finalStatus !== "completed" && finalStatus !== "succeeded") {
          toast.dismiss(dispatchToastId);
          toast.error("联网搜索未完成", {
            description: lastError || "等待搜索结果超时，请稍后重试。",
          });
          return;
        }

        toast.dismiss(dispatchToastId);
        toast.success("联网搜索完成，正在生成回答");

        // P1-1.3 修复(2026-07-17):evidenceBlock 同时注入 sourceUrls 与 resultSnippets 正文摘要
        // 原实现仅注入 URL 字符串列表,LLM 看不到页面正文,回答实质是无外部信息的自由回答
        // 现注入页面正文摘要(title + snippet),让 LLM 能基于真实抓取内容回答
        const evidenceLines: string[] = [
          "\n\n[系统提示：联网搜索结果]",
          `【用户查询】: ${finalPrompt}`,
          `【任务 ID】: ${taskId}`,
          `【风险等级】: ${finalRiskLevel ?? "L2"}`,
          `【命中来源】: ${finalSourceUrls.length > 0 ? finalSourceUrls.join(", ") : "（无）"}`,
        ];

        if (finalResultSnippets.length > 0) {
          evidenceLines.push("【页面正文摘要】:");
          // 每条摘要限制 800 字符,最多 5 条,避免 token 爆炸
          const MAX_SNIPPETS = 5;
          const MAX_SNIPPET_CHARS = 800;
          const snippetsToInject = finalResultSnippets.slice(0, MAX_SNIPPETS);
          for (let i = 0; i < snippetsToInject.length; i++) {
            const s = snippetsToInject[i];
            const title = s.title ? `[${s.title}]` : `[来源 ${i + 1}]`;
            const url = s.url ? `(${s.url})` : "";
            const snippet = s.snippet
              ? s.snippet.length > MAX_SNIPPET_CHARS
                ? s.snippet.substring(0, MAX_SNIPPET_CHARS) + "…"
                : s.snippet
              : "(无正文摘要)";
            evidenceLines.push(`${title}${url}: ${snippet}`);
          }
          if (finalResultSnippets.length > MAX_SNIPPETS) {
            evidenceLines.push(`…还有 ${finalResultSnippets.length - MAX_SNIPPETS} 条未展示`);
          }
        } else {
          evidenceLines.push("【页面正文摘要】: （后端未返回正文,仅有 URL 列表）");
        }

        const evidenceBlock = evidenceLines.join("\n");

        const INJECT_BUDGET = 9_000;
        const truncated = evidenceBlock.length > INJECT_BUDGET
          ? evidenceBlock.substring(0, INJECT_BUDGET) + "\n…（已截断）"
          : evidenceBlock;
        const injected = `${finalPrompt}${truncated}`;

        // 5. 走对话流
        const enhancedSystemPrompt = pendingSystemPrompt
          ? `${pendingSystemPrompt}\n\n用户已在前置环节通过联网搜索拉取到上述真实数据，请基于真实数据回答。`
          : "用户已在前置环节通过联网搜索拉取到上述真实数据，请基于真实数据回答。";

        // 用任务 ID 关联审计
        const searchTaskId = `search-task-${crypto.randomUUID()}`;
        const searchWorkflowRunId = `run-${crypto.randomUUID()}`;
        // SEARCH-P2-#102：透传 frontendPrimary 到 /api/chat，chat/route.ts → chat-handler.ts → deep-research.md
        const chatFrontendPrimary: "search" | "deep_research" =
          searchMode.primary === "deep_research" ? "deep_research" : "search";
        sendMessage(
          injected,
          enhancedSystemPrompt,
          apiModelId,
          searchTaskId,
          searchWorkflowRunId,
          undefined, // projectId
          chatFrontendPrimary,
        );
        clearNewTopicInput();
        setWorkflowContextCard(null);
      } catch (err) {
        toast.dismiss(dispatchToastId);
        toast.error("联网搜索失败", {
          description: err instanceof Error ? err.message : String(err),
        });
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

    sendMessage(pendingInput, pendingSystemPrompt, pendingModelId, taskId, workflowRunId, undefined, undefined, pendingFilesContext);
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

    // 特殊处理：create_automation 意图 — 进入「定时任务创建模式」
    if (intent === "create_automation" && !workflowAutoTriggeredRef.current) {
      workflowAutoTriggeredRef.current = true;
      setIsAutomationMode(true);

      const automationPrompt = `我要创建定时任务。请给3个方案（含cron和优势），我选定后说「确认执行」即可，系统自动创建。`;

      setInput(automationPrompt);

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
            <StatusHint automationLevel={automationLevel} />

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

          {/* 工作流上下文确认卡片 — 预填模式下展示 */}
          {workflowContextCard && (
            <WorkflowContextConfirmCard
              intent={workflowContextCard.intent}
              workflowRunId={workflowContextCard.workflowRunId}
            />
          )}

          {/* 对话历史 — 移除内部滚动，改为由外层容器滚动 */}
          {hasMessages && (
            <div className="flex-1 px-4 md:px-8 pt-6 pb-2">
              <div className="max-w-2xl mx-auto">
                {/* C1 修复：合并 TaskDispatchBanner + DeliveryCard 为单一可折叠交付卡片。
                    TaskDispatchBanner 的信息（taskId/automationLevel/riskLevel）已由 DeliveryCard
                    通过 workflowRunId 自行拉取，无需重复渲染。
                    用户要求"把过程全部折叠起来"——DeliveryCard 是唯一的过程信息入口。 */}
                {currentTaskContext?.workflowRunId && !bannerDismissed && (
                  <div className="mb-4">
                    <DeliveryCard
                      workflowRunId={currentTaskContext.workflowRunId}
                      onDismiss={() => {
                        setBannerDismissed(true);
                        setTimeout(() => setCurrentTaskContext(null), 300);
                      }}
                    />
                  </div>
                )}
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
                />

                {/* 定时任务创建模式浮动栏 */}
                {isAutomationMode && hasMessages && (
                  <div className="mt-3 p-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.04] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs text-amber-600 min-w-0">
                      <span className="shrink-0 bg-amber-500/15 rounded-full size-5 flex items-center justify-center text-[10px]">⏱</span>
                      <span className="truncate">与 AI 讨论完毕后，点击右侧按钮创建定时任务</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowScheduleDialog(true)}
                      className="shrink-0 inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-white hover:bg-amber-600 transition-colors font-medium"
                    >
                      创建任务
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 定时任务快速创建弹窗 */}
          {showScheduleDialog && (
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
                {/* P2-2.2: 联网搜索入口板 — 折叠态常驻, 展开后提供 dispatch + handoff resolve 调用链。
                    与 CommandBox 内部 search 通路并存, 用户可按需选择。 */}
                <SearchEntryBoard enabled={hasMessages} />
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

      {/* L3 风险确认弹窗 */}
      {confirmationDialog && (
        <RiskConfirmDialog
          open={confirmationDialog.open}
          riskLevel={confirmationDialog.riskLevel}
          automationLevel={confirmationDialog.automationLevel}
          message={confirmationDialog.message}
          onConfirm={handleConfirmedSend}
          onCancel={handleCancelConfirmation}
        />
      )}

      {/* 智能体自进化向导弹窗 */}
      <NewAgentDialog
        open={isWizardOpen}
        onOpenChange={setIsWizardOpen}
        defaultDescription={wizardDescription}
      />
    </PageTransition>
  );
}
