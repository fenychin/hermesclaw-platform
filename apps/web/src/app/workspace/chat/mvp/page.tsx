"use client";

/**
 * MVP 投影页面（/workspace/chat/mvp）
 *
 * 7 项硬性要素（一次性显示）：
 *   1. TaskEnvelope / taskId            ← /summarize 返回 + TaskEnvelopeSchema 校验
 *   2. Hermes 任务决策（workflow + riskLevel + automationLevel） ← 同上
 *   3. OpenClaw ExecutionEvent 流        ← /events 返回 run.started / tool.call.* / run.completed|failed
 *   4. ActionReceipt（本地文本分析）     ← /summary 返回 + executionMode=local 强标识
 *   5. ExecutionSummary                  ← /summary 返回 finalStatus=completed|failed
 *   6. 审计 traceId                      ← /audit 返回 AuditLog 列表 + traceId 字段
 *   7. 失败时明确 failureReason          ← 顶部红色横幅
 *
 * 硬边界：
 *   - 不接真实 Gateway / Docker / PG / 邮件 / 文件系统 / 外部网络
 *   - 前端只读取 + 投影；不可执行任何后端逻辑
 *   - 审批状态默认 not_required；不扩展审批引擎
 */
import { useState } from "react";

interface MvpEnvelope {
  taskId: string;
  workflowRunId: string;
  actionType: string;
  automationLevel: string;
  riskLevel: string;
  workspaceId: string;
  industryId: string;
  agentId: string;
  version: string;
}

interface MvpIntent {
  decision: string;
  actionType: string;
  riskLevel: string;
  automationLevel: string;
  requiresApproval: boolean;
  rationale: string;
}

interface SummarizeResponse {
  ok: boolean;
  taskId?: string;
  workflowRunId?: string;
  traceId?: string;
  intent?: MvpIntent;
  envelope?: MvpEnvelope;
  outcome?: "success" | "failure";
  failureReason?: string | null;
  durationMs?: number;
  error?: { message?: string };
}

interface ExecutionEvent {
  eventId: string;
  eventType: string;
  status: string;
  timestamp: string;
  payload: Record<string, unknown>;
  runtimeId: string;
  version: string;
}

interface ActionReceipt {
  receiptId: string;
  connectorId: string;
  outcome: "success" | "failure";
  executedAt: string;
  durationMs?: number;
  errorCode?: string;
  failureReason?: string;
  response: Record<string, unknown>;
  version: string;
  idempotencyKey: string;
  traceId?: string;
}

interface ExecutionSummary {
  summaryId: string;
  finalStatus: "completed" | "failed" | "cancelled" | "partial";
  startedAt: string;
  completedAt: string;
  eventCount: number;
  receiptHashes: string[];
  error?: string;
  version: string;
}

interface AuditEntry {
  id: string;
  action: string;
  actor: string;
  targetType: string;
  targetId: string;
  detail: string | null;
  riskLevel: string | null;
  automationLevel: string | null;
  traceId: string | null;
  workflowRunId: string | null;
  status: string;
  triggeredBy: string;
  createdAt: string;
}

const SAMPLE_TEXT = `赫尔墨斯Claw 是面向外贸与运营场景的 AI 智能体平台。
用户提交请求后，Hermes 控制核先做意图分类与策略门禁，
然后把任务通过 TaskEnvelope 派发到 OpenClaw 执行运行时。
OpenClaw 在本地或远端运行连接器，发回 ExecutionEvent 与 ActionReceipt。
Hermes 汇总事件与回执生成 ExecutionSummary，并写入 AuditLog 留痕。
整个链路带 traceId，单点失败会立即把 failureReason 投到前端。`;

function StatusBadge({ value, tone }: { value: string; tone: "ok" | "warn" | "danger" | "muted" }) {
  const cls =
    tone === "ok"
      ? "bg-emerald-500/15 text-emerald-700 border-emerald-500/30"
      : tone === "warn"
      ? "bg-amber-500/15 text-amber-700 border-amber-500/30"
      : tone === "danger"
      ? "bg-rose-500/15 text-rose-700 border-rose-500/30"
      : "bg-muted text-muted-foreground border-border";
  return (
    <span className={`inline-block text-[11px] px-2 py-0.5 rounded-full border ${cls}`}>{value}</span>
  );
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card/40 p-4 space-y-3">
      <header className="space-y-0.5">
        <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </header>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Field({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className={mono ? "font-mono break-all" : "break-words"}>{value}</span>
    </div>
  );
}

export default function ChatMvpPage() {
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [summarize, setSummarize] = useState<SummarizeResponse | null>(null);
  const [events, setEvents] = useState<ExecutionEvent[] | null>(null);
  const [summary, setSummary] = useState<{
    summary: ExecutionSummary | null;
    receipt: ActionReceipt | null;
    status: string;
    failureReason: string | null;
  } | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [auditTrace, setAuditTrace] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    const text = input.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    setError(null);
    setSummarize(null);
    setEvents(null);
    setSummary(null);
    setAudit(null);
    setAuditTrace(null);

    try {
      const res = await fetch("/api/mvp/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json()) as SummarizeResponse;
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? `HTTP ${res.status}`);
        return;
      }
      setSummarize(json);
      if (!json.taskId || !json.traceId) {
        setError("API 返回缺少 taskId/traceId");
        return;
      }

      const [eventsRes, summaryRes] = await Promise.all([
        fetch(`/api/mvp/events?taskId=${encodeURIComponent(json.taskId)}`),
        fetch(`/api/mvp/summary?taskId=${encodeURIComponent(json.taskId)}`),
      ]);
      const eventsJson = await eventsRes.json();
      const summaryJson = await summaryRes.json();
      if (eventsJson.ok) setEvents(eventsJson.events ?? []);
      if (summaryJson.ok) {
        setSummary({
          summary: summaryJson.summary ?? null,
          receipt: summaryJson.receipt ?? null,
          status: summaryJson.status,
          failureReason: summaryJson.failureReason,
        });
      }

      const auditRes = await fetch(`/api/mvp/audit?traceId=${encodeURIComponent(json.traceId)}`);
      const auditJson = await auditRes.json();
      if (auditJson.ok) {
        setAudit(auditJson.entries ?? []);
        setAuditTrace(auditJson.traceId ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const envelope = summarize?.envelope;
  const intent = summarize?.intent;
  const finalOutcome = summarize?.outcome;
  const failureReason = summarize?.failureReason ?? summary?.failureReason ?? null;
  const isFailed = finalOutcome === "failure";

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-3xl mx-auto px-4 md:px-6 py-6 space-y-5">
        <header className="space-y-1">
          <h1 className="text-lg font-semibold">Chat MVP · 单任务演示</h1>
          <p className="text-xs text-muted-foreground">
            硬边界：本地 OpenClaw executor、无外部依赖、不接 Gateway/PG/Docker，审批固定 <code>not_required</code>。
          </p>
        </header>

        {/* 输入区 */}
        <Section title="输入" subtitle="用户提交的待总结文本">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="粘贴一段文本…"
            rows={6}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setInput(SAMPLE_TEXT)}
              className="text-xs px-3 py-1.5 rounded-md border border-border hover:bg-accent/50"
            >
              填入示例文本
            </button>
            <button
              type="button"
              disabled={submitting || !input.trim()}
              onClick={handleSubmit}
              className="text-sm px-4 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {submitting ? "运行中…" : "总结要点"}
            </button>
          </div>
          {error && (
            <div className="text-xs text-rose-600 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
              {error}
            </div>
          )}
        </Section>

        {/* 失败横幅（要素 7） */}
        {summarize && isFailed && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-1">
            <div className="text-sm font-semibold text-rose-700">任务执行失败</div>
            <div className="text-xs text-rose-700/90">
              failureReason:&nbsp;
              <span className="font-mono">{failureReason ?? "(无)"}</span>
            </div>
          </div>
        )}

        {/* 1 + 2：TaskEnvelope & Hermes 决策 */}
        {envelope && intent && (
          <Section
            title="① TaskEnvelope · Hermes 决策"
            subtitle="Hermes 控制核派发的任务封装 + 意图/策略决策"
          >
            <div className="grid grid-cols-2 gap-3">
              <Field label="taskId" value={envelope.taskId} mono />
              <Field label="workflowRunId" value={envelope.workflowRunId} mono />
              <Field label="actionType" value={envelope.actionType} mono />
              <Field
                label="automationLevel / riskLevel"
                value={
                  <span className="inline-flex gap-1">
                    <StatusBadge value={envelope.automationLevel} tone="muted" />
                    <StatusBadge
                      value={envelope.riskLevel}
                      tone={envelope.riskLevel === "low" ? "ok" : "warn"}
                    />
                  </span>
                }
              />
              <Field label="workspace / industry / agent" value={
                <span className="font-mono break-all">
                  {envelope.workspaceId} · {envelope.industryId} · {envelope.agentId}
                </span>
              } />
              <Field label="policy / envelope version" value={
                <span className="font-mono">{envelope.version}</span>
              } />
              <Field label="rationale" value={intent.rationale} />
              <Field label="requiresApproval" value={
                <StatusBadge
                  value={intent.requiresApproval ? "yes" : "not_required"}
                  tone={intent.requiresApproval ? "warn" : "muted"}
                />
              } />
            </div>
          </Section>
        )}

        {/* 3：OpenClaw ExecutionEvent 流 */}
        {events && (
          <Section
            title="② OpenClaw · ExecutionEvent 流"
            subtitle={`runtime=${events[0]?.runtimeId ?? "openclaw-runtime-local"} · 顺序追加`}
          >
            {events.length === 0 ? (
              <div className="text-xs text-muted-foreground">无事件</div>
            ) : (
              <ol className="space-y-2">
                {events.map((e) => (
                  <li key={e.eventId} className="rounded-lg border border-border bg-background p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        value={e.eventType}
                        tone={
                          e.eventType.startsWith("run.completed")
                            ? "ok"
                            : e.eventType.startsWith("run.failed") ||
                              e.eventType.startsWith("tool.call.failed")
                            ? "danger"
                            : "muted"
                        }
                      />
                      <StatusBadge
                        value={e.status}
                        tone={
                          e.status === "completed"
                            ? "ok"
                            : e.status === "failed"
                            ? "danger"
                            : "warn"
                        }
                      />
                      <span className="font-mono text-muted-foreground">
                        {new Date(e.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-muted-foreground">
                      {JSON.stringify(e.payload, null, 2)}
                    </pre>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        )}

        {/* 4 + 5：ActionReceipt + ExecutionSummary */}
        {summary && (
          <Section
            title="③ ActionReceipt · ExecutionSummary"
            subtitle="本地 text-analysis 回执 + Hermes 汇总裁定"
          >
            <div className="grid grid-cols-2 gap-3">
              <Field label="summary.finalStatus" value={
                <StatusBadge
                  value={summary.summary?.finalStatus ?? summary.status}
                  tone={
                    summary.summary?.finalStatus === "completed" || summary.status === "completed"
                      ? "ok"
                      : summary.summary?.finalStatus === "failed" || summary.status === "failed"
                      ? "danger"
                      : "muted"
                  }
                />
              } />
              <Field label="summary.eventCount" value={summary.summary?.eventCount ?? "—"} />
              <Field label="summary.receiptHashes" value={
                <span className="font-mono break-all">
                  {(summary.summary?.receiptHashes ?? []).join(", ") || "(空)"}
                </span>
              } />
              <Field label="summary.error" value={
                <span className="font-mono break-all text-rose-600">
                  {summary.summary?.error ?? "(无)"}
                </span>
              } />
            </div>
            {summary.receipt && (
              <div className="rounded-lg border border-border bg-background p-3 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  ActionReceipt
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="receiptId" value={summary.receipt.receiptId} mono />
                  <Field label="connectorId" value={summary.receipt.connectorId} mono />
                  <Field label="outcome" value={
                    <StatusBadge
                      value={summary.receipt.outcome}
                      tone={summary.receipt.outcome === "success" ? "ok" : "danger"}
                    />
                  } />
                  <Field label="durationMs" value={summary.receipt.durationMs ?? "—"} />
                  <Field label="executionMode" value={
                    <span className="font-mono">{String(summary.receipt.response.executionMode ?? "?")}</span>
                  } />
                  <Field label="failureReason" value={
                    <span className="font-mono break-all text-rose-600">
                      {summary.receipt.failureReason ?? "(无)"}
                    </span>
                  } />
                  <Field label="top phrases" value={
                    <ul className="font-mono space-y-0.5">
                      {Array.isArray(summary.receipt.response.points)
                        ? (summary.receipt.response.points as Array<{ rank: number; phrase: string; frequency: number }>).map((p) => (
                            <li key={p.rank}>
                              #{p.rank} 「{p.phrase}」 ×{p.frequency}
                            </li>
                          ))
                        : "(无)"}
                    </ul>
                  } />
                </div>
              </div>
            )}
          </Section>
        )}

        {/* 6：审计 traceId */}
        {audit && (
          <Section
            title="④ AuditLog · traceId 追溯"
            subtitle={`traceId=${auditTrace ?? "—"} · task.dispatch + task.execute.*`}
          >
            <div className="font-mono text-[11px] text-muted-foreground break-all">
              {auditTrace ?? "(无)"}
            </div>
            <ol className="space-y-2">
              {audit.map((entry) => (
                <li key={entry.id} className="rounded-lg border border-border bg-background p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge value={entry.action} tone="muted" />
                    {entry.riskLevel && (
                      <StatusBadge
                        value={`risk=${entry.riskLevel}`}
                        tone={entry.riskLevel === "low" ? "ok" : entry.riskLevel === "medium" ? "warn" : "danger"}
                      />
                    )}
                    {entry.automationLevel && (
                      <StatusBadge value={entry.automationLevel} tone="muted" />
                    )}
                    <span className="text-muted-foreground">
                      actor={entry.actor} · triggeredBy={entry.triggeredBy}
                    </span>
                  </div>
                  <div className="text-muted-foreground">{entry.detail}</div>
                  <div className="text-[11px] text-muted-foreground font-mono">
                    {new Date(entry.createdAt).toLocaleString()}
                  </div>
                </li>
              ))}
            </ol>
          </Section>
        )}

        {!summarize && !submitting && (
          <div className="text-xs text-muted-foreground text-center py-6">
            提交后将在此显示 TaskEnvelope、ExecutionEvent 流、ActionReceipt、ExecutionSummary 与 AuditLog。
          </div>
        )}
      </div>
    </div>
  );
}
