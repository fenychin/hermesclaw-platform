/**
 * useDeepResearchStream —— 深度研究实时过程（SSE）消费 hook
 *
 * 背景：深度研究曾为阻塞式 POST，前端仅展示假阶段轮播（转圈+进度条），
 * 用户长时间看不到真实搜索/思考过程，容易以为卡死。
 *
 * 这里接入既有的 GPT Researcher SSE 过程流（/api/search/research/stream）：
 * 事件序：plan_ready → source_found (×N) → sub_query_done → aggregator_done → done / error
 * - plan_ready      携带子问题列表(sub_queries) → 进度分母
 * - source_found    携带 {url,title} → 实时展示命中的参考来源
 * - sub_query_done  推进子问题完成数
 * - aggregator_done 携带 {synthesis, source_urls, total_duration_ms} → 组装最终报告
 * - done / error    终态
 *
 * 断线自愈：EventSource 断线自动重连并携带 Last-Event-ID，Python 运行注册表回放续传，
 * 因此瞬时断线（readyState=CONNECTING）不主动关闭；仅连接永久失败（readyState=CLOSED，
 * 如 research-service 未启动时代理返回 502）才落 error 终态，避免无限转圈。
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { DeepResearchResult } from "@/lib/deep-research-report";

export type DeepResearchStatus =
  | "idle"
  | "running"
  | "synth"
  | "done"
  | "error"
  | "cancelled";

export type DeepResearchPhase = "planner" | "execution" | "aggregator";

export interface DeepResearchLiveSource {
  url: string;
  title: string;
}

export interface DeepResearchLiveState {
  status: DeepResearchStatus;
  phase: DeepResearchPhase;
  /** 子问题总数（plan_ready 到达后可知；之前为 null） */
  subQueryTotal: number | null;
  subQueryDone: number;
  sources: DeepResearchLiveSource[];
  elapsedMs: number;
  error: string | null;
  startedAt: number | null;
}

const IDLE: DeepResearchLiveState = {
  status: "idle",
  phase: "planner",
  subQueryTotal: null,
  subQueryDone: 0,
  sources: [],
  elapsedMs: 0,
  error: null,
  startedAt: null,
};

/** 来源展示/存储上限（防流式过程中无限增长） */
const SOURCE_CAP = 50;

/**
 * 由实时状态推导子问题进度（标签 + 百分比）。
 * 派生逻辑收敛于领域层：消费组件只取「结果」，无需了解 subQueryTotal/subQueryDone
 * 语义（避免消费端 Feature Envy）。
 */
export function subQueryProgressOf(live: DeepResearchLiveState): {
  label: string | null;
  pct: number;
} {
  const { subQueryTotal, subQueryDone } = live;
  const label =
    subQueryTotal !== null
      ? `${Math.min(subQueryDone, subQueryTotal)}/${subQueryTotal} 个子问题`
      : null;
  const pct =
    subQueryTotal && subQueryTotal > 0
      ? Math.min(100, Math.round((subQueryDone / subQueryTotal) * 100))
      : 0;
  return { label, pct };
}

export function useDeepResearchStream() {
  const esRef = useRef<EventSource | null>(null);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const [live, setLive] = useState<DeepResearchLiveState>(IDLE);

  const stopClock = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** 终态收尾：停表 + 关闭连接 */
  const finish = useCallback(
    (status: Exclude<DeepResearchStatus, "idle" | "running" | "synth">, error?: string | null) => {
      stopClock();
      esRef.current?.close();
      esRef.current = null;
      setLive((prev) => ({
        ...prev,
        status,
        error: error ?? prev.error,
        elapsedMs: startedAtRef.current ? Date.now() - startedAtRef.current : prev.elapsedMs,
      }));
    },
    [stopClock],
  );

  const cancel = useCallback(() => {
    finish("cancelled", null);
  }, [finish]);

  const start = useCallback(
    (query: string, modelId?: string | undefined, onResult?: (r: DeepResearchResult) => void) => {
      // 清理旧连接
      esRef.current?.close();
      stopClock();
      const runKey = `dr-${crypto.randomUUID()}`;
      const startedAt = Date.now();
      startedAtRef.current = startedAt;
      setLive({
        status: "running",
        phase: "planner",
        subQueryTotal: null,
        subQueryDone: 0,
        sources: [],
        elapsedMs: 0,
        error: null,
        startedAt,
      });
      timerRef.current = window.setInterval(() => {
        setLive((prev) => {
          if (prev.status !== "running" && prev.status !== "synth") return prev;
          return { ...prev, elapsedMs: Date.now() - startedAt };
        });
      }, 1000);

      const params = new URLSearchParams({ topic: query, answers: "[]" });
      if (modelId) params.set("model", modelId);
      params.set("run_key", runKey);

      const es = new EventSource(`/api/search/research/stream?${params.toString()}`);
      esRef.current = es;

      es.onmessage = (evt) => {
        let d: Record<string, unknown>;
        try {
          d = JSON.parse(evt.data) as Record<string, unknown>;
        } catch {
          return;
        }
        switch (d.event) {
          case "plan_ready": {
            const subs = Array.isArray(d.sub_queries) ? (d.sub_queries as unknown[]).length : null;
            setLive((prev) => ({
              ...prev,
              phase: "execution",
              subQueryTotal: subs === null ? prev.subQueryTotal : subs,
            }));
            break;
          }
          case "source_found": {
            const url = typeof d.url === "string" ? d.url : "";
            const title = typeof d.title === "string" ? d.title : url;
            if (!url) break;
            setLive((prev) => {
              if (prev.sources.some((s) => s.url === url)) return prev;
              const next = [...prev.sources, { url, title }];
              return { ...prev, sources: next.slice(-SOURCE_CAP) };
            });
            break;
          }
          case "sub_query_done": {
            setLive((prev) => ({ ...prev, subQueryDone: prev.subQueryDone + 1 }));
            break;
          }
          case "aggregator_done": {
            const result: DeepResearchResult = {
              synthesis: typeof d.synthesis === "string" ? d.synthesis : "",
              sourceUrls: Array.isArray(d.source_urls) ? (d.source_urls as string[]) : [],
              totalDurationMs:
                typeof d.total_duration_ms === "number" ? d.total_duration_ms : undefined,
            };
            setLive((prev) => ({ ...prev, phase: "aggregator", status: "synth" }));
            onResult?.(result);
            break;
          }
          case "done": {
            finish("done");
            break;
          }
          case "error": {
            const msg = typeof d.message === "string" ? d.message : "深度研究失败";
            finish("error", msg);
            break;
          }
          default:
            break;
        }
      };
      // onerror：EventSource 会自动重连（携带 Last-Event-ID，Python 续传不重跑）。
      // - readyState === CONNECTING：瞬时网络抖动，交由内建重连自愈，不终止会话；
      // - readyState === CLOSED：连接永久失败（如代理返回 502/504 非 200 响应，
      //   典型场景为 research-service 未启动），EventSource 不会重试 —— 必须显式
      //   落入 error 终态，否则 UI 会停留在「深度研究进行中」无限转圈。
      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) {
          finish("error", "深度研究服务连接失败：研究服务未启动或不可达，请启动后重试。");
        }
      };
    },
    [finish, stopClock],
  );

  // 卸载清理
  useEffect(() => {
    return () => {
      esRef.current?.close();
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, []);

  return { live, start, cancel };
}