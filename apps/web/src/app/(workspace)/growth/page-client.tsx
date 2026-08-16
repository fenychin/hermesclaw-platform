"use client";

/**
 * 【内容工厂】对话即交付 · 对齐 /workspace/chat 版式
 *
 * 居中命令框 + 【+】上传素材（参考链接/视频/参考图/声音样本/授权声明）
 * + 配置栏（模型/分辨率/尺寸比例/风格）。
 *
 * 内容工厂 2 决策（三阶段）：
 *   阶段① 视频生成（决策1）：上传素材 → 审批成片
 *   阶段② 分发（自动）：审批通过后自动 DRAFT_ONLY
 *   阶段③ 监控（决策2）：数据自动推送 → 审批下一条建议
 *
 * 注：主动获客已迁入智能体板块（首选获客智能体 Hunter / lead-qualifier）。
 */
import { useState } from "react";
import { Send, Plus, X, Link2, Film, Image, Mic, MicOff, FileCheck, Clapperboard, Check, Sparkles, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GrowthRunStatusBar, type GrowthRunProjection } from "@/components/growth/run-status-bar";
import { PipelineStepper, type PipelineStage } from "@/components/growth/pipeline-stepper";

type Phase = "idle" | "video-approval" | "distribution" | "monitoring" | "delivering" | "rejected";

interface Message {
  role: "user" | "ai";
  kind: "intent" | "video-approval" | "distribution" | "monitoring" | "delivery" | "rejected";
  text?: string;
}

interface FactoryTask {
  referenceUrl: string;
  videoUpload: string;
  referenceImage: string;
  voiceSample: string;
  licenseNote: string;
  hasVoice: boolean;
}

const PRESET_FACTORY: FactoryTask = {
  referenceUrl: "", videoUpload: "", referenceImage: "", voiceSample: "", licenseNote: "", hasVoice: false,
};

const FACTORY_STAGES: PipelineStage[] = [
  { id: "video-gen", label: "视频生成", status: "waiting" },
  { id: "distribute", label: "分发", status: "waiting" },
  { id: "monitor", label: "监控", status: "waiting" },
];

const MODELS = ["Seedance 2.5", "Seedance 2.0", "可灵 Kling", "即梦 Dreamina"];
const RESOLUTIONS = ["480p", "720p", "1080p"];
const ASPECT_RATIOS = ["9:16", "16:9", "1:1"];
const STYLES = ["反常识钩子", "快节奏", "专业口播", "情感叙事"];

export default function ContentFactoryClient() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [intent, setIntent] = useState("");

  const [uploadOpen, setUploadOpen] = useState(false);
  const [factory, setFactory] = useState<FactoryTask>(PRESET_FACTORY);

  const [model, setModel] = useState(MODELS[0]);
  const [resolution, setResolution] = useState(RESOLUTIONS[1]);
  const [aspectRatio, setAspectRatio] = useState(ASPECT_RATIOS[0]);
  const [style, setStyle] = useState(STYLES[0]);

  const [factoryStages, setFactoryStages] = useState<PipelineStage[]>(FACTORY_STAGES);

  const push = (m: Message) => setMessages((prev) => [...prev, m]);

  const submitIntent = () => {
    const text = intent.trim();
    if (!text) return;
    push({ role: "user", kind: "intent", text });
    setIntent("");
    push({
      role: "ai",
      kind: "video-approval",
      text: `视频生成完成（模型 ${model} · ${resolution} · ${aspectRatio} · ${style}）${factory.hasVoice ? "" : "，声音样本缺失已降级 TTS"}，待审批成片`,
    });
    setPhase("video-approval");
  };

  const approveVideo = () => {
    push({ role: "user", kind: "intent", text: "批准成片" });
    setPhase("distribution");
    setFactoryStages(FACTORY_STAGES.map((s) => (s.id === "video-gen" ? { ...s, status: "completed" } : s.id === "distribute" ? { ...s, status: "running" } : s)));
    push({ role: "ai", kind: "distribution", text: "成片已批准，自动分发中（DRAFT_ONLY 上传草稿，无需审批）" });
    setTimeout(() => {
      setPhase("monitoring");
      setFactoryStages(FACTORY_STAGES.map((s) => ({ ...s, status: "completed" })));
      push({ role: "ai", kind: "monitoring", text: "分发完成。24h/72h/7d 数据快照自动推送：完播率 45%，建议更换钩子类型。" });
    }, 800);
  };
  const rejectVideo = () => {
    push({ role: "user", kind: "intent", text: "拒绝成片" });
    push({ role: "ai", kind: "rejected", text: "已拒绝成片，可重新生成。" });
    setPhase("rejected");
  };
  const approveNext = () => {
    push({ role: "user", kind: "intent", text: "批准下一条" });
    push({ role: "ai", kind: "delivery", text: "已自动创建下一轮内容工厂任务（反哺闭环）。" });
    setPhase("delivering");
  };
  const rejectNext = () => {
    push({ role: "user", kind: "intent", text: "拒绝下一条" });
    push({ role: "ai", kind: "rejected", text: "已拒绝下一条建议，保持当前方向。" });
    setPhase("rejected");
  };

  const projection: GrowthRunProjection = {
    taskId: "task-demo", workflowRunId: "run-demo", industryId: "foreign-trade",
    scenario: "CONTENT_FACTORY", stage: phase, automationLevel: "L3", riskLevel: "medium",
    approvalStatus: ["distribution", "monitoring", "delivering"].includes(phase) ? "approved" : "pending",
    eventStreamStatus: ["monitoring", "delivering"].includes(phase) ? "completed" : "progress",
    receiptCompleteness: ["monitoring", "delivering"].includes(phase) ? "SIMULATED" : "NOT_REQUIRED",
    auditTraceId: "trace-demo", evidenceRefs: [],
    humanControl: phase === "video-approval" ? { actionRequired: "审批成片" } : {},
  };

  const hasMessages = messages.length > 0;
  const idleOrRejected = phase === "idle" || phase === "rejected";

  return (
    <div className={cn("flex h-full flex-col", !hasMessages && "items-center justify-center")}>
      {/* 命令框 */}
      <div className={cn("w-full max-w-2xl px-4", hasMessages && "pt-6")}>
        <div className="rounded-2xl border border-border bg-card shadow-sm">
          <textarea
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitIntent(); } }}
            rows={hasMessages ? 2 : 3}
            placeholder="描述你的视频目标，例如：帮我做一条工具收纳产品的爆款短视频"
            disabled={!idleOrRejected}
            className="w-full resize-none bg-transparent px-4 pt-4 text-sm outline-none placeholder:text-muted-foreground"
          />

          {uploadOpen && (
            <div className="border-t border-border/60 px-4 py-3">
              <div className="mb-2 text-xs text-muted-foreground">上传素材</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div><label className="flex items-center gap-1 text-xs text-muted-foreground"><Link2 className="size-3" /> 参考链接</label><Input placeholder="粘贴爆款视频链接" value={factory.referenceUrl} onChange={(e) => setFactory({ ...factory, referenceUrl: e.target.value })} className="h-8 text-sm" /></div>
                <div><label className="flex items-center gap-1 text-xs text-muted-foreground"><Film className="size-3" /> 视频</label><Input placeholder="本地上传" value={factory.videoUpload} onChange={(e) => setFactory({ ...factory, videoUpload: e.target.value })} className="h-8 text-sm" /></div>
                <div><label className="flex items-center gap-1 text-xs text-muted-foreground"><Image className="size-3" /> 参考图</label><Input placeholder="产品图（图生视频）" value={factory.referenceImage} onChange={(e) => setFactory({ ...factory, referenceImage: e.target.value })} className="h-8 text-sm" /></div>
                <div>
                  <label className="flex items-center gap-1 text-xs text-muted-foreground"><Mic className="size-3" /> 声音样本</label>
                  <div className="flex items-center gap-1">
                    <Input placeholder="缺则降级 TTS" value={factory.voiceSample} onChange={(e) => setFactory({ ...factory, voiceSample: e.target.value, hasVoice: !!e.target.value })} className="h-8 text-sm" />
                    {factory.hasVoice ? <Mic className="size-4 text-emerald-600 shrink-0" /> : <MicOff className="size-4 text-warning shrink-0" />}
                  </div>
                </div>
                <div className="sm:col-span-2"><label className="flex items-center gap-1 text-xs text-muted-foreground"><FileCheck className="size-3" /> 授权声明（必填）</label><Input placeholder="用途与授权声明" value={factory.licenseNote} onChange={(e) => setFactory({ ...factory, licenseNote: e.target.value })} className="h-8 text-sm" /></div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 border-t border-border/60 px-3 py-2">
            <button type="button" onClick={() => setUploadOpen(!uploadOpen)} className={cn("flex size-7 items-center justify-center rounded-full border border-border/60 text-muted-foreground transition-colors hover:bg-accent", uploadOpen && "bg-accent text-foreground")}>
              {uploadOpen ? <X className="size-4" /> : <Plus className="size-4" />}
            </button>
            <select value={model} onChange={(e) => setModel(e.target.value)} className="h-7 rounded-md border border-border/60 bg-background px-1 text-xs text-muted-foreground" title="模型选择">{MODELS.map((m) => <option key={m} value={m}>{m}</option>)}</select>
            <select value={resolution} onChange={(e) => setResolution(e.target.value)} className="h-7 rounded-md border border-border/60 bg-background px-1 text-xs text-muted-foreground" title="分辨率">{RESOLUTIONS.map((r) => <option key={r} value={r}>{r}</option>)}</select>
            <select value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)} className="h-7 rounded-md border border-border/60 bg-background px-1 text-xs text-muted-foreground" title="尺寸比例">{ASPECT_RATIOS.map((a) => <option key={a} value={a}>{a}</option>)}</select>
            <select value={style} onChange={(e) => setStyle(e.target.value)} className="h-7 rounded-md border border-border/60 bg-background px-1 text-xs text-muted-foreground" title="风格">{STYLES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
            <button type="button" onClick={submitIntent} disabled={!intent.trim()} className="ml-auto flex size-7 items-center justify-center rounded-full bg-brand text-white transition-colors hover:bg-brand/90 disabled:opacity-40"><Send className="size-4" /></button>
          </div>
        </div>

        {!hasMessages && (
          <div className="mt-4 flex flex-col items-center text-center">
            <Clapperboard className="size-8 text-muted-foreground" />
            <p className="mt-2 text-sm text-muted-foreground">内容工厂 2 决策：审批成片 + 下一条；分发自动 + 监控自动推送</p>
          </div>
        )}
      </div>

      {hasMessages && (
        <div className="mt-4 space-y-4 overflow-y-auto px-4 pb-6">
          {messages.map((m, i) => (
            <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
              {m.role === "user" && <div className="max-w-[75%] rounded-xl bg-brand/10 px-3 py-2 text-sm">{m.text}</div>}

              {m.kind === "video-approval" && (
                <div className="max-w-[85%] space-y-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-4">
                  <div className="flex items-center gap-2 text-sm font-medium"><Clapperboard className="size-4 text-warning" /> 审批成片（决策 1/2）</div>
                  <p className="text-sm text-muted-foreground">{m.text}</p>
                  <div className="flex gap-2">
                    <Button onClick={approveVideo} className="flex-1"><Check className="size-4 mr-1" /> 批准成片</Button>
                    <Button onClick={rejectVideo} variant="outline" className="flex-1"><X className="size-4 mr-1" /> 拒绝</Button>
                  </div>
                </div>
              )}

              {m.kind === "distribution" && (
                <div className="max-w-[85%] space-y-2 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center gap-2 text-sm font-medium"><Clapperboard className="size-4 text-brand" /> 阶段 2/3 · 分发（自动）</div>
                  <PipelineStepper stages={factoryStages} />
                  <p className="text-sm text-muted-foreground">{m.text}</p>
                </div>
              )}

              {m.kind === "monitoring" && (
                <div className="max-w-[85%] space-y-3 rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center gap-2 text-sm font-medium"><Clapperboard className="size-4 text-brand" /> 阶段 3/3 · 监控</div>
                  <PipelineStepper stages={factoryStages} />
                  <p className="text-sm text-muted-foreground">{m.text}</p>
                  <div className="flex items-center gap-2 text-sm font-medium"><Sparkles className="size-4 text-brand" /> 审批下一条建议（决策 2/2）</div>
                  <div className="flex gap-2">
                    <Button onClick={approveNext} className="flex-1"><Check className="size-4 mr-1" /> 批准（创建下一条）</Button>
                    <Button onClick={rejectNext} variant="outline" className="flex-1"><X className="size-4 mr-1" /> 拒绝</Button>
                  </div>
                </div>
              )}

              {m.kind === "delivery" && (
                <div className="max-w-[85%] space-y-3 rounded-xl border border-border bg-card p-4">
                  <div className="text-sm font-medium">内容工厂闭环完成</div>
                  <GrowthRunStatusBar projection={projection} simulated />
                  <p className="text-sm text-muted-foreground">下一轮内容工厂任务已创建（携带本轮数据上下文），进入反哺闭环。</p>
                </div>
              )}

              {m.kind === "rejected" && <div className="max-w-[85%] rounded-xl border border-danger/30 bg-danger/5 p-3 text-sm">{m.text}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
