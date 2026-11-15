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
 *
 * 跨路由存活（2026-11-03 新对话闭环修复）：
 * 旧实现 EventSource 与 live state 均寄生在组件实例上——用户在研究进行中点侧边栏
 * 【新对话】/【空间】等跳走再回来，组件卸载清理会关闭 SSE、丢弃 live 状态；研究在
 * Python 运行注册表里照常跑完，但 aggregator_done 的报告无人接收，永远丢失。
 * 现改为模块级单例会话：EventSource / 状态 / runKey 挂在模块作用域，组件挂载时订阅、
 * 卸载时仅摘除订阅；研究结果若在无人订阅时到达，暂存 pendingResult，下次挂载
 * reattach() 时补投递（报告不丢，搜索配额不白烧）。
 */

"use client";

import { useCallback, useEffect, useState } from "react";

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

/** 带研究主题的结果（reattach 补投递时组装报告需要主题词） */
type TopicResult = DeepResearchResult & { topic: string };

// ─── 模块级单例会话：跨路由存活的研究状态 ───────────────────────────────

interface _ResearchSession {
  es: EventSource | null;
  timer: number | null;
  runKey: string;
  topic: string;
  state: DeepResearchLiveState;
  /** 报告投递出口（由当前挂载组件提供；研究完成时若无人挂载则暂存 pendingResult） */
  resultSink: ((r: TopicResult) => void) | null;
  pendingResult: TopicResult | null;
}

let _session: _ResearchSession | null = null;

/** 监听器集合提升到模块级（2026-11-03 首屏静默修复）：
 *  此前 listeners 挂在 _session 里，而订阅 effect 在 _session 为 null（首次研究前）
 *  时直接 return——监听器永远没登记；start() 创建会话时 listeners 是空 Set，
 *  _notify() 无人接收，live state 永远停在 idle，卡片永不渲染
 *  （表现为：气泡发出后界面全静默，SSE 在后台烧配额）。 */
const _listeners = new Set<(s: DeepResearchLiveState) => void>();

function _notify(): void {
  if (!_session) return;
  for (const l of _listeners) l(_session.state);
}

function _updateState(
  updater: (prev: DeepResearchLiveState) => DeepResearchLiveState,
): void {
  if (!_session) return;
  _session.state = updater(_session.state);
  _notify();
}

function _stopClock(): void {
  if (_session?.timer !== null && _session?.timer !== undefined) {
    window.clearInterval(_session.timer);
    _session.timer = null;
  }
}

/** 终态收尾：停表 + 关闭连接（会话保留，供后续挂载读取终态） */
function _finish(
  status: Exclude<DeepResearchStatus, "idle" | "running" | "synth">,
  error?: string | null,
): void {
  _stopClock();
  _session?.es?.close();
  if (_session) _session.es = null;
  _updateState((prev) => ({
    ...prev,
    status,
    error: error ?? prev.error,
    elapsedMs: prev.startedAt ? Date.now() - prev.startedAt : prev.elapsedMs,
  }));
}

/** 投递研究结果：有人订阅则直接投，否则暂存等 reattach 补投 */
function _deliverResult(result: TopicResult): void {
  if (!_session) return;
  if (_session.resultSink) {
    _session.resultSink(result);
  } else {
    _session.pendingResult = result;
  }
}

/** 启动一次研究（模块级，独立于组件生命周期） */
function _startResearch(
  query: string,
  modelId?: string | undefined,
  onResult?: (r: DeepResearchResult) => void,
  skillIds?: string[] | undefined,
): void {
  // 已有进行中的研究：换主题才重启；同主题仅重绑报告出口（防止重复烧配额）
  if (_session && (_session.state.status === "running" || _session.state.status === "synth")) {
    _session.resultSink = onResult ? (r) => onResult(r) : null;
    if (_session.topic === query) return;
    _session.es?.close();
    _stopClock();
  }

  if (!_session) {
    _session = {
      es: null,
      timer: null,
      runKey: "",
      topic: query,
      state: IDLE,
      resultSink: null,
      pendingResult: null,
    };
  }
  _session.topic = query;
  _session.resultSink = onResult ? (r) => onResult(r) : null;
  _session.pendingResult = null;
  _session.runKey = `dr-${crypto.randomUUID()}`;
  const startedAt = Date.now();
  _session.state = {
    status: "running",
    phase: "planner",
    subQueryTotal: null,
    subQueryDone: 0,
    sources: [],
    elapsedMs: 0,
    error: null,
    startedAt,
  };
  _notify();
  _session.timer = window.setInterval(() => {
    _updateState((prev) => {
      if (prev.status !== "running" && prev.status !== "synth") return prev;
      return { ...prev, elapsedMs: Date.now() - startedAt };
    });
  }, 1000);

  const params = new URLSearchParams({ topic: query, answers: "[]" });
  if (modelId) params.set("model", modelId);
  params.set("run_key", _session.runKey);
  // 2026-11-03 挂载技能透传：代理服务端解析 SKILL.md → 注入 aggregator 报告风格
  const cleanedSkillIds = (skillIds ?? []).map((s) => s.trim()).filter(Boolean);
  if (cleanedSkillIds.length > 0) params.set("skill_ids", cleanedSkillIds.join(","));

  const es = new EventSource(`/api/search/research/stream?${params.toString()}`);
  _session.es = es;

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
        _updateState((prev) => ({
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
        _updateState((prev) => {
          if (prev.sources.some((s) => s.url === url)) return prev;
          const next = [...prev.sources, { url, title }];
          return { ...prev, sources: next.slice(-SOURCE_CAP) };
        });
        break;
      }
      case "sub_query_done": {
        _updateState((prev) => ({ ...prev, subQueryDone: prev.subQueryDone + 1 }));
        break;
      }
      case "aggregator_done": {
        const result: TopicResult = {
          topic: _session?.topic ?? query,
          synthesis: typeof d.synthesis === "string" ? d.synthesis : "",
          sourceUrls: Array.isArray(d.source_urls) ? (d.source_urls as string[]) : [],
          totalDurationMs:
            typeof d.total_duration_ms === "number" ? d.total_duration_ms : undefined,
        };
        _updateState((prev) => ({ ...prev, phase: "aggregator", status: "synth" }));
        _deliverResult(result);
        break;
      }
      case "done": {
        _finish("done");
        break;
      }
      case "error": {
        const msg = typeof d.message === "string" ? d.message : "深度研究失败";
        _finish("error", msg);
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
      _finish("error", "深度研究服务连接失败：研究服务未启动或不可达，请启动后重试。");
    }
  };
}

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
  // 初始值直接取单例当前态：跳走再回来时进度/来源列表无缝恢复
  const [live, setLive] = useState<DeepResearchLiveState>(_session?.state ?? IDLE);

  // 挂载即订阅单例；卸载仅摘除订阅（绝不关 ES —— 研究跨路由继续）。
  // 2026-11-03 首屏静默修复：无条件注册到模块级 _listeners——此前挂在 _session 里
  // 且 _session 为 null（首次研究前）时 early return，监听器永不登记，start() 后
  // _notify() 无人接收，live state 永远 idle，卡片永不渲染。
  useEffect(() => {
    const listener = (s: DeepResearchLiveState) => setLive({ ...s });
    _listeners.add(listener);
    if (_session) setLive({ ..._session.state });
    return () => {
      _listeners.delete(listener);
    };
  }, []);

  const start = useCallback(
    (
      query: string,
      modelId?: string | undefined,
      onResult?: (r: DeepResearchResult) => void,
      skillIds?: string[] | undefined,
    ) => {
      _startResearch(query, modelId, onResult, skillIds);
    },
    [],
  );

  /**
   * 重新挂载报告出口：挂载组件调用后，研究完成时报告投递到当前组件；
   * 若研究在无人订阅期间已完成（pendingResult 暂存），立即补投。
   */
  const reattach = useCallback((onResult: (r: TopicResult) => void) => {
    if (!_session) return;
    _session.resultSink = onResult;
    if (_session.pendingResult) {
      const pending = _session.pendingResult;
      _session.pendingResult = null;
      onResult(pending);
    }
  }, []);

  const cancel = useCallback(() => {
    if (_session && (_session.state.status === "running" || _session.state.status === "synth")) {
      const runKey = _session.runKey;
      _finish("cancelled", null);
      // 2026-11-03：同步取消 Python 侧生产者任务（此前仅关 SSE 连接，研究照常
      // 跑完全局预算白烧搜索配额）。fire-and-forget：服务端取消失败不影响本地取消。
      void fetch("/api/search/research/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_key: runKey }),
        keepalive: true,
      }).catch(() => {});
    }
  }, []);

  return { live, start, cancel, reattach };
}
