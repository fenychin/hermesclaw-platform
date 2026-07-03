"use client";

/**
 * useSearchStatus —— 联网搜索任务状态轮询 hook
 *
 * 设计要点：
 * - 沿用 apps/web/src/app/api/search/status/[id]/route.ts 的 successResponse 包装
 * - 终态判定：executionStatus === "completed" | "failed" | "cancelled" 时停止
 * - 轮询策略：3s 间隔（高频但不至于压垮），最多 60s 后放弃并返回 timeout
 * - 资源清理：unmount 或 taskId 变化时 AbortController + clearTimeout（避免 §11.7 #3 反模式）
 * - 不引入新依赖：仅用 fetch + setTimeout
 *
 * 为什么不做指数退避：搜索任务通常在 5-30s 内完成，3s 间隔
 * 与执行时长同量级，指数退避反而把最后一公里拖到 30s+。
 */

import { useEffect, useRef, useState } from "react";

const POLL_INTERVAL_MS = 3_000;
const MAX_DURATION_MS = 60_000;

export type SearchExecutionStatus =
  | "dispatched"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface SearchEvidencePackLinks {
  evidencePackId: string;
  apiUrl: string;
  sourceUrls: string[];
  generatedAt: Date | string;
  version: string;
}

export interface SearchStatusState {
  status: SearchExecutionStatus | "idle" | "polling" | "timeout";
  /** 已收集的源 URL 列表（来自 evidencePackLinks） */
  sourceUrls: string[];
  /** 风险等级：L1_low / L2_medium / L3_high / L4_critical */
  riskLevel: string | null;
  /** 任务 ID */
  taskId: string | null;
  /** 错误信息（派发失败 / 终态失败 / 网络错误 / 超时） */
  error: string | null;
  /** 审批入口（高风险时存在） */
  approvalCheckpointId: string | null;
}

const INITIAL: SearchStatusState = {
  status: "idle",
  sourceUrls: [],
  riskLevel: null,
  taskId: null,
  error: null,
  approvalCheckpointId: null,
};

const TERMINAL: ReadonlyArray<SearchExecutionStatus> = [
  "completed",
  "failed",
  "cancelled",
];

/**
 * 轮询搜索任务状态。
 * @param taskId 任务 ID（null 时 hook 处于 idle 态）
 */
export function useSearchStatus(taskId: string | null): SearchStatusState {
  const [state, setState] = useState<SearchStatusState>(INITIAL);
  const abortRef = useRef<AbortController | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // 1. taskId 为 null → 重置 idle
    if (!taskId) {
      setState(INITIAL);
      return;
    }

    // 2. taskId 变化时清掉旧资源（避免 §11.7 #3 反模式）
    abortRef.current?.abort();
    if (timeoutRef.current) clearTimeout(timeoutRef.current);

    const abortController = new AbortController();
    abortRef.current = abortController;

    setState({ ...INITIAL, taskId, status: "polling" });

    const startedAt = Date.now();
    let active = true;

    const poll = async () => {
      if (!active) return;
      // 3. 超时保护
      if (Date.now() - startedAt > MAX_DURATION_MS) {
        setState((s) => ({ ...s, status: "timeout", error: "等待搜索结果超时" }));
        return;
      }

      try {
        const res = await fetch(`/api/search/status/${encodeURIComponent(taskId)}`, {
          signal: abortController.signal,
        });
        if (!res.ok) {
          setState((s) => ({ ...s, status: "failed", error: `状态查询失败 (HTTP ${res.status})` }));
          return;
        }
        const json = (await res.json()) as {
          success: boolean;
          data?: {
            executionStatus: SearchExecutionStatus;
            riskLevel?: string;
            evidencePackLinks?: SearchEvidencePackLinks | null;
            approvals?: { checkpointId: string } | null;
          };
          error?: string;
        };
        if (!json.success || !json.data) {
          setState((s) => ({ ...s, status: "failed", error: json.error || "状态查询返回无效" }));
          return;
        }
        const d = json.data;
        const next: SearchStatusState = {
          status: d.executionStatus,
          sourceUrls: d.evidencePackLinks?.sourceUrls ?? [],
          riskLevel: d.riskLevel ?? null,
          taskId,
          error: null,
          approvalCheckpointId: d.approvals?.checkpointId ?? null,
        };
        setState(next);

        if (TERMINAL.includes(d.executionStatus)) {
          return; // 终态 → 停止轮询
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        const msg = err instanceof Error ? err.message : String(err);
        setState((s) => ({ ...s, status: "failed", error: `网络错误: ${msg}` }));
        return;
      }

      // 4. 继续轮询
      if (active) {
        timeoutRef.current = setTimeout(poll, POLL_INTERVAL_MS);
      }
    };

    // 启动首次拉取
    void poll();

    return () => {
      active = false;
      abortController.abort();
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, [taskId]);

  return state;
}
