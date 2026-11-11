"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { apiClient } from "@/lib/api-client";
import { parseSSEStream } from "@/lib/sse-parser";
import { pruneHistoryForLlmContext } from "@/lib/chat-history";
import { truncateTitle } from "@/lib/utils";
import { toast } from "sonner";
import type { ConfigDoctorCardData } from "@/types/config-doctor";
// Phase 5.8：LLM 工具调用状态反馈 — 监听 browser_tool_start/end SSE 帧更新呼吸边框状态
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";
import {
  queuePendingConversation,
  getPendingCount,
  flushPendingConversations,
  getFlushFailures,
} from "@/lib/server/pending-conversations";
// P2-3 修复：从公共模块导入重连/轮询常量
import {
  MAX_RECONNECT_ATTEMPTS as SSE_MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BASE_MS as SSE_RECONNECT_BASE_MS,
  RECONNECT_MAX_MS as SSE_RECONNECT_MAX_MS,
  POLLING_INTERVAL_MS as SSE_POLLING_INTERVAL_MS,
  TERMINAL_STATUSES as SSE_TERMINAL_STATUSES,
} from "@/lib/streaming-constants";

// ==============================
// P1-16 修复：SSE 重连 + 轮询降级
// 违反契约: AGENTS.md §3.2 Execution Truth Source、§3.5 v3.11 Fast-fail 契约
// 参考模式: useExecutionEvents.ts (指数退避 + 轮询降级)
// ==============================
/** 轮询降级模式下的最大轮询次数（3 分钟超时） */
const SSE_POLLING_MAX_ATTEMPTS = 36;

// L7 修复：messageId 由客户端生成时必须带前缀 + UUID，避免无前缀时间戳导致的
//   1) 同毫秒并发冲突（Date.now()+1 仅隔 1ms）
//   2) 与服务端 msg-${UUID} 约定不一致，回放/对账无法识别来源
//   3) 纯时间戳可猜可伪造
// 浏览器原生 crypto.randomUUID() 满足 RFC4122 v4，无需 import
// export 用于单元测试，运行时不影响行为
export const genMessageId = (): string => `msg-${crypto.randomUUID()}`;

/**
 * 方案① 接回链路（2026-09-01）：把研究报告 bodyJson/对象序列化为
 * `<!-- RESEARCH_REPORT_V2:{...} -->` marker 文本，供 conversation-area 的
 * parseResearchReportV2 识别并渲染 ResearchReportCardV2。
 * - 输入为合法 JSON 字符串时原样解析再序列化，确保 marker 内是单行 JSON；
 * - 已经是对象则直接序列化。
 */
function serializeResearchReportV2(bodyJson: string | object): string {
  let obj: unknown = bodyJson
  if (typeof bodyJson === "string") {
    try {
      obj = JSON.parse(bodyJson)
    } catch {
      // 非 JSON 字符串：原样包裹，由下游 V2 schema 校验决定是否降级
      return `<!-- RESEARCH_REPORT_V2:${JSON.stringify(bodyJson)} -->`
    }
  }
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    return `<!-- RESEARCH_REPORT_V2:${JSON.stringify(obj)} -->`
  }
  return `<!-- RESEARCH_REPORT_V2:${JSON.stringify(bodyJson)} -->`
}

export type MessageContentType = "default" | "delivery-report";

/**
 * /api/chat 在命中 deliverable 模式时返回的结构化 payload。
 * 修正 v3.44.x-dev：useChat 识别该响应后把 taskId/workflowRunId/traceId 写入 assistant message。
 * 字段子集与 /api/tasks/dispatch + /api/chat (chat/route.ts:67-91) 对齐。
 */
export interface DeliverableResponseData {
  intent?: {
    decision?: string;
    actionType?: string;
    automationLevel?: string;
    riskLevel?: string;
    requiresApproval?: boolean;
    rationale?: string;
  };
  dispatched?: boolean;
  taskId?: string;
  workflowRunId?: string;
  status?: string;
  automationLevel?: string;
  riskLevel?: string;
  actionType?: string;
  checkpointId?: string;
  plan?: unknown;
  traceId?: string;
}

export interface TraceStep {
  id?: string;
  type?: string;
  reasoning?: string;
}

export interface Trace {
  steps?: TraceStep[];
}

/**
 * 流式执行阶段（2026-11-08 对话透明化）
 *
 * 由内核 SSE {type:"stage"} 帧驱动：模型路由 → 分析 → 工具节点 → 成文。
 * 与 trace 的关系：stage 是「面向用户的一句话进度」，trace 是结构化步骤；
 * 二者并行下发，UI 用 stage 渲染实时时间线，用 trace 渲染可展开的节点详情。
 */
export interface StreamStage {
  /** 稳定 ID（工具节点使用 stepId，其余使用 stage 名） */
  id: string;
  stage: string;
  label: string;
  detail?: string;
  status: "running" | "passed" | "error";
  /** 本地接收时间（用于计时，不依赖服务端时钟） */
  at: number;
  durationMs?: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  trace?: unknown; // To store the reasoning trace object directly for display
  /**
   * 本轮思考过程（reasoning_content 累积）。
   * 流式结束后不再丢弃——完成消息与历史回放都能通过 ThinkingBlock 查看，
   * 保证「推理透明化」不随流结束而消失。
   */
  reasoning?: string;
  /** 内容类型标记：由后端 SSE { type: "contentType" } 事件显式打标，前端只读取不做猜测 */
  contentType?: MessageContentType;
  /**
   * 关联任务 ID：用于「任务执行」面板从 DeliveryPlan/StepRun 拉取真实任务清单。
   * 仅 assistant 消息可能携带（用户消息上保留以支持回放）。
   */
  taskId?: string | null;
  /** 关联 WorkflowRun ID：任务执行/推理溯源面板的拉取主键。 */
  workflowRunId?: string | null;
  /** 关联 traceId：用于「查看 AI 推理过程」面板从 /api/reasoning-traces/[id] 拉取完整 trace。 */
  traceId?: string | null;
  // 2026-10-15 项目多用户协作：发送者归属（项目共享会话多发送者渲染）
  /** user 消息的发送者用户 ID（历史加载时来自 DB；本机新消息为当前用户） */
  senderUserId?: string | null;
  /** assistant 消息的智能体归属（@智能体 回复 / 讨论发言） */
  senderAgentId?: string | null;
  /** 发送者显示名（用户名或智能体名，渲染用冗余快照） */
  senderName?: string | null;
}

/**
 * 流式对话 Hook
 * —— 封装 POST /api/chat 的 SSE 流读取（复用共享 parseSSEStream）、状态管理和中断控制。
 *    对话完成后自动持久化到数据库。
 *
 * P1-16 修复：SSE 断流后指数退避重连（最大 6 次），重连期间保持 isStreaming=true
 *            并通过 reconnectStatus 暴露"正在重连..."状态；重连耗尽后降级到
 *            HTTP 轮询工作流状态端点（参考 useExecutionEvents.ts）。
 *            违反契约: AGENTS.md §3.2 Execution Truth Source、§3.5 v3.11 Fast-fail 契约
 *
 * @returns
 *  - messages         完整的对话消息列表
 *  - isStreaming      是否正在流式接收中（含重连与轮询降级期间，断流时不误置 false）
 *  - streamingContent 当前正在流式输出的文本（用于实时渲染，重连期间显示"正在重连..."）
 *  - error            最近的错误信息
 *  - sendMessage      发送一条用户消息并开始流式对话
 *  - stopStreaming    中断当前流式响应（同时清理重连/轮询定时器）
 *  - clearMessages    清空对话历史
 *  - loadConversation 从数据库加载历史对话
 *  - pendingCount     本地待回放队列积压数（>0 表示有未同步的历史记录）
 *  - flushPending     手动触发回放（挂载/网络恢复/保存成功后自动，通常无需手动）
 *  - reconnectStatus  P1-16 SSE 重连状态："idle" | "reconnecting" | "fallback-polling"
 */
export function useChat(options?: {
  /** 2026-11-03 后台任务持久化：服务端响应头返回 X-Bg-Run-Id 时回调（话题页据此注册跨路由恢复） */
  onBackgroundRunId?: (runId: string) => void;
  /**
   * 2026-11-05【+】失效修复：loadConversation 成功落定后回调（会话 ID + 消息列表）。
   * 多话题工作区据此把加载的历史对话归属到当前话题（回填 topic.conversationId +
   * 以首条用户消息命名标签），addTopic 防重护栏据 conversationId 判「已触达」，
   * 不再把满屏对话的话题误判为空话题导致点【+】零响应。
   */
  onConversationLoaded?: (
    conversationId: string,
    messages: Array<{ role: string; content: string }>,
  ) => void;
}) {
  // options 回调 ref 镜像：loadConversation 为稳定 useCallback（dep 仅 clearStreamingState），
  // 不得引用 options 对象本身（每渲染重建会把 loadConversation 一并 churn，
  // 上游 ?load= effect 依赖 loadConversation 会造成重复加载），故经 ref 读最新回调。
  const onConversationLoadedRef = useRef(options?.onConversationLoaded);
  useEffect(() => {
    onConversationLoadedRef.current = options?.onConversationLoaded;
  });

  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  /**
   * 流式推理过程（DeepSeek/Qwen 等模型的 reasoning_content）
   * —— 通过 SSE { reasoning: text } 帧独立传输，不混入 streamingContent
   * —— 传递给 MarkdownRenderer.reasoning prop，用 ThinkingBlock 折叠展示
   */
  const [streamingReasoning, setStreamingReasoning] = useState("");
  /**
   * 装配阶段进度（2026-11-05）：终稿装配（模板拼接 / 视觉自检 / 回炉修复）的当前阶段。
   * 由 SSE {type:"progress"} 帧驱动——正文流停止增长后的 1-5 分钟装配窗口内，
   * UI 需要它区分「装配中」与「卡死」。null = 无装配阶段（普通对话或未开始）。
   */
  const [streamPhase, setStreamPhase] = useState<{ label: string; detail?: string; at: number } | null>(null);
  /**
   * 实时执行阶段时间线（2026-11-08）：内核 stage 帧驱动。
   * 用户在等待首个正文 token 时即可看到「分析问题 → 加载技能 → 生成答复」，
   * 而不是只有一个无内容的转圈。
   */
  const [streamStages, setStreamStages] = useState<StreamStage[]>([]);
  const [currentTrace, setCurrentTrace] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * P1-7：Context Broker 资源拒绝通知（不作为 error，仅作为元数据展示）
   *
   * 当 chat-handler 推送 `type: "contextDenied"` SSE 帧时填充此状态，
   * UI 可据此渲染 banner 提示"部分项目资源因安全策略未进入模型上下文"。
   * 每次 sendMessage 开始时重置为 null。
   */
  const [deniedResources, setDeniedResources] = useState<Array<{ resourceClass: string; reasonCode: string }> | null>(null);
  /**
   * PR-1.5：配置体检卡片数据（`type: "configDoctorReport"` SSE 帧）。
   *
   * 内核在 config_doctor 工具成功返回后推送；服务端已按角色裁剪
   * `detailLevel`（ADMIN/OWNER=full，其他=summary）。每次新一轮对话重置。
   */
  const [configDoctorReport, setConfigDoctorReport] = useState<ConfigDoctorCardData | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  // ── 2026-11-03 后台任务持久化 ────────────────────────────────
  // 当前对话的服务端后台运行 ID（响应头 X-Bg-Run-Id）：
  // - 「停止」按钮通过 /api/chat/stop { runId } 显式停止上游生成；
  // - 客户端切路由后，话题页凭该 ID 轮询 /api/chat/background 恢复进度。
  const bgRunIdRef = useRef<string | null>(null);
  // 区分「用户点停止」与「路由切换导致的 fetch abort」：
  // 前者前端落库部分内容；后者跳过前端落库，由服务端完成后落库完整内容。
  const intentionalStopRef = useRef(false);
  /** 当前持久化对话 ID（ref 供回调闭包，state 供组件消费） */
  const conversationIdRef = useRef<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  /** 当前项目 ID（ref 供回调闭包，防持久化新建会话时上下文丢失） */
  const projectIdRef = useRef<string | null>(null);
  /** 本轮回复的智能体归属（sendMessage 时捕获，持久化 assistant 消息时写入 senderAgentId） */
  const lastAgentIdRef = useRef<string | null>(null);
  /** 持久化并发锁：防止多个 persistConversation 并发执行导致重复创建会话/消息错位 */
  const persistingRef = useRef<Promise<void> | null>(null);

  // P1-16: SSE 重连状态（断流期间 UI 据此显示"正在重连..."而非"已完成"）
  // reconnectStatus: "idle" 正常无重连 | "reconnecting" 指数退避重连中 | "fallback-polling" 轮询降级中
  const [reconnectStatus, setReconnectStatus] = useState<"idle" | "reconnecting" | "fallback-polling">("idle");
  /** 当前重连尝试次数（指数退避计算用） */
  const reconnectCountRef = useRef(0);
  /** 重连退避定时器（可被 stopStreaming / unmount 清理） */
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 重连退避 Promise 的 resolve 函数（stopStreaming 时主动放行，避免 await 永久挂起） */
  const reconnectResolveRef = useRef<(() => void) | null>(null);
  /** 轮询降级定时器 */
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 组件是否仍挂载（卸载后停止重连/轮询） */
  const isMountedRef = useRef(true);
  /** 服务端通过 SSE error 事件主动下发的错误（区别于用户主动 abort，不应触发重连） */
  const serverErrorRef = useRef<string | null>(null);

  // PERF: 用 ref 持有 messages 最新值，避免 sendMessage 因 messages 变化而重建，
  // 防止每条消息发送/接收后触发 CommandBox / QuickCards 全量重渲染
  const messagesRef = useRef<Message[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // PERF: 节流 currentTrace 更新，避免 reasoning 事件密集触发 setState 导致
  // "Maximum update depth exceeded" 错误。
  // 策略：trace 对象用 ref 持有最新值（同步可见），setState 用 RAF 节流到每帧最多一次。
  const traceRef = useRef<unknown>(null);
  const rafScheduledRef = useRef(false);
  const flushTraceState = useCallback(() => {
    rafScheduledRef.current = false;
    setCurrentTrace(traceRef.current);
  }, []);

  // PERF: 流式正文与推理也按帧合并。SSE 可能在同一帧内发送多个片段；
  // 直接 setState 会让长 Markdown 在每个片段上重新解析一次。
  const streamingTextRef = useRef("");
  const streamingReasoningRef = useRef("");
  const streamingRafIdRef = useRef<number | null>(null);
  const flushStreamingState = useCallback(() => {
    streamingRafIdRef.current = null;
    setStreamingContent(streamingTextRef.current);
    setStreamingReasoning(streamingReasoningRef.current);
  }, []);

  const scheduleStreamingFlush = useCallback(() => {
    if (streamingRafIdRef.current !== null || typeof window === "undefined") return;
    streamingRafIdRef.current = window.requestAnimationFrame(flushStreamingState);
  }, [flushStreamingState]);

  const clearStreamingState = useCallback(() => {
    if (streamingRafIdRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(streamingRafIdRef.current);
    }
    streamingRafIdRef.current = null;
    streamingTextRef.current = "";
    streamingReasoningRef.current = "";
    setStreamingContent("");
    setStreamingReasoning("");
    setStreamPhase(null);
    setStreamStages([]);
  }, []);

  // PERF: 同理，用 ref 持有 isStreaming 避免 sendMessage 在流式开始/结束时重建
  const isStreamingRef = useRef(isStreaming);
  useEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  /** 本地待回放队列积压数（lazy init 直接读 localStorage，避免 effect 同步 setState） */
  const [pendingCount, setPendingCount] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    return getPendingCount();
  });

  // 同步 count 的 flush 封装（含连续失败感知）
  const flush = useCallback(async () => {
    const startCount = getPendingCount();
    const flushed = await flushPendingConversations();
    const endCount = getPendingCount();

    if (startCount !== endCount) {
      setPendingCount(endCount);
    }

    if (flushed === 0 && getFlushFailures() >= 3) {
      toast.error("历史对话同步失败", {
        description: "已积压多条对话未同步，请检查网络后刷新页面",
      });
    }
  }, []);

  // 挂载时：尝试回放积压对话（计数已在 lazy init 就绪，此处只 flush）
  // flush 内部 setState 仅在异步成功后触发，非同步级联渲染
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- flush 为 async，setState 仅在 await 后触发（非同步级联）
    flush().catch(() => {});
  }, [flush]);

  // 网络恢复时：刷新计数并回放
  useEffect(() => {
    const onOnline = () => {
      setPendingCount(getPendingCount());
      flush().catch(() => {});
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flush]);

  // P1-16: 组件卸载时清理重连退避定时器与轮询定时器，防止内存泄漏与僵尸回调
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (reconnectResolveRef.current) {
        reconnectResolveRef.current();
        reconnectResolveRef.current = null;
      }
      if (pollingTimerRef.current) {
        clearInterval(pollingTimerRef.current);
        pollingTimerRef.current = null;
      }
    };
  }, []);

  /**
   * 将当前对话持久化到数据库
   * —— 首条消息用原子导入（对话+user+assistant 单事务），后续消息仅追加 assistant
   * —— 并发锁：persistingRef 保证串行执行，防止重复创建会话/消息错位
   * —— 失败后不重置 conversationIdRef（保留 ID，后续消息追加到同一会话）
   * —— 空内容用占位符（避免后端 Zod min(1) 校验拒绝导致整条消息丢失）
   */
  const persistConversation = useCallback(
    async (
      userContent: string,
      assistantContent: string,
      traceObj?: unknown,
      taskId?: string,
      workflowRunId?: string,
      traceId?: string,
    ) => {
      // 并发锁：若已有 persist 在跑，排队等待其完成后再执行，保证串行
      if (persistingRef.current) {
        await persistingRef.current.catch(() => {});
      }

      const run = async () => {
        // 兜底：空内容用占位符，避免 Zod min(1) 拒绝导致 assistant 消息整条丢失
        const safeUser = userContent || "（空）";
        const safeAssistant = assistantContent || "（空）";
        const assoc = { taskId: taskId ?? null, workflowRunId: workflowRunId ?? null, traceId: traceId ?? null };

        try {
          if (!conversationIdRef.current) {
            // 首条消息：原子导入（对话 + user + assistant 单事务落库，杜绝中间失败导致孤会话）
            const title = truncateTitle(userContent);
            const result = await apiClient.importConversation(
              title,
              [
                { role: "user", content: safeUser, ...assoc },
                { role: "assistant", content: safeAssistant, trace: traceObj ?? undefined, ...assoc },
              ],
              projectIdRef.current || undefined,
            );
            conversationIdRef.current = result.conversation.id;
            setConversationId(result.conversation.id);
          } else {
            // 后续消息：仅追加 user + assistant（addMessage 各一次）
            // 注：addMessage 服务端会自动 bump conversation.updatedAt
            await apiClient.addMessage(
              conversationIdRef.current,
              "user",
              safeUser,
              undefined,
              assoc,
            );
            try {
              await apiClient.addMessage(
                conversationIdRef.current,
                "assistant",
                safeAssistant,
                traceObj,
                assoc,
                lastAgentIdRef.current || undefined,
              );
            } catch (assistantErr) {
              // trace 数据不满足约束时，剥离 trace 降级保存纯文本，避免用户数据丢失
              console.warn("[useChat] 带 trace 保存 assistant 消息失败，正在尝试无 trace 降级保存:", assistantErr);
              await apiClient.addMessage(
                conversationIdRef.current,
                "assistant",
                safeAssistant,
                undefined,
                assoc,
                lastAgentIdRef.current || undefined,
              );
            }
          }
          // 本次保存成功 → 尝试回放之前积压的失败对话 + 通知侧边栏/面板刷新
          await flush().catch(() => {});
          window.dispatchEvent(new CustomEvent("conversation-saved"));
        } catch (err) {
          console.error("[useChat] persistConversation 失败", err);
          toast.error("对话保存失败", {
            description: "已暂存本地，网络恢复后自动同步",
          });
          // 关键修复：不重置 conversationIdRef！
          // 原逻辑重置 ref 会导致下一次发消息开新会话，同一窗口的消息被拆到多个会话。
          // 现在：若 createConversation/import 成功但 addMessage 失败，ref 已指向新会话，
          //   下一次 persist 会追加到同一会话，保证消息不分散。
          //   仅当 createConversation/import 失败时 ref 仍为 null，下次自然重试新建。
          queuePendingConversation({
            userContent: safeUser,
            assistantContent: safeAssistant,
            time: Date.now(),
          });
          setPendingCount(getPendingCount());
        }
      };

      persistingRef.current = run();
      await persistingRef.current;
    },
    [flush],
  );

  const sendMessage = useCallback(
    /**
     * P1-9：移除 projectContext 参数（后端已显式丢弃该字段）
     *
     * 原签名（9 参数）：
     *   sendMessage(content, systemPrompt, modelId, taskId, workflowRunId, projectId, frontendPrimary, projectContext, traceId)
     *
     * 新签名（8 参数，projectContext 已删除）：
     *   sendMessage(content, systemPrompt, modelId, taskId, workflowRunId, projectId, frontendPrimary, traceId)
     *
     * 原因：
     *   - /api/chat/route.ts:894 显式设置 `projectContext: undefined`（P0 上下文安全边界）
     *   - 前端构造的 projectContext（最多 45KB）在 HTTP body 中传输后被全部丢弃
     *   - 项目上下文经 Context Broker 受控路径注入（R-01 方案 A + P1 扩展）
     *   - ChatMessageSchema.projectContext 已标 @deprecated（向后兼容旧客户端）
     */
    async (content: string, systemPrompt?: string, modelId?: string, taskId?: string, workflowRunId?: string, projectId?: string, frontendPrimary?: "search" | "deep_research" | "deep_mode", traceId?: string, liveBrowserSessionId?: string, agentId?: string, images?: string[], pluginSkillIds?: string[], selectedConnectorIds?: string[]) => {
      if (!content.trim() || isStreamingRef.current) return;

      projectIdRef.current = projectId || null;
      // 2026-10-15 项目多用户协作：捕获本轮智能体归属（assistant 消息持久化时写入 senderAgentId）
      lastAgentIdRef.current = agentId || null;

      const userMessage: Message = {
        id: genMessageId(),
        role: "user",
        content: content.trim(),
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, userMessage]);
      setIsStreaming(true);
      clearStreamingState();
      // 本地占位阶段（2026-11-08）：请求发出到服务端首个 stage 帧之间，
      // 用户至少能看到「正在准备上下文」这条真实状态，而不是空转圈。
      // 服务端阶段到达后由 stage 处理器移除该占位（id 前缀 stage:local-）。
      setStreamStages([
        {
          id: "stage:local-prepare",
          stage: "prepare",
          label: "正在准备上下文",
          status: "running",
          at: Date.now(),
        },
      ]);
      setError(null);
      // P1-7：每次新对话开始时重置 deniedResources
      setDeniedResources(null);
      // PR-1.5：配置体检卡片仅属于上一轮，新一轮开始时清空
      setConfigDoctorReport(null);
      setStreamPhase(null);

      // P1-16: 重置重连状态（每次新对话开始时清零）
      reconnectCountRef.current = 0;
      serverErrorRef.current = null;
      setReconnectStatus("idle");

      abortControllerRef.current = new AbortController();
      // 2026-11-03 后台持久化：新一轮对话重置后台运行 ID 与停止标记
      bgRunIdRef.current = null;
      intentionalStopRef.current = false;

      let fullContent = "";
      // reasoning 累积器：独立于 fullContent，避免污染正文流
      let reasoningAccumulator = "";
      let traceObj: unknown = undefined;
      // 使用对象包装避免 Turbopack 控制流分析将 let 误判为 const（闭包内赋值场景）
      const contentTypeRef: { current: MessageContentType | undefined } = { current: undefined };
      const finalContent = content.trim();

      // P1-16: 在 setMessages 触发 ref 同步前，先快照请求体 messages，保证重连重发时上下文一致
      // （messagesRef.current 在 setMessages 后会经 useEffect 更新，包含本次 user 消息，会导致重连重发时重复）
      //
      // P0 修复（2026-07-24）：assistant 消息 content 可能为空（工具调用场景下只返回 tool_calls 无文本），
      //   给空 content 填充占位符 "."，避免后端 ChatMessageSchema min(1) 校验失败导致后续对话全部 400。
      // Phase 3：content 支持多模态数组（最后一条 user 消息可能升级为 parts 数组）
      // 2026-11-05：历史卫生裁剪（pruneHistoryForLlmContext）——PPT 生成轮落库的完整
      //   HTML 交付物（105-120K 字符）作为历史整段回传会撑爆 /api/chat 校验（实测
      //   messages.3.content 超限 400），且每轮白烧 ~40k tokens 输入；历史只保留头部
      //   窗口供上下文参照，完整交付物已落库不丢数据。本轮用户消息不裁。
      const requestSource: Array<{ role: "user" | "assistant"; content: string }> = [
        ...messagesRef.current,
        { role: "user", content: finalContent },
      ] as Array<{ role: "user" | "assistant"; content: string }>;
      const requestMessages: Array<{
        role: "user" | "assistant";
        content: string | Array<
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string } }
        >;
      }> = pruneHistoryForLlmContext(requestSource).map((m) => ({
        role: m.role,
        content: m.content && m.content.length > 0 ? m.content : ".",
      }));

      // Phase 3（2026-08-23）：上传图片原生 vision 直通 —— 最后一条 user 消息
      // 升级为多模态数组 content（text + image_url parts），由后端强制路由到多模态模型
      const imageParts = (images ?? [])
        .filter((uri) => uri.startsWith("data:image/"))
        .slice(0, 4) // 上限 4 张，防请求体过大
        .map((uri) => ({ type: "image_url" as const, image_url: { url: uri } }));
      if (imageParts.length > 0) {
        const lastMsg = requestMessages[requestMessages.length - 1];
        requestMessages[requestMessages.length - 1] = {
          role: lastMsg.role,
          content: [{ type: "text" as const, text: typeof lastMsg.content === "string" ? lastMsg.content : "" }, ...imageParts],
        };
      }

      /** P1-16: SSE 单次流尝试（fetch + parseSSEStream），成功时返回 true */
      // 修正 v3.44.x-dev：识别 /api/chat 的 deliverable JSON 响应（HTTP 200 + Content-Type: application/json）。
      // 历史问题：dispatchTaskFromChat 在 prompt 命中 deliverable 模式（如"触发工作流"）时，
      //   /api/chat 直接返回 JSON（{ ok: true, kind: "deliverable", data: {...} }）而非 SSE 流。
      //   parseSSEStream 找不到 `data: ` 前缀会让流立即结束，fullContent 为空，
      //   最终创建出 taskId=null/workflowRunId=null 的空 assistant 消息，
      //   下游 ConversationProjectionRenderer 也拉不到 execution_summary。
      // 修复：先 clone() 解析响应，识别 deliverable 后立即返回结构化结果跳过 SSE 解析，
      //   并在外层把 taskId/workflowRunId/traceId 写入 assistant message。
      const attemptStream = async (): Promise<
        | { kind: "stream" }
        | { kind: "deliverable"; data: DeliverableResponseData }
      > => {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // 2026-11-03 重连去重：SSE 断流重发会让服务端注册新的后台运行，
            // 上一条仍在生成 → 传上次的 runId 让服务端先停掉旧运行，避免双份计费。
            ...(bgRunIdRef.current ? { "X-Prev-Bg-Run-Id": bgRunIdRef.current } : {}),
          },
          body: JSON.stringify({
            messages: requestMessages,
            systemPrompt,
            modelId,
            taskId,
            workflowRunId,
            projectId,
            // SEARCH-P2-#102：透传 frontendPrimary 到 /api/chat
            frontendPrimary,
            // P1-9：移除 projectContext 字段（后端 /api/chat/route.ts:894 已显式丢弃）
            // 项目上下文经 Context Broker 受控路径注入（R-01 方案 A + P1 扩展）
            // Phase 1: 端到端 traceId
            traceId,
            // Phase 5.7：透传 liveBrowserSessionId，激活 LLM 工具调用闭环
            liveBrowserSessionId,
            // P1 修复（2026-07-26）：透传 agentId，激活详情页 ↔ 对话框同步（边界预检 + AGENT_BOUNDARY 注入）
            agentId,
            // 插件挂载（P1 显式通道）：+ 菜单勾选的插件 skillId，后端注入完整 SKILL.md
            pluginSkillIds,
            // 连接器挂载（2026-10-30 能力调用闭环）：后端据此在能力目录标记优先并注入调用协议
            selectedConnectorIds,
          }),
          signal: abortControllerRef.current!.signal,
        });

        if (!response.ok) {
          // CLAUDE.md §14.4：后端可能返回三段式错误 message / reason / nextStep
          // 优先使用业务语义文案，回退到 error 字段
          let serverMsg = `服务器错误 (${response.status})`;
          let nextStepHint = "";
          try {
            const errBody = (await response.json()) as {
              error?: string;
              message?: string;
              reason?: string;
              nextStep?: string;
            };
            if (errBody.message) {
              serverMsg = errBody.message;
            } else if (errBody.error) {
              serverMsg = errBody.error;
            }
            // nextStep 作为附加提示（不替换主消息，避免破坏既有 error 单字段约定）
            if (errBody.nextStep) {
              nextStepHint = ` · 建议：${errBody.nextStep}`;
            }
          } catch {
            // 响应非 JSON
          }
          // 4xx 客户端错误：不可通过重连恢复，标记为不可重试
          // 5xx 服务端错误：可能瞬时故障，允许重连
          const err = new Error(serverMsg + nextStepHint);
          (err as { httpStatus?: number }).httpStatus = response.status;
          throw err;
        }

        // ── 2026-11-03 后台任务持久化：捕获服务端后台运行 ID ──
        // 服务端为每次对话注册后台运行（客户端断开后继续生成直到完成）。
        const bgRunId = response.headers.get("X-Bg-Run-Id");
        if (bgRunId) {
          bgRunIdRef.current = bgRunId;
          options?.onBackgroundRunId?.(bgRunId);
        }

        // ── 关键修复：识别 deliverable JSON 响应 ──────────────────────
        // /api/chat 命中 deliverable 模式时返回 application/json（非 SSE）。
        // 不能用 parseSSEStream 解析（找不到 `data: ` 行），
        // 必须先 clone() 解析为 JSON，再判断 kind 分流。
        // 注意：变量名避让外层 sendMessage 的 `let contentType`（line 350），
        //   避免 shadowing 后被解析为 const 重新赋值。
        const responseContentType = response.headers.get("content-type") || "";
        if (responseContentType.includes("application/json")) {
          let json: unknown;
          try {
            json = await response.clone().json();
          } catch {
            // JSON 解析失败：按非 deliverable 处理（理论上不会发生）
            json = null;
          }
          if (
            json &&
            typeof json === "object" &&
            (json as { ok?: unknown }).ok === true &&
            (json as { kind?: unknown }).kind === "deliverable" &&
            (json as { data?: unknown }).data
          ) {
            const data = (json as { data: DeliverableResponseData }).data;
            return { kind: "deliverable", data };
          }
          // JSON 但非 deliverable：通常为错误响应包（已经被 response.ok 过滤）。
          // 这里不应该到达，但兜底走流读取以保留原行为。
        }

        // 修复 v2 §R7：Content-Type 兜底
        // dev 模式 compression / proxy 可能改写 Content-Type 为 text/event-stream，
        // 但 body 实际是 JSON。若首字节为 `{`，直接读取整体并按 JSON 解析。
        // 修复 v3.00.14：peekReader 读取后必须 releaseLock，否则后续
        //   response.body.getReader() 会报 ReadableStream locked 错误。
        // 2026-11-08：peek 出来的首块不能丢——它包含初始 trace 与 route/thinking
        //   stage 帧；旧实现 releaseLock 后直接丢弃，导致时间线从工具阶段才开始。
        let peekedChunk: Uint8Array | null = null;
        if (
          responseContentType.includes("text/event-stream") &&
          response.body
        ) {
          let peekReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
          try {
            peekReader = response.body.getReader();
            const { value: firstChunk } = await peekReader.read();
            peekedChunk = firstChunk ?? null;
            const firstByte = firstChunk && firstChunk.length > 0 ? firstChunk[0] : 0;
            if (firstByte === 123 /* { */) {
              const chunks: Uint8Array[] = firstChunk ? [firstChunk] : [];
               
              while (true) {
                const { value, done } = await peekReader.read();
                if (done) break;
                if (value) chunks.push(value);
              }
              const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
              const combined = new Uint8Array(totalLen);
              let offset = 0;
              for (const c of chunks) {
                combined.set(c, offset);
                offset += c.length;
              }
              const text = new TextDecoder("utf-8").decode(combined);
              let json: unknown;
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
              if (
                json &&
                typeof json === "object" &&
                (json as { ok?: unknown }).ok === true &&
                (json as { kind?: unknown }).kind === "deliverable" &&
                (json as { data?: unknown }).data
              ) {
                const data = (json as { data: DeliverableResponseData }).data;
                return { kind: "deliverable", data };
              }
            }
            // 首字节不是 `{`：真正的 SSE 流 — releaseLock 后 fallthrough
          } finally {
            try { peekReader?.releaseLock(); } catch { /* already released */ }
          }
        }

        if (!response.body) throw new Error("响应流为空");

        const reader = response.body.getReader();

        // 流已成功连接：重置重连计数与状态
        setReconnectStatus("idle");
        reconnectCountRef.current = 0;

        // 复用共享 SSE 解析器（替换手写 ReadableStream 读取）
        await parseSSEStream(reader, {
          onData: (json) => {
            const parsed = json as { text?: string; type?: string; trace?: unknown; reasoning?: string; error?: unknown; contentType?: string };
            if (parsed.text) {
              fullContent += parsed.text;
              streamingTextRef.current = fullContent;
              scheduleStreamingFlush();
            } else if (parsed.reasoning) {
              // 累积 reasoning 到 streamingReasoning（供 ThinkingBlock 折叠展示）
              // —— 与 trace 同步累积，但走独立 state 避免污染 streamingContent
              reasoningAccumulator += parsed.reasoning;
              streamingReasoningRef.current = reasoningAccumulator;
              scheduleStreamingFlush();
              const currentTraceObj = traceObj as Trace;
              if (currentTraceObj?.steps && currentTraceObj.steps.length > 0) {
                // 结构共享替代 JSON 深拷贝：reasoning 只追加到「模型推理」步骤，
                // 其余 steps/字段直接复用原引用（不可变更新，每帧 O(1) 而非 O(n)）。
                // 不能简单取最后一步：工具节点会在流式过程中追加到 steps 末尾，
                // 若追加到工具节点，思考过程会被错误归因（2026-11-08 透明化修复）。
                const steps = currentTraceObj.steps;
                const targetIndex = (() => {
                  for (let i = steps.length - 1; i >= 0; i -= 1) {
                    if (steps[i].type === "llm.generate") return i;
                  }
                  return steps.length - 1;
                })();
                const targetStep = steps[targetIndex];
                const newTargetStep = {
                  ...targetStep,
                  reasoning: (targetStep.reasoning || "") + parsed.reasoning,
                };
                const newTrace: Trace = {
                  ...currentTraceObj,
                  steps: steps.map((s, i) => (i === targetIndex ? newTargetStep : s)),
                };
                traceObj = newTrace;
                // 节流 setCurrentTrace：用 RAF 合并同一帧内的多次更新，避免密集 reasoning 事件
                // 触发 "Maximum update depth exceeded"
                traceRef.current = newTrace;
                if (!rafScheduledRef.current && typeof window !== "undefined") {
                  rafScheduledRef.current = true;
                  window.requestAnimationFrame(flushTraceState);
                }
              }
            } else if (parsed.type === "trace" && parsed.trace) {
              const newTrace = parsed.trace as Trace;
              const currentTraceObj = traceObj as Trace | undefined;
              if (currentTraceObj?.steps && newTrace.steps) {
                // 按 id 精确匹配（2026-11-08）：工具节点会与主推理步骤同 type，
                // 旧逻辑 `id || type` 会把 reasoning 错挂到工具步骤上。
                newTrace.steps.forEach((newStep) => {
                  if (!newStep.id) return;
                  const oldStep = currentTraceObj.steps!.find((s) => s.id === newStep.id);
                  if (oldStep?.reasoning && !newStep.reasoning) {
                    newStep.reasoning = oldStep.reasoning;
                  }
                });
                // 服务端终稿 trace 的 llm.generate 步骤不含 reasoning（仅前端累积），
                // 按 type 兜底把思考过程带过去，避免流结束时思考过程丢失。
                const prevLlm = currentTraceObj.steps.find(
                  (s) => s.type === "llm.generate" && s.reasoning,
                );
                const nextLlm = newTrace.steps.find((s) => s.type === "llm.generate");
                if (prevLlm?.reasoning && nextLlm && !nextLlm.reasoning) {
                  nextLlm.reasoning = prevLlm.reasoning;
                }
              }
              traceObj = newTrace;
              // 节流：trace 事件通常较低频，但仍走节流路径保持一致性
              traceRef.current = newTrace;
              if (!rafScheduledRef.current && typeof window !== "undefined") {
                rafScheduledRef.current = true;
                window.requestAnimationFrame(flushTraceState);
              } else if (typeof window === "undefined") {
                // SSR/测试环境无 RAF，直接同步更新
                setCurrentTrace(newTrace);
              }
            } else if (parsed.type === "contentType" && parsed.contentType) {
              // 后端显式打标：流结束后判定为交付报告等特殊内容类型
              contentTypeRef.current = parsed.contentType as MessageContentType;
            } else if (parsed.type === "progress" && typeof (parsed as { label?: unknown }).label === "string") {
              // 装配阶段进度帧（2026-11-05）：终稿装配（模板拼接 / 视觉自检 / 回炉修复）
              // 各阶段可见化——正文流停止增长后用户需要区分「装配中」与「卡死」。
              // 直接 setState（阶段帧低频，无需节流）。
              const p = parsed as { label: string; detail?: string };
              setStreamPhase({ label: p.label, detail: typeof p.detail === "string" ? p.detail : undefined, at: Date.now() });
            } else if (
              parsed.type === "stage" &&
              typeof (parsed as { label?: unknown }).label === "string"
            ) {
              // 执行阶段帧（2026-11-08 对话透明化）：内核逐节点下发
              // 「确定策略 → 分析问题 → 工具节点 → 生成答复」，前端渲染实时时间线。
              // 阶段帧低频（每轮 <10 帧），无需节流。
              const p = parsed as {
                stage?: string;
                label: string;
                detail?: unknown;
                status?: unknown;
                stepId?: unknown;
                at?: unknown;
                durationMs?: unknown;
              };
              const status: StreamStage["status"] =
                p.status === "passed" || p.status === "error" ? p.status : "running";
              const id =
                typeof p.stepId === "string" && p.stepId
                  ? p.stepId
                  : `stage:${typeof p.stage === "string" ? p.stage : p.label}`;
              const incoming: StreamStage = {
                id,
                stage: typeof p.stage === "string" ? p.stage : "stage",
                label: p.label,
                detail: typeof p.detail === "string" ? p.detail : undefined,
                status,
                at: Date.now(),
                durationMs:
                  typeof p.durationMs === "number" && Number.isFinite(p.durationMs)
                    ? p.durationMs
                    : undefined,
              };
              setStreamStages((prev) => {
                // 服务端首个阶段到达：把本地占位收口为「上下文已准备 · Xs」，
                // 让用户看到预处理耗时，而不是凭空消失。
                const base =
                  id.startsWith("stage:local-")
                    ? prev
                    : prev.map((s) =>
                        s.id.startsWith("stage:local-") && s.status === "running"
                          ? {
                              ...s,
                              label: "上下文已准备",
                              status: "passed" as const,
                              durationMs: Date.now() - s.at,
                            }
                          : s,
                      );
                const idx = base.findIndex((s) => s.id === id);
                if (idx >= 0) {
                  const next = [...base];
                  // 保留首次到达时间：同一步骤从 running → passed 时用于计时
                  next[idx] = { ...next[idx], ...incoming, at: next[idx].at };
                  return next;
                }
                return [...base, incoming].slice(-40);
              });
            } else if (parsed.type === "content" && typeof parsed.text === "string") {
              // 终稿内容替换帧（2026-11-04）：服务端对流式累积全文做加工后下发终稿
              // （如 PPT slides-only 输出拼接 guizang 模板成完整 HTML）。
              // 覆盖累积文本，使气泡预览 / 下载 / 落库（persistConversation 取 fullContent）
              // 与交付物沉淀全部以替换后的终稿为准。
              fullContent = parsed.text;
              streamingTextRef.current = fullContent;
              scheduleStreamingFlush();
            } else if (parsed.type === "contextDenied" && (parsed as { denied?: unknown }).denied) {
              // P1-7 修复：处理 Context Broker 资源拒绝事件
              // chat-handler.ts 在 capsule.denied.length > 0 时推送此帧
              // 不作为 error（不中断流），仅作为元数据展示给用户
              const denied = (parsed as { denied: Array<{ resourceClass: string; reasonCode: string }> }).denied;
              setDeniedResources(denied);
              // 同时写入控制台便于调试（生产环境日志已由后端 audit log 覆盖）
              if (typeof console !== "undefined") {
                console.warn("[useChat] 部分项目资源因安全策略未进入模型上下文", denied);
              }
            } else if (parsed.type === "configDoctorReport" && (parsed as { report?: unknown }).report) {
              // PR-1.5：配置体检卡片。服务端已按角色裁剪技术明细（detailLevel），
              // 前端只做渲染，不再二次判断权限。
              const report = (parsed as { report: ConfigDoctorCardData }).report;
              if (Array.isArray(report.findings)) {
                setConfigDoctorReport(report);
              }
            } else if (parsed.type === "browser_tool_start") {
              // Phase 5.8：LLM 工具调用开始 → 触发呼吸边框
              const { tool, args } = parsed as { tool: string; args: Record<string, unknown> };
              useLiveBrowserSessionStore.getState().setAiToolStart({ name: tool, args });
            } else if (parsed.type === "browser_tool_end") {
              // Phase 5.8：LLM 工具调用结束 → 关闭呼吸边框
              useLiveBrowserSessionStore.getState().setAiToolEnd();
            } else if (parsed.error) {
              // 服务端通过 SSE error 事件主动下发错误：标记后 abort，区别于用户主动中断，不触发重连
              const errMsg = typeof parsed.error === "string" ? parsed.error : JSON.stringify(parsed.error);
              serverErrorRef.current = errMsg;
              setError(errMsg);
              abortControllerRef.current?.abort();
            }
          },
        }, peekedChunk);
        return { kind: "stream" }; // 流正常结束
      };

      /**
       * P1（2026-08-24）：流式断点保护
       * —— 当流式回复因网络断连 / 服务端错误 / 轮询超时被打断、且未走正常完成路径落库时，
       *    立即把「用户消息 + 已接收的半截回复」持久化，避免部署/断网导致正在沟通的内容丢失。
       *    复用 persistConversation 的持久化链：
       *      · 数据库可达 → 写回当前会话（conversationIdRef），刷新后上下文连续、可直接续接对话；
       *      · 数据库不可达（如服务重启/部署中）→ 内部自动写入本地 pending 队列，
       *        由 flushPendingConversations 在恢复后兜底回放，内容不丢（见 pending-conversations.ts）。
       * @param partialContent 本次请求已接收的半截 AI 回复（可为空串）
       * @returns 是否已产生断点备份（false = 无已生成内容，跳过）
       */
      const saveInterruptedStream = (partialContent: string): boolean => {
        const partial = (partialContent || "").trim();
        if (!partial) return false;
        void persistConversation(
          finalContent,
          partial,
          traceObj,
          taskId,
          workflowRunId,
          traceId,
        );
        return true;
      };

      /** P1-16: 指数退避重连等待（可被 stopStreaming / unmount 提前放行） */
      const waitForReconnect = (attempt: number): Promise<void> => {
        const baseDelay = Math.min(
          SSE_RECONNECT_BASE_MS * 2 ** (attempt - 1),
          SSE_RECONNECT_MAX_MS,
        );
        // ±25% 抖动，避免雷群效应
        const jitter = baseDelay * (0.75 + Math.random() * 0.5);
        return new Promise<void>((resolve) => {
          reconnectResolveRef.current = resolve;
          reconnectTimerRef.current = setTimeout(() => {
            reconnectTimerRef.current = null;
            reconnectResolveRef.current = null;
            resolve();
          }, jitter);
        });
      };

      /**
       * P1-16: 轮询降级（参考 useExecutionEvents.ts 的 fallbackToPolling）
       * —— SSE 重连耗尽后，若存在 workflowRunId 则轮询工作流状态端点，
       *    保障 §3.2 Execution Truth Source 可见性；无 workflowRunId 则直接失败。
       */
      const startPollingFallback = (wfRunId: string, originalContent: string, task: string | undefined) => {
        setReconnectStatus("fallback-polling");
        streamingTextRef.current = fullContent + "\n\n⚠️ 连接断开，已降级到轮询模式，正在获取任务状态...";
        streamingReasoningRef.current = reasoningAccumulator;
        scheduleStreamingFlush();

        let pollCount = 0;

        const poll = async () => {
          if (!isMountedRef.current) return;

          // 超过最大轮询次数：放弃
          if (pollCount >= SSE_POLLING_MAX_ATTEMPTS) {
            if (pollingTimerRef.current) {
              clearInterval(pollingTimerRef.current);
              pollingTimerRef.current = null;
            }
            // P1：断点保护——轮询超时放弃，持久化已接收的半截内容避免丢失
            saveInterruptedStream(fullContent);
            setReconnectStatus("idle");
            setError("网络连接中断，轮询超时，已保留已生成的回复");
            clearStreamingState();
            setCurrentTrace(null);
            setIsStreaming(false);
            abortControllerRef.current = null;
            return;
          }
          pollCount++;

          try {
            const res = await fetch(`/api/workflow-runs/${wfRunId}/status`);
            if (!res.ok) return;
            const json = await res.json();
            const data = json?.data;
            if (!data) return;

            const status = String(data.status || "").toLowerCase();
            const progress = data.progress ?? 0;

            // 断点 B 修复：streamingContent 只存简短状态，不塞节点详情
            // 节点执行轨迹是执行事实，通过投影服务（workflowRunId）查询
            streamingTextRef.current = `连接已降级到轮询模式（进度: ${progress}%）`;
            streamingReasoningRef.current = reasoningAccumulator;
            scheduleStreamingFlush();

            // 终态：停止轮询，展示最终结果
            if (SSE_TERMINAL_STATUSES.includes(status)) {
              if (pollingTimerRef.current) {
                clearInterval(pollingTimerRef.current);
                pollingTimerRef.current = null;
              }
              setReconnectStatus("idle");

              // 断点 C 修复：content 只存简短状态，不塞 errorMessage（可能含堆栈）
              // 执行详情通过投影服务（workflowRunId/taskId）查询
              let finalContent = "";
              if (status === "completed") {
                finalContent = "任务已完成（连接中断，详细结果请查看任务详情）";
              } else if (status === "failed") {
                finalContent = "任务失败，请查看任务详情";
              } else {
                finalContent = "任务已取消";
              }

              const assistantMessage: Message = {
                id: genMessageId(),
                role: "assistant",
                content: finalContent,
                timestamp: new Date(),
                taskId: task ?? null,
                workflowRunId: workflowRunId ?? null,
                traceId: traceId ?? null,
              };
              setMessages((prev) => [...prev, assistantMessage]);
              void persistConversation(originalContent, finalContent, undefined, task, workflowRunId, traceId);
              clearStreamingState();
              setCurrentTrace(null);
              setIsStreaming(false);
              abortControllerRef.current = null;
            }
          } catch {
            // 轮询失败静默，下一轮重试
          }
        };

        // 立即执行一次，然后定时轮询
        poll();
        pollingTimerRef.current = setInterval(poll, SSE_POLLING_INTERVAL_MS);
      };

      // ── P1-16: 主流程 —— SSE 重连循环 ──────────────────────────────
      // 违反契约修复：§3.2 Execution Truth Source（断流期间不应误显示"已完成"）
      //               §3.5 v3.11 Fast-fail（用户主动中断 / 服务端 error 立即终止，不重连）
      // 修正 v3.44.x-dev：识别 deliverable JSON 响应，把 taskId/workflowRunId/traceId
      //   写入 assistant message（不再创建 taskId=null 的空消息）。
      let streamCompleted = false;
      let deliverableData: DeliverableResponseData | null = null;
      let abortedByUser = false;
      let lastError: unknown = null;

      for (let attempt = 0; attempt <= SSE_MAX_RECONNECT_ATTEMPTS; attempt++) {
        if (attempt > 0) {
          // 重连前：展示"正在重连..."，保持 isStreaming=true（不误显示"已完成"）
          reconnectCountRef.current = attempt;
          setReconnectStatus("reconnecting");
          streamingTextRef.current = fullContent +
            `\n\n⚠️ 连接断开，正在重连...（${attempt}/${SSE_MAX_RECONNECT_ATTEMPTS}）`;
          streamingReasoningRef.current = reasoningAccumulator;
          scheduleStreamingFlush();

          // 指数退避等待
          await waitForReconnect(attempt);

          // 等待期间被用户中断或组件卸载
          if (!isMountedRef.current || abortControllerRef.current?.signal.aborted) {
            abortedByUser = true;
            break;
          }

          // 重置累加器：重连后从新流重新接收（LLM 会重新生成完整回复）
          fullContent = "";
          traceObj = undefined;
          contentTypeRef.current = undefined;
          rafScheduledRef.current = false;
          traceRef.current = null;
          setCurrentTrace(null);
          setStreamPhase(null);
        }

        try {
          const attemptResult = await attemptStream();
          if (attemptResult.kind === "deliverable") {
            // deliverable 响应：派发已由后端完成，保存元数据后立即退出重连循环
            deliverableData = attemptResult.data;
            break;
          }
          // SSE 流正常结束
          streamCompleted = true;
          break;
        } catch (err: unknown) {
          // 用户主动中断：不重连
          if (err instanceof Error && err.name === "AbortError") {
            // 服务端 SSE error 事件触发的 abort：不重连，直接退出展示错误
            if (serverErrorRef.current) {
              break;
            }
            abortedByUser = true;
            break;
          }

          // 4xx 客户端错误：不可通过重连恢复，直接退出
          const httpStatus = (err as { httpStatus?: number })?.httpStatus;
          if (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 500) {
            lastError = err;
            break;
          }

          // 网络错误 / 5xx / 流中断：记录错误，继续重连
          lastError = err;
          console.warn(
            `[useChat] SSE 流断开（尝试 ${attempt + 1}/${SSE_MAX_RECONNECT_ATTEMPTS + 1}）:`,
            err,
          );
          // 继续下一次循环（若未达上限）
        }
      }

      // ── 结果处理 ──────────────────────────────────────────────────

      // 清理可能残留的重连定时器
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      reconnectResolveRef.current = null;

      if (deliverableData) {
          // ── deliverable 路径：后端已派发 taskId/workflowRunId/traceId ─────
          // 修正 v3.44.x-dev：把真实 ID 写入 assistant message，
          //   下游 ConversationProjectionRenderer / 任务执行面板可拉到结构化数据。
          // content 只放简短提示（不展示后端原始 JSON），避免泄露内部细节。
          if (typeof window !== "undefined" && (window as { __HERMES_DEBUG__?: boolean }).__HERMES_DEBUG__) {
             
            console.log("[useChat] deliverable 分支执行", { taskId: deliverableData.taskId, workflowRunId: deliverableData.workflowRunId });
          }
          const derivedTaskId = deliverableData.taskId ?? taskId ?? null;
        const derivedWorkflowRunId =
          deliverableData.workflowRunId ?? workflowRunId ?? null;
        const derivedTraceId = deliverableData.traceId ?? traceId ?? null;
        const actionType = deliverableData.actionType ?? deliverableData.intent?.actionType;
        const riskLevel = deliverableData.riskLevel ?? deliverableData.intent?.riskLevel;
        const automationLevel =
          deliverableData.automationLevel ?? deliverableData.intent?.automationLevel;
        const statusLabel = deliverableData.status
          ? `（状态：${deliverableData.status}）`
          : "";
        const actionLabel = actionType ? `（${actionType}）` : "";
        const summaryText = `已派发交付任务${actionLabel}${statusLabel}。\n\n执行结果将自动从后端拉取，请稍候。`;

        const assistantMessage: Message = {
          id: genMessageId(),
          role: "assistant",
          content: summaryText,
          timestamp: new Date(),
          contentType: "delivery-report",
          // 关键修复：把后端返回的真实 ID 写入 message 元数据
          taskId: derivedTaskId,
          workflowRunId: derivedWorkflowRunId,
          traceId: derivedTraceId,
        };
        rafScheduledRef.current = false;
        traceRef.current = null;
        setMessages((prev) => [...prev, assistantMessage]);
        clearStreamingState();
        setCurrentTrace(null);
        setReconnectStatus("idle");

        // ── 方案① 接回链路（2026-09-01）：deliverable 异步执行完成后，把真实研究报告接回对话 ──
        // orchestrator 完成并持久化 SearchReport 后，由后端把占位 run 置 completed 并将
        // reportId 写入 run.output；此处轮询该占位 run，拿到 reportId 后拉取报告正文，
        // 用 marker 文本替换 assistant 消息的占位 content，触发 ResearchReportCardV2 渲染。
        // 失败/超时则把占位消息替换为明确的失败提示（不再伪装"任务完成"空卡片）。
        const pendingRunId = derivedWorkflowRunId;
        if (pendingRunId && typeof window !== "undefined") {
          const targetMessageId = assistantMessage.id;
          const DELIVERABLE_POLL_MAX_MS = 15 * 60 * 1000; // 与 orchestrator 会话超时对齐
          const DELIVERABLE_POLL_INTERVAL_MS = 5_000;
          const startTime = Date.now();

          const pollForReport = async (): Promise<string | null> => {
            try {
              const res = await fetch(`/api/workflow-runs/${encodeURIComponent(pendingRunId)}/status`, {
                headers: { Accept: "application/json" },
              });
              if (!res.ok) {
                console.warn(`[useChat] 交付任务轮询 status=${res.status}`, pendingRunId);
                return null;
              }
              const json = (await res.json()) as {
                success?: boolean;
                data?: {
                  status?: string;
                  reportId?: string;
                  report?: { id?: string; bodyJson?: string };
                  errorMessage?: string;
                };
                error?: string;
              };
              const data = (json?.data ?? json ?? {}) as {
                status?: string;
                reportId?: string;
                report?: { id?: string; bodyJson?: string };
                errorMessage?: string;
              };
              // 失败终态：返回明确失败提示
              if (data.status === "failed" || data.status === "cancelled") {
                const reason = data.errorMessage ? `（${data.errorMessage.slice(0, 200)}）` : "";
                return `研究交付任务已失败${reason}。`;
              }
              // 成功终态：优先报告正文，其次 reportId
              if (data.status === "completed") {
                const bodyJson = data.report?.bodyJson;
                if (bodyJson) {
                  return serializeResearchReportV2(bodyJson);
                }
                const rid = data.reportId ?? data.report?.id;
                if (rid) {
                  try {
                    const r = await fetch(`/api/search/reports/${encodeURIComponent(rid)}`, {
                      headers: { Accept: "application/json" },
                    });
                    if (r.ok) {
                      const j = (await r.json()) as {
                        success?: boolean;
                        data?: { body?: unknown; bodyJson?: string };
                        body?: unknown;
                        bodyJson?: string;
                      };
                      const payload = j?.data ?? j;
                      const bodyJson2 = payload?.bodyJson ?? payload?.body;
                      if (typeof bodyJson2 === "string") {
                        return serializeResearchReportV2(bodyJson2);
                      }
                      if (bodyJson2 && typeof bodyJson2 === "object") {
                        return `<!-- RESEARCH_REPORT_V2:${JSON.stringify(bodyJson2)} -->`;
                      }
                    }
                  } catch (e) {
                    console.warn("[useChat] 拉取研究报告失败", e);
                  }
                }
                return "研究交付任务已完成，但未取到报告正文。";
              }
              return null; // running / 中间态：继续轮询
            } catch (e) {
              console.warn("[useChat] 交付任务轮询请求异常", e);
              return null;
            }
          };

          const pollLoop = async () => {
            while (Date.now() - startTime < DELIVERABLE_POLL_MAX_MS) {
              // 若消息已被用户清空/组件卸载，停止轮询
              if (!document.getElementById(`msg-${targetMessageId}`)) break;
              const content = await pollForReport();
              if (content !== null) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === targetMessageId ? { ...m, content } : m)),
                );
                break;
              }
              await new Promise((r) => setTimeout(r, DELIVERABLE_POLL_INTERVAL_MS));
            }
          };
          void pollLoop();
        }

        // 持久化（关联 taskId/workflowRunId/traceId，便于回放）
        void persistConversation(
          content.trim(),
          summaryText,
          undefined,
          derivedTaskId ?? undefined,
          derivedWorkflowRunId ?? undefined,
          derivedTraceId ?? undefined,
        );

        setIsStreaming(false);
        abortControllerRef.current = null;
        serverErrorRef.current = null;
      } else if (streamCompleted) {
        // 正常完成：设置 assistant 消息并持久化（与原逻辑一致）
        const assistantMessage: Message = {
          id: genMessageId(),
          role: "assistant",
          content: fullContent,
          timestamp: new Date(),
          trace: traceObj,
          // 思考过程随消息保留（2026-11-08）：流结束后用户仍能展开查看，
          // 历史消息则从持久化 trace 的 reasoning 字段回放。
          reasoning: reasoningAccumulator || undefined,
          contentType: contentTypeRef.current,
          // P0-M11: 将任务/工作流/trace 关联透传到消息级，让回放时面板可拉到真实数据
          taskId: taskId ?? null,
          workflowRunId: workflowRunId ?? null,
          traceId: traceId ?? null,
        };
        // 流式结束：取消可能挂起的 RAF，清空 trace 节流状态
        rafScheduledRef.current = false;
        traceRef.current = null;
        setMessages((prev) => [...prev, assistantMessage]);
        clearStreamingState();
        setCurrentTrace(null);
        setReconnectStatus("idle");

        // 对话完成后持久化到数据库（后台异步，不阻塞 UI）
        void persistConversation(content.trim(), fullContent, traceObj, taskId, workflowRunId, traceId);

        setIsStreaming(false);
        abortControllerRef.current = null;
      } else if (abortedByUser) {
        // 用户主动停止（AbortError）：持久化已接收的部分 AI 回复，避免丢失
        // 2026-11-03 后台持久化：仅「用户点停止」（intentionalStopRef）时前端落库；
        // 路由切换导致的 abort（非主动停止）跳过前端落库——服务端后台运行会
        // 继续生成直到完成，并由服务端落库完整内容，避免半截内容双写冲突。
        const shouldPersistPartial = intentionalStopRef.current;
        if (fullContent && shouldPersistPartial) {
          const partialMessage: Message = {
            id: genMessageId(),
            role: "assistant",
            content: fullContent,
            timestamp: new Date(),
            trace: traceObj,
            reasoning: reasoningAccumulator || undefined,
            contentType: contentTypeRef.current,
            taskId: taskId ?? null,
            workflowRunId: workflowRunId ?? null,
            traceId: traceId ?? null,
          };
          // 取消挂起的 RAF，避免 abort 后仍触发 setCurrentTrace
          rafScheduledRef.current = false;
          traceRef.current = null;
          setMessages((prev) => [...prev, partialMessage]);
          void persistConversation(content.trim(), fullContent, traceObj, taskId, workflowRunId, traceId);
        }
        clearStreamingState();
        setCurrentTrace(null);
        setReconnectStatus("idle");

        // 若用户中断但服务端已下发 error，错误已在 onData 中 setError，此处不覆盖
        if (!serverErrorRef.current && lastError && lastError instanceof Error && lastError.name !== "AbortError") {
          setError(lastError.message || "对话失败，请重试");
        }

        setIsStreaming(false);
        abortControllerRef.current = null;
        serverErrorRef.current = null;
      } else {
        // 重连耗尽：降级到 HTTP 轮询（参考 useExecutionEvents.ts 的 fallbackToPolling）
        if (workflowRunId) {
          // 有 workflowRunId：启动轮询降级，保持 isStreaming=true（轮询仍在进行）
          startPollingFallback(workflowRunId, content.trim(), taskId);
          // 注意：isStreaming 保持 true，由轮询内部在终态/超时时重置
          return;
        } else {
          // 无 workflowRunId：无法轮询，直接失败
          // P1：断点保护——先持久化已接收的半截内容，避免部署/断网导致正在沟通的内容丢失
          saveInterruptedStream(fullContent);
          setReconnectStatus("idle");
          setError(
            lastError instanceof Error
              ? lastError.message
              : "对话失败，网络连接中断，已保留已生成的回复",
          );
          clearStreamingState();
          setCurrentTrace(null);
          setIsStreaming(false);
          abortControllerRef.current = null;
        }
      }
    },
    [persistConversation, flushTraceState, clearStreamingState, scheduleStreamingFlush],
  );

  const stopStreaming = useCallback(() => {
    // 2026-11-03 后台持久化：标记为用户主动停止（前端落库部分内容），
    // 并通过 /api/chat/stop 显式停止服务端后台生成（fetch abort 在解耦模式下
    // 只切断响应通道，不再中止上游 LLM/工具循环）。
    intentionalStopRef.current = true;
    const bgRunId = bgRunIdRef.current;
    if (bgRunId) {
      bgRunIdRef.current = null;
      void fetch("/api/chat/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: bgRunId }),
      }).catch(() => {});
    }
    // P1-16: 清理重连退避定时器，主动放行 waitForReconnect 的 await
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (reconnectResolveRef.current) {
      reconnectResolveRef.current();
      reconnectResolveRef.current = null;
    }
    // P1-16: 清理轮询降级定时器
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    setReconnectStatus("idle");
    abortControllerRef.current?.abort();
    // 修复：直接复位 isStreaming，不依赖 abort 触发的 fetch finally。
    // 否则 abort 时若 fetch 已自然结束 / 存在竞态，isStreaming 会永久卡 true，
    // 导致发送按钮一直显示"停止"、combinedIsStreaming 卡死，所有输入"石沉大海"。
    setIsStreaming(false);
    isStreamingRef.current = false;
    clearStreamingState();
    setCurrentTrace(null);
  }, []);

  const clearMessages = useCallback(() => {
    setMessages([]);
    messagesRef.current = [];
    isStreamingRef.current = false;
    // PR-1.5：清空对话时一并收起体检卡片
    setConfigDoctorReport(null);
    // 清空 trace 节流状态，取消挂起的 RAF
    rafScheduledRef.current = false;
    traceRef.current = null;
    clearStreamingState();
    setCurrentTrace(null);
    setError(null);
    // 关键修复：等待 in-flight persist 完成后再重置 ref，防止 persist 读到被清空的 ref 写入失败
    // 若 persist 正在跑且已创建会话，清空 ref 会让后续 addMessage 读到 null → 失败入队 → 孤会话
    // 策略：先标记 ref 为 null（新对话语义），persist 内部已捕获的 conversationId 仍可用（闭包持有）
    conversationIdRef.current = null;
    setConversationId(null);
    // P1-16: 清理重连与轮询定时器，重置重连状态
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (reconnectResolveRef.current) {
      reconnectResolveRef.current();
      reconnectResolveRef.current = null;
    }
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    reconnectCountRef.current = 0;
    serverErrorRef.current = null;
    setReconnectStatus("idle");
  }, [clearStreamingState]);

  /**
   * 从数据库加载历史对话（含重试）
   * —— 用于 /recent → /new?load= 跳转恢复会话
   *
   * 重试策略说明（CLAUDE.md §11.5 / §14 反模式 12）：
   * - dev 模式 Turbopack 冷编译会让首请求返回 HTML 500 错误页（被 apiFetch 标记 isNonJson=true）
   * - 若对该错误继续 2 次快速重试，会同时触发多次冷编译请求叠加，把雪崩放大
   * - 因此：isNonJson 错误视为"编译中"，立即放弃重试，单次失败就降级；其他错误保留 2 次重试
   */
  const loadConversation = useCallback(async (conversationId: string, currentProjectId?: string) => {    setError(null);
    const MAX_RETRIES = 2;
    let lastErr: unknown;
    let isColdCompile = false;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const data = await apiClient.getConversation(conversationId);
        const conv = (data as { conversation: { id: string; projectId?: string | null; messages: Array<{ id: string; role: string; content: string; createdAt: string; trace?: unknown; taskId?: string | null; workflowRunId?: string | null; traceId?: string | null }> } }).conversation;
        if (!conv?.messages) return;

        const loaded: Message[] = conv.messages.map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content: m.content,
          timestamp: new Date(m.createdAt),
          trace: m.trace || undefined,
          // P0-M11：回放时拉取 message 级任务关联，让任务执行/推理溯源面板能拉到真实数据
          taskId: m.taskId ?? null,
          workflowRunId: m.workflowRunId ?? null,
          traceId: m.traceId ?? null,
          // 2026-10-15 项目多用户协作：多发送者归属回放
          senderUserId: (m as { senderUserId?: string | null }).senderUserId ?? null,
          senderAgentId: (m as { senderAgentId?: string | null }).senderAgentId ?? null,
          senderName: (m as { senderName?: string | null }).senderName ?? null,
        }));
        setMessages(loaded);
        clearStreamingState();
        conversationIdRef.current = conv.id;
        setConversationId(conv.id);
        // 2026-11-05【+】失效修复：通知调用方会话已挂载（多话题工作区据此回填
        // topic.conversationId + 命名标签，防重护栏不再误判为空话题）
        onConversationLoadedRef.current?.(conv.id, conv.messages);

        // 如果传入了项目空间 ID，且当前对话尚未关联该项目，则执行“自动转存”并刷新
        if (currentProjectId && conv.projectId !== currentProjectId) {
          try {
            await apiClient.updateConversation(conv.id, { projectId: currentProjectId });
            window.dispatchEvent(new CustomEvent("conversation-saved"));
          } catch (updateErr) {
            console.error("[useChat] 自动转存会话到项目失败:", updateErr);
          }
        }

        return; // 成功，退出
      } catch (err) {
        lastErr = err;
        // 编译中错误不再重试，避免叠加雪崩
        if (err && typeof err === "object" && (err as { isNonJson?: boolean }).isNonJson) {
          isColdCompile = true;
          break;
        }
        if (attempt < MAX_RETRIES) {
          // 等待后重试（300ms 快速重试，减少导航等待感）
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    }

    // dev 冷编译错误给出更友好的提示，引导用户刷新重试
    if (isColdCompile) {
      toast.error("加载对话失败", {
        description: "服务端正在编译（dev 模式首次访问），请稍候或刷新页面重试",
      });
    } else {
      toast.error("加载对话失败", {
        description: lastErr instanceof Error ? lastErr.message : "请稍后重试",
      });
    }
  }, [clearStreamingState]);

  /**
   * Persist a user turn without creating an assistant placeholder.
   * Long-running actions (deep research) own their temporary progress UI and
   * append the final result only when a terminal state is known.
   */
  /**
   * 2026-10-16 聊天蜂群：确保当前会话存在（无则按标题创建并接管 refs/state），返回会话 ID。
   * 供蜂群等「先落用户消息、再把后台产物写入同一会话」的流程使用；additive，不影响既有路径。
   */
  const ensureConversation = useCallback(
    async (title: string) => {
      if (conversationIdRef.current) return conversationIdRef.current;
      const result = await apiClient.createConversation(
        truncateTitle(title),
        undefined,
        undefined,
        projectIdRef.current || undefined,
      );
      conversationIdRef.current = result.conversation.id;
      setConversationId(result.conversation.id);
      return result.conversation.id;
    },
    [],
  );

  const addUserMessage = useCallback(
    async (content: string) => {
      const safeContent = content.trim();
      if (!safeContent) return null;

      const userMessage: Message = {
        id: genMessageId(),
        role: "user",
        content: safeContent,
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, userMessage]);

      try {
        if (!conversationIdRef.current) {
          const result = await apiClient.createConversation(
            truncateTitle(safeContent),
            safeContent,
            undefined,
            projectIdRef.current || undefined,
          );
          conversationIdRef.current = result.conversation.id;
          setConversationId(result.conversation.id);
        } else {
          await apiClient.addMessage(
            conversationIdRef.current,
            "user",
            safeContent,
            undefined,
            { taskId: null, workflowRunId: null, traceId: null },
          );
        }
        await flush().catch(() => {});
        window.dispatchEvent(new CustomEvent("conversation-saved"));
      } catch (err) {
        console.error("[useChat] addUserMessage 持久化失败", err);
      }

      return userMessage;
    },
    [flush],
  );

  const addAssistantMessage = useCallback(
    async (content: string, userContent?: string) => {
      // Phase UX-7.4 修复：若提供 userContent，先推送 user message 再推送 assistant message
      // 之前只推送 assistant message，导致 user 气泡不显示，UI 上只有孤立的 AI 回复
      if (userContent) {
        const userMessage: Message = {
          id: genMessageId(),
          role: "user",
          content: userContent.trim(),
          timestamp: new Date(),
        };
        setMessages((prev) => [...prev, userMessage]);
      }
      const assistantMessage: Message = {
        id: genMessageId(),
        role: "assistant",
        content,
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, assistantMessage]);
      if (userContent) {
        void persistConversation(userContent, content);
      } else if (conversationIdRef.current) {
        // 修复（深度研究报告丢失 bug）：当未提供 userContent 但已存在会话时，
        // 仅追加 assistant 消息到现有会话。
        // 之前此处不持久化，导致深度研究最终报告只活在 React state，
        // 用户刷新页面或从【最近】列表返回查找时报告永久丢失。
        // 典型场景：handleUpgradeToDeepResearch 拿到 synthesis 后调用
        //   addAssistantMessage(report) —— user 消息已在进度阶段持久化。
        //
        // 关键：必须 await 持久化完成再返回，否则调用方立刻刷新页面会导致
        // 进行中的 fetch 被中止（"Failed to fetch"），报告仍然丢失。
        const convId = conversationIdRef.current;
        const safeContent = content || "（空）";
        try {
          await apiClient.addMessage(
            convId,
            "assistant",
            safeContent,
            undefined,
            { taskId: null, workflowRunId: null, traceId: null },
          );
          await flush().catch(() => {});
          window.dispatchEvent(new CustomEvent("conversation-saved"));
        } catch (err) {
          console.error("[useChat] addAssistantMessage 追加持久化失败", err);
        }
      } else if (content?.trim()) {
        // 根治（深度研究报告丢失 bug）：无 userContent 且当前尚无任何会话时，
        // 也必须自建会话后再落库，绝不能静默丢弃。
        // 此前当深度研究报告到达时 conversationIdRef 为 null（例如长研究中
        // 会话被清空/重置，或研究起始的用户消息未被持久化到同一活跃会话），
        // 报告只写入 React state、不写库；随后用户"继续沟通"创建新会话，
        // 只保存了最后对话，完整报告永久消失。
        // 这里用原子 importConversation 单条 assistant 消息自建会话，保证报告必达。
        const safeContent = content || "（空）";
        try {
          const result = await apiClient.importConversation(
            truncateTitle(content),
            [
              {
                role: "assistant",
                content: safeContent,
                taskId: null,
                workflowRunId: null,
                traceId: null,
              },
            ],
            projectIdRef.current || undefined,
          );
          conversationIdRef.current = result.conversation.id;
          setConversationId(result.conversation.id);
          await flush().catch(() => {});
          window.dispatchEvent(new CustomEvent("conversation-saved"));
        } catch (err) {
          console.error("[useChat] addAssistantMessage 新建会话持久化失败", err);
        }
      }
      return assistantMessage;
    },
    [persistConversation, flush],
  );

  /**
   * 2026-10-15 项目多用户协作：合并外部消息（讨论发言 / 其他成员消息，轮询或推送获得）
   * —— 按 id 去重，仅追加本地不存在的新消息，不干扰流式状态。
   */
  const appendExternalMessages = useCallback(
    (incoming: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt: string; senderUserId?: string | null; senderAgentId?: string | null; senderName?: string | null }>) => {
      if (!incoming.length) return;
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = incoming
          .filter((m) => !known.has(m.id))
          .map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            timestamp: new Date(m.createdAt),
            senderUserId: m.senderUserId ?? null,
            senderAgentId: m.senderAgentId ?? null,
            senderName: m.senderName ?? null,
          }));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
    },
    [],
  );

  /**
   * 2026-10-15 项目讨论流式展示：新发言以打字机效果逐字展开（前端流式动画，
   * 内容仍为服务端完整文本；复盘时从会话历史加载完整消息不受影响）。
   * 确保 message 存在（空内容入场）后按步长渐进填充，长消息总时长约 4.5s 封顶。
   */
  const revealTimersRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());
  const revealMessage = useCallback(
    (msg: { id: string; role: "user" | "assistant"; content: string; createdAt: string; senderUserId?: string | null; senderAgentId?: string | null; senderName?: string | null }) => {
      if (!msg.id) return;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, {
        id: msg.id,
        role: msg.role,
        content: "",
        timestamp: new Date(msg.createdAt),
        senderUserId: msg.senderUserId ?? null,
        senderAgentId: msg.senderAgentId ?? null,
        senderName: msg.senderName ?? null,
      }]));
      const timers = revealTimersRef.current;
      const prevTimer = timers.get(msg.id);
      if (prevTimer) clearInterval(prevTimer);
      const total = msg.content.length;
      if (total === 0) return;
      let pos = 0;
      const step = Math.max(1, Math.ceil(total / 150)); // ~150 tick 封顶，30ms/tick ≈ 4.5s
      const timer = setInterval(() => {
        pos = Math.min(total, pos + step);
        const slice = msg.content.slice(0, pos);
        setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, content: slice } : m)));
        if (pos >= total) {
          clearInterval(timer);
          timers.delete(msg.id);
        }
      }, 30);
      timers.set(msg.id, timer);
    },
    [],
  );

  // 卸载时清理打字机定时器
  useEffect(() => {
    const timers = revealTimersRef.current;
    return () => {
      for (const t of timers.values()) clearInterval(t);
      timers.clear();
    };
  }, []);

  return {
    messages,
    setMessages,
    isStreaming,
    streamingContent,
    /** 流式推理过程（reasoning_content），供 ThinkingBlock 折叠展示 */
    streamingReasoning,
    /**
     * 装配阶段进度（2026-11-05）：终稿装配（模板拼接/视觉自检/回炉修复）当前阶段，
     * 由 SSE {type:"progress"} 帧驱动。UI 应在流式气泡中渲染动态状态行
     * （label + detail + 耗时），让用户区分「装配中」与「卡死」。null = 无装配阶段。
     */
    streamPhase,
    /** 实时执行阶段时间线（stage 帧驱动），供流式气泡渲染「分析/工具/成文」进度 */
    streamStages,
    error,
    sendMessage,
    stopStreaming,
    clearMessages,
    loadConversation,
    addUserMessage,
    addAssistantMessage,
    appendExternalMessages,
    revealMessage,
    /** 2026-10-16 聊天蜂群：确保会话存在并返回其 ID（无则创建） */
    ensureConversation,
    /** 当前持久化对话 ID（用于跨页面关联，如创建项目时链接对话） */
    conversationId,
    /** 本地待回放对话积压数（>0 表示有未同步的历史记录） */
    pendingCount,
    /** 手动触发回放（通常无需调用——挂载/网络恢复/每次保存成功自动触发） */
    flushPending: flush,
    currentTrace,
    /**
     * P1-16: SSE 流重连状态
     * - "idle": 正常（无流或流正常完成）
     * - "reconnecting": SSE 断流后正在指数退避重连（UI 应显示"正在重连..."）
     * - "fallback-polling": 重连耗尽，已降级到 HTTP 轮询工作流状态
     */
    reconnectStatus,
    /**
     * P1-7: Context Broker 资源拒绝通知
     * - null: 无拒绝（或尚未开始流）
     * - Array<{resourceClass, reasonCode}>: 部分项目资源因安全策略未进入模型上下文
     *
     * UI 应在非 null 时渲染 banner 提示，引导用户联系 Workspace OWNER
     */
    deniedResources,
    /**
     * PR-1.5：配置体检卡片数据
     * - null: 本轮未做体检
     * - ConfigDoctorCardData: 六域 finding 投影（已按角色裁剪 detailLevel）
     */
    configDoctorReport,
    /** 用户手动关闭体检卡片 */
    dismissConfigDoctorReport: () => setConfigDoctorReport(null),
  };
}
