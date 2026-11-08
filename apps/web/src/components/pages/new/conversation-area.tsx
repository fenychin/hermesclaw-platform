"use client";

import { useEffect, useRef, useState, useCallback, useMemo, memo } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from "@/components/ui/tooltip";
import {
  Puzzle,
  FolderPlus,
  Trash2,
  Loader2,
  CheckCircle2,
  ArrowDown,
  ArrowUpRight,
  Pencil,
  Copy,
  Check,
  Bot,
  Settings,
  Sparkles,
  Info,
  Telescope,
  Brain,
  AlertCircle,
  Activity,
} from "lucide-react";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { ThinkingBlock } from "@/components/common/thinking-block";
import { ConversationProjectionRenderer } from "@/components/conversation/conversation-blocks-renderer";
import { ChartRichContent, hasChartBlocks } from "@/components/pages/new/chart-block";
import { DeliveryReportCard } from "@/components/pages/new/delivery-report-card";
import { TaskExecutionPanel } from "@/components/pages/new/task-execution-panel";
import { ReasoningChainPanel } from "@/components/pages/new/reasoning-chain-panel";
import { ExecutionStatusBar } from "@/components/common/execution-status-bar";
import { useEventStreamStatus } from "@/components/common/evidence-badges";
import { useActionReceipts } from "@/hooks/use-action-receipts";
import { apiClient } from "@/lib/api-client";
import { toast } from "sonner";
// SEARCH-P2-#102：研究报告 artifact 渲染
import {
  SearchReportBodySchema,
  SEARCH_REPORT_MARKER_REGEX,
  parseResearchReportV2,
} from "@orrix/agent-os/event-contracts";
// SEARCH-V3-#C7：研究上下文投影（受控证据上下文 UI）
import type { ResearchContextProjection } from "@orrix/agent-os/event-contracts";
import { ResearchReportCard } from "./research-report-card";
// PR-2：V2 完整研究报告卡（PR-1 placeholder 已被本卡替代）
import { ResearchReportCardV2 } from "./research-report-card-v2";
// 深度研究报告底部「生成演示 PPT」指引卡片（支持旧版 Markdown 报告路径）
import { PptGenerationCard } from "./research-report-card-v2/ppt-generation-card";
// 旧版 Markdown 深度报告命中判定（无 V1/V2 marker 的兜底）
import { isLegacyDeepResearchReport } from "@/lib/ppt-generation";
// 深度研究实时过程卡片（SSE 消费 · 真实搜索/思考过程透明化）
import { DeepResearchLiveCard } from "./deep-research-live-card";
// PR-2：把 message metadata 扁平化到 ExistingExecutionTrace（no-op when undefined）
import { mapMessageToTrace } from "@/types/research-report-v2-ui";
import type { Message, StreamStage } from "@/hooks/useChat";
// HermesClaw V3 第 3 批：Answer Runtime UI 投影
import type { ConversationRenderableMessage } from "@/types/answer-ui";
import { AnswerMessageCard } from "@/components/conversation/answer/answer-message-card";
import { AnswerStreamCard } from "@/components/conversation/answer/answer-stream-card";
import { AnswerErrorCard } from "@/components/conversation/answer/answer-error-card";

function findScrollableParent(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;

  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }

  return null;
}

/** 执行轨迹数据源 */
interface TraceDataSource {
  type?: string;
  label?: string;
  excerpt?: string;
}

/** 执行单步 */
interface ExecutionTraceStep {
  id?: string;
  name?: string;
  label?: string;
  type?: string;
  status?: string;
  detail?: string;
  output?: string;
  /** 模型推理过程（流式期间由前端追加，持久化后可回放） */
  reasoning?: string;
  dataSources?: TraceDataSource[];
}

/** 消息关联的执行轨迹（用于交付报告与执行折叠） */
interface ExecutionTrace {
  traceId?: string;
  agentId?: string;
  steps?: ExecutionTraceStep[];
  /** SEARCH-V3-#C7：研究上下文投影（受控证据上下文，供 UI 展示引擎/证据/预算/降级） */
  researchProjection?: ResearchContextProjection;
}

/** AI-first 智能体规格 */
interface AgentSpec {
  name: string;
  role: string;
  description: string;
  bindSkills: string[];
  bindConnectors: string[];
  automationLevel?: string;
  memoryPermission?: string;
  canDo?: string[];
  cannotDo?: string[];
}

const DEEP_RESEARCH_STAGES = [
  "正在拆解研究问题…",
  "正在并行搜索多个来源…",
  "正在对每个来源做摘要与相关性评估…",
  "正在过滤聚合高质量证据…",
  "正在综合分析生成完整报告…",
] as const;

/**
 * SEARCH-V3-#C7：受控证据上下文徽章
 *
 * 在 AI 消息下方展示：
 * - 状态（success / partial / failed / degraded）
 * - 引擎尝试数 + 缓存命中
 * - 证据数（区分 page-content / indexed-snippet）
 * - 预算消耗（connectorCalls / cacheHits）
 * - 审批状态 + 风险等级
 * - 降级说明（如有）
 * - traceId（可复制）
 *
 * 不展示：cookie / Authorization / 代理地址 / 完整页面 HTML
 */
function EvidenceContextBadge({ projection }: { projection: ResearchContextProjection }) {
  const statusColor: Record<string, string> = {
    success: "bg-success/10 text-success border-success/20",
    partial: "bg-warning/10 text-warning border-warning/20",
    failed: "bg-destructive/10 text-destructive border-destructive/20",
    degraded: "bg-warning/10 text-warning border-warning/20",
  };
  const statusLabel: Record<string, string> = {
    success: "成功",
    partial: "部分",
    failed: "失败",
    degraded: "降级",
  };

  const pageContentCount = projection.evidence.filter((e) => e.sourceKind === "page-content").length;
  const indexedSnippetCount = projection.evidence.filter((e) => e.sourceKind === "indexed-snippet").length;
  const officialApiCount = projection.evidence.filter((e) => e.sourceKind === "official-api").length;
  const humanCapturedCount = projection.evidence.filter((e) => e.sourceKind === "human-captured").length;

  const engineSuccessCount = projection.engineAttempts.filter((a) => a.outcome === "success").length;
  const cacheHitCount = projection.engineAttempts.filter((a) => a.cacheHit).length;

  const approvalLabel: Record<string, string> = {
    not_required: "无需审批",
    pending: "审批中",
    approved: "已批准",
    rejected: "已拒绝",
    expired: "已过期",
  };

  const riskColor: Record<string, string> = {
    low: "text-success",
    medium: "text-warning",
    high: "text-warning",
    critical: "text-destructive",
  };

  return (
    <div
      data-testid="evidence-context-badge"
      className="mt-2 p-2 rounded-md border border-border/40 bg-muted/20 text-[11px] space-y-1"
    >
      {/* 第一行：状态 + 引擎 + 证据数 + 预算 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`px-1.5 py-0.5 rounded border font-medium ${statusColor[projection.status] ?? statusColor.success}`}>
          {statusLabel[projection.status] ?? projection.status}
        </span>
        <span className="text-muted-foreground">
          引擎 <span className="text-foreground font-medium">{engineSuccessCount}/{projection.engineAttempts.length}</span>
        </span>
        {cacheHitCount > 0 && (
          <span className="text-muted-foreground">
            缓存 <span className="text-success font-medium">{cacheHitCount}</span>
          </span>
        )}
        <span className="text-muted-foreground">
          证据 <span className="text-foreground font-medium">{projection.evidence.length}</span>
        </span>
        {pageContentCount > 0 && (
          <span className="text-muted-foreground">
            正文 <span className="text-foreground font-medium">{pageContentCount}</span>
          </span>
        )}
        {indexedSnippetCount > 0 && (
          <span className="text-muted-foreground">
            摘要 <span className="text-foreground font-medium">{indexedSnippetCount}</span>
          </span>
        )}
        {officialApiCount > 0 && (
          <span className="text-muted-foreground">
            API <span className="text-foreground font-medium">{officialApiCount}</span>
          </span>
        )}
        {humanCapturedCount > 0 && (
          <span className="text-muted-foreground">
            人工 <span className="text-foreground font-medium">{humanCapturedCount}</span>
          </span>
        )}
      </div>

      {/* 第二行：审批 + 风险 + traceId */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground">
          审批: <span className="text-foreground font-medium">{approvalLabel[projection.approvalStatus] ?? projection.approvalStatus}</span>
        </span>
        <span className="text-muted-foreground">
          风险: <span className={`font-medium ${riskColor[projection.riskLevel] ?? riskColor.medium}`}>{projection.riskLevel}</span>
        </span>
        <span className="text-muted-foreground">
          连接器调用: <span className="text-foreground font-medium">{projection.budget.connectorCalls}</span>
        </span>
        {projection.traceId && (
          <span className="text-muted-foreground/60 font-mono text-[10px]" title="traceId（可复制用于审计追溯）">
            {projection.traceId.slice(0, 24)}…
          </span>
        )}
      </div>

      {/* 降级说明（如有） */}
      {projection.degradationNote && (
        <div className="text-warning/80 text-[10px] leading-relaxed pt-1 border-t border-border/20">
          降级说明: {projection.degradationNote}
        </div>
      )}
    </div>
  );
}

function CopyButton({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("复制失败");
    }
  };

  return (
    <button
      onClick={handleCopy}
      className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
      title="复制消息"
    >
      {copied ? (
        <Check className="size-3 text-success" />
      ) : (
        <Copy className="size-3" />
      )}
    </button>
  );
}

interface ConversationAreaProps {
  /** 完整对话消息列表（旧路径，向后兼容） */
  messages: Message[];
  /**
   * 统一可渲染消息数组（新 Answer Runtime 路径）。
   * 优先使用；未提供时回退到 messages。
   */
  renderableMessages?: ConversationRenderableMessage[];
  /** 是否正在流式接收 */
  isStreaming: boolean;
  /** 当前流式输出文本（未沉淀到 messages） */
  streamingContent: string;
  /** 当前流式推理过程（reasoning_content，供 ThinkingBlock 折叠展示） */
  streamingReasoning?: string;
  /**
   * 装配阶段进度（2026-11-05）：终稿装配（模板拼接/视觉自检/回炉修复）当前阶段。
   * 流式气泡渲染动态状态行（label+detail+耗时计时），让用户区分「装配中」与「卡死」。
   */
  streamPhase?: { label: string; detail?: string; at: number } | null;
  /**
   * 实时执行阶段时间线（2026-11-08 对话透明化）：由 SSE stage 帧驱动。
   * 与 streamPhase 的分工：streamPhase 面向「终稿装配」长窗口，
   * streamStages 面向「分析 → 工具 → 成文」全过程。二者可同时出现。
   */
  streamStages?: StreamStage[];
  /** 当前的推理追踪（如果正在流式输出中） */
  currentTrace?: unknown;
  /** 当前持久化对话 ID（用于创建项目时关联对话） */
  conversationId: string | null;
  /** 清空对话回调 */
  onClearMessages: () => void;
  /** 编辑消息回调（可选） */
  onEditMessage?: (content: string) => void;
  /** 一键在当前会话激活智能体（AI-first 接棒） */
  onActivateAgent?: (spec: AgentSpec, requirement: string) => Promise<void>;
  /** v3.44 治理元数据：自动化等级 */
  automationLevel?: string | null;
  /** v3.44 治理元数据：风险等级 */
  riskLevel?: string | null;
  /** v3.44 治理元数据：审批状态 */
  approvalStatus?: string | null;
  /** v3.44 关联 WorkflowRun ID（用于查询 ActionReceipt） */
  workflowRunId?: string | null;
  /** v3.44 审计追踪 ID */
  traceId?: string | null;
  // ─── 第 3 批新增：Answer Runtime 回调 ───
  /** 重试回答（仅 failed/partial 时可用） */
  onRetryAnswer?: () => void;
  /** 取消正在进行的 Answer Runtime 流式请求（调用 abort） */
  onCancelAnswer?: () => void;
  /** 打开审批详情 */
  onOpenApproval?: (approvalCheckpointId: string) => void;
  /** 打开审计追踪 */
  onOpenTrace?: (traceId: string) => void;
  /** 打开工作流 */
  onOpenWorkflow?: (workflowRunId: string) => void;
  /** 打开任务 */
  onOpenTask?: (taskId: string) => void;
  /** 升级到深度研究（普通搜索完成后触发多轮迭代研究） */
  onUpgradeToDeepResearch?: (query: string, taskId?: string | null) => void;
  /** 深度研究正在进行中（显示动态 spinner 气泡） */
  deepResearchLoading?: boolean;
  /** 深度研究当前阶段描述（与 deepResearchLoading 配合使用） */
  deepResearchStage?: string;
  /** 确认生成演示 PPT 的回调（透传给研究报告卡片的 PPT 指引卡片） */
  onGeneratePpt?: (req: import("@/lib/ppt-generation").PptGenerationRequest) => void;
  /** 深度研究实时过程状态（SSE）；提供时渲染实时过程卡片替代旧转圈气泡 */
  deepResearchLive?: import("@/hooks/use-deep-research-stream").DeepResearchLiveState;
  /** 停止深度研究（实时过程卡片上的取消按钮） */
  onCancelDeepResearch?: () => void;
  /** 当前登录用户 ID（2026-10-15 项目多用户协作：他人消息显示发送者名） */
  currentUserId?: string | null;
}

/**
 * 修复 v2：answer-runtime 三态徽标。
 * 仅显示业务语言，不暴露 taskId / workflowRunId / phase 内部值。
 */
function PhaseHint({ phase }: { phase: string }) {
  const hint = (() => {
    switch (phase) {
      case "partial":
        return "已输出部分内容，部分能力可前往自动化/工作流页面继续完成"
      case "failed":
        return "生成未完成，请重试或联系管理员"
      case "cancelled":
        return "已取消"
      case "approval_required":
        return "该请求需要审批授权，请前往审批中心处理"
      case "recovering":
        return "正在恢复之前的结果…"
      default:
        return null
    }
  })()

  if (!hint) return null
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
      <Info className="size-3" />
      <span>{hint}</span>
    </div>
  )
}

/**
 * 单条旧路径消息行（用户气泡 / delivery-report / AI Markdown + trace + agent-spec + research-report）。
 *
 * PERF（流式帧优化）：
 * - 从 ConversationArea 的内联 map 回调抽取为独立组件，并用 React.memo 包裹，
 *   使历史行在“仅最新一条消息变化 / streamingContent 每帧变化”时不再整行重建；
 * - props 内的 message 采用引用稳定的对象，比较器按字段浅比较（content 等字符串为
 *   不可变引用，字段未变即跳过渲染）；
 * - 重型解析（parseResearchReportV2 / V1 marker / AGENT_SPEC_JSON）以 content 为键
 *   用 useMemo 缓存，即便行因 latestUserContent 等低频 props 变化被迫重渲染，
 *   也不会对未变的历史 content 重新执行 regex / JSON.parse / zod 校验；
 * - 回调（编辑/激活/升级/打开工作流）由父级 useCallback 稳定化后传入，避免 props 抖动。
 */
interface LegacyMessageRowProps {
  message: Message;
  isStreaming: boolean;
  conversationId: string | null;
  /** 最近一条用户消息内容（AgentSpec 需求背景；父级派生，避免把整个 messages 数组传入行） */
  latestUserContent: string;
  /** 当前登录用户 ID（2026-10-15 项目多用户协作：他人消息显示发送者名，自己的不显示） */
  currentUserId?: string | null;
  onEditMessage?: (content: string) => void;
  onActivateAgent?: (spec: AgentSpec, requirement: string) => Promise<void>;
  onUpgradeToDeepResearch?: (query: string, taskId?: string | null) => void;
  onOpenWorkflowRun: (id: string) => void;
  /** 确认生成演示 PPT 的回调（透传给研究报告卡片底部的 PPT 指引卡片） */
  onGeneratePpt?: (req: import("@/lib/ppt-generation").PptGenerationRequest) => void;
}

/** 字段级浅比较：渲染输出只依赖下列字段；历史行在这些字段均未变时跳过重渲染。 */
function legacyMessageRowPropsEqual(prev: LegacyMessageRowProps, next: LegacyMessageRowProps): boolean {
  return (
    prev.message.id === next.message.id &&
    prev.message.role === next.message.role &&
    prev.message.content === next.message.content &&
    prev.message.timestamp === next.message.timestamp &&
    prev.message.trace === next.message.trace &&
    // 思考过程参与渲染（ThinkingBlock），必须纳入浅比较，否则补发的 reasoning 不会重绘
    prev.message.reasoning === next.message.reasoning &&
    prev.message.contentType === next.message.contentType &&
    prev.message.taskId === next.message.taskId &&
    prev.message.workflowRunId === next.message.workflowRunId &&
    prev.message.traceId === next.message.traceId &&
    prev.message.senderUserId === next.message.senderUserId &&
    prev.message.senderAgentId === next.message.senderAgentId &&
    prev.message.senderName === next.message.senderName &&
    prev.currentUserId === next.currentUserId &&
    prev.isStreaming === next.isStreaming &&
    prev.conversationId === next.conversationId &&
    prev.latestUserContent === next.latestUserContent &&
    prev.onEditMessage === next.onEditMessage &&
    prev.onActivateAgent === next.onActivateAgent &&
    prev.onUpgradeToDeepResearch === next.onUpgradeToDeepResearch &&
    prev.onOpenWorkflowRun === next.onOpenWorkflowRun &&
    prev.onGeneratePpt === next.onGeneratePpt
  );
}

const LegacyMessageRow = memo(function LegacyMessageRow({
  message,
  isStreaming,
  conversationId,
  latestUserContent,
  currentUserId,
  onEditMessage,
  onActivateAgent,
  onUpgradeToDeepResearch,
  onOpenWorkflowRun,
  onGeneratePpt,
}: LegacyMessageRowProps) {
  const msg = message;
  const isUser = msg.role === "user";
  const msgTrace = msg.trace as ExecutionTrace | undefined;
  const content = msg.content;
  // 2026-10-15 项目多用户协作：他人用户消息显示发送者名；assistant 消息显示智能体名
  const isOtherUser = isUser && !!msg.senderUserId && !!currentUserId && msg.senderUserId !== currentUserId;
  const otherUserName = isOtherUser ? (msg.senderName || "项目成员") : null;
  const agentSenderName = !isUser && msg.senderAgentId ? (msg.senderName || "智能体") : null;

  // ── PERF：以 content 为键缓存重型解析（仅普通 assistant 消息会命中 marker）──
  const reportV2 = useMemo(() => {
    if (!content || isStreaming) return null;
    if (msg.role !== "assistant" || msg.contentType === "delivery-report") return null;
    return parseResearchReportV2(content);
  }, [content, isStreaming, msg.role, msg.contentType]);

  const reportV1 = useMemo(() => {
    if (!content || isStreaming || reportV2) return null;
    if (msg.role !== "assistant" || msg.contentType === "delivery-report") return null;
    // V1 marker（SEARCH-P2-#102，兼容历史）
    const match = content.match(SEARCH_REPORT_MARKER_REGEX);
    if (!match) return null;
    try {
      const raw = JSON.parse(match[1]);
      return SearchReportBodySchema.parse(raw);
    } catch {
      return null;
    }
  }, [content, isStreaming, reportV2, msg.role, msg.contentType]);

  const agentSpec = useMemo(() => {
    if (!content || isStreaming) return null;
    if (msg.role !== "assistant" || msg.contentType === "delivery-report") return null;
    // 匹配 <!-- AGENT_SPEC_JSON: { ... } -->
    const match = content.match(/<!--\s*AGENT_SPEC_JSON:\s*(\{.*?\})\s*-->/);
    if (!match) return null;
    try {
      return JSON.parse(match[1]) as AgentSpec;
    } catch {
      return null;
    }
  }, [content, isStreaming, msg.role, msg.contentType]);

  /** 升级深度研究按钮数据（原始查询 + 非“已是深度研究”） */
  const upgradeOriginalQuery = useMemo(() => {
    if (!content || isStreaming) return null;
    if (msg.role !== "assistant" || msg.contentType === "delivery-report") return null;
    // 从 content 中提取原始查询（截断 evidenceBlock 之前的部分）
    const evidenceMarker = content.indexOf("[系统提示：联网搜索结果]");
    const originalQuery = evidenceMarker > 0
      ? content.substring(0, evidenceMarker).trim()
      : content.trim().split("\n")[0];
    // 已是深度研究的消息不显示按钮（检查 content 中是否含深度研究标记）
    if (content.includes("【搜索结果】") && content.includes("多引擎聚合检索")) return null;
    return originalQuery;
  }, [content, isStreaming, msg.role, msg.contentType]);

  /** PR-2：V2 命中时把 message metadata 扁平化到 ExistingExecutionTrace */
  const v2ExistingTrace = useMemo(() => {
    if (!reportV2 || !reportV2.ok) return null;
    return mapMessageToTrace(msg as Message);
  }, [reportV2, msg]);

  /**
   * V2 marker 命中但 schema 失败时的降级审计负载（由下方 degraded 分支在渲染期发送）。
   * 以 content/解析结果为键缓存，行被 React.memo 跳过或仅因其它 props 重渲染时不会重复计算。
   */
  const degradedAudit = useMemo(() => {
    if (!reportV2 || reportV2.ok) return null;
    const msgAny = msg as unknown as Record<string, unknown>;
    const workspaceId = typeof msgAny.workspaceId === "string" ? (msgAny.workspaceId as string) : "";
    const traceId = typeof msgAny.traceId === "string" ? (msgAny.traceId as string) : undefined;
    const workflowRunId = typeof msgAny.workflowRunId === "string" ? (msgAny.workflowRunId as string) : undefined;
    return {
      messageId: msg.id,
      workspaceId,
      traceId,
      workflowRunId,
      reason: reportV2.reason,
      rawMarkerPreview: reportV2.rawMarkerPreview,
      issues: reportV2.issues.map((i) => ({ path: i.path, message: i.message })),
      previewLength: content.length,
      schemaVersion: "2.0",
    };
  }, [reportV2, msg, content]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className={cn("flex", isUser ? "justify-end" : "justify-start")}
    >
      {isUser ? (
        // 用户消息：右对齐灰色气泡 + 左侧 hover 操作键
        // 2026-10-15 项目多用户协作：他人消息在气泡上方显示发送者名
        <div className="flex flex-col items-end max-w-[85%] group">
          {otherUserName && (
            <span className="text-[10px] text-muted-foreground mb-1 mr-1 select-none">{otherUserName}</span>
          )}
          <div className="flex items-start gap-2">
            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity mt-1 shrink-0">
              {onEditMessage && (
                <button
                  onClick={() => onEditMessage(msg.content)}
                  className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
                  title="编辑消息"
                >
                  <Pencil className="size-3" />
                </button>
              )}
              <CopyButton content={msg.content} />
            </div>
            <div className="rounded-lg bg-accent px-4 py-2.5 text-sm leading-relaxed text-foreground break-words whitespace-pre-wrap">
              {msg.content || "…"}
            </div>
          </div>
        </div>
      ) : msg.contentType === "delivery-report" ? (
        // 【交付报告子类型】后端显式打标为 delivery-report 时，使用专用卡片渲染
        // 不替换四层结构，是并行的消息子类型
        <div className="w-full min-w-0 relative group/ai">
          <DeliveryReportCard
            content={msg.content}
            references={msgTrace?.steps?.flatMap((s) =>
              (s.dataSources || []).map((ds) => ({
                type: ds.type || "source",
                label: ds.label || "参考",
                excerpt: ds.excerpt,
              })),
            )}
          />
          {/* 第四层：技术溯源信息（traceId），hover 才显示 */}
          {msgTrace?.traceId && (
            <TooltipProvider delay={200}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="查看技术溯源信息"
                      data-testid="trace-id-trigger"
                      className="absolute top-0 right-0 p-1 rounded text-muted-foreground/40 hover:text-muted-foreground hover:bg-muted/50 transition-colors cursor-help"
                    />
                  }
                >
                  <Info className="size-3" />
                </TooltipTrigger>
                <TooltipContent side="left" align="start">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-background/70 uppercase tracking-wider">Trace ID</span>
                    <span className="font-mono text-[11px]">{msgTrace.traceId}</span>
                    {msgTrace.agentId && (
                      <>
                        <span className="text-[10px] text-background/70 uppercase tracking-wider mt-1">Agent</span>
                        <span className="font-mono text-[11px]">{msgTrace.agentId}</span>
                      </>
                    )}
                  </div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
      ) : (
        // AI 消息：全宽、无边框、纯 Markdown
        // DOM 顺序：答案正文 → traceId Tooltip → ReasoningTracePanel
        // 先结果后论证：答案必须在最上方，trace 折叠区在答案之下
        <div className="w-full min-w-0 flex flex-col gap-2 text-sm leading-relaxed text-foreground break-words relative group/ai">
          {/* 2026-10-15 项目多用户协作：assistant 消息携带智能体归属时显示发送者徽标 */}
          {agentSenderName && (
            <div className="flex items-center gap-1.5 select-none">
              <span className="size-4 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center">
                <Bot className="size-2.5" />
              </span>
              <span className="text-[10px] text-muted-foreground font-medium">{agentSenderName}</span>
            </div>
          )}
          {/* 关键执行节点（2026-11-08）：完成态也常驻展示「调用了什么」，
              避免用户必须展开「查看 AI 推理过程」才能知道 AI 做过哪些动作。 */}
          {(() => {
            const keySteps = (msgTrace?.steps ?? []).filter(
              (s) =>
                s.label &&
                s.label !== "模型推理与生成" &&
                s.type !== "model.route",
            );
            if (keySteps.length === 0) return null;
            return (
              <div
                data-testid="ai-message-keysteps"
                className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
              >
                <span className="shrink-0">执行节点</span>
                {keySteps.slice(0, 6).map((s, idx) => (
                  <span
                    key={s.id || `${s.label}-${idx}`}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5",
                      s.status === "error"
                        ? "border-danger/30 bg-danger/10 text-danger"
                        : "border-border/60 bg-muted/30 text-foreground/80",
                    )}
                  >
                    {s.label}
                  </span>
                ))}
                {keySteps.length > 6 && <span>+{keySteps.length - 6}</span>}
              </div>
            );
          })()}

          {/* 第〇层：思考过程回放（2026-11-08 推理透明化） */}
          {/* 流式结束后不再丢弃 reasoning：完成消息与历史消息都能展开查看， */}
          {/* 历史回放时从持久化 trace 的 llm.generate 步骤 reasoning 字段还原。 */}
          {(() => {
            const reasoning = extractMessageReasoning(msg);
            if (!reasoning) return null;
            return (
              <div data-testid="ai-message-thinking">
                <ThinkingBlock
                  thinking={reasoning}
                  isStreaming={false}
                  storageKey={`msg-${msg.id}`}
                />
              </div>
            );
          })()}

          {/* 第一层：最终答案正文（默认展开，视觉权重最高） */}
          <div data-testid="ai-message-content" data-message-id={msg.id} className="relative">
            {msg.content ? (
              hasChartBlocks(msg.content) ? (
                // 2026-10-16 报告富媒体化：含 ```chart 指令块的消息分段渲染（文本 Markdown + recharts 图表）
                <ChartRichContent content={msg.content} />
              ) : (
                <ConversationProjectionRenderer
                  conversationId={conversationId}
                  messageId={msg.id}
                  fallbackContent={msg.content}
                />
              )
            ) : (
              <div className="text-muted-foreground animate-pulse">…</div>
            )}

            {/* 第四层：技术溯源信息（traceId），hover 才显示，不占视觉空间 */}
            {msgTrace?.traceId && (
              <TooltipProvider delay={200}>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="查看技术溯源信息"
                        data-testid="trace-id-trigger"
                        className="absolute top-0 right-0 p-1 rounded text-muted-foreground/40 hover:text-muted-foreground hover:bg-muted/50 transition-colors cursor-help"
                      />
                    }
                  >
                    <Info className="size-3" />
                  </TooltipTrigger>
                  <TooltipContent side="left" align="start">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[10px] text-background/70 uppercase tracking-wider">Trace ID</span>
                      <span className="font-mono text-[11px]">{msgTrace.traceId}</span>
                      {msgTrace.agentId && (
                        <>
                          <span className="text-[10px] text-background/70 uppercase tracking-wider mt-1">Agent</span>
                          <span className="font-mono text-[11px]">{msgTrace.agentId}</span>
                        </>
                      )}
                    </div>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </div>

          {/* 升级到深度研究按钮（普通搜索完成后显示） */}
          {(() => {
            if (isStreaming || !msg.taskId || !onUpgradeToDeepResearch) return null;
            if (upgradeOriginalQuery === null) return null;
            return (
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  data-testid="upgrade-deep-research-btn"
                  onClick={() => onUpgradeToDeepResearch(upgradeOriginalQuery, msg.taskId)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors"
                >
                  <Sparkles className="size-3" />
                  <span>升级深度研究</span>
                </button>
              </div>
            );
          })()}

          {/* P0-M11：任务执行面板（TodoList 风格）— 优先 workflowRunId，否则退化到 msgTrace */}
          {((msg.workflowRunId || (msgTrace?.steps?.length ?? 0) > 0)) && (
            <div data-testid="ai-message-task-execution" className="mt-1">
              <TaskExecutionPanel
                workflowRunId={msg.workflowRunId || null}
                trace={msgTrace}
                streaming={isStreaming}
                onOpenWorkflowRun={onOpenWorkflowRun}
              />
            </div>
          )}

          {/* P0-M11：推理过程面板（完整链路 + 参考资料溯源） */}
          {(msgTrace || msg.traceId) && (
            <div data-testid="ai-message-reasoning" className="mt-1">
              <ReasoningChainPanel
                traceId={msg.traceId || msgTrace?.traceId || null}
                trace={msgTrace}
                workflowRunId={msg.workflowRunId || null}
                streaming={isStreaming}
              />
            </div>
          )}

          {/* 智能体自进化配置卡片 (AI-first 拦截) */}
          {agentSpec && onActivateAgent && (() => {
            // 取最近一条用户消息作为需求背景传入，并正则洗掉 "[智能体自进化]" 的头部标签
            const cleanedRequirement = latestUserContent
              .replace(/🤖\s*\[智能体自进化\]\s*申请创建专属智能体，核心业务需求为：\s*\n?"/g, "")
              .replace(/"$/g, "");
            return (
              <AgentSpecCard
                spec={agentSpec}
                requirement={cleanedRequirement}
                onActivate={onActivateAgent}
              />
            );
          })()}

          {/* PR-1：研究报告 artifact 路由分发（V2 优先 / V2 降级写 audit / V1 兜底 / Markdown 兜底） */}
          {(() => {
            if (!msg.content || isStreaming) return null;

            // 1) V2 marker 命中且合法 → 完整卡片
            if (reportV2?.ok) {
              return (
                <ResearchReportCardV2
                  report={reportV2.report}
                  trace={v2ExistingTrace ?? undefined}
                  presentationStatus="ready"
                  onGeneratePpt={onGeneratePpt}
                />
              );
            }
            // 2) V2 marker 命中但 schema 失败 → 降级:绝不裸露 JSON，原文走 MarkdownRenderer + 写 audit
            if (reportV2) {
              // 保持既有语义：本分支被渲染（且行未被 memo 跳过）时写审计；degradedAudit
              // 以 content 为键缓存，行重渲染而 content 未变时不会重复发送（原实现在渲染期直接触发）。
              if (degradedAudit && typeof window !== "undefined" && typeof fetch === "function") {
                void fetch("/api/audit/research-report-degraded", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(degradedAudit),
                }).catch(() => {
                  // 网络失败不影响主链路
                });
              }
              return (
                <div
                  className="my-2 text-xs text-warning border border-warning/30 bg-warning/10 rounded-md px-3 py-2"
                  data-testid="research-report-card-v2-degraded"
                >
                  检测到 V2 研究报告 marker，但报告内容不合法，已自动降级到 Markdown 渲染并写入审计。
                </div>
              );
            }
            // 3) V1 marker → 旧 ResearchReportCard（兼容历史）
            if (reportV1) {
              return <ResearchReportCard body={reportV1} />;
            }

            return null;
          })()}

          {/* 旧版 Markdown 深度研究报告末尾：「生成演示 PPT」指引卡片（V1/V2 分支已各自内嵌，此处仅兜底纯 Markdown 报告） */}
          {(() => {
            if (!msg.content || isStreaming || reportV2 || reportV1 || !onGeneratePpt) return null;
            if (msg.role !== "assistant") return null;
            // 严格判定：仅真实的深度研究报告才渲染本指引卡，
            // 避免因普通回复偶提「深度研究/完成」字样而误挂第二张卡造成重复。
            // 命中逻辑集中在 isLegacyDeepResearchReport（抽离自原内联魔法字符串）。
            if (!isLegacyDeepResearchReport(msg.content)) return null;
            return (
              <div className="mt-1" data-testid="ppt-generation-card-legacy-wrap">
                <PptGenerationCard sourceContent={msg.content} onGeneratePpt={onGeneratePpt} />
              </div>
            );
          })()}

          {/* SEARCH-V3-#C7：受控证据上下文徽章（展示引擎/证据/预算/降级/审批） */}
          {msgTrace?.researchProjection && (
            <EvidenceContextBadge projection={msgTrace.researchProjection} />
          )}
        </div>
      )}
    </motion.div>
  );
}, legacyMessageRowPropsEqual);

/**
 * 流式阶段状态行（2026-11-05）：
 * 终稿装配（模板拼接/视觉自检/回炉修复）与思考链等待窗口的动态反馈——
 * 旋转指示 + 阶段标签 + 详情 + 已进行秒数计时，替代静态「加载中」占位，
 * 让用户明确区分「系统工作中」与「卡死」。variant=bar 用于正文上方的细条态。
 */
function StreamingPhaseStatus({
  label,
  detail,
  startedAt,
  variant = "panel",
}: {
  label: string;
  detail?: string;
  startedAt: number;
  variant?: "panel" | "bar";
}) {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const elapsed = Math.max(0, Math.round((now - startedAt) / 1000));

  if (variant === "bar") {
    return (
      <div
        data-testid="streaming-phase-bar"
        className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-info/30 bg-info/5 text-xs text-info"
      >
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        <span className="font-medium">{label}</span>
        {detail ? <span className="text-info/70">· {detail}</span> : null}
        <span className="ml-auto tabular-nums text-info/60">{elapsed}s</span>
      </div>
    );
  }
  return (
    <div
      data-testid="streaming-phase-status"
      className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border/60 bg-muted/20 text-xs text-muted-foreground"
    >
      <span className="relative flex h-4 w-4 shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-info opacity-60" aria-hidden="true" />
        <Brain className="relative h-4 w-4 text-info" aria-hidden="true" />
      </span>
      <span className="font-medium text-foreground/80">{label}</span>
      {detail ? <span className="truncate">· {detail}</span> : null}
      <span className="ml-auto shrink-0 tabular-nums">已进行 {elapsed}s</span>
    </div>
  );
}

/**
 * 实时执行时间线（2026-11-08 对话透明化）：
 * 对齐 Claude Code / Codex / ZCode 的「可见执行过程」——用户看到的不再只是一个转圈，
 * 而是「确定策略 → 分析问题 → 加载技能 → 调用工具 → 生成答复」的逐节点进展与关键结论。
 *
 * 设计约束：
 * - 只展示内核主动下发的真实阶段（stage 帧），不伪造进度；
 * - 运行中节点显示旋转 + 秒级计时，完成节点显示耗时与结论摘要；
 * - 默认常驻（不折叠），让「黑箱」在首 token 之前就消失。
 */
function ChatStageTimeline({ stages }: { stages: StreamStage[] }) {
  const hasRunning = stages.some((s) => s.status === "running");
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!hasRunning) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasRunning]);

  if (stages.length === 0) return null;

  return (
    <div
      data-testid="chat-stage-timeline"
      className="rounded-lg border border-border/60 bg-muted/15 px-3 py-2 text-xs"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-muted-foreground">
        <Activity className="size-3" aria-hidden="true" />
        <span className="font-medium">执行过程</span>
        <span className="ml-auto tabular-nums">
          {stages.filter((s) => s.status === "passed").length}/{stages.length}
        </span>
      </div>
      <ol className="space-y-1">
        {stages.map((stage) => {
          const elapsed =
            stage.durationMs != null
              ? Math.max(1, Math.round(stage.durationMs / 1000))
              : stage.status === "running"
                ? Math.max(0, Math.round((now - stage.at) / 1000))
                : null;
          return (
            <li
              key={stage.id}
              data-testid="chat-stage-row"
              data-status={stage.status}
              className="flex items-start gap-2 min-w-0"
            >
              <span className="mt-0.5 shrink-0">
                {stage.status === "running" ? (
                  <Loader2 className="size-3 text-info animate-spin" aria-label="进行中" />
                ) : stage.status === "error" ? (
                  <AlertCircle className="size-3 text-danger" aria-label="失败" />
                ) : (
                  <CheckCircle2 className="size-3 text-success" aria-label="完成" />
                )}
              </span>
              <span
                className={cn(
                  "shrink-0 font-medium",
                  stage.status === "error" ? "text-danger" : "text-foreground/85",
                )}
              >
                {stage.label}
              </span>
              {stage.detail ? (
                <span className="min-w-0 truncate text-muted-foreground" title={stage.detail}>
                  · {stage.detail}
                </span>
              ) : null}
              {elapsed != null && (
                <span className="ml-auto shrink-0 tabular-nums text-[10px] text-muted-foreground/70">
                  {elapsed}s
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * 从已完成消息中回放思考过程：
 * - 新消息：msg.reasoning（流式结束前累积）
 * - 历史消息：持久化 trace 的 llm.generate 步骤 reasoning 字段
 */
function extractMessageReasoning(msg: Message): string {
  if (msg.reasoning && msg.reasoning.trim()) return msg.reasoning;
  const trace = msg.trace as ExecutionTrace | undefined;
  if (!trace?.steps?.length) return "";
  const llmSteps = trace.steps.filter((s) => s.type === "llm.generate" || s.reasoning);
  return llmSteps
    .map((s) => s.reasoning || "")
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 对话区域组件
 * —— 展示用户与 AI 的对话气泡，支持流式输出光标动画，
 *    对话结束后提供沉淀/创建项目/清空操作栏。
 */
export function ConversationArea({
  messages,
  renderableMessages,
  isStreaming,
  streamingContent,
  streamingReasoning,
  streamPhase,
  streamStages,
  currentTrace,
  conversationId,
  onClearMessages,
  onEditMessage,
  onActivateAgent,
  automationLevel,
  riskLevel,
  approvalStatus,
  workflowRunId,
  traceId,
  onRetryAnswer,
  onCancelAnswer,
  onOpenApproval,
  onOpenTrace,
  onOpenWorkflow,
  onOpenTask,
  onUpgradeToDeepResearch,
  deepResearchLoading,
  deepResearchStage,
  onGeneratePpt,
  deepResearchLive,
  onCancelDeepResearch,
  currentUserId,
}: ConversationAreaProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const shouldFollowOutputRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const programmaticScrollUntilRef = useRef(0);
  const [showBackToLatest, setShowBackToLatest] = useState(false);
  // 流式开始时间戳（2026-11-05）：状态行耗时计时的基准；0 = 未在流式中。
  // streamPhase 未携带时间（如仅思考等待）时用它兜底，保证「已进行 Ns」从流开始计。
  const streamStartedAtRef = useRef(0);
  useEffect(() => {
    if (isStreaming) {
      if (streamStartedAtRef.current === 0) streamStartedAtRef.current = Date.now();
    } else {
      streamStartedAtRef.current = 0;
    }
  }, [isStreaming]);
  const router = useRouter();
  const deepResearchStageIndex = Math.max(
    0,
    DEEP_RESEARCH_STAGES.indexOf((deepResearchStage ?? "") as typeof DEEP_RESEARCH_STAGES[number]),
  );

  // v3.44 SSE 状态 + ActionReceipt 查询
  const sseStatus = useEventStreamStatus();
  const { data: receipts } = useActionReceipts(workflowRunId ?? undefined, {
    enabled: !!workflowRunId,
  });
  const receiptCount = receipts?.filter((r) => r.outcome === "success").length ?? 0;
  const totalReceipts = receipts?.length ?? 0;

  // 沉淀为技能 / 创建项目 — 异步状态
  const [savingSkill, setSavingSkill] = useState(false);
  const [createdSkillId, setCreatedSkillId] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null);

  const scrollToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    const bottom = bottomRef.current;
    if (!bottom) return;

    shouldFollowOutputRef.current = true;
    setShowBackToLatest(false);
    programmaticScrollUntilRef.current = Date.now() + 250;

    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior });
      previousScrollTopRef.current = container.scrollTop;
    } else {
      bottom.scrollIntoView({ behavior });
    }
  }, []);

  // Only follow generated output when the reader has stayed near the bottom.
  useEffect(() => {
    const container = findScrollableParent(bottomRef.current);
    scrollContainerRef.current = container;
    previousScrollTopRef.current = container?.scrollTop ?? 0;
    if (!container) return;

    const handleScroll = () => {
      const scrollTop = container.scrollTop;
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const distanceFromBottom = maxScrollTop - scrollTop;
      const movedUp = scrollTop < previousScrollTopRef.current - 1;
      const isProgrammaticScroll = Date.now() < programmaticScrollUntilRef.current;

      if (!isProgrammaticScroll || movedUp) {
        if (distanceFromBottom <= 120) {
          shouldFollowOutputRef.current = true;
          setShowBackToLatest(false);
        } else if (movedUp || !shouldFollowOutputRef.current) {
          shouldFollowOutputRef.current = false;
          setShowBackToLatest(true);
        }
      }

      previousScrollTopRef.current = scrollTop;
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, []);

  // 新路径流式状态变化时也触发滚底，但仅限用户仍停留在底部附近。
  useEffect(() => {
    if (!shouldFollowOutputRef.current) return;
    scrollToLatest(isStreaming ? "auto" : "smooth");
  }, [messages, streamingContent, renderableMessages, isStreaming, scrollToLatest]);

  /** 沉淀为技能:收集对话内容,创建技能记录
   *
   * P0 修复(2026-07-26):
   *   旧实现 name 为 `对话沉淀: ${skillName}`(中文+冒号+空格)违反
   *   SkillCreateSchema 的 `^[a-z0-9-]+$` 正则,请求必被 400 拒绝。
   *   且未传 skillMdContent,创建出的技能无 SKILL.md 物理文件。
   *
   *   新实现:
   *     1. name 转 kebab-case + 短 hash 后缀(避免重名,符合正则)
   *     2. 自动从对话内容生成 SKILL.md(frontmatter + 能力清单 + 约束条件)
   *     3. 传入 skillMdContent + version=v0.1.0 + source=CUSTOM
   *     4. 后端 POST /api/skills 同步创建 .agents/skills/<name>/SKILL.md
   */
  const handleSaveAsSkill = useCallback(async () => {
    if (savingSkill || createdSkillId) return;
    setSavingSkill(true);
    try {
      // 提取对话中最后一条用户消息作为技能标题(用于描述,非 name)
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const skillTitle = lastUserMsg
        ? lastUserMsg.content.slice(0, 40).replace(/\n/g, " ").trim()
        : "对话沉淀技能";

      // 收集所有 AI 回复作为技能描述/内容
      const aiContent = messages
        .filter((m) => m.role === "assistant")
        .map((m) => m.content)
        .join("\n\n---\n\n");

      // name 转 kebab-case:仅保留 [a-z0-9-],中文/标点/空格转 -
      // 加 4 位 hash 后缀避免重名(基于时间戳)
      const kebabBase = skillTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 30) || "sediment";
      const hashSuffix = Date.now().toString(36).slice(-4);
      const skillName = `sediment-${kebabBase}-${hashSuffix}`;

      // 自动生成 SKILL.md(遵循 ft-* 规范:frontmatter + 能力清单 + 约束条件 + 所需工具)
      // 注：description 值须用双引号包裹并转义，防止 AI 回复中的 YAML 特殊字符
      // （如 Markdown blockquote "> "）被 gray-matter/js-yaml 误解析为 block scalar
      const descRaw = aiContent.slice(0, 200).replace(/\n/g, " ") || "从对话中沉淀的技能";
      const descSafe = descRaw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const skillMdContent = [
        "---",
        `name: ${skillName}`,
        `description: "${descSafe}"`,
        "version: 0.1.0",
        "industry: custom",
        `role: 对话沉淀`,
        "allowed-tools: Read, Grep",
        "disable-model-invocation: false",
        "---",
        "",
        `# 对话沉淀:${skillTitle}`,
        "",
        "## 能力清单 (can_do)",
        "",
        "- 根据对话上下文执行对应任务",
        "- 复用已有对话中的经验与决策路径",
        "- 在缺少关键信息时主动询问用户",
        "",
        "## 约束条件 (cannot_do)",
        "",
        "- 信息不足时不得擅自决策,须主动询问",
        "- 不得执行高风险操作(删除/支付/合同签署等)",
        "- 不得绕过 RBAC 工作空间隔离",
        "",
        "## 所需工具 / 连接器",
        "",
        "- Read — 读取对话历史与上下文",
        "- Grep — 检索历史沉淀的相似技能",
        "",
        "## 沉淀来源",
        "",
        "本技能由对话沉淀自动生成,原始对话内容作为参考上下文:",
        "",
        "```markdown",
        aiContent.slice(0, 4000),
        "```",
        "",
      ].join("\n");

      const result = await apiClient.createSkill({
        name: skillName,
        description: aiContent.slice(0, 800) || "从对话中沉淀的技能",
        version: "v0.1.0",
        category: "custom:对话沉淀",
        source: "CUSTOM",
        automationLevel: "L2",
        skillMdContent,
        inputSchema: JSON.stringify({
          role: "对话沉淀",
          capabilities: ["根据对话上下文执行对应任务", "复用已有对话中的经验"],
          commandName: skillName,
          sedimentSource: "conversation",
        }),
        outputSchema: JSON.stringify({
          constraints: ["信息不足时主动询问", "不得执行高风险操作"],
          disableModelInvocation: false,
        }),
      });

      const skill = (result as { skill?: { id?: string } }).skill;
      const skillId = skill?.id;
      if (skillId) {
        setCreatedSkillId(skillId);
      } else {
        setCreatedSkillId("__no_id__"); // 成功但无 ID,仍展示成功态
      }
      toast.success("技能已沉淀", {
        description: `「${skillTitle}」已保存至智慧大脑`,
      });
    } catch (err) {
      toast.error("沉淀技能失败", {
        description: err instanceof Error ? err.message : "请稍后重试",
      });
    } finally {
      setSavingSkill(false);
    }
  }, [messages, savingSkill, createdSkillId]);

  /** 创建项目空间：从对话内容提取关键信息并创建项目，同时关联当前对话 */
  const handleCreateProject = useCallback(async () => {
    if (creatingProject || createdProjectId) return;
    setCreatingProject(true);
    try {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const projectName = lastUserMsg
        ? lastUserMsg.content.slice(0, 50).replace(/\n/g, " ")
        : "新项目空间";

      // 从 AI 回复中提取可能的下一步行动
      const lastAiMsg = [...messages].reverse().find((m) => m.role === "assistant");
      const nextActions = lastAiMsg
        ? lastAiMsg.content
            .split("\n")
            .filter((line) => line.trim().startsWith("- ") || line.trim().startsWith("• "))
            .slice(0, 5)
            .map((line) => line.trim().replace(/^[-•]\s*/, ""))
        : [];

      const result = await apiClient.createProject({
        name: projectName,
        type: "customer",
        owner: "当前用户",
        nextActions,
        tags: ["从对话创建"],
      });

      const project = (result as { project?: { id?: string } }).project;
      const projectId = project?.id;
      if (projectId) {
        setCreatedProjectId(projectId);

        // 将当前对话关联到新项目（传入真实会话内容）
        if (conversationId) {
          apiClient.updateConversation(conversationId, { projectId }).catch((err) => {
            console.warn("关联对话到项目失败:", err);
          });
        }

        toast.success("项目已创建", {
          description: `「${projectName}」已创建，点击"查看项目"进入`,
        });
      } else {
        toast.error("项目创建异常", {
          description: "未获取到项目 ID，请查看项目列表",
        });
      }
    } catch (err) {
      toast.error("创建项目失败", {
        description: err instanceof Error ? err.message : "请稍后重试",
      });
    } finally {
      setCreatingProject(false);
    }
  }, [messages, conversationId, creatingProject, createdProjectId]);

  // PERF：最近一条用户消息内容（AgentSpec 需求背景）。把“整个 messages 数组”降维成单个
  // 派生字符串传入消息行，避免整表引用抖动破坏 LegacyMessageRow 的 React.memo 命中。
  const latestUserContent = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i].content;
    }
    return "";
  }, [messages]);

  // PERF：稳定化回调。上层页面可能每帧内联重建这些回调；用 latest-ref 转发最新实现 +
  // useCallback 生成稳定句柄，保证历史行收到的回调引用不随流式帧变化。
  // （ref 写入必须在 effect 中进行，render 期间写 ref 违反 React 渲染纯性规则）
  const latestCallbacksRef = useRef({
    onEditMessage,
    onActivateAgent,
    onUpgradeToDeepResearch,
    onOpenWorkflow,
    onGeneratePpt,
  });
  useEffect(() => {
    latestCallbacksRef.current = { onEditMessage, onActivateAgent, onUpgradeToDeepResearch, onOpenWorkflow, onGeneratePpt };
  });

  const handleEditMessage = useCallback((content: string) => {
    latestCallbacksRef.current.onEditMessage?.(content);
  }, []);

  const handleOpenWorkflowRun = useCallback((id: string) => {
    const openWorkflow = latestCallbacksRef.current.onOpenWorkflow;
    if (openWorkflow) openWorkflow(id);
    else router.push(`/workspace/tasks?workflowRunId=${encodeURIComponent(id)}`);
  }, [router]);

  const handleActivateAgent = useCallback(
    async (spec: AgentSpec, requirement: string) => {
      await latestCallbacksRef.current.onActivateAgent?.(spec, requirement);
    },
    [],
  );

  const handleUpgradeToDeepResearch = useCallback((query: string, taskId?: string | null) => {
    latestCallbacksRef.current.onUpgradeToDeepResearch?.(query, taskId);
  }, []);

  const handleGeneratePpt = useCallback(
    (req: import("@/lib/ppt-generation").PptGenerationRequest) => {
      latestCallbacksRef.current.onGeneratePpt?.(req);
    },
    [],
  );

  /**
   * 统一渲染行（保持 answer-runtime / legacy-chat 的原始顺序）。
   * legacy-chat 项在此一次性包装为 Message 并随 renderableMessages 引用变化而重建；
   * LegacyMessageRow 的字段级比较器会跳过“字段未变但包装引用变化”的历史行。
   */
  const renderableRows = useMemo(() => {
    if (!renderableMessages || renderableMessages.length === 0) return null;
    return renderableMessages.map((rMsg) => {
      if (rMsg.kind === "answer-runtime") {
        return { kind: "answer-runtime" as const, key: rMsg.answerId, rMsg };
      }
      const legacyMsg: Message = {
        id: rMsg.id,
        role: rMsg.role,
        content: rMsg.content,
        timestamp: rMsg.timestamp,
        trace: rMsg.trace,
        contentType: rMsg.contentType === "delivery-report" ? "delivery-report" : undefined,
      };
      return { kind: "legacy-chat" as const, key: rMsg.id, msg: legacyMsg };
    });
  }, [renderableMessages]);

  // 空状态：新路径无 renderableMessages 且旧路径无 messages 且无流式内容
  const hasRenderableContent = !!(renderableMessages && renderableMessages.length > 0);
  if (!hasRenderableContent && messages.length === 0 && !streamingContent) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-2">
          <div className="size-10 rounded-lg bg-primary/10 flex items-center justify-center mx-auto">
            <span className="text-primary text-sm font-bold">H</span>
          </div>
          <p className="text-hint text-sm">
            在下方输入你的需求，开始与 AI 对话
          </p>
        </div>
      </div>
    );
  }

  // 是否显示沉淀操作栏：流式结束 + 至少一轮对话（2 条消息）
  // 第 3 批：新路径使用 renderableMessages 计数
  const messageCount = renderableMessages?.length ?? messages.length;
  const showActionBar = !isStreaming && messageCount >= 2;

  return (
    // 内容溢出时由外部容器滚动
    <div className="pb-40">
      {/* v3.44 执行状态栏：6 字段统一展示 */}
      {(automationLevel || riskLevel || approvalStatus || traceId || workflowRunId) && (
        <div className="px-3 py-2 border-b border-border bg-muted/20">
          <ExecutionStatusBar
            automationLevel={automationLevel}
            riskLevel={riskLevel}
            approvalStatus={approvalStatus}
            sseStatus={sseStatus}
            receiptCount={receiptCount}
            totalReceipts={totalReceipts}
            traceId={traceId}
          />
        </div>
      )}
      <div className="space-y-6 py-3">
        <AnimatePresence initial={false}>
          {/* 第 3 批：新 Answer Runtime 消息路由（优先 renderableRows；legacy 行走 memo 化行组件） */}
          {renderableRows
            ? renderableRows.map((row) => {
                if (row.kind === "answer-runtime") {
                  const rMsg = row.rMsg;
                  // answer-runtime 消息：AnswerMessageCard 或 AnswerStreamCard
                  // P1 流式丝滑：流式进行中（answer 未落盘）禁用 layout 动画——
                  // 内容高度每帧变化会触发 framer-motion 持续位置补偿，产生二次位移抖动；
                  // 完成后保留 layout 供兄弟行入场时平滑让位
                  return (
                    <motion.div
                      key={rMsg.answerId}
                      layout={Boolean(rMsg.answer)}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, ease: "easeOut", layout: { duration: 0.22, ease: "easeOut" } }}
                      className="flex justify-start"
                    >
                      <div className="w-full min-w-0">
                        {rMsg.answer ? (
                          <div className="w-full min-w-0">
                            <AnswerMessageCard
                              answer={rMsg.answer}
                              userQuerySummary={rMsg.userQuerySummary}
                              isStreaming={false}
                              streamState={rMsg.stream}
                              onRetry={onRetryAnswer}
                              onOpenApproval={onOpenApproval}
                              onOpenTrace={onOpenTrace}
                              onOpenWorkflow={onOpenWorkflow}
                              onOpenTask={onOpenTask}
                            />
                            {/* 修复 v2：answer-runtime 三态徽标，仅业务语言，不暴露内部状态 */}
                            {<PhaseHint phase={rMsg.stream.phase} />}
                          </div>
                        ) : rMsg.stream.error ? (
                          <AnswerErrorCard
                            error={rMsg.stream.error}
                            traceId={rMsg.stream.traceId}
                            answerId={rMsg.stream.answerId}
                            onRetry={onRetryAnswer}
                          />
                        ) : (
                          <AnswerStreamCard
                            state={rMsg.stream}
                            userQuerySummary={rMsg.userQuerySummary}
                            requestId={rMsg.messageId.replace(/^msg-/, "")}
                            onCancel={onCancelAnswer}
                          />
                        )}
                      </div>
                    </motion.div>
                  )
                }

                // legacy-chat 消息：memo 化行组件（research-report 由 MARKER_REGEX 匹配渲染，不走 contentType）
                return (
                  <LegacyMessageRow
                    key={row.key}
                    message={row.msg}
                    isStreaming={isStreaming}
                    conversationId={conversationId}
                    latestUserContent={latestUserContent}
                    currentUserId={currentUserId}
                    onEditMessage={onEditMessage ? handleEditMessage : undefined}
                    onActivateAgent={onActivateAgent ? handleActivateAgent : undefined}
                    onUpgradeToDeepResearch={
                      onUpgradeToDeepResearch ? handleUpgradeToDeepResearch : undefined
                    }
                    onOpenWorkflowRun={handleOpenWorkflowRun}
                    onGeneratePpt={onGeneratePpt ? handleGeneratePpt : undefined}
                  />
                );
              })
            : messages.map((msg) => (
                <LegacyMessageRow
                  key={msg.id}
                  message={msg}
                  isStreaming={isStreaming}
                  conversationId={conversationId}
                  latestUserContent={latestUserContent}
                  currentUserId={currentUserId}
                  onEditMessage={onEditMessage ? handleEditMessage : undefined}
                  onActivateAgent={onActivateAgent ? handleActivateAgent : undefined}
                  onUpgradeToDeepResearch={
                    onUpgradeToDeepResearch ? handleUpgradeToDeepResearch : undefined
                  }
                  onOpenWorkflowRun={handleOpenWorkflowRun}
                  onGeneratePpt={onGeneratePpt ? handleGeneratePpt : undefined}
                />
              ))}

          {/* 深度研究实时过程卡片（SSE 消费 · 替代旧假阶段轮播）
              注意：刻意不用 motion.div + AnimatePresence —— 终态（done）卸载时若走
              framer 退出动画，与报告消息同帧入列相遇会导致退出动画永不完成，
              冻结的「进行中」卡片将永久滞留 DOM（表现为研究完成后转圈不消失）。
              纯 CSS 入场动画（tw-animate-css）卸载即移除，无此问题。 */}
          {deepResearchLive &&
            deepResearchLive.status !== "idle" &&
            deepResearchLive.status !== "done" && (
              <div className="flex justify-start animate-in fade-in-0 slide-in-from-bottom-2 duration-200 ease-out">
                <DeepResearchLiveCard live={deepResearchLive} onCancel={onCancelDeepResearch} />
              </div>
            )}

          {/* 深度研究动态 spinner 气泡（仅未接入实时过程时的兼容回退） */}
          {!deepResearchLive && deepResearchLoading && (
            <motion.div
              key="deep-research-loading"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="flex justify-start"
            >
              <div className="w-full min-w-0 flex flex-col gap-2">
                <div className="flex items-center gap-3 rounded-lg border border-primary/20 bg-primary/5 px-4 py-3">
                  <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
                    {/* 外圈旋转 */}
                    <Loader2 className="size-8 animate-spin text-primary" />
                    {/* 中心望远镜图标 */}
                    <Telescope className="absolute size-4 text-primary/70" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">深度研究进行中</span>
                      <span className="inline-flex h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground truncate">
                      {deepResearchStage || "正在多轮迭代搜索…"}
                    </p>
                  </div>
                </div>
                {/* Stage tracker: elapsed time is unknown, so do not imply a percentage. */}
                <div aria-hidden="true" className="flex gap-1">
                  {DEEP_RESEARCH_STAGES.map((stage, index) => (
                    <span
                      key={stage}
                      className={cn(
                        "h-1 flex-1 rounded-full transition-colors",
                        index < deepResearchStageIndex && "bg-primary",
                        index === deepResearchStageIndex && "bg-primary/70 animate-pulse",
                        index > deepResearchStageIndex && "bg-muted",
                      )}
                    />
                  ))}
                </div>
              </div>
            </motion.div>
          )}

          {/* 流式输出中的 AI 消息（正文流式渲染 + 光标） */}
          {/* DOM 顺序：答案正文在上，trace 骨架态在下 */}
          {isStreaming && (
            <motion.div
              key="streaming-bubble"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex justify-start"
            >
              <div className="w-full min-w-0 flex flex-col gap-2 text-sm leading-relaxed text-foreground break-words">
                {/* 第〇层：装配阶段状态条（2026-11-05）——正文流停止增长后的
                    1-5 分钟装配窗口（模板拼接/视觉自检/回炉修复），没有可见反馈
                    用户会误判卡死；progress 帧驱动的动态状态行（旋转+阶段+耗时） */}
                {streamPhase ? (
                  <StreamingPhaseStatus
                    label={streamPhase.label}
                    detail={streamPhase.detail}
                    startedAt={streamPhase.at}
                    variant="bar"
                  />
                ) : null}

                {/* 第〇·五层：实时执行时间线（2026-11-08 对话透明化） */}
                {/* 内核 stage 帧驱动：确定策略 → 分析问题 → 工具节点 → 生成答复。 */}
                {/* 关键修复：时间线在首 token 之前就渲染，用户不再只看到无内容的转圈。 */}
                {streamStages && streamStages.length > 0 ? (
                  <ChatStageTimeline stages={streamStages} />
                ) : null}

                {/* 第一层：流式答案正文（正文流式输出模式） */}
                {/* 使用 MarkdownRenderer 实时渲染，避免流结束后整版突现造成视觉冲击 */}
                {/* 渲染管线：stripInternalReasoningHeaders 内容安全 → Streamdown 流式渲染 */}
                {/* Streamdown 内置 remend 处理未闭合语法，无需自研格式猜测 */}
                {/* 2026-11-08 修复：reasoning 先于正文到达时也必须渲染 ThinkingBlock
                    （旧实现只在 streamingContent 非空时挂载 MarkdownRenderer，
                    导致推理模型的思考过程被完全隐藏，用户只看到「正在思考…」） */}
                {streamingContent || streamingReasoning ? (
                  <div data-testid="streaming-content" className="relative">
                    <MarkdownRenderer content={streamingContent} isStreaming={true} reasoning={streamingReasoning} />
                    {!streamingContent && streamingReasoning ? (
                      <p className="mt-1 text-xs text-muted-foreground/80 animate-pulse">
                        思考进行中，结论即将开始输出…
                      </p>
                    ) : null}
                    {/* 光标已内联化：由 StreamdownRenderer 尾段 .streaming-tail 的
                        CSS ::after 伪元素渲染，随文本增长自然移动，不再有外置
                        span 随 markdown DOM 重建产生的行高跳动 */}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="streaming-thinking-hint">
                    <span className="relative flex h-4 w-4">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-info opacity-75" aria-hidden="true" />
                      <Sparkles className="relative h-4 w-4 text-info" aria-hidden="true" />
                    </span>
                    <span>{streamStages?.length ? "正在准备思考过程…" : "ORIX 正在思考…"}</span>
                    {streamPhase ? <span className="text-xs text-info/80">{streamPhase.label}</span> : null}
                  </div>
                )}

                {/* 第二/三层：trace 骨架态 —— 流式过程中不渲染分组徽章，避免半截数据闪烁 */}
                {Boolean(currentTrace) ? (
                  <div className="space-y-1">
                    <div data-testid="streaming-task-execution">
                      <TaskExecutionPanel
                        trace={currentTrace as ExecutionTrace}
                        streaming
                      />
                    </div>
                    <div data-testid="streaming-trace-skeleton">
                      <ReasoningChainPanel trace={currentTrace as ExecutionTrace} streaming />
                    </div>
                  </div>
                ) : (
                  /* P2⑦ 空态（2026-11-05 动态化）：trace 帧未到达时展示带计时与
                     当前阶段的动态状态行（有装配阶段优先显示装配阶段），替代静态
                     「加载中…」——旋转指示 + 脉冲 + 已进行秒数，明确「活着」 */
                  <StreamingPhaseStatus
                    label={streamPhase?.label ?? "思考链与执行轨迹加载中"}
                    detail={streamPhase?.detail ?? "正在等待首个思考帧"}
                    startedAt={streamPhase?.at || streamStartedAtRef.current || Date.now()}
                  />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 消息沉淀操作栏 */}
        <AnimatePresence>
          {showActionBar && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.15 }}
              className="flex items-center gap-1 pt-1"
            >
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground text-xs gap-1.5 h-7"
              onClick={createdSkillId ? () => router.push("/brain/skills") : handleSaveAsSkill}
              disabled={savingSkill}
            >
              {savingSkill ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : createdSkillId ? (
                <CheckCircle2 className="size-3.5 text-success" />
              ) : (
                <Puzzle className="size-3.5" />
              )}
              {savingSkill
                ? "沉淀中…"
                : createdSkillId
                  ? "已沉淀"
                  : "沉淀为技能"}
            </Button>
            {createdSkillId && (
              <Button
                variant="ghost"
                size="xs"
                className="text-brand-blue hover:text-brand-blue/80 text-xs gap-1 h-7"
                onClick={() => router.push("/brain/skills")}
              >
                查看技能
                <ArrowUpRight className="size-3" />
              </Button>
            )}

            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground text-xs gap-1.5 h-7"
              onClick={createdProjectId ? () => router.push(`/projects/${createdProjectId}`) : handleCreateProject}
              disabled={creatingProject}
            >
              {creatingProject ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : createdProjectId ? (
                <CheckCircle2 className="size-3.5 text-success" />
              ) : (
                <FolderPlus className="size-3.5" />
              )}
              {creatingProject
                ? "创建中…"
                : createdProjectId
                  ? "已创建"
                  : "创建项目空间"}
            </Button>
            {createdProjectId && (
              <Button
                variant="ghost"
                size="xs"
                className="text-brand-blue hover:text-brand-blue/80 text-xs gap-1 h-7"
                onClick={() =>
                  router.push(
                    `/projects/${createdProjectId}${conversationId ? `?load=${conversationId}` : ""}`,
                  )
                }
              >
                查看项目
                <ArrowUpRight className="size-3" />
              </Button>
            )}

            <Button
              variant="ghost"
              size="xs"
              className="text-danger hover:text-danger text-xs gap-1.5 h-7 ml-auto"
              onClick={onClearMessages}
            >
              <Trash2 className="size-3.5" />
              清空对话
            </Button>
          </motion.div>
        )}
        </AnimatePresence>

        {showBackToLatest && (
          <div className="pointer-events-none sticky bottom-32 z-20 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="pointer-events-auto gap-1.5 rounded-full bg-background/95"
              onClick={() => scrollToLatest()}
            >
              回到最新
              <ArrowDown className="size-3.5" />
            </Button>
          </div>
        )}

        {/* 自动滚底锚点，增加 scroll-margin 避免被底部 sticky 的输入框遮挡 */}
        <div ref={bottomRef} className="scroll-mt-32 scroll-mb-32 h-1" />
      </div>
    </div>
  );
}

// ============================================================
// 静态配置翻译与内联微调激活卡片 (AgentSpecCard)
// ============================================================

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

interface AgentSpecCardProps {
  spec: AgentSpec;
  requirement: string;
  onActivate: (spec: AgentSpec, requirement: string) => Promise<void>;
}

function AgentSpecCard({ spec, requirement, onActivate }: AgentSpecCardProps) {
  const [name, setName] = useState(spec.name || "");
  const [selectedSkills, setSelectedSkills] = useState<string[]>(spec.bindSkills || []);
  const [selectedConnectors, setSelectedConnectors] = useState<string[]>(spec.bindConnectors || []);
  const [showConfigure, setShowConfigure] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleToggleSkill = (skillId: string) => {
    setSelectedSkills(prev =>
      prev.includes(skillId) ? prev.filter(s => s !== skillId) : [...prev, skillId]
    );
  };

  const handleToggleConnector = (connectorId: string) => {
    setSelectedConnectors(prev =>
      prev.includes(connectorId) ? prev.filter(c => c !== connectorId) : [...prev, connectorId]
    );
  };

  const handleSave = async () => {
    if (loading || success) return;
    setLoading(true);
    try {
      await onActivate({
        name,
        role: spec.role,
        description: spec.description,
        bindSkills: selectedSkills,
        bindConnectors: selectedConnectors,
        automationLevel: spec.automationLevel || "L2",
        memoryPermission: spec.memoryPermission || "read",
        canDo: spec.canDo || [],
        cannotDo: spec.cannotDo || []
      }, requirement);
      setSuccess(true);
      toast.success(`智能体「${name}」已激活并就绪`);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "创建智能体失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-2 bg-card/80 border border-border/80 rounded-lg p-4 max-w-lg select-none">
      <div className="flex items-center justify-between border-b border-border/40 pb-2 mb-3">
        <div className="flex items-center gap-1.5 text-xs text-primary font-semibold">
          <Bot className="size-4 animate-pulse" />
          <span>AI-first 进化配置建议</span>
        </div>
        <button
          type="button"
          onClick={() => setShowConfigure(!showConfigure)}
          className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
        >
          <Settings className={`size-3 transition-transform ${showConfigure ? "rotate-90 text-primary" : ""}`} />
          <span>{showConfigure ? "隐藏微调" : "微调能力绑定"}</span>
        </button>
      </div>

      <div className="space-y-2 mb-4">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground bg-accent px-1.5 py-0.5 rounded font-mono shrink-0">名称</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={loading || success}
            className="flex-1 bg-transparent text-xs text-foreground font-semibold outline-none border-b border-border/40 focus:border-primary/50 py-0.5"
          />
        </div>
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          推荐角色：<span className="text-foreground font-medium">{spec.role}</span>
        </div>
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          主要职责：<span className="text-foreground/90">{spec.description}</span>
        </div>
        <div className="flex flex-wrap gap-2 pt-1 border-t border-border/20 mt-1">
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-info/10 text-info border border-info/20 font-medium">
            自动化等级: {spec.automationLevel || "L2"}
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/20 font-medium">
            记忆权限: {spec.memoryPermission || "read"}
          </span>
        </div>
        {spec.canDo && spec.canDo.length > 0 && (
          <div className="text-[10px] text-muted-foreground leading-relaxed mt-1">
            <span className="text-foreground/75 font-semibold">允许任务:</span> {spec.canDo.join(", ")}
          </div>
        )}
        {spec.cannotDo && spec.cannotDo.length > 0 && (
          <div className="text-[10px] text-muted-foreground leading-relaxed">
            <span className="text-destructive/80 font-semibold">禁用高危:</span> {spec.cannotDo.join(", ")}
          </div>
        )}
      </div>

      {/* 展开微调面板 */}
      {showConfigure && (
        <div className="space-y-3 mb-4 bg-accent/15 p-3 rounded-lg border border-border/30 transition-all">
          <div className="space-y-1.5">
            <span className="text-[10px] text-muted-foreground font-semibold">建议绑定的技能</span>
            <div className="grid grid-cols-2 gap-1.5 max-h-[140px] overflow-y-auto pr-1">
              {AVAILABLE_SKILLS.map(skill => {
                const checked = selectedSkills.includes(skill.id);
                return (
                  <label key={skill.id} className="flex items-center gap-2 p-1.5 rounded bg-card/25 border border-border/20 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={loading || success}
                      onChange={() => handleToggleSkill(skill.id)}
                      className="accent-primary size-3.5 shrink-0"
                    />
                    <span className={`text-[10px] font-medium truncate ${checked ? "text-primary" : "text-muted-foreground"}`}>
                      {skill.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5 border-t border-border/20 pt-2.5">
            <span className="text-[10px] text-muted-foreground font-semibold">建议启用的通道</span>
            <div className="grid grid-cols-2 gap-1.5">
              {AVAILABLE_CONNECTORS.map(conn => {
                const checked = selectedConnectors.includes(conn.id);
                return (
                  <label key={conn.id} className="flex items-center gap-2 p-1.5 rounded bg-card/25 border border-border/20 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={loading || success}
                      onChange={() => handleToggleConnector(conn.id)}
                      className="accent-primary size-3.5 shrink-0"
                    />
                    <span className={`text-[10px] font-medium truncate ${checked ? "text-primary" : "text-muted-foreground"}`}>
                      {conn.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 一键收藏按钮 */}
      <div className="flex justify-end pt-2 border-t border-border/20">
        <Button
          onClick={handleSave}
          disabled={loading || success}
          className={cn(
            "rounded-md text-xs px-4 h-8 flex items-center gap-1.5 font-semibold transition-all",
            success 
              ? "bg-success/20 text-success border border-success/30 hover:bg-success/20" 
              : "bg-primary hover:bg-primary/80 text-primary-foreground"
          )}
        >
          {loading ? (
            <>
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在激活…</span>
            </>
          ) : success ? (
            <>
              <Check className="size-3.5" />
              <span>已收藏并激活</span>
            </>
          ) : (
            <>
              <Sparkles className="size-3" />
              <span>一键收藏并启用此智能体</span>
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
