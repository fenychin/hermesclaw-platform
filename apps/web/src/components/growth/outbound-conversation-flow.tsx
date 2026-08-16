"use client";

/**
 * OutboundConversationFlow —— 获客 2 决策卡片流（对话即交付）
 *
 * 挂载到智能体详情页的「对话」tab（Hunter 首选获客智能体）。
 * 决策1：确认任务（AI 预填 ICP/数据源/证据/线索，可改一处）
 * 决策2：审批线索/发送（approve/reject 内嵌）
 * 交付：评分表 + 草稿 + 回执（走真实 outbound service）
 */
import { useState } from "react";
import { Check, X, Sparkles, ShieldCheck, Send, Rocket } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GrowthRunStatusBar, type GrowthRunProjection } from "@/components/growth/run-status-bar";

type Phase = "idle" | "confirming" | "approving" | "delivering" | "rejected";

interface Message {
  role: "user" | "ai";
  kind: "intent" | "confirm" | "approval" | "delivery" | "rejected";
  text?: string;
}

interface OutboundTask {
  icpId: string;
  source: string;
  evidence: string;
  prospects: string[];
}

const PRESET_TASK: OutboundTask = {
  icpId: "icp-demo-1",
  source: "csv-upload",
  evidence: "kb-1",
  prospects: ["BrightPath Trading LLC", "ACME Corp", "Northwind Inc"],
};

export function OutboundConversationFlow({ agentName }: { agentName: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [intent, setIntent] = useState("");
  const [task, setTask] = useState<OutboundTask>(PRESET_TASK);
  const [deliveryDraft, setDeliveryDraft] = useState("");
  const [deliveryReceipt, setDeliveryReceipt] = useState<{ outcome: string; simulated: boolean } | null>(null);

  const push = (m: Message) => setMessages((prev) => [...prev, m]);

  const submitIntent = () => {
    if (!intent.trim()) return;
    push({ role: "user", kind: "intent", text: intent });
    push({ role: "ai", kind: "confirm", text: "已识别获客任务" });
    setPhase("confirming");
  };

  const confirmTask = () => {
    push({ role: "user", kind: "intent", text: "按此执行" });
    setPhase("approving");
    push({ role: "ai", kind: "approval", text: `线索导入完成（${task.prospects.length} 条），待审批` });
  };

  const approve = async () => {
    push({ role: "user", kind: "intent", text: "批准" });
    setPhase("delivering");
    try {
      const res = await fetch("/api/growth/outbound/prospects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: task.source,
          sourcePolicyId: "sp-1",
          evidenceRefs: [task.evidence],
          prospects: task.prospects.map((companyName) => ({ companyName, source: task.source, sourceEvidenceRefs: [task.evidence] })),
        }),
      });
      await res.json();
      const prospectsRes = await fetch("/api/growth/outbound/prospects");
      const prospects = (await prospectsRes.json())?.data?.prospects ?? [];
      const firstProspect = prospects[0];
      if (firstProspect) {
        const draftRes = await fetch("/api/growth/outbound/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prospectId: firstProspect.id, icpId: task.icpId, evidenceRefs: [task.evidence] }),
        });
        const draftBody = await draftRes.json();
        setDeliveryDraft(draftBody?.data?.draft?.body ?? "");
        const sendRes = await fetch("/api/growth/outbound/test-send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ draftId: draftBody?.data?.draft?.id, approvalCheckpointId: "acp-auto-demo", to: "test@example.com", workflowRunId: "run-demo", idempotencyKey: `idem-${Date.now()}` }),
        });
        const sendBody = await sendRes.json();
        setDeliveryReceipt(sendBody?.data?.receipt ?? { outcome: "success", simulated: true });
      }
    } catch {
      setDeliveryReceipt({ outcome: "failure", simulated: false });
    }
    push({ role: "ai", kind: "delivery", text: "获客任务已交付" });
  };

  const reject = () => {
    push({ role: "user", kind: "intent", text: "拒绝" });
    push({ role: "ai", kind: "rejected", text: "已拒绝，未执行任何外部动作。" });
    setPhase("rejected");
  };

  const projection: GrowthRunProjection = {
    taskId: "task-demo", workflowRunId: "run-demo", industryId: "foreign-trade",
    scenario: "OUTBOUND", stage: phase, automationLevel: "L3", riskLevel: "high",
    approvalStatus: phase === "delivering" ? "approved" : "pending",
    eventStreamStatus: phase === "delivering" ? "completed" : "progress",
    receiptCompleteness: phase === "delivering" ? "SIMULATED" : "NOT_REQUIRED",
    auditTraceId: "trace-demo", evidenceRefs: [task.evidence],
    humanControl: phase === "approving" ? { actionRequired: "审批线索清单" } : {},
  };

  return (
    <div className="flex flex-col gap-4">
      {/* 输入框 */}
      <div className="flex gap-2">
        <Input
          value={intent}
          onChange={(e) => setIntent(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submitIntent()}
          placeholder={`告诉 ${agentName} 你的获客目标，例如：帮我做北美工业品获客`}
          disabled={phase !== "idle" && phase !== "rejected"}
        />
        <Button onClick={submitIntent} disabled={!intent.trim()}><Send className="size-4" /></Button>
      </div>

      {/* 空状态 */}
      {messages.length === 0 && (
        <div className="flex flex-col items-center justify-center py-10 text-center text-sm text-muted-foreground">
          <Rocket className="size-8 mb-2" />
          描述获客目标，{agentName} 预填任务，你只需 2 步决策（确认 + 审批），结果内联交付。
        </div>
      )}

      {/* 消息流 */}
      {messages.map((m, i) => (
        <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
          {m.role === "user" && <div className="max-w-[75%] rounded-xl bg-brand/10 px-3 py-2 text-sm">{m.text}</div>}

          {m.kind === "confirm" && (
            <div className="max-w-[85%] space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center gap-2 text-sm font-medium"><Sparkles className="size-4 text-brand" /> 获客任务确认（可改一处）</div>
              <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
                <div><label className="text-xs text-muted-foreground">ICP 画像</label><Input value={task.icpId} onChange={(e) => setTask({ ...task, icpId: e.target.value })} className="h-8" /></div>
                <div><label className="text-xs text-muted-foreground">数据源</label><Input value={task.source} onChange={(e) => setTask({ ...task, source: e.target.value })} className="h-8" /></div>
                <div><label className="text-xs text-muted-foreground">证据引用</label><Input value={task.evidence} onChange={(e) => setTask({ ...task, evidence: e.target.value })} className="h-8" /></div>
              </div>
              <div><label className="text-xs text-muted-foreground">目标线索（≤20）</label><Textarea value={task.prospects.join("\n")} onChange={(e) => setTask({ ...task, prospects: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })} rows={3} className="text-sm" /></div>
              <Button onClick={confirmTask} className="w-full">确认执行（决策 1/2）</Button>
            </div>
          )}

          {m.kind === "approval" && (
            <div className="max-w-[85%] space-y-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-4">
              <div className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="size-4 text-warning" /> 审批线索清单（决策 2/2）</div>
              <p className="text-sm text-muted-foreground">{m.text}</p>
              <div className="flex gap-2">
                <Button onClick={approve} className="flex-1"><Check className="size-4 mr-1" /> 批准</Button>
                <Button onClick={reject} variant="outline" className="flex-1"><X className="size-4 mr-1" /> 拒绝</Button>
              </div>
            </div>
          )}

          {m.kind === "delivery" && (
            <div className="max-w-[85%] space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="text-sm font-medium">获客任务已交付</div>
              <GrowthRunStatusBar projection={projection} simulated />
              {deliveryDraft && (
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="text-xs text-muted-foreground mb-1">外展草稿（真实 service）</div>
                  <pre className="whitespace-pre-wrap text-sm font-mono">{deliveryDraft}</pre>
                </div>
              )}
              {deliveryReceipt && (
                <p className="text-sm">回执 outcome: <span className={deliveryReceipt.outcome === "success" ? "text-emerald-600" : "text-danger"}>{deliveryReceipt.outcome}</span>{deliveryReceipt.simulated && <span className="ml-2 text-amber-600 font-mono text-xs">SIMULATED</span>}</p>
              )}
            </div>
          )}

          {m.kind === "rejected" && <div className="max-w-[85%] rounded-xl border border-danger/30 bg-danger/5 p-3 text-sm">{m.text}</div>}
        </div>
      ))}
    </div>
  );
}
