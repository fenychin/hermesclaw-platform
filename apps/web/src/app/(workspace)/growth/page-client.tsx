"use client";

/**
 * 【内容工厂】工作台总入口 · v2 架构（对话模式为核心）
 *
 * v2 架构（对话模式 = 创作工作台总入口）：
 *   - 三入口导航：工作台 / 项目管理 / 素材库（GrowthNavTabs）；
 *   - 创作类别：视频生成 / 图像生成，模型清单按类别过滤（const_info v2）；
 *   - Agent chips：爆款复刻（live，默认）/ 促销视频 · 数字人视频 · 图像生成（planned）；
 *   - 深度模式（原「向导模式」降级）：仅爆款复刻提供，3 步工作台 + 批量生产；
 *     从对话框「深度模式」按钮进入，可随时返回对话模式。
 *
 * 深度模式（3 步工作台）：① 选题 → ② 素材与授权 → ③ 确认生产，降低新用户门槛；
 *   步骤可回退（只允许回到已到达步骤，不可跳步绕过授权校验）。
 *
 * 三决策闭环（useContentFactory 编排真实 growth API，workflowRunId 贯穿）：
 *   决策1 审批脚本（storyboard 预览 + 证据链）→ 决策2 审批成片（分发 DRAFT_ONLY + 监控自动）
 *   → 决策3 审批下一条建议（dispatch-next 反哺闭环）
 *
 * Vercel 风格对齐（v3.1 全面优化）：
 *   —— 配色：去除品牌紫大面积使用，active/selected 用 bg-secondary + border-foreground（单色层次）
 *   —— 组件：CfgSelect / 按钮统一 Vercel 风格；卡片统一 rounded-lg + border-border
 *   —— 边框：全透明度 border-border，去除 /60 /30 透明度变体
 *   —— 语义色：success/warning/danger 仅用于状态指示（图标 + 文字），不加 bg tint
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Clapperboard, Check, ShieldCheck, AlertTriangle, RotateCcw, Loader2,
  Sparkles, Eye, BarChart3, TrendingUp, Plus, X, Link2, Film, Image, Mic, MicOff, FileCheck, Clock, CheckCircle2, ArrowRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PipelineStepper, type PipelineStage } from "@/components/growth/pipeline-stepper";
import { PipelineStageWorkbench } from "@/components/growth/pipeline-stage-workbench";
import { VideoApprovalCard } from "@/components/growth/video-approval-card";
import { CostMeter } from "@/components/growth/cost-meter";
import { ComplianceTrustBar, OriginalityBadge } from "@/components/growth/compliance-trust";
import { ShotCandidateGrid, type ShotRow } from "@/components/growth/shot-candidate-grid";
import { ChatCreatorDialog } from "@/components/growth/chat-creator-dialog";
import {
  FactoryWizardBar, StepSection, StepActions, type FactoryWizardStepId,
} from "@/components/growth/factory-steps";
import { useContentFactory, type FactoryStageState } from "@/hooks/use-content-factory";
import { useUser } from "@/hooks/use-user";
import {
  REPLICA_PREFILL_KEY, FACTORY_MODE_KEY, type ReplicaPrefillPayload, type FactoryMode,
} from "@/lib/growth-constants";
import {
  FACTORY_CONST_INFO,
  type FactoryConstInfo,
  type FactoryCategory,
  type FactoryAgentMeta,
} from "@/lib/growth/factory-const-info";
import { estimateRunBudget } from "@/lib/growth/factory-budget";
import { HotReferenceGrid } from "@/components/growth/hot-reference-grid";

import { FactoryTask } from "@/components/growth/chat-creator-dialog";

const PRESET_FACTORY: FactoryTask = {
  referenceUrl: "", videoUpload: "", referenceImage: "", voiceSample: "", licenseNote: "", hasVoice: false,
};

/* 配置项（模型/时长档/分辨率/比例/风格/locale）统一由 const_info 下发（3.3）：
   打包内嵌 FACTORY_CONST_INFO 兜底 + /api/growth/factory/config 刷新 */

/** FactoryStageState[] → PipelineStepper stages（receiptId 有值映射「回执✓」） */
function toPipelineStages(stages: FactoryStageState[]): PipelineStage[] {
  return stages.map((s) => ({
    id: s.id,
    label: s.label,
    status: s.status,
    receipt: s.receiptId ? "complete" : "none",
  }));
}

/** 配置下拉（向导步骤 2 与对话模式配置栏共用）—— Vercel 风格：单色边框 + 二级背景 */
function CfgSelect({
  value, onChange, options, title,
}: {
  value: string | number;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  title?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title={title}
      className="h-7 rounded-md border border-border bg-secondary px-2 text-xs text-secondary-foreground outline-none transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export default function ContentFactoryClient() {
  const {
    phase, stages, run, error, profiles, busy, approverRole,
    shotSelections, selectShot, confirmShotSelection,
    start, approveScript, rejectScript, approveVideo, rejectVideo,
    approveNext, rejectNext, reset, retryProfiles,
    toggleImage, confirmImages, saveStoryboard,
  } = useContentFactory();

  const [intent, setIntent] = useState("");
  const [factory, setFactory] = useState<FactoryTask>(PRESET_FACTORY);
  const [submittedIntent, setSubmittedIntent] = useState("");

  // 批量生产（4.3）：多选题队列，每条独立走三决策，终态后自动推进下一条
  const [batchMode, setBatchMode] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [batchQueue, setBatchQueue] = useState<string[]>([]);
  const [batchLog, setBatchLog] = useState<Array<{ intent: string; status: "waiting" | "running" | "done" | "failed" }>>([]);
  const advanceLockRef = useRef(false);
  const currentIntentRef = useRef("");

  // 配置态初值取内嵌 const_info 默认值；下发刷新后经 eff* 守卫渲染
  const [model, setModel] = useState(FACTORY_CONST_INFO.defaults.model);
  const [imageModel, setImageModel] = useState(FACTORY_CONST_INFO.defaults.imageModel);
  const [duration, setDuration] = useState(FACTORY_CONST_INFO.defaults.duration);
  const [imageCount, setImageCount] = useState(FACTORY_CONST_INFO.defaults.imageCount);
  const [resolution, setResolution] = useState(FACTORY_CONST_INFO.defaults.resolution);
  const [aspectRatio, setAspectRatio] = useState(FACTORY_CONST_INFO.defaults.aspectRatio);
  const [style, setStyle] = useState(FACTORY_CONST_INFO.defaults.style);
  const [locale, setLocale] = useState(FACTORY_CONST_INFO.defaults.locale);
  const [replicaPrefill, setReplicaPrefill] = useState<ReplicaPrefillPayload | null>(null);

  // v2 架构：创作类别（视频/图像）+ Agent 选择（爆款复刻为默认 live Agent）
  const [category, setCategory] = useState<FactoryCategory>("video");
  const [agentId, setAgentId] = useState<FactoryAgentMeta["id"]>("viral-replica");

  // v3（P1）：数字人形象预设库 + 当前选择（digital-human）
  const [avatars, setAvatars] = useState<Array<{ id: string; name: string; style: string; pace: string; scenes: string[] }>>([]);
  const [avatarId, setAvatarId] = useState("ava-hostess");

  useEffect(() => {
    fetch("/api/growth/factory/avatar/presets", {
      headers: { "x-workspace-id": useUser.getState().workspaceId },
    })
      .then((r) => r.json())
      .then((j) => { if (j?.success) setAvatars(j.data.avatars ?? []); })
      .catch(() => {/* 预设库拉取失败静默降级：chips 不展示，合成走默认形象 */});
  }, []);

  // 深度模式（原向导模式降级）：默认对话模式（工作台总入口）
  const [mode, setMode] = useState<FactoryMode>("chat");
  const [wizardStep, setWizardStep] = useState<FactoryWizardStepId>(1);
  const [maxStepReached, setMaxStepReached] = useState<FactoryWizardStepId>(1);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(FACTORY_MODE_KEY);
      if (saved === "chat" || saved === "wizard") setMode(saved);
    } catch {
      // localStorage 不可用时保持默认向导模式
    }
  }, []);

  const switchMode = (m: FactoryMode) => {
    setMode(m);
    try {
      localStorage.setItem(FACTORY_MODE_KEY, m);
    } catch {
      // 持久化失败不影响当次会话
    }
  };

  /** 向导步骤跳转：允许回退与顺序前进，记录最远到达步骤（回退边界） */
  const goStep = (s: FactoryWizardStepId) => {
    setWizardStep(s);
    setMaxStepReached((m) => (s > m ? s : m));
  };

  // const_info 下发（3.3）：拉取服务端配置刷新选项集；失败静默用打包内嵌兜底
  const [cfgInfo, setCfgInfo] = useState<FactoryConstInfo>(FACTORY_CONST_INFO);
  useEffect(() => {
    let alive = true;
    fetch("/api/growth/factory/config", { headers: { "x-workspace-id": useUser.getState().workspaceId } })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (alive && json?.success && json.data) setCfgInfo(json.data as FactoryConstInfo);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // 渲染时守卫：当前选中值不在（刷新后的）选项集中时，回退到下发默认值
  const effModel = cfgInfo.videoModels.some((o) => o.value === model) ? model : cfgInfo.defaults.model;
  const effImageModel = cfgInfo.imageModels.some((o) => o.value === imageModel) ? imageModel : cfgInfo.defaults.imageModel;
  const effDuration = cfgInfo.durationTiers.some((o) => o.value === duration) ? duration : cfgInfo.defaults.duration;
  const effResolution = cfgInfo.resolutions.some((o) => o.value === resolution) ? resolution : cfgInfo.defaults.resolution;
  const effAspectRatio = cfgInfo.aspectRatios.some((o) => o.value === aspectRatio) ? aspectRatio : cfgInfo.defaults.aspectRatio;
  const effStyle = cfgInfo.styles.some((o) => o.value === style) ? style : cfgInfo.defaults.style;
  const effLocale = cfgInfo.locales.some((o) => o.value === locale) ? locale : cfgInfo.defaults.locale;

  // v2：当前类别下的 Agent 列表与当前 Agent（planned 带「即将上线」）
  const categoryAgents = cfgInfo.agents.filter((a) => a.category === category);
  const agent = cfgInfo.agents.find((a) => a.id === agentId) ?? cfgInfo.agents[0];
  /** 切类别：Agent 重置为该类别首个；深度模式仅对视频类别有意义 */
  const switchCategory = (c: FactoryCategory) => {
    setCategory(c);
    const first = cfgInfo.agents.find((a) => a.category === c);
    if (first) setAgentId(first.id);
    if (mode === "wizard") setMode("chat");
  };

  // v2 配置即路由：视频模型切换时重拉 profiles，RenderProfile/单价/熔断上限与所选模型联动
  useEffect(() => {
    if (category !== "video") return;
    void retryProfiles(effModel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effModel, category]);

  // 成本预估前置（3.4）：与服务端熔断同源公式，启动前预判超限
  const budgetEstimate = estimateRunBudget(
    effDuration,
    profiles?.renderProfile?.unitPrice,
    profiles?.renderProfile?.maxCostPerRun,
  );
  const overBudget = budgetEstimate != null && !budgetEstimate.ok;

  // 一键复刻（阶段 2.4）：消费爆款库交接的预填数据。
  // 授权声明（licenseNote）不自动填——无授权禁止反拆属合规红线，必须由用户主动声明。
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(REPLICA_PREFILL_KEY);
      if (!raw) return;
      sessionStorage.removeItem(REPLICA_PREFILL_KEY);
      const prefill = JSON.parse(raw) as ReplicaPrefillPayload;
      if (!prefill?.sourceUrl) return;
      setReplicaPrefill(prefill);
      setFactory((f) => ({ ...f, referenceUrl: prefill.sourceUrl }));
      setIntent(
        `复刻对标《${prefill.title}》（${prefill.hookType ?? "爆款"}结构，热度 ${prefill.trendScore?.toFixed(1) ?? "—"}）：只复用钩子与节奏，原创台词与画面`,
      );
      // 复刻预填：素材链接已写入 factory.referenceUrl；对话模式由用户手动展开参考内容面板补授权声明，向导模式直达「素材与授权」步
      goStep(2);
    } catch {
      // 交接数据损坏时静默忽略，不影响正常入口
    }
  }, []);

  const hasRun = !!run && phase !== "idle";
  const idleOrFailed = phase === "idle" || phase === "failed";
  const licenseMissing = !factory.licenseNote.trim();
  const showInput = !hasRun; // 运行中统一收敛到运行视图（意图气泡已在运行区展示）

  // 3.6 选片工作区派生数据：storyboard（镜序/提示词）+ shotCandidates（候选/已选）合并
  const shotRows: ShotRow[] = (run?.shotCandidates ?? []).map((row) => {
    const sb = run?.storyboard?.find((s) => s.shotId === row.shotId);
    return {
      shotId: row.shotId,
      order: sb?.order ?? 0,
      prompt: sb?.prompt ?? "",
      candidates: row.candidates,
      selectedCandidateId: shotSelections[row.shotId] ?? row.selectedCandidateId,
    };
  });
  const allShotsSelected =
    shotRows.length > 0 && shotRows.every((r) => shotSelections[r.shotId]);

  /** 统一启动入口：对话模式与向导模式共用同一编排 payload（v3：按 Agent 分支携带专属字段）。
   *  override：内联确认区（授权/商品链接）显式传值，规避 setTimeout 陈旧闭包读不到
   *  setFactory 刚写入的 referenceUrl/licenseNote（promo 空链接 500 根因修复）。 */
  const launch = (text: string, override?: { referenceUrl?: string; licenseNote?: string }) => {
    const effFactory = { ...factory, ...override };
    setSubmittedIntent(text);
    setIntent("");
    void start({
      agentId,
      intent: text,
      sourceUrl: effFactory.referenceUrl.trim(),
      licenseNote: effFactory.licenseNote.trim(),
      avatarId,
      imageCount,
      imageAspectRatio: effAspectRatio,
      config: {
        model: effModel,
        imageModel: FACTORY_CONST_INFO.imageModels.some((o) => o.value === imageModel) ? imageModel : FACTORY_CONST_INFO.defaults.imageModel,
        duration: effDuration,
        resolution: effResolution,
        aspectRatio: effAspectRatio,
        style: effStyle,
        locale: effLocale,
      },
      productAssets: factory.referenceImage ? [factory.referenceImage] : [],
      targetDurationSec: effDuration,
      claims: [text],
    });
  };

  const submitIntent = (override?: { referenceUrl?: string; licenseNote?: string }) => {
    const text = intent.trim();
    if (!text) return;
    launch(text, override);
  };

  const launchFromWizard = () => {
    const text = intent.trim();
    if (!text || licenseMissing || busy) return;
    launch(text);
  };

  // ── 批量生产（4.3）：一次配置多条选题，逐条生产、逐条审批 ──
  const batchItems = useMemo(
    () => batchText.split("\n").map((s) => s.trim()).filter(Boolean),
    [batchText],
  );

  const launchBatchFromWizard = () => {
    if (batchItems.length === 0 || licenseMissing || busy) return;
    const [first, ...rest] = batchItems;
    setBatchLog(batchItems.map((i, idx) => ({ intent: i, status: idx === 0 ? "running" : "waiting" })));
    setBatchQueue(rest);
    currentIntentRef.current = first;
    launch(first);
  };

  /** 终态（done/failed）自动推进队列下一条；决策点仍由人工逐条把关 */
  useEffect(() => {
    if (batchQueue.length === 0 || busy) return;
    if (phase !== "done" && phase !== "failed") return;
    if (advanceLockRef.current) return;
    advanceLockRef.current = true;
    const outcome = phase === "done" ? "done" : "failed";
    const cur = currentIntentRef.current;
    const [next, ...rest] = batchQueue;
    setBatchLog((prev) =>
      prev.map((l) => (l.intent === cur && l.status === "running" ? { ...l, status: outcome } : l)),
    );
    setBatchQueue(rest);
    currentIntentRef.current = next;
    setBatchLog((prev) =>
      prev.map((l) => (l.intent === next && l.status === "waiting" ? { ...l, status: "running" } : l)),
    );
    launch(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, busy, batchQueue]);

  /** 离开终态后解除推进锁（允许下一条到达终态时再次推进） */
  useEffect(() => {
    if (phase !== "done" && phase !== "failed") advanceLockRef.current = false;
  }, [phase]);

  /** 运行结束/失败后重开：同时复位向导步骤与批量队列（4.3） */
  const handleReset = () => {
    reset();
    setWizardStep(1);
    setMaxStepReached(1);
    setBatchQueue([]);
    setBatchLog([]);
    setBatchText("");
    advanceLockRef.current = false;
    currentIntentRef.current = "";
  };

  /** 决策 2 包装：成片审批通过 → 分发所选渠道 + 复刻成功回填爆款库（2.5，仅爆款库来源的运行） */
  const handleApproveVideo = async (platforms: string[]) => {
    const ok = await approveVideo(platforms);
    if (ok && replicaPrefill?.platform && replicaPrefill?.videoId) {
      fetch("/api/growth/factory/library/replica", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-workspace-id": useUser.getState().workspaceId,
        },
        body: JSON.stringify({
          platform: replicaPrefill.platform,
          videoId: replicaPrefill.videoId,
          outcome: "succeeded",
        }),
      }).catch(() => undefined);
    }
  };

  return (
    <div className={cn("relative min-h-screen flex flex-col overflow-y-auto", !hasRun ? "items-center" : "")}>
      {/* 创作类别切换：移到整个工作台页面左上角（图2 箭头所示位置） */}
      {showInput && mode === "chat" && !hasRun && (
        <div className="absolute left-6 top-6 z-10">
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card/90 p-1 text-xs shadow-sm backdrop-blur-sm">
            <button
              type="button"
              onClick={() => switchCategory("image")}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                category === "image" ? "bg-secondary font-medium text-secondary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Image className="size-3.5" /> 图像生成
            </button>
            <button
              type="button"
              onClick={() => switchCategory("video")}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                category === "video" ? "bg-secondary font-medium text-secondary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Film className="size-3.5" /> 视频生成
            </button>
          </div>
        </div>
      )}

      <div className={cn(
        "relative w-full px-4",
        hasRun ? "max-w-4xl pt-14" : "flex min-h-[55vh] max-w-6xl flex-col items-center justify-center pt-10",
      )}>
        {/* v2：Agent chips（仅空闲态展示，运行中收敛到运行视图） */}
        {showInput && (
          <div className="mb-4 flex flex-col items-center gap-3">
            {mode === "chat" ? (
              <>
                {/* Agent chips：图像生成类别下不显示（单一入口已足够）；视频生成保留爆款复刻/促销视频/数字人视频 */}
                {category === "video" && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {categoryAgents.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => a.status === "live" && setAgentId(a.id)}
                        disabled={a.status !== "live"}
                        title={a.status === "planned" ? `${a.desc}（即将上线：${a.capabilities.join(" · ")}）` : a.desc}
                        className={cn(
                          "flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors",
                          agentId === a.id && a.status === "live"
                            ? "border-foreground bg-secondary font-medium text-foreground"
                            : a.status === "planned"
                              ? "cursor-not-allowed border-border/60 bg-card/60 text-muted-foreground/60"
                              : "border-border bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {a.name}
                        {a.status === "planned" && <Clock className="size-3" />}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              /* 深度模式头部：爆款复刻专属，可返回对话模式 */
              <div className="flex w-full items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  深度模式 · <span className="font-medium text-foreground">爆款复刻</span>：3 步向导 + 批量生产
                </span>
                <button
                  type="button"
                  onClick={() => switchMode("chat")}
                  className="flex shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="size-3.5" /> 返回对话模式
                </button>
              </div>
            )}
          </div>
        )}

        {/* 一键复刻带入提示（爆款库 → 工厂交接） */}
        {replicaPrefill && idleOrFailed && (
          <div className="mb-2 flex w-full items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
            <Sparkles className="mt-0.5 size-3.5 shrink-0 text-foreground" />
            <span>
              已带入爆款参考链接。请先
              {mode === "wizard" ? "在本步" : "在下方素材面板"}
              <span className="font-medium text-foreground"> 填写授权声明</span>
              ，确认意图后即可开始生产。
            </span>
            <button type="button" onClick={() => setReplicaPrefill(null)} className="ml-auto shrink-0 hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* ============ 向导模式（3 步工作台，默认） ============ */}
        {showInput && mode === "wizard" && (
          <div className="w-full rounded-lg border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <FactoryWizardBar current={wizardStep} maxReached={maxStepReached} onSelect={goStep} />
            </div>

            {/* 步骤 1：选题 */}
            {wizardStep === 1 && (
              <>
                <StepSection step={1} title="选题" desc="说清目标，给一条对标参考">
                  <textarea
                    value={intent}
                    onChange={(e) => setIntent(e.target.value)}
                    rows={3}
                    autoFocus
                    placeholder="描述你的视频目标，例如：帮我做一条工具收纳产品的爆款短视频"
                    className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  />
                  <div className="mt-3">
                    <label className="flex items-center gap-1 text-xs text-muted-foreground"><Link2 className="size-3" /> 参考链接（可选，反拆只复用结构节奏）</label>
                    <Input
                      placeholder="粘贴爆款视频链接"
                      value={factory.referenceUrl}
                      onChange={(e) => setFactory({ ...factory, referenceUrl: e.target.value })}
                      className="mt-1 h-8 text-sm"
                    />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a
                      href="/growth/library"
                      className="flex w-fit items-center gap-1 rounded-lg border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      <Sparkles className="size-3" /> 去爆款参考库找对标 →
                    </a>
                    <a
                      href="/growth/monitor"
                      className="flex w-fit items-center gap-1 rounded-lg border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      <BarChart3 className="size-3" /> 流量监测 →
                    </a>
                  </div>
                </StepSection>
                <StepActions
                  onNext={() => goStep(2)}
                  nextDisabled={!intent.trim()}
                  nextHint={intent.trim() ? undefined : "请先描述视频目标"}
                />
              </>
            )}

            {/* 步骤 2：素材与授权 */}
            {wizardStep === 2 && (
              <>
                <StepSection step={2} title="素材与授权" desc="上传素材、声明授权、选择渲染配置">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div><label className="flex items-center gap-1 text-xs text-muted-foreground"><Film className="size-3" /> 视频素材</label><Input placeholder="本地上传" value={factory.videoUpload} onChange={(e) => setFactory({ ...factory, videoUpload: e.target.value })} className="mt-1 h-8 text-sm" /></div>
                    <div><label className="flex items-center gap-1 text-xs text-muted-foreground"><Image className="size-3" /> 参考图</label><Input placeholder="产品图（图生视频）" value={factory.referenceImage} onChange={(e) => setFactory({ ...factory, referenceImage: e.target.value })} className="mt-1 h-8 text-sm" /></div>
                    <div>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground"><Mic className="size-3" /> 声音样本</label>
                      <div className="mt-1 flex items-center gap-1">
                        <Input placeholder="缺则降级 TTS" value={factory.voiceSample} onChange={(e) => setFactory({ ...factory, voiceSample: e.target.value, hasVoice: !!e.target.value })} className="h-8 text-sm" />
                        {factory.hasVoice ? <Mic className="size-4 shrink-0 text-success" /> : <MicOff className="size-4 shrink-0 text-warning" />}
                      </div>
                    </div>
                    <div>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        <FileCheck className="size-3" /> 授权声明
                        <span className="text-danger">*</span>
                      </label>
                      <Input
                        placeholder="用途与授权声明（必填）"
                        value={factory.licenseNote}
                        onChange={(e) => setFactory({ ...factory, licenseNote: e.target.value })}
                        className={cn("mt-1 h-8 text-sm", licenseMissing && "border-danger/50")}
                      />
                    </div>
                  </div>

                  <div className="mt-4">
                    <div className="mb-1.5 text-xs text-muted-foreground">时长档</div>
                    <div className="flex flex-wrap gap-2">
                      {cfgInfo.durationTiers.map((t) => (
                        <button
                          key={t.value}
                          type="button"
                          onClick={() => setDuration(t.value)}
                          title={t.desc}
                          className={cn(
                            "flex flex-col rounded-lg border px-3 py-1.5 text-left transition-colors",
                            effDuration === t.value ? "border-foreground bg-secondary" : "border-border bg-card hover:bg-accent",
                          )}
                        >
                          <span className={cn("text-xs font-medium", effDuration === t.value && "text-foreground")}>{t.label}</span>
                          <span className="text-[10px] text-muted-foreground">{t.desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4">
                    <div className="mb-1.5 text-xs text-muted-foreground">渲染配置</div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <CfgSelect title={cfgInfo.videoModels.find((o) => o.value === effModel)?.desc} value={effModel} onChange={setModel} options={cfgInfo.videoModels.map((o) => ({ value: o.value, label: o.label }))} />
                      <CfgSelect title={cfgInfo.resolutions.find((o) => o.value === effResolution)?.desc} value={effResolution} onChange={setResolution} options={cfgInfo.resolutions.map((o) => ({ value: o.value, label: o.label }))} />
                      <CfgSelect title={cfgInfo.aspectRatios.find((o) => o.value === effAspectRatio)?.desc} value={effAspectRatio} onChange={setAspectRatio} options={cfgInfo.aspectRatios.map((o) => ({ value: o.value, label: o.label }))} />
                      <CfgSelect title={cfgInfo.styles.find((o) => o.value === effStyle)?.desc} value={effStyle} onChange={setStyle} options={cfgInfo.styles.map((o) => ({ value: o.value, label: o.label }))} />
                      <CfgSelect title={cfgInfo.locales.find((o) => o.value === effLocale)?.desc} value={effLocale} onChange={setLocale} options={cfgInfo.locales.map((o) => ({ value: o.value, label: o.label }))} />
                    </div>
                  </div>
                </StepSection>
                <StepActions
                  onPrev={() => goStep(1)}
                  onNext={() => goStep(3)}
                  nextDisabled={licenseMissing}
                  nextHint={licenseMissing ? "授权声明为合规必填项（无授权禁止反拆）" : undefined}
                />
              </>
            )}

            {/* 步骤 3：确认生产 */}
            {wizardStep === 3 && (
              <>
                <StepSection step={3} title="确认生产" desc="总览确认后启动，进入三决策审批流">
                  <div className="space-y-2 rounded-lg border border-border bg-background px-3 py-3 text-xs">
                    <div><span className="text-muted-foreground">视频目标：</span>{intent.trim()}</div>
                    {factory.referenceUrl && <div><span className="text-muted-foreground">参考链接：</span>{factory.referenceUrl}</div>}
                    <div>
                      <span className="text-muted-foreground">素材：</span>
                      {[
                        factory.videoUpload && "视频",
                        factory.referenceImage && "参考图",
                        factory.voiceSample ? (factory.hasVoice ? "声音样本" : "TTS 降级") : "",
                      ].filter(Boolean).join(" · ") || "无附加素材"}
                    </div>
                    <div>
                      <span className="text-muted-foreground">渲染配置：</span>
                      {effModel} · {effDuration}s（{cfgInfo.durationTiers.find((t) => t.value === effDuration)?.desc ?? ""}） · {effResolution} · {effAspectRatio} · {effStyle}
                    </div>
                    <div><span className="text-muted-foreground">目标市场：</span>{cfgInfo.locales.find((o) => o.value === effLocale)?.label ?? effLocale}</div>
                    <div className="flex items-center gap-1.5 border-t border-border pt-2">
                      {licenseMissing
                        ? <><AlertTriangle className="size-3.5 text-danger" /><span className="text-danger">缺少授权声明，请回退到步骤 2 补充</span></>
                        : <><ShieldCheck className="size-3.5 text-success" /><span className="text-success">授权已声明：{factory.licenseNote}</span></>}
                    </div>
                  </div>
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    启动后自动执行：反拆对标 → 脚本审批 → 成片审批 → 分发监控 → 下一条建议审批。
                  </p>

                  {/* 成本预估前置（3.4）：与服务端熔断同源，超限先拦截再启动 */}
                  {budgetEstimate && (
                    <div className="mt-3">
                      <CostMeter spent={budgetEstimate.totalCost} limit={budgetEstimate.maxCost} />
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        预估：{budgetEstimate.shots} 镜 × {budgetEstimate.candidatesPerShot} 候选 × ${budgetEstimate.unitPrice.toFixed(2)}；实际以脚本分镜数为准。
                      </p>
                      {overBudget && (
                        <div className="mt-1 flex items-center gap-1.5 text-xs text-danger">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          预估超预算上限，启动会被熔断。可回退降低时长档或联系管理员。
                        </div>
                      )}
                    </div>
                  )}
                  {/* 批量生产（4.3）：一次配置多条选题，逐条生产逐条审批 */}
                  <div className="mt-3 rounded-lg border border-border bg-background px-3 py-2.5">
                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={batchMode}
                        onChange={(e) => setBatchMode(e.target.checked)}
                        className="size-3.5 accent-foreground"
                      />
                      <span className="font-medium">批量生产模式</span>
                      <span className="text-muted-foreground">每行一条选题，共用当前配置</span>
                    </label>
                    {batchMode && (
                      <>
                        <textarea
                          value={batchText}
                          onChange={(e) => setBatchText(e.target.value)}
                          rows={4}
                          placeholder={"每行一条选题，例如：\n选题一：三步挑到高性价比蓝牙耳机\n选题二：外贸报价邮件的五个雷区\n选题三：车间实拍带你看生产线"}
                          className="mt-2 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                        />
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          已识别 <span className="font-medium text-foreground">{batchItems.length}</span> 条选题
                          {budgetEstimate && batchItems.length > 0 && (
                            <> · 单条预估 ${budgetEstimate.totalCost.toFixed(2)} × {batchItems.length} 条 ≈ ${(budgetEstimate.totalCost * batchItems.length).toFixed(2)}（每条独立熔断）</>
                          )}
                        </p>
                      </>
                    )}
                  </div>
                </StepSection>
                <StepActions
                  onPrev={() => goStep(2)}
                  onNext={batchMode ? launchBatchFromWizard : launchFromWizard}
                  nextLabel={busy ? "启动中…" : batchMode ? `开始批量生产（${batchItems.length} 条）` : "开始生产"}
                  nextDisabled={batchMode ? batchItems.length === 0 || licenseMissing || busy || overBudget : !intent.trim() || licenseMissing || busy || overBudget}
                  nextHint={overBudget ? "预估成本超预算上限（将触发熔断），请先调整配置" : undefined}
                  isFinal
                />
              </>
            )}
          </div>
        )}

        {/* ============ 对话模式（工作台总入口，v2 核心） ============ */}
        {showInput && mode === "chat" && (
          <div className="w-full rounded-2xl border border-border bg-card shadow-lg">
            <ChatCreatorDialog
              intent={intent}
              setIntent={setIntent}
              factory={factory}
              setFactory={setFactory}
              cfgInfo={cfgInfo}
              category={category}
              agent={agent}
              model={model}
              setModel={setModel}
              imageModel={imageModel}
              setImageModel={setImageModel}
              duration={duration}
              setDuration={setDuration}
              imageCount={imageCount}
              setImageCount={setImageCount}
              resolution={resolution}
              setResolution={setResolution}
              aspectRatio={aspectRatio}
              setAspectRatio={setAspectRatio}
              style={style}
              setStyle={setStyle}
              locale={locale}
              setLocale={setLocale}
              submitIntent={submitIntent}
              busy={busy}
              profiles={profiles}
              avatars={avatars}
              avatarId={avatarId}
              setAvatarId={setAvatarId}
              onOpenWizard={agent.id === "viral-replica" && agent.status === "live" ? () => switchMode("wizard") : undefined}
            />
          </div>
        )}

      </div>

      {/* 工作台底部：爆款模板库 9:16 竖版网格（图4 红框区域，可向下滚动） */}
      {!hasRun && mode === "chat" && (
        <div className="w-full max-w-6xl px-4 pb-8 pt-8">
          {/* 标题栏：左标题 + 右查看更多 */}
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="inline-block h-4 w-1 rounded-full bg-primary" />
              <h2 className="text-base font-semibold">爆款模板库</h2>
            </div>
            <a
              href="/growth/library"
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              查看更多模板 <ArrowRight className="size-3" />
            </a>
          </div>
          <HotReferenceGrid
            hideHeader
            pageSize={12}
            title="爆款模板库"
            subtitle="找对标再复刻"
            onGenerate={(item, extra) => {
              const payload: ReplicaPrefillPayload = {
                platform: item.platform,
                videoId: item.videoId,
                sourceUrl: item.sourceUrl,
                title: item.title,
                hookType: item.hookType,
                category: item.category,
                region: item.region,
                trendScore: item.trendScore,
              };
              setReplicaPrefill(payload);
              setFactory((f) => ({
                ...f,
                referenceUrl: item.sourceUrl,
                referenceImage: extra?.images?.[0] ?? f.referenceImage,
              }));
              if (extra?.duration) setDuration(extra.duration);
              if (extra?.aspectRatio) setAspectRatio(extra.aspectRatio);
              if (extra?.resolution) setResolution(extra.resolution);
              if (extra?.locale) {
                const mapLocale: Record<string, string> = {
                  zh: "zh-CN",
                  en: "en-US",
                  ja: "ja-JP",
                  de: "de-DE",
                };
                setLocale(mapLocale[extra.locale] ?? extra.locale);
              }
              const customIntent = extra?.prompt?.trim()
                ? extra.prompt.trim()
                : `复刻对标《${item.title}》（${item.hookType ?? "爆款"}结构，热度 ${item.trendScore?.toFixed(1) ?? "—"}）：只复用钩子与节奏，原创台词与画面`;
              setIntent(customIntent);
              fetch("/api/growth/factory/library/replica", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "x-workspace-id": useUser.getState().workspaceId,
                },
                body: JSON.stringify({ platform: item.platform, videoId: item.videoId, outcome: "initiated" }),
              }).catch(() => undefined);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        </div>
      )}

      {/* 运行区：管线 + 阶段事件 + 决策卡 */}
      {hasRun && (
        <div className="mt-4 space-y-4 overflow-y-auto px-4 pb-6">
          {/* 批量进度（4.3）：队列 chips，终态自动推进下一条 */}
          {batchLog.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  批量生产 第 {batchLog.filter((l) => l.status === "done" || l.status === "failed").length + (phase !== "done" && phase !== "failed" ? 1 : 0)}/{batchLog.length} 条
                </span>
                <span className="text-muted-foreground">终态后自动推进下一条</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {batchLog.map((l, i) => (
                  <span
                    key={`${l.intent}-${i}`}
                    title={l.intent}
                    className={cn(
                      "inline-flex max-w-[220px] items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[11px]",
                      l.status === "waiting" && "border-border text-muted-foreground/60",
                      l.status === "running" && "border-foreground bg-secondary text-foreground",
                      l.status === "done" && "border-success/40 text-success",
                      l.status === "failed" && "border-danger/40 text-danger",
                    )}
                  >
                    {l.status === "running" && <Loader2 className="size-3 shrink-0 animate-spin" />}
                    {l.status === "done" && <Check className="size-3 shrink-0" />}
                    {l.status === "failed" && <X className="size-3 shrink-0" />}
                    {i + 1}. {l.intent}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 用户意图 */}
          <div className="flex justify-end">
            <div className="max-w-[75%] rounded-lg bg-secondary px-3 py-2 text-sm text-secondary-foreground">{submittedIntent}</div>
          </div>

          {/* 8 节点管线（真实状态 + 回执追踪） */}
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="mb-2 flex items-center justify-between text-sm font-medium">
              <span className="flex items-center gap-2"><Clapperboard className="size-4" /> 生产管线</span>
              <span className="font-mono text-xs text-muted-foreground">{run?.workflowRunId.slice(0, 18)}…</span>
            </div>
            <PipelineStepper stages={toPipelineStages(stages)} />
          </div>

          {/* 管线环节工作台：8 环节增删改查 + 效果预览（点击环节查看/管理） */}
          {agentId !== "image-gen" && (
            <PipelineStageWorkbench
              stages={stages}
              run={run}
              phase={phase}
              meta={{
                onSaveStoryboard: saveStoryboard,
              }}
            />
          )}

          {/* 反拆结果卡（3.5：originalityCheck 真值双态徽章） */}
          {run?.originalityCheck != null && (
            <div className={cn("max-w-[85%] space-y-2 rounded-lg border bg-card p-4", run.originalityCheck ? "border-border" : "border-danger/40")}>
              <div className="flex items-center gap-2 text-sm font-medium">
                反拆完成 <OriginalityBadge pass={!!run.originalityCheck} />
              </div>
              {!run.originalityCheck && (
                <p className="text-xs text-danger">
                  相似度偏高，请在审批时逐镜核对：只保留结构节奏，台词与画面须原创。
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                {(run.hookTypes ?? []).map((h) => (
                  <span key={h} className="rounded-full border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground">{h}</span>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">只复用结构节奏，不复刻原台词原画面。</p>
            </div>
          )}

          {/* 决策 1：审批脚本（storyboard 预览 + 证据链；标题/按钮按 Agent 定制） */}
          {phase === "script-approval" && (
            <div className="max-w-[85%] space-y-3 rounded-lg border border-warning/40 bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Clapperboard className="size-4 text-warning" />
                  {agentId === "digital-human" ? "审批口播稿（决策 1/3）" : agentId === "promo-video" ? "审批促销脚本（决策 1/3）" : "审批脚本（决策 1/3）"}
                </div>
                <ApprovalChannelBadge role={approverRole} />
              </div>
              <div className="space-y-1.5">
                {(run?.storyboard ?? []).map((shot, i) => (
                  <div key={shot.shotId} className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
                    <span className="mr-2 font-mono text-muted-foreground">#{shot.order || i + 1}</span>
                    <span className="text-muted-foreground">{shot.durationSec}s</span>
                    {shot.emotion && <span className="ml-2 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{shot.emotion}</span>}
                    <div className="mt-1 text-muted-foreground">{shot.prompt}</div>
                  </div>
                ))}
              </div>
              {run?.cta && <p className="text-xs text-muted-foreground">CTA：{run.cta}</p>}
              <div className="flex gap-2">
                <Button onClick={() => void approveScript()} disabled={busy} className="flex-1">
                  {busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Check className="mr-1 size-4" />}
                  {agentId === "digital-human" ? "批准口播稿并合成数字人" : "批准脚本并生成分镜候选"}
                </Button>
                <Button onClick={rejectScript} variant="outline" className="flex-1"><X className="mr-1 size-4" /> 拒绝</Button>
              </div>
            </div>
          )}

          {/* image-gen 选图工作区：候选对比选图入素材库（选图即人审，无审批门） */}
          {phase === "images-selection" && run?.imageCandidates && (
            <div className="max-w-[85%] space-y-3 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium"><Image className="size-4" /> 选图工作区</div>
                <span className={cn("text-xs", run.imageCandidates.some((c) => c.selected) ? "text-success" : "text-muted-foreground")}>
                  已选 {run.imageCandidates.filter((c) => c.selected).length}/{run.imageCandidates.length} 张
                </span>
              </div>
              <p className="text-xs text-muted-foreground">点击候选图选用（可多选），选中的图将入素材库；对话即交付，选图即人审。</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {run.imageCandidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void toggleImage(c.id)}
                    title={`${c.provider}/${c.model} · ${c.aspectRatio} · ${c.resolution} · $${c.cost.toFixed(2)}`}
                    className={cn(
                      "flex aspect-square flex-col items-center justify-center gap-1.5 rounded-lg border text-[10px] transition-colors",
                      c.selected
                        ? "border-success/60 bg-success/10 text-success"
                        : "border-border bg-background text-muted-foreground hover:bg-accent",
                    )}
                  >
                    {c.selected ? <CheckCircle2 className="size-6" /> : <Image className="size-6" />}
                    <span>{c.model}</span>
                    <span>{c.aspectRatio}</span>
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <Button onClick={confirmImages} disabled={busy || !run.imageCandidates.some((c) => c.selected)} className="flex-1">
                  <Check className="mr-1 size-4" /> 完成选图（入素材库）
                </Button>
              </div>
            </div>
          )}

          {/* 3.6 分镜审批工作区：逐镜对比候选并选片（决策 1 批准后、成片合成前） */}
          {phase === "shots-selection" && run?.shotCandidates && (
            <div className="max-w-[85%] space-y-3 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium"><Clapperboard className="size-4" /> 分镜选片工作区</div>
                <span className={cn("text-xs", allShotsSelected ? "text-success" : "text-muted-foreground")}>
                  已选 {Object.keys(shotSelections).length}/{run.shotCandidates.length} 镜
                </span>
              </div>
              <p className="text-xs text-muted-foreground">每镜选 1 条，全部选完后提交进入合成。</p>
              <ShotCandidateGrid shots={shotRows} onSelect={selectShot} />
              <div className="flex gap-2">
                <Button onClick={() => void confirmShotSelection()} disabled={busy || !allShotsSelected} className="flex-1">
                  {busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Check className="mr-1 size-4" />}
                  确认选片并合成成片
                </Button>
              </div>
              {!allShotsSelected && (
                <p className="text-xs text-muted-foreground">还有 {run.shotCandidates.length - Object.keys(shotSelections).length} 镜未选。</p>
              )}
            </div>
          )}

          {/* 决策 2：审批成片（完整视频预览 + 分发渠道/token 直填入口） */}
          {phase === "video-approval" && (
            <VideoApprovalCard
              masterDurationSec={run?.masterDurationSec ?? 0}
              voiceDetail={stages.find((s) => s.id === "voice")?.detail}
              busy={busy}
              approverRoleBadge={<ApprovalChannelBadge role={approverRole} />}
              onApprove={(platforms) => void handleApproveVideo(platforms)}
              onReject={rejectVideo}
            />
          )}

          {/* 分发回执 */}
          {(phase === "monitoring" || phase === "next-approval" || phase === "done") && run?.publishReceipts && (
            <div className="max-w-[85%] space-y-2 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center gap-2 text-sm font-medium"><Eye className="size-4" /> 分发回执</div>
              {run.publishReceipts.map((r) => (
                <div key={r.platform} className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-xs">
                  <span className="font-mono">{r.platform}</span>
                  {r.outcome === "success"
                    ? <a href={r.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">草稿已上传 ↗</a>
                    : <span className="text-danger">{r.failureReason ?? "失败"}</span>}
                </div>
              ))}
            </div>
          )}

          {/* 监控快照 */}
          {(phase === "monitoring" || phase === "next-approval" || phase === "done") && run?.snapshots && run.snapshots.length > 0 && (
            <div className="max-w-[85%] space-y-2 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center gap-2 text-sm font-medium"><BarChart3 className="size-4" /> 24h 数据快照</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {run.snapshots.slice(0, 6).map((s, i) => (
                  <div key={i} className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
                    <div className="text-muted-foreground">{s.platform} · {s.interval}</div>
                    <div>浏览 {s.views} · 完播 {(s.completionRate * 100).toFixed(0)}%</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 决策 3：下一条建议（4.2 结构化：表现摘要 + 依据指标 + 降级提示） */}
          {phase === "next-approval" && (
            <div className="max-w-[85%] space-y-3 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium"><Sparkles className="size-4" /> 审批下一条建议（决策 3/3）</div>
                <div className="flex items-center gap-1.5">
                  <ApprovalChannelBadge role={approverRole} />
                  {run?.verdict && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
                      run.verdict.improved
                        ? "border-success/40 text-success"
                        : "border-warning/40 text-warning",
                    )}
                  >
                    <TrendingUp className="size-3.5" />
                    {run.verdict.improved ? "跑赢基线" : "未达基线"}
                  </span>
                )}
                </div>
              </div>
              {run?.verdict && <p className="text-sm text-muted-foreground">本轮评估：{run.verdict.verdict}</p>}

              {/* 评估依据：本轮表现指标 */}
              {run?.feedbackCurrent && (
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-background p-2.5 sm:grid-cols-5">
                  {[
                    { label: "浏览", value: fmtCompact(run.feedbackCurrent.totalViews) },
                    { label: "完播", value: `${(run.feedbackCurrent.avgCompletionRate * 100).toFixed(0)}%` },
                    { label: "互动", value: fmtCompact(run.feedbackCurrent.totalEngagement) },
                    { label: "涨粉", value: fmtCompact(run.feedbackCurrent.totalFollowers) },
                    { label: "转化", value: fmtCompact(run.feedbackCurrent.totalConversions) },
                  ].map((m) => (
                    <div key={m.label} className="text-center text-xs">
                      <div className="text-muted-foreground">{m.label}</div>
                      <div className="mt-0.5 font-medium tabular-nums">{m.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* 建议正文 */}
              <div className="rounded-lg border border-border bg-secondary px-3 py-2.5">
                <div className="text-xs text-muted-foreground">下一条选题建议</div>
                <p className="mt-1 text-sm text-secondary-foreground">{run?.suggestion}</p>
              </div>

              {/* 降级提示（限流/负反馈信号） */}
              {run?.degradation?.degrade && (
                <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-card px-3 py-2 text-xs text-warning">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>检测到平台限流/负反馈信号，下一轮分发将降级为 SEMI_AUTO。{run.degradation.reason}</span>
                </div>
              )}

              <div className="flex gap-2">
                <Button onClick={() => void approveNext()} disabled={busy} className="flex-1">{busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Check className="mr-1 size-4" />} 批准（创建下一条）</Button>
                <Button onClick={rejectNext} variant="outline" className="flex-1"><X className="mr-1 size-4" /> 拒绝</Button>
              </div>
            </div>
          )}

          {/* 完成 */}
          {phase === "done" && (
            <div className="max-w-[85%] space-y-2 rounded-lg border border-success/40 bg-card p-4">
              <div className="text-sm font-medium">内容工厂闭环完成</div>
              <p className="text-sm text-muted-foreground">下一轮任务已派发，进入反哺闭环。</p>
              <Button onClick={handleReset} variant="outline" size="sm"><RotateCcw className="mr-1 size-4" /> 开始新任务</Button>
            </div>
          )}

          {/* 错误卡（人性化消息 + 引导） */}
          {phase === "failed" && error && (
            <div className="max-w-[85%] space-y-3 rounded-lg border border-danger/40 bg-card p-4">
              <div className="flex items-start gap-2 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
                <div>
                  <div className="font-medium">{error.message}</div>
                  {error.raw && error.raw !== error.message && <div className="mt-1 text-xs text-muted-foreground">原始错误：{error.raw}</div>}
                </div>
              </div>
              <Button onClick={handleReset} variant="outline" size="sm"><RotateCcw className="mr-1 size-4" /> 修正后重试</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 紧凑数字格式：1.2K / 3.4M（决策 3 表现指标用） */
function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** 审批通道标识（4.4）：ADMIN/OWNER 可审全部；MEMBER 仅本人提交（后端 decide 强制校验） */
function ApprovalChannelBadge({ role }: { role: string | null }) {
  if (role === "ADMIN" || role === "OWNER") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-success/40 px-2 py-0.5 text-[11px] font-medium text-success" title="管理员可审批工作区内全部检查点">
        <ShieldCheck className="size-3" /> {role === "OWNER" ? "所有者" : "管理员"}审批通道
      </span>
    );
  }
  if (role === "MEMBER") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground" title="成员只能审批自己提交的检查点（服务端强制）">
        <FileCheck className="size-3" /> 成员审批 · 仅限本人提交
      </span>
    );
  }
  return null;
}
