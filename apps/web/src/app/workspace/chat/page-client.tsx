"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, Plus, Sparkles, Settings, AlertTriangle, Wifi, WifiOff, RefreshCw, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PageTransition } from "@/components/common/PageTransition";
import { CommandBox } from "@/components/pages/new/command-box";
import type { SearchModeValue } from "@/components/pages/new/search-popover";
import { QuickCards } from "@/components/pages/new/quick-cards";
import { QuickWorkflowForm } from "@/components/pages/new/quick-workflow-form";
import { QuickTaskPanel } from "@/components/pages/new/quick-task-panel";
import { ConversationArea } from "@/components/pages/new/conversation-area";

import { RiskConfirmDialog } from "@/components/pages/new/risk-confirm-dialog";
import { TaskDispatchBanner } from "@/components/pages/new/task-dispatch-banner";
import { IndustryPackReminder } from "@/components/pages/new/industry-pack-reminder";
import { IndustryPackBadge } from "@/components/pages/new/industry-pack-badge";
import { WorkflowContextConfirmCard } from "@/components/pages/new/workflow-context-confirm-card";
import { useChat } from "@/hooks/useChat";
import { SELECTABLE_MODELS } from "@/config/models";
import { useUiStore } from "@/stores/ui-store";
import { useAgentStore } from "@/stores/agent-store";
import { useSessionStore, type EventStreamStatus } from "@/stores/session-store";
import { ModelSelectorInline } from "@/components/workspace/ModelSelectorInline";
import { useModelPreference } from "@/hooks/use-model-preference";
import { toast } from "sonner";
import { NewAgentDialog } from "@/app/workspace/agents/_components/new-agent-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AutomationLevel } from "@hermesclaw/event-contracts";
import QuickActionCustomizer from "@/components/chat/quick-action-customizer";
import Link from "next/link";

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

// ============================================================
// P1-18: 执行事件流连接状态徽章（AGENTS.md §3.1 / §3.2 Execution Truth Source）
// 从 sessionStore.eventStreamStatus 派生展示，让用户感知 SSE 投递通道健康度
// ============================================================
const EVENT_STREAM_STATUS_META: Record<
  EventStreamStatus,
  { label: string; icon: typeof Wifi; className: string; animate?: boolean }
> = {
  connected: {
    label: "事件流·已连接",
    icon: Wifi,
    className: "bg-success/10 text-success border-success/20",
  },
  connecting: {
    label: "事件流·连接中",
    icon: Loader2,
    className: "bg-muted text-muted-foreground border-border",
    animate: true,
  },
  reconnecting: {
    label: "事件流·重连中",
    icon: RefreshCw,
    className: "bg-warning/10 text-warning border-warning/20",
    animate: true,
  },
  "fallback-polling": {
    label: "事件流·轮询降级",
    icon: RefreshCw,
    className: "bg-warning/10 text-warning border-warning/20",
    animate: true,
  },
  disconnected: {
    label: "事件流·未连接",
    icon: WifiOff,
    className: "bg-muted/50 text-muted-foreground border-border",
  },
};

function EventStreamStatusBadge() {
  const status = useSessionStore((s) => s.eventStreamStatus);
  const meta = EVENT_STREAM_STATUS_META[status];
  if (!meta) return null;
  const Icon = meta.icon;
  // disconnected 状态不展示徽章，避免初始无会话时噪音过大
  if (status === "disconnected") return null;
  return (
    <Badge
      variant="outline"
      className={cn("gap-1 px-2 py-0.5 text-[10px] font-medium", meta.className)}
      title={`执行事件流连接状态（AGENTS.md §3.2 Execution Truth Source）：${meta.label}`}
    >
      <Icon className={cn("size-3", meta.animate && "animate-spin")} />
      {meta.label}
    </Badge>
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
    setMessages,
    isStreaming,
    streamingContent,
    error,
    conversationId,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    addAssistantMessage,
    currentTrace,
  } = useChat();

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

  // 模型选择偏好 Hook（localStorage 恢复 + 持久化，同步到 Zustand ui-store）
  const { selectedModelId, handleModelChange, getApiModelId } = useModelPreference(
    storeSetModelId,
  );

  const handleMentionAgent = useCallback(
    (agentName: string) => {
      setInput((prev: string) => {
        const trimmed = prev.trimEnd();
        const mentionStr = `@${agentName}`;
        if (trimmed.includes(mentionStr)) {
          // 如果输入框正好就是该提及，或者已在该提及结尾，避免重复提及
          if (trimmed === mentionStr || trimmed.endsWith(` ${mentionStr}`)) {
            return prev;
          }
        }
        return trimmed ? `${trimmed} ${mentionStr} ` : `${mentionStr} `;
      });
    },
    [setInput],
  );

  // 快捷卡片动态加载
  const { data: quickActionsData, isLoading: quickActionsLoading } = useQuery({
    queryKey: ["quick-actions"],
    queryFn: async () => {
      const res = await fetch("/api/brain/quick-actions");
      const data = await res.json();
      return data.data;
    }
  });

  // 查询已安装包，用于行业属性提醒及多开检测
  const { data: installedPacksData } = useQuery<any[]>({
    queryKey: ["installed-packs"],
    queryFn: async () => {
      const res = await fetch("/api/industry-packs");
      const json = await res.json();
      return json.packs || json.data?.packs || [];
    }
  });

  const activePacks = useMemo(() => {
    return (installedPacksData || [])
      .filter((p: any) => p.status === "installed")
      .filter((p: any) => {
        const targetInd = p.manifest?.targetIndustry || p.manifest?.industry;
        return targetInd && targetInd !== "general";
      });
  }, [installedPacksData]);

  const [isCustomizerOpen, setIsCustomizerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<string>("all");

  // 任务调度相关状态（Hermes 真实闭环）
  const [automationLevel, setAutomationLevel] = useState<AutomationLevel>("L2");
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    inputText: string;
    level: AutomationLevel;
    riskLevel: string;
  }>({ isOpen: false, inputText: "", level: "L2", riskLevel: "low" });

  useEffect(() => {
    if (typeof window !== "undefined") {
      const cached = localStorage.getItem("active_pack_id");
      if (cached) setActiveTab(cached);
    }
  }, []);

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    if (typeof window !== "undefined") {
      localStorage.setItem("active_pack_id", tab);
    }
  };

  // 场景 Tab 计算
  const availablePacks = useMemo(() => {
    const packs = new Set<string>();
    quickActionsData?.allAvailable?.forEach((a: any) => {
      if (a.packId) packs.add(a.packId);
    });
    return Array.from(packs);
  }, [quickActionsData?.allAvailable]);

  // 按场景/行业包过滤卡片
  const filteredQuickActions = useMemo(() => {
    if (activeTab === "all") {
      return quickActionsData?.quickActions || [];
    }
    const all = quickActionsData?.allAvailable || [];
    return all.filter((a: any) => a.packId === activeTab);
  }, [quickActionsData?.quickActions, quickActionsData?.allAvailable, activeTab]);

  // 判断是否无行业包已安装
  const hasNoPacks = useMemo(() => {
    return activePacks.length === 0;
  }, [activePacks]);

  // 动态输入框 Placeholder
  const placeholderText = useMemo(() => {
    if (quickActionsData?.allAvailable && quickActionsData.allAvailable.length > 0) {
      const firstPack = quickActionsData.allAvailable[0];
      if (firstPack.packId === "foreign-trade") {
        return "粘贴外贸询盘邮件，或直接输入指令进行询盘分析、开发信写作...";
      }
      return `输入需求以运行 ${firstPack.packId} 行业的专属指令...`;
    }
    return "输入需求、粘贴询盘、@调用智能体…";
  }, [quickActionsData?.allAvailable]);

  // 从 /recent 点击跳转时通过 ?load=conversationId 自动加载历史对话
  const searchParams = useSearchParams();
  useEffect(() => {
    const loadId = searchParams.get("load");
    if (loadId) {
      loadConversation(loadId);
    }
  }, [searchParams, loadConversation]);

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

  const hasMessages = messages.length > 0;

  // 快捷任务面板折叠态（仅空态展示）
  const [showQuickTask, setShowQuickTask] = useState(false);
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
  } | null>(null);

  // 当前任务上下文（dispatch 返回后用于 UI 回显）
  const [currentTaskContext, setCurrentTaskContext] = useState<{
    taskId: string;
    workflowRunId: string;
    actionType: string;
    riskLevel: string;
    automationLevel: string;
    fallback?: boolean;
    durationMs?: number;
  } | null>(null);

  // 手动关闭 banner 后隐藏
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // 弹出智能体自进化向导 Dialog 状态
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [wizardDescription, setWizardDescription] = useState("");

  /**
   * 将聊天输入调度为真实 TaskEnvelope + WorkflowRun（Hermes 闭环）
   */
  const dispatchTask = useCallback(
    async (inputText: string, confirmed = false) => {
      const toastId = toast.loading("正在创建任务...");
      try {
        const res = await fetch("/api/tasks/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputText,
            automationLevel,
            confirmed,
          }),
        });

        toast.dismiss(toastId);
        const json = await res.json();

        if (!res.ok) {
          if (res.status === 409 || res.status === 403) {
            // L3 需要二次确认 / L4 绝对禁止自动执行
            const riskLevel = automationLevel === "L4" ? "critical" : "high";
            setConfirmModal({
              isOpen: true,
              inputText,
              level: automationLevel,
              riskLevel,
            });
            return;
          }
          throw new Error(json.error || json.message || "任务调度失败");
        }

        const data = json.data;
        if (!data?.taskId) {
          throw new Error("后端未返回有效的 taskId");
        }

        // 回显 taskId / workflowRunId / automationLevel
        const displayMsg = [
          "🚀 任务已创建",
          `**taskId:** ${data.taskId}`,
          data.workflowRunId ? `**workflowRunId:** ${data.workflowRunId}` : "",
          `**自动化等级:** ${data.automationLevel}`,
          `**风险等级:** ${data.riskLevel}`,
          data.fallback ? "*(意图解析失败，已降级为手动模式)*" : "",
        ]
          .filter(Boolean)
          .join("\n");

        await addAssistantMessage(displayMsg, inputText.trim());

        toast.success(`任务已创建: ${data.taskId}`);

        // 如果有 workflowRunId，跳转到运行详情页
        if (data.workflowRunId) {
          router.push(`/workspace/runs/${data.workflowRunId}`);
        }
      } catch (err: any) {
        toast.dismiss(toastId);
        console.error("任务调度失败:", err);
        toast.error(err.message || "任务调度失败");
      }
    },
    [automationLevel, router, addAssistantMessage],
  );

  const handleConfirmDispatch = useCallback(() => {
    setConfirmModal((prev) => ({ ...prev, isOpen: false }));
    dispatchTask(confirmModal.inputText, true);
  }, [confirmModal.inputText, dispatchTask]);

  const handleCancelDispatch = useCallback(() => {
    setConfirmModal((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const handleStartWizard = useCallback((prompt: string) => {
    // 自动抓取当前输入内容，若为空则提供一个贴近外贸核算场景的默认需求描述
    const trimmed = prompt.trim();
    const reqText = trimmed || "帮我自动分析入站询盘，计算FOB成本，然后自动生成开发信草稿";
    
    setWizardDescription(reqText);
    setIsWizardOpen(true);
  }, []);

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

  // 工作流表单提交：直接调用 sendMessage
  const handleWorkflowSubmit = useCallback(
    (prompt: string, systemPrompt?: string) => {
      const apiModelId = getApiModelId();
      setActiveWorkflowKey(null);
      sendMessage(prompt, systemPrompt, apiModelId);
    },
    [sendMessage, getApiModelId],
  );

  // 返回卡片列表
  const handleWorkflowBack = useCallback(() => {
    setActiveWorkflowKey(null);
  }, []);

  const handleSend = useCallback(async () => {
    if (!input.trim() || isStreaming) return;
    const apiModelId = getApiModelId();

    // 解析输入中的 @智能体、#项目、/命令
    const agentMentions = input.match(/@(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const projectRefs = input.match(/#(\S+)/g)?.map((m: string) => m.slice(1)) ?? [];
    const slashCommands = input.match(/\/ft-\S+/g) ?? [];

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

    const trimmedInput = input.trim();

    // ═══ 阶段 1: TaskEnvelope 写入（针对低风险并发/针对高风险同步校验） ═══
    const HIGH_RISK_KEYWORDS = /发送|发信|邮件|email|删除|delete|修改|更新|update|付款|支付|转账|取消订单|退款|高危|high|pay|transfer|cancel order|refund/i;
    const hasHighRiskIntent = HIGH_RISK_KEYWORDS.test(trimmedInput);

    // 客户端提前为本次交互生成关联 ID
    const clientTaskId = `task-${crypto.randomUUID()}`;
    const clientWorkflowRunId = `run-${crypto.randomUUID()}`;

    if (!hasHighRiskIntent) {
      // ─── 极致优化路径：后台异步派发任务，立即拉起对话，零卡顿 ───
      fetch("/api/tasks/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputText: trimmedInput,
          taskId: clientTaskId,
          workflowRunId: clientWorkflowRunId,
        }),
      }).then(async (dispatchRes) => {
        if (dispatchRes.ok) {
          const json = await dispatchRes.json();
          if (json.success && json.data) {
            setCurrentTaskContext({
              taskId: json.data.taskId,
              workflowRunId: json.data.workflowRunId,
              actionType: json.data.envelope?.actionType || "chat.fallback",
              riskLevel: json.data.envelope?.riskLevel || "low",
              automationLevel: json.data.envelope?.automationLevel || "L2",
              fallback: json.data.fallback,
              durationMs: json.data.durationMs,
            });
            setBannerDismissed(false);
          }
        }
      }).catch((err) => {
        console.warn("[handleSend] 后台异步任务派发失败(忽略):", err);
      });

      // 立即触发流式响应
      sendMessage(trimmedInput, enhancedSystemPrompt, apiModelId, clientTaskId, clientWorkflowRunId);
      clearNewTopicInput();
      setWorkflowContextCard(null);
      return;
    }

    // ─── 传统安全门禁路径：有高危意图，同步阻塞等待检查 ───
    let taskId: string | undefined = clientTaskId;
    let workflowRunId: string | undefined = clientWorkflowRunId;

    try {
      const dispatchRes = await fetch("/api/tasks/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputText: trimmedInput,
          taskId: clientTaskId,
          workflowRunId: clientWorkflowRunId,
        }),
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
            durationMs: json.data.durationMs,
          });
          setBannerDismissed(false);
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
      // 其他错误（500 等）→ 降级继续
    } catch (err) {
      // 网络错误 → 降级继续（仍可对话，只是无 taskId）
      console.warn("[handleSend] /api/tasks/dispatch 网络失败，降级为直接对话:", err);
    }

    // ═══ 阶段 2: 发送对话消息 ═══
    sendMessage(trimmedInput, enhancedSystemPrompt, apiModelId, taskId, workflowRunId);
    clearNewTopicInput();

    // 关闭工作流上下文确认卡片
    setWorkflowContextCard(null);
  }, [input, isStreaming, sendMessage, pendingSystemPrompt, getApiModelId, clearNewTopicInput]);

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
      if (!finalPrompt.trim() || isStreaming) return;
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

        const { taskId, policy, approvalCheckpointId } = json.data as {
          taskId: string;
          policy: { riskLevel: string; requiresApproval: boolean };
          approvalCheckpointId?: string;
        };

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
            finalRiskLevel = d.riskLevel ?? finalRiskLevel;
            if (finalStatus === "completed") break;
            if (finalStatus === "failed" || finalStatus === "cancelled") {
              lastError = d.executionSummary?.lastErrorMessage ?? "搜索执行失败";
              break;
            }
          } catch {
            // 单次轮询失败忽略，继续下一轮
          }
        }

        // 4. 拼装注入 content
        if (finalStatus !== "completed") {
          toast.dismiss(dispatchToastId);
          toast.error("联网搜索未完成", {
            description: lastError || "等待搜索结果超时，请稍后重试。",
          });
          return;
        }

        toast.dismiss(dispatchToastId);
        toast.success("联网搜索完成，正在生成回答");

        // evidence pack 文本（status 端点不返回 evidence 全文，只返回 sourceUrls + 摘要）
        // 这里注入 sourceUrls 列表 + 任务摘要，让 AI 知道真实来源并可继续抓取详情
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
      isStreaming,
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
    const { pendingInput, pendingSystemPrompt, pendingModelId } = confirmationDialog;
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

    sendMessage(pendingInput, pendingSystemPrompt, pendingModelId, taskId, workflowRunId);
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
  }, [searchParams, setInput, router]);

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
          {/* 顶部操作控制栏（常驻） */}
          <div className="sticky top-0 flex justify-between items-center px-4 md:px-8 py-3 bg-background/95 backdrop-blur z-20 shrink-0">
            {/* 左侧：模型选择器 + 行业包徽章 + 自动化等级 */}
            <div className="flex items-center gap-3">
              <ModelSelectorInline
                value={selectedModelId}
                onChange={handleModelChange}
                disabled={isStreaming}
              />
              <IndustryPackBadge />

              {/* 自动化等级选择器（Hermes 闭环关键状态） */}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-muted-foreground">自动化:</span>
                <select
                  value={automationLevel}
                  onChange={(e) => setAutomationLevel(e.target.value as AutomationLevel)}
                  disabled={isStreaming}
                  className="h-8 px-2 rounded-md border border-border bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="L1">L1 建议</option>
                  <option value="L2">L2 半自动</option>
                  <option value="L3">L3 需确认</option>
                  <option value="L4">L4 禁止</option>
                </select>
                {automationLevel >= "L3" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 text-warning px-2 py-0.5 font-medium">
                    <AlertTriangle className="size-3" />
                    高危
                  </span>
                )}
              </div>
              {/* P1-18: 展示 eventStreamStatus（AGENTS.md §3.1 / §3.2 Execution Truth Source 可见性） */}
              <EventStreamStatusBadge />
            </div>

            {/* 右侧：有对话消息时显示新对话按钮 */}
            {hasMessages && (
              <Button onClick={clearMessages} variant="outline" size="sm" className="gap-1.5 rounded-full">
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
                {/* 任务分发 Banner — 回显 taskId / automationLevel / riskLevel */}
                {currentTaskContext && !bannerDismissed && (
                  <div className="mb-4">
                    <TaskDispatchBanner
                      taskId={currentTaskContext.taskId}
                      workflowRunId={currentTaskContext.workflowRunId}
                      actionType={currentTaskContext.actionType}
                      riskLevel={currentTaskContext.riskLevel}
                      automationLevel={currentTaskContext.automationLevel}
                      fallback={currentTaskContext.fallback}
                      durationMs={currentTaskContext.durationMs}
                      onDismiss={() => {
                        setBannerDismissed(true);
                        setTimeout(() => setCurrentTaskContext(null), 300);
                      }}
                    />
                  </div>
                )}
                <ConversationArea
                  messages={messages}
                  isStreaming={isStreaming}
                  streamingContent={streamingContent}
                  currentTrace={currentTrace}
                  conversationId={conversationId}
                  onClearMessages={clearMessages}
                  onEditMessage={setInput}
                  onActivateAgent={handleDirectActivateAgent}
                />
              </div>
            </div>
          )}

          {/* 输入框 + 快捷入口 — 使用 sticky 悬浮在底部 */}
          <div
            className={cn(
              "px-4 md:px-8 w-full",
              hasMessages
                ? "sticky bottom-0 shrink-0 pb-6 pt-2 bg-background/95 backdrop-blur z-10"
                : "flex-1 flex flex-col items-center justify-center min-h-full",
            )}
          >
            <>
              <div className="w-full max-w-2xl mx-auto">
                {!hasMessages && (
                  <h1 
                    className="text-center text-3xl md:text-4xl text-foreground/90 mb-8 tracking-wide font-medium"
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
                  onStop={stopStreaming}
                  isStreaming={isStreaming}
                  error={error}
                  onStartWizard={!hasMessages ? handleStartWizard : undefined}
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
