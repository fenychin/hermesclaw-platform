import "server-only";

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

/**
 * 后台对话运行时注册表（服务端任务持久化，2026-11-03）
 *
 * 配合 @orrix/agent-os createSseResponse 的 background 模式：
 * - 生成与 HTTP 响应解耦，客户端断开（切路由/关标签）后对话在服务端继续直到完成；
 * - 每帧 tee 到本注册表，客户端可随时通过 /api/chat/background?runId= 轮询进度；
 * - 客户端中途断开时，完成后由服务端落库（用户消息 + assistant 回复），
 *   保证「最近对话」与跨会话回放完整；客户端全程在线则由前端 persistConversation
 *   正常落库，服务端跳过，避免双写。
 *
 * 作用域：进程内存（dev/单实例部署语义）。重启后运行中的后台流随进程终止，
 * 与长连接 SSE 的既有语义一致；已完成且已落库的对话不受影响。
 */

export type BackgroundChatStatus = "running" | "done" | "error" | "stopped";

export interface BackgroundChatRun {
  runId: string;
  workspaceId: string;
  userId: string | null;
  /** 触发本次对话的用户消息文本（服务端落库时使用） */
  userContent: string;
  status: BackgroundChatStatus;
  /** 累积正文（从 SSE text 帧解析） */
  content: string;
  /** 最近一次服务端错误帧文本（2026-11-05：终态无内容时供落库与轮询展示，不再静默） */
  lastError: string | null;
  /** 完成落库后的会话 ID（供客户端恢复加载） */
  conversationId: string | null;
  /** 响应通道是否仍连接（断开后由服务端负责落库） */
  clientConnected: boolean;
  startedAt: number;
  updatedAt: number;
  controller: AbortController;
}

const MAX_RUNS = 50;
const MAX_FRAMES = 4000;

// Next.js dev HMR 下 module 会被重复求值，用 globalThis 兜底单例
const globalStore = globalThis as unknown as {
  __backgroundChatRuns?: Map<string, BackgroundChatRun>;
};
const runs: Map<string, BackgroundChatRun> =
  globalStore.__backgroundChatRuns ?? new Map<string, BackgroundChatRun>();
globalStore.__backgroundChatRuns = runs;

function evictIfNeeded() {
  if (runs.size <= MAX_RUNS) return;
  // 优先淘汰已终态的最旧运行；全为 running 时不动（极端情况下允许超限）
  const terminal = [...runs.values()]
    .filter((r) => r.status !== "running")
    .sort((a, b) => a.startedAt - b.startedAt);
  for (const r of terminal) {
    if (runs.size <= MAX_RUNS) break;
    runs.delete(r.runId);
  }
}

export function registerBackgroundChatRun(params: {
  workspaceId: string;
  userId: string | null;
  userContent: string;
}): BackgroundChatRun {
  const run: BackgroundChatRun = {
    runId: `bg-${crypto.randomUUID()}`,
    workspaceId: params.workspaceId,
    userId: params.userId,
    userContent: params.userContent,
    status: "running",
    content: "",
    lastError: null,
    conversationId: null,
    clientConnected: true,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    controller: new AbortController(),
  };
  runs.set(run.runId, run);
  evictIfNeeded();
  return run;
}

/** 每帧回调：正文帧累积 + 存状态（帧本身不长期保留，仅正文；重放走轮询 content 增量） */
export function appendBackgroundFrame(runId: string, frame: string): void {
  const run = runs.get(runId);
  if (!run || run.status !== "running") return;
  if (frame.startsWith("data: ") && !frame.includes("[DONE]")) {
    try {
      const payload = JSON.parse(frame.slice(6)) as { text?: string; error?: string; type?: string };
      // 终稿内容替换帧（2026-11-04）：kernel transformFinalContent 下发的终稿覆盖累积正文，
      // 保证后台断连落库的内容与前端一致（如 PPT slides-only 拼接 guizang 模板后的完整 HTML）
      if (payload.type === "content" && typeof payload.text === "string") {
        run.content = payload.text;
        run.updatedAt = Date.now();
        return;
      }
      if (typeof payload.text === "string") run.content += payload.text;
      if (payload.error) {
        // 2026-11-05：错误文本始终记录（终态无内容时落库与轮询展示用），
        // 不再只翻转 status 丢掉原因——「后台任务未产出内容」排障全靠猜的日子结束
        run.lastError = typeof payload.error === "string" ? payload.error.slice(0, 300) : JSON.stringify(payload.error).slice(0, 300);
        if (run.content.length === 0) run.status = "error";
      }
    } catch {
      // 非正文帧忽略
    }
  }
  run.updatedAt = Date.now();
}

/** 客户端断开（响应通道 cancel / signal abort） */
export function markBackgroundClientGone(runId: string): void {
  const run = runs.get(runId);
  if (run) run.clientConnected = false;
}

/** 用户主动停止（UI 停止按钮 → /api/chat/stop） */
export function stopBackgroundChatRun(runId: string): boolean {
  const run = runs.get(runId);
  if (!run) return false;
  if (run.status === "running") {
    run.status = "stopped";
    run.controller.abort();
    run.updatedAt = Date.now();
  }
  return true;
}

export function getBackgroundChatRun(runId: string): BackgroundChatRun | undefined {
  return runs.get(runId);
}

export function getRunningRunByConversation(conversationId: string): BackgroundChatRun | undefined {
  return [...runs.values()].find(
    (r) => r.conversationId === conversationId && r.status === "running",
  );
}

/**
 * 生成结束回调（由 createSseResponse background.onFinish 触发）。
 *
 * 落库策略：
 * - status=stopped（用户主动停止）→ 前端 aborted 分支已落库部分内容，服务端跳过；
 * - clientConnected=true → 前端 persistConversation 正常落库，服务端跳过；
 * - 其余（客户端中途切路由/断开）→ 服务端创建会话并写入 user + assistant 消息。
 *
 * 防双写竞态：停止请求与 finalize 可能同时到达，先延迟 800ms 再复查 status，
 * 若期间变为 stopped 则认为前端已落库，跳过。
 */
export async function finalizeBackgroundChatRun(
  runId: string,
  info: { content: string; clientConnected: boolean },
): Promise<void> {
  const run = runs.get(runId);
  if (!run) return;
  run.clientConnected = info.clientConnected;
  if (info.content) run.content = info.content;
  run.updatedAt = Date.now();

  if (run.status === "running") run.status = "done";

  // 2026-11-05：终态无正文但有错误（上游 429 / idle 看门狗 / 上游异常）→ 以失败说明落库，
  // 会话历史诚实可溯，不再静默消失（此前空内容直接跳过，用户侧只见「后台任务未产出内容」无从排查）
  const failureNote = run.content.trim().length === 0 && run.lastError
    ? `（任务失败：${run.lastError}）`
    : null;

  const shouldPersist =
    run.status !== "stopped" &&
    !run.clientConnected &&
    (run.content.trim().length > 0 || failureNote !== null);
  if (!shouldPersist) return;

  // 竞态缓冲：给 /api/chat/stop 一个到达窗口
  await new Promise((r) => setTimeout(r, 800));
  if (runs.get(runId)?.status === "stopped") return;
  if (runs.get(runId)?.conversationId) return; // 已落库

  try {
    const conversationId = crypto.randomUUID();
    await prisma.conversation.create({
      data: {
        id: conversationId,
        workspaceId: run.workspaceId,
        userId: run.userId,
        title: run.userContent.slice(0, 30) || "后台对话",
        messages: {
          create: [
            {
              id: crypto.randomUUID(),
              workspaceId: run.workspaceId,
              role: "user",
              content: run.userContent,
              senderUserId: run.userId,
            },
            {
              id: crypto.randomUUID(),
              workspaceId: run.workspaceId,
              role: "assistant",
              content: failureNote ?? run.content,
            },
          ],
        },
      },
    });
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
    run.conversationId = conversationId;
    logger.info("[background-chat] 后台对话完成并落库", {
      runId,
      conversationId,
      workspaceId: run.workspaceId,
      contentLength: run.content.length,
    });
  } catch (err) {
    logger.error("[background-chat] 后台对话落库失败", {
      runId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** 状态查询结果（脱敏视图） */
export function backgroundRunView(run: BackgroundChatRun) {
  return {
    runId: run.runId,
    status: run.status,
    content: run.content,
    lastError: run.lastError,
    userContent: run.userContent,
    conversationId: run.conversationId,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}
