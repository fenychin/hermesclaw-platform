"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { apiClient } from "@/lib/api-client";
import { parseSSEStream } from "@/lib/sse-parser";
import { truncateTitle } from "@/lib/utils";
import { toast } from "sonner";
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

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  trace?: unknown; // To store the reasoning trace object directly for display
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
  /**
   * P2-2.4 修复(2026-07-17): governance metadata 平面字段。
   * 由 deliverable 分支(L731-734)从 DeliverableResponseData.intent / 顶层字段写入,
   * 供 ResearchReportCardV2 的 ExistingExecutionTrace 消费(显示「信任/治理」条)。
   * 缺失值在 UI 层显示"未提供",绝不伪造。
   */
  automationLevel?: string | null;
  riskLevel?: string | null;
  actionType?: string | null;
  /**
   * A1 修复：真实交付状态，由 deliverable 分支或 B2 SSE 桥接写入。
   * 禁止硬编码"任务完成"——UI 必须由此字段驱动渲染。
   * - running：orchestrator 执行中（初始派发后的占位状态）
   * - completed：orchestrator 成功，reportId 已就绪
   * - failed：orchestrator 失败，errorMessage 填充
   * - partial：部分完成（质量裁定为 needs-review）
   * - pending：等待审批（L3 门禁）
   * - rolled_back：已回滚
   */
  deliveryStatus?: "pending" | "running" | "completed" | "failed" | "partial" | "rolled_back" | null;
  /** 报告 ID：orchestrator 完成后通过 SSE 事件回传，用于调 GET /api/search/reports/[id] 拉取正文 */
  reportId?: string | null;
  /** 错误信息：deliveryStatus='failed' 时填充，UI 展示给用户 */
  errorMessage?: string | null;
}

/**
 * B2: 从 GET /api/search/reports/[id] 拉取报告正文（带竞态重试）。
 * orchestrator emit run.completed 后，DB 写入可能延迟 ~200ms，需重试。
 * @returns { content, title } 或 null（重试耗尽 / 非 404 错误）
 */
export async function fetchReportContent(
  reportId: string,
  maxRetries = 3,
): Promise<{ content: string; title: string } | null> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const resp = await fetch(
        `/api/search/reports/${encodeURIComponent(reportId)}`,
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          title?: string;
          body?: { sections?: Array<{ bodyMarkdown?: string }> };
        };
        const sections = data?.body?.sections ?? [];
        const title = data?.title ?? "研究报告";
        const markdown = sections
          .map((s) => s?.bodyMarkdown ?? "")
          .filter(Boolean)
          .join("\n\n");
        return { content: markdown || title, title };
      }
      if (resp.status === 404) {
        // DB 写入延迟，等待重试
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return null;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return null;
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
export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [currentTrace, setCurrentTrace] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  /** 当前持久化对话 ID（ref 供回调闭包，state 供组件消费） */
  const conversationIdRef = useRef<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  /** 当前项目 ID（ref 供回调闭包，防持久化新建会话时上下文丢失） */
  const projectIdRef = useRef<string | null>(null);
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
  /** B2: 交付事件 SSE 桥接——监听 run.completed/run.failed */
  const deliveryEventSourceRef = useRef<EventSource | null>(null);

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
      // B2: 清理交付事件 SSE 桥接
      if (deliveryEventSourceRef.current) {
        deliveryEventSourceRef.current.close();
        deliveryEventSourceRef.current = null;
      }
    };
  }, []);

  /** B2: 交付事件 SSE 桥接——监听 run.completed/run.failed（ref 定义已移至 useRef 区域） */

  /**
   * B2: 订阅 /api/openclaw/events?workflowRunId=X，监听交付事件。
   * - run.completed → 调 fetchReportContent 拉取报告正文 → 更新占位 message（deliveryStatus='completed'）
   * - run.failed → 更新占位 message 为失败状态（deliveryStatus='failed'）
   * - SSE 错误 → 静默关闭，不改变 message 状态
   *
   * 这是"诚实交付"的核心链路：A1 删掉了"自动从后端拉取"的假话，
   * B2 补上了真正去拉取的实现。
   */
  const subscribeDeliveryEvents = useCallback(
    (workflowRunId: string, targetMessageId: string) => {
      if (typeof window === "undefined" || typeof EventSource === "undefined")
        return;
      // 清理之前的连接
      if (deliveryEventSourceRef.current) {
        deliveryEventSourceRef.current.close();
        deliveryEventSourceRef.current = null;
      }
      const url = `/api/openclaw/events?workflowRunId=${encodeURIComponent(workflowRunId)}`;
      const eventSource = new EventSource(url);
      deliveryEventSourceRef.current = eventSource;

      eventSource.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as {
            eventType?: string;
            workflowRunId?: string;
            payload?: { reportId?: string; error?: string };
          };
          // 双保险过滤
          if (data.workflowRunId && data.workflowRunId !== workflowRunId)
            return;

          if (
            data.eventType === "run.completed" &&
            data.payload?.reportId
          ) {
            eventSource.close();
            deliveryEventSourceRef.current = null;
            const reportId = data.payload.reportId;
            // 异步拉取报告正文（带竞态重试）
            void (async () => {
              const report = await fetchReportContent(reportId);
              if (!isMountedRef.current) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetMessageId
                    ? {
                        ...m,
                        content:
                          report?.content ??
                          "报告已生成，但暂时无法读取内容。",
                        deliveryStatus: "completed" as const,
                        reportId,
                        errorMessage: null,
                      }
                    : m,
                ),
              );
            })();
          } else if (data.eventType === "run.failed") {
            eventSource.close();
            deliveryEventSourceRef.current = null;
            const errMsg = data.payload?.error ?? "执行失败";
            if (!isMountedRef.current) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === targetMessageId
                  ? {
                      ...m,
                      deliveryStatus: "failed" as const,
                      errorMessage: errMsg,
                    }
                  : m,
              ),
            );
          }
        } catch {
          // 解析失败忽略，心跳帧不是 JSON
        }
      };

      eventSource.onerror = () => {
        // SSE 连接错误 → 静默关闭，不改变 message 状态
        // 依赖 startPollingFallback（已在 streamCompleted 分支处理）作为降级
        eventSource.close();
        deliveryEventSourceRef.current = null;
      };
    },
    [setMessages],
  );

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
    async (content: string, systemPrompt?: string, modelId?: string, taskId?: string, workflowRunId?: string, projectId?: string, frontendPrimary?: "search" | "deep_research", projectContext?: string, traceId?: string) => {
      if (!content.trim() || isStreamingRef.current) return;

      projectIdRef.current = projectId || null;

      const userMessage: Message = {
        id: Date.now().toString(),
        role: "user",
        content: content.trim(),
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, userMessage]);
      setIsStreaming(true);
      setStreamingContent("");
      setError(null);

      // P1-16: 重置重连状态（每次新对话开始时清零）
      reconnectCountRef.current = 0;
      serverErrorRef.current = null;
      setReconnectStatus("idle");

      abortControllerRef.current = new AbortController();

      let fullContent = "";
      let traceObj: unknown = undefined;
      // 使用对象包装避免 Turbopack 控制流分析将 let 误判为 const（闭包内赋值场景）
      const contentTypeRef: { current: MessageContentType | undefined } = { current: undefined };
      const finalContent = content.trim();

      // P1-16: 在 setMessages 触发 ref 同步前，先快照请求体 messages，保证重连重发时上下文一致
      // （messagesRef.current 在 setMessages 后会经 useEffect 更新，包含本次 user 消息，会导致重连重发时重复）
      const requestMessages = [
        ...messagesRef.current,
        { role: "user", content: finalContent },
      ].map((m) => ({ role: m.role, content: m.content }));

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
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: requestMessages,
            systemPrompt,
            modelId,
            taskId,
            workflowRunId,
            projectId,
            // SEARCH-P2-#102：透传 frontendPrimary 到 /api/chat
            frontendPrimary,
            // 项目空间上下文（项目指令/文件/技能/连接）
            projectContext,
            // Phase 1: 端到端 traceId
            traceId,
          }),
          signal: abortControllerRef.current!.signal,
        });

        if (!response.ok) {
          // CLAUDE.md §14.4：后端可能返回三段式错误 message / reason / nextStep
          // 优先使用业务语义文案，回退到 error 字段
          let serverMsg = `服务器错误 (${response.status})`;
          let nextStepHint = "";
          let responseTraceId = "";
          try {
            const errBody = (await response.json()) as {
              error?: string;
              message?: string;
              reason?: string;
              nextStep?: string;
              traceId?: string;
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
            // CHAT-P0-OBSERVABILITY：透传 traceId 到 error 字符串，
            // 让用户在失败时能看到追踪标识（原逻辑仅显示 status code + message）。
            if (errBody.traceId) {
              responseTraceId = ` · traceId: ${errBody.traceId}`;
            }
          } catch {
            // 响应非 JSON
          }
          // 4xx 客户端错误：不可通过重连恢复，标记为不可重试
          // 5xx 服务端错误：可能瞬时故障，允许重连
          const err = new Error(serverMsg + nextStepHint + responseTraceId);
          (err as { httpStatus?: number }).httpStatus = response.status;
          throw err;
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
          // CHAT-P0-OBSERVABILITY：JSON 但非 deliverable → 抛错而非静默按 SSE 解析。
          // HTTP 200 + application/json 但非 deliverable 形状，通常为后端错误响应包或
          // 代理拦截。原逻辑"兜底走流读取"会让 parseSSEStream 找不到 `data: ` 前缀，
          // fullContent 为空，最终创建空 assistant message（静默失败）。
          // 新逻辑：抛 nonRetryable 错误，让重连循环立即退出并落为明确失败状态。
          const jsonBody = (json && typeof json === "object" ? json : {}) as {
            error?: string;
            message?: string;
            traceId?: string;
          };
          const jsonMsg =
            jsonBody.message || jsonBody.error || "UNEXPECTED_JSON_RESPONSE";
          const jsonTraceIdSuffix = jsonBody.traceId
            ? ` · traceId: ${jsonBody.traceId}`
            : "";
          const err = new Error(`${jsonMsg}${jsonTraceIdSuffix}`);
          (err as { httpStatus?: number }).httpStatus = 200;
          (err as { nonRetryable?: boolean }).nonRetryable = true;
          (err as { contentType?: string }).contentType = "application/json";
          throw err;
        }

        if (!response.body) throw new Error("响应流为空");

        const reader = response.body.getReader();

        // 流已成功连接：重置重连计数与状态
        setReconnectStatus("idle");
        reconnectCountRef.current = 0;

        // 复用共享 SSE 解析器（替换手写 ReadableStream 读取）
        await parseSSEStream(reader, {
          onData: (json) => {
            // CHAT-P0-OBSERVABILITY：扩展 parsed 类型以包含 warning 帧的 code/message/traceId
            // 和 error 帧的结构化字段（type=error + error={code,message,traceId}）
            const parsed = json as {
              text?: string;
              type?: string;
              trace?: unknown;
              reasoning?: string;
              error?: unknown;
              contentType?: string;
              code?: string;
              message?: string;
              traceId?: string;
            };
            if (parsed.text) {
              fullContent += parsed.text;
              setStreamingContent(fullContent);
            } else if (parsed.reasoning) {
              const currentTraceObj = traceObj as Trace;
              if (currentTraceObj?.steps && currentTraceObj.steps.length > 0) {
                // 深拷贝确保触发 React 渲染
                const newTrace = JSON.parse(JSON.stringify(traceObj)) as Trace;
                // 将推理过程追加到最后一个步骤（模型推理与生成步骤）
                const lastStep = newTrace.steps![newTrace.steps!.length - 1];
                lastStep.reasoning = (lastStep.reasoning || "") + parsed.reasoning;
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
                newTrace.steps.forEach((newStep) => {
                  const oldStep = currentTraceObj.steps!.find(
                    (s) => s.id === newStep.id || s.type === newStep.type,
                  );
                  if (oldStep && oldStep.reasoning && !newStep.reasoning) {
                    newStep.reasoning = oldStep.reasoning;
                  }
                });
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
            } else if (parsed.type === "warning" && parsed.code) {
              // CHAT-P0-OBSERVABILITY：熔断器降级提示（不阻断 LLM 流）
              // 后端注入 warning 帧时 toast 提示用户，附 traceId 便于溯源。
              // 不设置 error 状态（LLM 流仍在继续，仅上下文被降级）。
              const warningMsg = parsed.message ?? "上下文安全降级";
              const warningTraceId = parsed.traceId
                ? ` · traceId: ${parsed.traceId}`
                : "";
              toast.warning(`${warningMsg}${warningTraceId}`);
            } else if (parsed.error) {
              // 服务端通过 SSE error 事件主动下发错误：标记后 abort，区别于用户主动中断，不触发重连
              // CHAT-P0-OBSERVABILITY 阻断项修复：支持结构化 error 对象 { code, message, traceId }，
              // 由 /api/chat 熔断器 tripped 时下发（CONTEXT_BLOCKED）。
              // 拼接为可读字符串后 setError，traceId 供用户溯源，不创建空 assistant message。
              let errMsg: string;
              if (typeof parsed.error === "string") {
                errMsg = parsed.error;
              } else if (
                parsed.error &&
                typeof parsed.error === "object" &&
                "message" in parsed.error &&
                typeof (parsed.error as { message?: unknown }).message === "string"
              ) {
                const errObj = parsed.error as {
                  code?: string;
                  message: string;
                  traceId?: string;
                };
                const traceIdSuffix = errObj.traceId
                  ? ` · traceId: ${errObj.traceId}`
                  : "";
                errMsg = `${errObj.message}${traceIdSuffix}`;
              } else {
                errMsg = JSON.stringify(parsed.error);
              }
              serverErrorRef.current = errMsg;
              setError(errMsg);
              abortControllerRef.current?.abort();
            }
          },
        });
        return { kind: "stream" }; // 流正常结束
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
        setStreamingContent(
          fullContent + "\n\n⚠️ 连接断开，已降级到轮询模式，正在获取任务状态...",
        );

        let pollCount = 0;

        const poll = async () => {
          if (!isMountedRef.current) return;

          // 超过最大轮询次数：放弃
          if (pollCount >= SSE_POLLING_MAX_ATTEMPTS) {
            if (pollingTimerRef.current) {
              clearInterval(pollingTimerRef.current);
              pollingTimerRef.current = null;
            }
            setReconnectStatus("idle");
            setError("网络连接中断，轮询超时，请重试");
            setStreamingContent("");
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
            setStreamingContent(`连接已降级到轮询模式（进度: ${progress}%）`);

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
                id: (Date.now() + 1).toString(),
                role: "assistant",
                content: finalContent,
                timestamp: new Date(),
                taskId: task ?? null,
                workflowRunId: workflowRunId ?? null,
                traceId: traceId ?? null,
              };
              setMessages((prev) => [...prev, assistantMessage]);
              void persistConversation(originalContent, finalContent, undefined, task, workflowRunId, traceId);
              setStreamingContent("");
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
          setStreamingContent(
            fullContent +
              `\n\n⚠️ 连接断开，正在重连...（${attempt}/${SSE_MAX_RECONNECT_ATTEMPTS}）`,
          );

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

          // 4xx 客户端错误或标记为不可重试：直接退出
          // CHAT-P0-OBSERVABILITY：新增 nonRetryable 判断，
          // 让 JSON 非 deliverable（HTTP 200 但 content-type 异常）也能立即退出重连循环，
          // 而非耗尽 6 次重连后才失败。
          const httpStatus = (err as { httpStatus?: number })?.httpStatus;
          const nonRetryable = (err as { nonRetryable?: boolean })?.nonRetryable;
          if (
            nonRetryable ||
            (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 500)
          ) {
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
            // eslint-disable-next-line no-console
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
        // A1 修复：禁止"自动从后端拉取"等不诚实文案。
        // deliverable 分支不创建 SSE 流，只设置 deliveryStatus='running' 占位。
        // 真实结果由 B2 阶段的 SSE 桥接（订阅 /api/openclaw/events）回写到新 assistant message。
        const statusLabel = deliverableData.status
          ? `（${deliverableData.status}）`
          : "";
        const actionLabel = actionType ? `（${actionType}）` : "";
        // MVP 急救：深度研究 deliverable 用自然人话占位文案，
        // 普通 deliverable 保持原文案「任务执行中（actionType）（status）。」
        // B2 阶段的 SSE 桥接（subscribeDeliveryEvents）仍按 run.completed/run.failed
        // 在同一 message.id 上回写最终报告正文或清晰失败原因，行为不变。
        const summaryText =
          actionType === "research.deliverable"
            ? "正在研究…"
            : `任务执行中${actionLabel}${statusLabel}。`;

        const assistantMessage: Message = {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: summaryText,
          timestamp: new Date(),
          contentType: "delivery-report",
          // 关键修复：把后端返回的真实 ID 写入 message 元数据
          taskId: derivedTaskId,
          workflowRunId: derivedWorkflowRunId,
          traceId: derivedTraceId,
          // P2-2.4: governance metadata 平面字段 — 供 ResearchReportCardV2 的 ExistingExecutionTrace 消费
          automationLevel: automationLevel ?? null,
          riskLevel: riskLevel ?? null,
          actionType: actionType ?? null,
          // A1：真实交付状态，由 A2 的 DeliveryReportCard 消费。
          // 初始为 running，B2 SSE 桥接收到 run.completed/run.failed 后更新。
          deliveryStatus: "running",
          reportId: null,
          errorMessage: null,
        };
        rafScheduledRef.current = false;
        traceRef.current = null;
        setMessages((prev) => [...prev, assistantMessage]);
        setStreamingContent("");
        setCurrentTrace(null);
        setReconnectStatus("idle");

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
        // B2: 启动 SSE 桥接，监听 run.completed/run.failed 事件。
        // 收到 run.completed → 调 GET /api/search/reports/[reportId] 拉取报告正文 → 更新此 message
        // 收到 run.failed → 更新此 message 为失败状态
        if (derivedWorkflowRunId) {
          subscribeDeliveryEvents(derivedWorkflowRunId, assistantMessage.id);
        }
      } else if (streamCompleted) {
        // CHAT-P0-OBSERVABILITY：空输出保护
        // SSE 流正常结束但未收到任何 delta（fullContent 为空）且无显式 contentType 时，
        // 不创建空 assistant message，落为明确失败状态。
        // 原逻辑直接创建 content="" 的 assistant message，用户看到"什么都没发生"。
        if (!fullContent && !contentTypeRef.current) {
          const traceIdSuffix = traceId ? ` · traceId: ${traceId}` : "";
          setError(`响应流为空（未收到任何 delta）${traceIdSuffix}`);
          setStreamingContent("");
          setCurrentTrace(null);
          setReconnectStatus("idle");
          setIsStreaming(false);
          abortControllerRef.current = null;
          serverErrorRef.current = null;
          return;
        }
        // 正常完成：设置 assistant 消息并持久化（与原逻辑一致）
        const assistantMessage: Message = {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: fullContent,
          timestamp: new Date(),
          trace: traceObj,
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
        setStreamingContent("");
        setCurrentTrace(null);
        setReconnectStatus("idle");

        // 对话完成后持久化到数据库（后台异步，不阻塞 UI）
        void persistConversation(content.trim(), fullContent, traceObj, taskId, workflowRunId, traceId);

        setIsStreaming(false);
        abortControllerRef.current = null;
      } else if (abortedByUser) {
        // 用户主动停止（AbortError）：持久化已接收的部分 AI 回复，避免丢失
        if (fullContent) {
          const partialMessage: Message = {
            id: (Date.now() + 1).toString(),
            role: "assistant",
            content: fullContent,
            timestamp: new Date(),
            trace: traceObj,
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
        setStreamingContent("");
        setCurrentTrace(null);
        setReconnectStatus("idle");

        // 若用户中断但服务端已下发 error，错误已在 onData 中 setError，此处不覆盖
        // CHAT-P0-OBSERVABILITY：附加 traceId 到 error 字符串
        if (!serverErrorRef.current && lastError && lastError instanceof Error && lastError.name !== "AbortError") {
          const traceIdSuffix = traceId ? ` · traceId: ${traceId}` : "";
          setError((lastError.message || "对话失败，请重试") + traceIdSuffix);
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
          // CHAT-P0-OBSERVABILITY：附加 traceId 到 error 字符串
          setReconnectStatus("idle");
          const traceIdSuffix = traceId ? ` · traceId: ${traceId}` : "";
          setError(
            (lastError instanceof Error
              ? lastError.message
              : "对话失败，网络连接中断") + traceIdSuffix,
          );
          setStreamingContent("");
          setCurrentTrace(null);
          setIsStreaming(false);
          abortControllerRef.current = null;
        }
      }
    },
    [persistConversation, flushTraceState, subscribeDeliveryEvents],
  );

  const stopStreaming = useCallback(() => {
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
  }, []);

  const clearMessages = useCallback(() => {
    setMessages([]);
    messagesRef.current = [];
    isStreamingRef.current = false;
    // 清空 trace 节流状态，取消挂起的 RAF
    rafScheduledRef.current = false;
    traceRef.current = null;
    setStreamingContent("");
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
    // B2: 清理交付事件 SSE 桥接
    if (deliveryEventSourceRef.current) {
      deliveryEventSourceRef.current.close();
      deliveryEventSourceRef.current = null;
    }
    reconnectCountRef.current = 0;
    serverErrorRef.current = null;
    setReconnectStatus("idle");
  }, []);

  /**
   * 从数据库加载历史对话（含重试）
   * —— 用于 /recent → /new?load= 跳转恢复会话
   *
   * 重试策略说明（CLAUDE.md §11.5 / §14 反模式 12）：
   * - dev 模式 Turbopack 冷编译会让首请求返回 HTML 500 错误页（被 apiFetch 标记 isNonJson=true）
   * - 若对该错误继续 2 次快速重试，会同时触发多次冷编译请求叠加，把雪崩放大
   * - 因此：isNonJson 错误视为"编译中"，立即放弃重试，单次失败就降级；其他错误保留 2 次重试
   */
  const loadConversation = useCallback(async (conversationId: string, currentProjectId?: string) => {
    setError(null);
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
        }));
        setMessages(loaded);
        setStreamingContent("");
        conversationIdRef.current = conv.id;
        setConversationId(conv.id);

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
  }, []);

  const sendWorkflowRun = useCallback(
    async (agentId: string, input: string) => {
      if (!input.trim() || isStreamingRef.current) return;

      const userMessage: Message = {
        id: Date.now().toString(),
        role: "user",
        content: input.trim(),
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, userMessage]);
      setIsStreaming(true);
      setStreamingContent("正在规划任务...");
      setError(null);
      setCurrentTrace(null);

      try {
        const response = await fetch("/api/workflow-runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agentId,
            input: input.trim(),
            idempotencyKey: `idem-${crypto.randomUUID()}`,
          }),
        });

        if (!response.ok) {
          let serverMsg = `启动工作流失败 (${response.status})`;
          try {
            const errBody = await response.json();
            if (errBody.error) serverMsg = errBody.error;
          } catch {}
          throw new Error(serverMsg);
        }

        const data = await response.json();
        const resData = data.data;
        if (!resData) throw new Error("启动工作流响应格式不正确");

        if (resData.status === "pending_approval") {
          setIsStreaming(false);
          setStreamingContent("");
          // 断点 F 修复：不再把 checkpointId 塞进 content 字符串
          // checkpointId 是执行事实，通过审计关联字段（workflowRunId）查询
          // content 只存用户可读的简短说明
          const wfRunId = resData.workflowRunId ?? null;
          const task = resData.taskId ?? null;
          const trace = resData.traceId ?? null;
          const assistantMessage: Message = {
            id: (Date.now() + 1).toString(),
            role: "assistant",
            content: "高危动作等待审批中",
            timestamp: new Date(),
            taskId: task,
            workflowRunId: wfRunId,
            traceId: trace,
          };
          setMessages((prev) => [...prev, assistantMessage]);
          // 透传审计关联字段（修复：之前只传 2 个参数导致审计字段丢失）
          void persistConversation(input.trim(), assistantMessage.content, undefined, task ?? undefined, wfRunId ?? undefined, trace ?? undefined);
          return;
        }

        const runId = resData.workflowRunId;
        if (!runId) throw new Error("未获取到工作流运行 ID");

        let completed = false;
        let pollCount = 0;
        const maxPolls = 180; // 3分钟

        while (!completed && pollCount < maxPolls) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          pollCount++;

          const statusRes = await fetch(`/api/workflow-runs/${runId}/status`);
          if (!statusRes.ok) continue;

          const statusData = await statusRes.json();
          const statusResult = statusData.data;
          if (!statusResult) continue;

          const status = statusResult.status;
          const progress = statusResult.progress;

          // 断点 D 修复：streamingContent 只存简短状态，不塞节点详情
          // 节点执行轨迹是执行事实，通过投影服务（workflowRunId）查询
          setStreamingContent(`正在执行工作流（进度: ${progress}%）`);

          if (status === "completed" || status === "failed" || status === "cancelled") {
            completed = true;
            setIsStreaming(false);
            setStreamingContent("");

            // 断点 E 修复：不再把节点 outputData JSON 塞进 content
            // content 只存简短状态说明，执行详情通过投影服务（workflowRunId）查询
            let finalContent = "工作流执行完成";
            if (status === "failed") {
              finalContent = `工作流执行失败: ${statusResult.errorMessage || "未知错误"}`;
            } else if (status === "cancelled") {
              finalContent = "工作流已被取消";
            }

            const assistantMessage: Message = {
              id: (Date.now() + 1).toString(),
              role: "assistant",
              content: finalContent,
              timestamp: new Date(),
              workflowRunId: runId,
            };
            setMessages((prev) => [...prev, assistantMessage]);
            // 透传审计关联字段（修复：之前只传 2 个参数导致审计字段丢失）
            void persistConversation(input.trim(), finalContent, undefined, undefined, runId, undefined);
          }
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "工作流执行失败");
        setIsStreaming(false);
        setStreamingContent("");
      }
    },
    [isStreamingRef, persistConversation]
  );

  const addAssistantMessage = useCallback(
    async (content: string, userContent?: string) => {
      const assistantMessage: Message = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content,
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, assistantMessage]);
      if (userContent) {
        void persistConversation(userContent, content);
      }
      return assistantMessage;
    },
    [persistConversation],
  );

  /**
   * MVP 急救：立即在消息流追加一条占位 assistant 消息（不持久化，供搜索/研究进度展示）。
   * 后续使用 updateAssistantMessage(messageId, { content }) 把同一气泡就地更新。
   * 不触发 SSE，不创建 abort controller。
   */
  const appendPendingAssistant = useCallback((content: string): string => {
    const messageId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const msg: Message = {
      id: messageId,
      role: "assistant",
      content,
      timestamp: new Date(),
      taskId: null,
      workflowRunId: null,
      traceId: null,
    };
    setMessages((prev) => [...prev, msg]);
    return messageId;
  }, []);

  /**
   * MVP 急救：就地更新已存在 assistant 消息的 content（仅修改 content，其他字段保留）。
   * 用于「正在搜索…」→ 最终回答/失败原因的同气泡切换。
   */
  const updateAssistantMessage = useCallback(
    (messageId: string, patch: { content?: string; errorMessage?: string | null; deliveryStatus?: Message["deliveryStatus"] }) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                ...(patch.content !== undefined ? { content: patch.content } : {}),
                ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
                ...(patch.deliveryStatus !== undefined ? { deliveryStatus: patch.deliveryStatus } : {}),
              }
            : m,
        ),
      );
    },
    [],
  );

  return {
    messages,
    setMessages,
    isStreaming,
    streamingContent,
    error,
    sendMessage,
    sendWorkflowRun,
    stopStreaming,
    clearMessages,
    loadConversation,
    addAssistantMessage,
    /** MVP 急救：立即插入一条 assistant 占位消息，返回其 id */
    appendPendingAssistant,
    /** MVP 急救：就地更新已存在 assistant 消息 */
    updateAssistantMessage,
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
  };
}
