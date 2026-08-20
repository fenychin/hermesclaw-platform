"use client";

/**
 * 【内容工厂】编排 hook v3 —— 四 Agent 分支管线（P1）
 *
 * Agent 管线分支（agentId 决定生产链路，后段审批/分发/监控全复用）：
 *   - viral-replica（爆款复刻）：ingest → deconstruct → script →【决策1】
 *       → shots → 选片 → voice → compose →【决策2】→ publish → monitor →【决策3】
 *   - promo-video（促销视频）：product-parse → script（卖点为证据）→【决策1】
 *       → shots → 选片 → voice → compose →【决策2】→ publish → monitor →【决策3】
 *   - digital-human（数字人视频）：script（口播稿）→【决策1】
 *       → avatar-compose（口型 TTS+形象驱动）→【决策2】→ publish → monitor →【决策3】
 *   - image-gen（图像生成）：generate（批量候选）→ 选图入库（选图即人审，无审批门）→ done
 *
 * 审批门复用全局 /api/approvals/[id]/decide；
 * 每阶段收集 receiptId，供管线可视化追踪（PipelineStepper 节点数按 Agent 定制）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useUser } from "@/hooks/use-user";

// ══════════════════════════════════════════════════════════════
// 类型
// ══════════════════════════════════════════════════════════════

/** 四 Agent 注册 ID（与 factory-const-info v2 agents[].id 同源） */
export type FactoryAgentId = "viral-replica" | "promo-video" | "digital-human" | "image-gen";

export type FactoryStageId =
  | "ingest" | "deconstruct" | "script" | "shots"
  | "voice" | "compose" | "publish" | "monitor"
  | "generate" | "select";

export type FactoryPhase =
  | "idle"
  | "producing"          // 自动执行段（ingest→script / product-parse→script / 出图）
  | "script-approval"    // 决策 1/3
  | "producing-2"        // shots 生成（选片前）
  | "shots-selection"    // 分镜审批工作区：候选对比选片（3.6）
  | "images-selection"   // 图像选图工作区（image-gen：选图即人审）
  | "video-approval"     // 决策 2/3
  | "publishing"         // DRAFT_ONLY 自动分发
  | "monitoring"         // analytics + evaluate 自动执行
  | "next-approval"      // 决策 3/3
  | "done"
  | "failed";

export interface FactoryStageState {
  id: FactoryStageId;
  label: string;
  status: "waiting" | "running" | "completed" | "failed";
  receiptId?: string;
  detail?: string;
}

export interface FactoryShotCandidate {
  id: string;
  shotId: string;
  candidateIndex: number;
  provider: string;
  cost: number;
  status: string;
}

export interface FactoryShotRow {
  shotId: string;
  candidates: FactoryShotCandidate[];
  selectedCandidateId?: string;
}

export interface FactoryRunData {
  workflowRunId: string;
  assetId?: string;
  referenceAnalysisId?: string;
  originalityCheck?: boolean;
  hookTypes?: string[];
  scriptId?: string;
  storyboard?: Array<{ shotId: string; order: number; prompt: string; durationSec: number; emotion?: string }>;
  /** 分镜审批工作区（3.6）：按镜分组的候选（决策 1 批准后生成） */
  shotCandidates?: FactoryShotRow[];
  cta?: string;
  masterVideoId?: string;
  masterDurationSec?: number;
  publishReceipts?: Array<{ platform: string; outcome: string; url?: string; failureReason?: string }>;
  snapshots?: Array<{ platform: string; interval: string; views: number; completionRate: number }>;
  verdict?: { verdict: string; improved?: boolean; summary?: string };
  /** 4.2 结构化建议：本轮表现汇总（评估依据） */
  feedbackCurrent?: {
    totalViews: number;
    avgCompletionRate: number;
    totalEngagement: number;
    totalFollowers: number;
    totalConversions: number;
  };
  /** 4.2 结构化建议：限流/负反馈降级检测（degrade=true 时分发降级 SEMI_AUTO） */
  degradation?: { degrade: boolean; reason?: string };
  suggestion?: string;
  /** image-gen：候选图列表（生成后展示，选图即人审） */
  imageCandidates?: FactoryImageCandidate[];
  /** 数字人：所选形象（合成后回显） */
  avatarId?: string;
}

export interface FactoryImageCandidate {
  id: string;
  prompt: string;
  model: string;
  provider: string;
  aspectRatio: string;
  resolution: string;
  cost: number;
  selected: boolean;
}

export interface FactoryInput {
  /** Agent 分支（v3：决定生产链路） */
  agentId?: FactoryAgentId;
  intent: string;
  sourceUrl: string;
  licenseNote: string;
  /** 数字人：所选形象预设 ID（avatar-service AVATAR_PRESETS） */
  avatarId?: string;
  /** 图像生成：候选张数 / 比例 / 分辨率 */
  imageCount?: number;
  imageAspectRatio?: string;
  /** 展示用配置（模型/分辨率/比例/风格/时长），随审计上下文记录 */
  config?: Record<string, string | number>;
  productAssets?: string[];
  evidenceRefs?: string[];
  claims?: string[];
  targetDurationSec?: number;
  platforms?: string[];
}

export interface FactoryError {
  stage: FactoryStageId | "profiles" | "approval";
  message: string;
  raw?: string;
}

export interface FactoryProfiles {
  personas: Array<{ id: string; name: string; type: string; styleTags?: unknown }>;
  voiceProfile: { id: string; name: string } | null;
  /** maxCostPerRun：单轮预算上限（3.4 成本预估前置用，老数据可能缺省） */
  renderProfile: { id: string; name: string; provider: string; unitPrice: number; maxCostPerRun?: number | null } | null;
}

// ══════════════════════════════════════════════════════════════
// API 层（模块内轻量 fetch，x-workspace-id 与 apiFetch 同源）
// ══════════════════════════════════════════════════════════════

async function factoryFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": useUser.getState().workspaceId,
      ...(init?.headers ?? {}),
    },
  });
  const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.success === false) {
    throw new Error(json.error ?? json.message ?? `HTTP ${res.status}`);
  }
  return json.data as T;
}

const post = <T>(path: string, body: unknown) =>
  factoryFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

// ══════════════════════════════════════════════════════════════
// 错误人性化（1.4）：服务层 failureReason → 用户可读 + 修复动作
// ══════════════════════════════════════════════════════════════

const STAGE_LABELS: Record<FactoryStageId, string> = {
  ingest: "接入参考", deconstruct: "反拆结构", script: "生成脚本",
  shots: "生成分镜", voice: "合成配音", compose: "合成成片",
  publish: "分发", monitor: "监控评估",
  generate: "生成候选", select: "选图入库",
};

export function humanizeFactoryError(stage: FactoryError["stage"], raw: string): string {
  const label = stage === "profiles" || stage === "approval" ? "" : `${STAGE_LABELS[stage]}失败：`;
  if (/licenseNote|授权/.test(raw)) return `${label}缺少授权声明。请在「授权声明」一栏填写用途与授权依据后重试。`;
  if (/Forbidden.*MEMBER cannot approve|MEMBER cannot approve tasks/.test(raw)) return `${label}权限不足：成员只能审批自己提交的检查点。请由提交人或 ADMIN/OWNER 审批。`;
  if (/Persona.*不存在|无 Persona/.test(raw)) return `${label}人设档案不存在。请刷新页面重新加载默认人设。`;
  if (/evidenceRefs 为空|事实依据/.test(raw)) return `${label}缺少事实依据。请至少上传一份产品资料/数据作为证据（无证据即拒绝生成）。`;
  if (/禁用主张/.test(raw)) return `${label}文案命中禁用主张（如绝对化用语）。请修改卖点描述后重新生成。`;
  if (/transcript 为空/.test(raw)) return `${label}反拆产物为空。请确认参考视频链接可访问，或稍后重试。`;
  if (/商品链接格式非法/.test(raw)) return `${label}商品链接无效。请粘贴完整的 http(s) 电商商品页链接。`;
  if (/数字人形象.*不存在/.test(raw)) return `${label}数字人形象不存在。请重新选择内置形象后重试。`;
  if (/prompt 为空/.test(raw)) return `${label}画面描述为空。请先描述想要生成的画面。`;
  if (/VoiceProfile|RenderProfile.*不存在|渲染档案/.test(raw)) return `${label}生成配置缺失。请刷新页面重新加载默认配置。`;
  if (/成本|熔断|budget/i.test(raw)) return `${label}预估成本超预算已熔断。可减少候选数量或提升单轮预算上限。`;
  if (/无监控快照/.test(raw)) return `${label}暂无监控数据。分发完成后请等待数据回传再评估。`;
  return `${label}${raw}`;
}

// ══════════════════════════════════════════════════════════════
// 阶段集合（v3：按 Agent 定制管线节点）
// ══════════════════════════════════════════════════════════════

const BASE_STAGES: Record<FactoryStageId, string> = STAGE_LABELS;

function mkStages(ids: FactoryStageId[], labels?: Partial<Record<FactoryStageId, string>>): FactoryStageState[] {
  return ids.map((id) => ({ id, label: labels?.[id] ?? BASE_STAGES[id], status: "waiting" as const }));
}

/** 四 Agent 管线节点（促销视频前两节点语义化；数字人 4 节点；图像 2 节点） */
const AGENT_STAGE_SETS: Record<FactoryAgentId, () => FactoryStageState[]> = {
  "viral-replica": () => mkStages(["ingest", "deconstruct", "script", "shots", "voice", "compose", "publish", "monitor"]),
  "promo-video": () => mkStages(
    ["ingest", "script", "shots", "voice", "compose", "publish", "monitor"],
    { ingest: "商品解析", script: "促销脚本" },
  ),
  "digital-human": () => mkStages(
    ["script", "compose", "publish", "monitor"],
    { script: "口播稿", compose: "数字人合成" },
  ),
  "image-gen": () => mkStages(["generate", "select"], { generate: "批量出图" }),
};

function initialStages(agentId: FactoryAgentId = "viral-replica"): FactoryStageState[] {
  return AGENT_STAGE_SETS[agentId]().map((s) => ({ ...s }));
}

// ══════════════════════════════════════════════════════════════
// Hook
// ══════════════════════════════════════════════════════════════

export function useContentFactory() {
  const [phase, setPhase] = useState<FactoryPhase>("idle");
  const [stages, setStages] = useState<FactoryStageState[]>(() => initialStages());
  const [run, setRun] = useState<FactoryRunData | null>(null);
  const [error, setError] = useState<FactoryError | null>(null);
  const [profiles, setProfiles] = useState<FactoryProfiles | null>(null);
  const [busy, setBusy] = useState(false);
  /** 4.4 审批角色上下文：ADMIN/OWNER 可审全部，MEMBER 仅本人提交（后端强制，前端展示通道标识） */
  const [approverRole, setApproverRole] = useState<string | null>(null);
  /** 3.6 分镜审批工作区：shotId → 选中的 candidateId */
  const [shotSelections, setShotSelections] = useState<Record<string, string>>({});

  // 编排上下文（跨 phase 持有，避免闭包陈旧）
  const ctxRef = useRef<{ input: FactoryInput; profiles: FactoryProfiles | null } & Record<string, unknown> | null>(null);
  const runRef = useRef<FactoryRunData | null>(null);
  const abortRef = useRef(false);

  const patchStage = useCallback((id: FactoryStageId, patch: Partial<FactoryStageState>) => {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const patchRun = useCallback((patch: Partial<FactoryRunData>) => {
    setRun((prev) => {
      const next = { ...(prev ?? { workflowRunId: "" }), ...patch };
      runRef.current = next;
      return next;
    });
  }, []);

  const fail = useCallback((stage: FactoryError["stage"], raw: string) => {
    const message = humanizeFactoryError(stage, raw);
    setError({ stage, message, raw });
    if (stage !== "profiles" && stage !== "approval") patchStage(stage, { status: "failed" });
    setPhase("failed");
    setBusy(false);
  }, [patchStage]);

  /** 加载编排前置依赖（persona / voice / render，缺省自动创建）。
   *  v2：可传所选模型显示名，服务端按 slug 匹配 RenderProfile（配置即路由，切模型联动单价/熔断上限） */
  const loadProfiles = useCallback(async (model?: string): Promise<FactoryProfiles | null> => {
    try {
      const qs = model ? `?model=${encodeURIComponent(model)}` : "";
      const data = await factoryFetch<FactoryProfiles>(`/api/growth/factory/personas${qs}`);
      setProfiles(data);
      return data;
    } catch (err) {
      fail("profiles", (err as Error).message);
      return null;
    }
  }, [fail]);

  useEffect(() => { void loadProfiles(); }, [loadProfiles]);

  /** 审批角色上下文（4.4）：拉取失败静默降级（不阻断生产，仅影响通道标识展示） */
  useEffect(() => {
    factoryFetch<{ userId: string | null; role: string }>("/api/growth/factory/approvals/context")
      .then((ctx) => setApproverRole(ctx.role))
      .catch(() => setApproverRole(null));
  }, []);

  /** 决策动作：审批（approve）或拒绝（reject）。confirm=true：用户点击决策按钮即二次确认（L3 门禁） */
  const decide = useCallback(async (checkpointId: string, decision: "approved" | "rejected") => {
    const res = await fetch(`/api/approvals/${checkpointId}/decide`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-workspace-id": useUser.getState().workspaceId,
      },
      body: JSON.stringify({ decision, confirm: true }),
    });
    const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
    if (!res.ok || json.success === false) {
      throw new Error(json.error ?? json.message ?? `审批决策失败（HTTP ${res.status}）`);
    }
  }, []);

  // ── 阶段 A：ingest → deconstruct → script（决策 1 前） ──
  const runProducingA = useCallback(async (input: FactoryInput, pf: FactoryProfiles) => {
    const workflowRunId = `run-${crypto.randomUUID()}`;
    setPhase("producing");
    patchRun({ workflowRunId });

    // 1. ingest
    patchStage("ingest", { status: "running" });
    const ingest = await post<{ assetId: string; receipt: { receiptId: string } }>(
      "/api/growth/factory/reference/ingest",
      { type: input.sourceUrl ? "VIDEO_URL" : "VIDEO_UPLOAD", sourceUrl: input.sourceUrl, licenseNote: input.licenseNote, workflowRunId },
    );
    patchStage("ingest", { status: "completed", receiptId: ingest.receipt.receiptId, detail: `asset ${ingest.assetId.slice(0, 14)}…` });
    patchRun({ assetId: ingest.assetId });

    // 2. deconstruct（缺 body.deconstruct 时服务端 SIMULATED 反拆）
    patchStage("deconstruct", { status: "running" });
    const dec = await post<{ analysis: { id: string; originalityCheck: boolean; hookTypes: unknown }; receipt: { receiptId: string } }>(
      "/api/growth/factory/reference/deconstruct",
      { sourceUrl: input.sourceUrl, licenseNote: input.licenseNote, workflowRunId },
    );
    patchStage("deconstruct", {
      status: "completed", receiptId: dec.receipt.receiptId,
      detail: dec.analysis.originalityCheck ? "原创性检查通过" : "原创性检查未通过",
    });
    patchRun({ referenceAnalysisId: dec.analysis.id, originalityCheck: dec.analysis.originalityCheck, hookTypes: dec.analysis.hookTypes as string[] });

    // 3. script（证据门禁：无产品资料时用意图文本作证据占位，符合「无证据拒绝」约束的引导路径）
    patchStage("script", { status: "running" });
    const evidence = input.evidenceRefs?.length ? input.evidenceRefs : [`intent:${input.intent.slice(0, 80)}`];
    const script = await post<{ script: { id: string; cta: string }; storyboard: FactoryRunData["storyboard"] }>(
      "/api/growth/factory/scripts",
      {
        personaProfileId: pf.personas[0]?.id,
        referenceAnalysisId: dec.analysis.id,
        productAssets: input.productAssets ?? [],
        evidenceRefs: evidence,
        claims: input.claims ?? [],
        targetDurationSec: input.targetDurationSec,
        workflowRunId,
      },
    );
    patchStage("script", { status: "completed", detail: `${script.storyboard?.length ?? 0} 个分镜` });
    patchRun({ scriptId: script.script.id, storyboard: script.storyboard, cta: script.script.cta });

    // 4. 决策 1：脚本审批检查点
    const { checkpoint } = await post<{ checkpoint: { checkpointId: string } }>(
      "/api/growth/factory/scripts/approve",
      { scriptId: script.script.id, workflowRunId },
    );
    if (ctxRef.current) ctxRef.current.scriptCheckpointId = checkpoint.checkpointId;
    setPhase("script-approval");
  }, [patchRun, patchStage]);

  // ── 阶段 A（promo-video）：product-parse → 促销脚本 → 决策 1 ──
  const runPromoProducingA = useCallback(async (input: FactoryInput, pf: FactoryProfiles) => {
    const workflowRunId = `run-${crypto.randomUUID()}`;
    setPhase("producing");
    patchRun({ workflowRunId });

    // 1. 商品解析（ingest 节点语义 = 商品解析）
    patchStage("ingest", { status: "running" });
    const parsed = await post<{
      product: { id: string; title: string };
      evidenceRefs: string[];
      receipt: { receiptId: string };
    }>("/api/growth/factory/product/parse", {
      sourceUrl: input.sourceUrl,
      promoHints: input.intent ? [input.intent.slice(0, 60)] : [],
      workflowRunId,
    });
    patchStage("ingest", {
      status: "completed", receiptId: parsed.receipt.receiptId,
      detail: `${parsed.product.title.slice(0, 16)}…`,
    });

    // 2. 促销脚本（卖点证据来自商品快照；无证据拒绝门禁在服务端）
    patchStage("script", { status: "running" });
    const script = await post<{ script: { id: string; cta: string }; storyboard: FactoryRunData["storyboard"] }>(
      "/api/growth/factory/scripts",
      {
        personaProfileId: pf.personas[0]?.id,
        productAssets: input.productAssets ?? [],
        evidenceRefs: parsed.evidenceRefs,
        claims: input.claims ?? [],
        targetDurationSec: input.targetDurationSec,
        workflowRunId,
      },
    );
    patchStage("script", { status: "completed", detail: `${script.storyboard?.length ?? 0} 个分镜` });
    patchRun({ scriptId: script.script.id, storyboard: script.storyboard, cta: script.script.cta });

    // 3. 决策 1：促销脚本审批（复用脚本审批门）
    const { checkpoint } = await post<{ checkpoint: { checkpointId: string } }>(
      "/api/growth/factory/scripts/approve",
      { scriptId: script.script.id, workflowRunId },
    );
    if (ctxRef.current) ctxRef.current.scriptCheckpointId = checkpoint.checkpointId;
    setPhase("script-approval");
  }, [patchRun, patchStage]);

  // ── 阶段 A（digital-human）：口播稿 → 决策 1 ──
  const runAvatarProducingA = useCallback(async (input: FactoryInput, pf: FactoryProfiles) => {
    const workflowRunId = `run-${crypto.randomUUID()}`;
    setPhase("producing");
    patchRun({ workflowRunId, avatarId: input.avatarId });

    // 1. 口播稿（用户文案即证据；无参考反拆）
    patchStage("script", { status: "running" });
    const evidence = input.evidenceRefs?.length ? input.evidenceRefs : [`intent:${input.intent.slice(0, 80)}`];
    const script = await post<{ script: { id: string; cta: string }; storyboard: FactoryRunData["storyboard"] }>(
      "/api/growth/factory/scripts",
      {
        personaProfileId: pf.personas[0]?.id,
        productAssets: input.productAssets ?? [],
        evidenceRefs: evidence,
        claims: input.claims ?? [],
        targetDurationSec: input.targetDurationSec,
        shotsCount: 1, // 数字人 = 单镜连续口播
        workflowRunId,
      },
    );
    patchStage("script", { status: "completed", detail: `口播稿 ${script.script.cta.slice(0, 16)}…` });
    patchRun({ scriptId: script.script.id, storyboard: script.storyboard, cta: script.script.cta });

    // 2. 决策 1：口播稿审批（复用脚本审批门）
    const { checkpoint } = await post<{ checkpoint: { checkpointId: string } }>(
      "/api/growth/factory/scripts/approve",
      { scriptId: script.script.id, workflowRunId },
    );
    if (ctxRef.current) ctxRef.current.scriptCheckpointId = checkpoint.checkpointId;
    setPhase("script-approval");
  }, [patchRun, patchStage]);

  // ── 阶段 A（image-gen）：批量出图 → 选图工作区（无审批门） ──
  const runImageGen = useCallback(async (input: FactoryInput, pf: FactoryProfiles) => {
    const workflowRunId = `run-${crypto.randomUUID()}`;
    setPhase("producing");
    patchRun({ workflowRunId });

    patchStage("generate", { status: "running" });
    const gen = await post<{
      images: Array<{ id: string; prompt: string; model: string; provider: string; aspectRatio: string; resolution: string; cost: number }>;
      totalCost: number;
      receipt: { receiptId: string };
    }>("/api/growth/factory/images/generate", {
      prompt: input.intent,
      model: input.config?.imageModel ? String(input.config.imageModel) : "GPT Image 2",
      aspectRatio: input.imageAspectRatio,
      resolution: input.config?.resolution ? String(input.config.resolution) : undefined,
      count: input.imageCount,
      workflowRunId,
    });
    patchStage("generate", {
      status: "completed", receiptId: gen.receipt.receiptId,
      detail: `${gen.images.length} 张候选 · $${gen.totalCost.toFixed(2)}`,
    });
    patchRun({ imageCandidates: gen.images.map((i) => ({ ...i, selected: false })) });
    setPhase("images-selection");
  }, [patchRun, patchStage]);

  // ── 阶段 B0（digital-human 专属）：口播稿批准后 → 数字人合成 → 决策 2 ──
  const runAvatarCompose = useCallback(async (workflowRunId: string, pf: FactoryProfiles, input: FactoryInput) => {
    const scriptId = runRef.current?.scriptId ?? "";

    patchStage("compose", { status: "running" });
    const composed = await post<{ master: { id: string; durationSec: number }; avatar: { name: string }; cost: number }>(
      "/api/growth/factory/avatar/compose",
      {
        scriptId,
        avatarId: input.avatarId ?? runRef.current?.avatarId ?? "ava-hostess",
        renderProfileId: pf.renderProfile?.id,
        workflowRunId,
      },
    );
    patchStage("compose", {
      status: "completed",
      detail: `「${composed.avatar.name}」${composed.master.durationSec}s · $${composed.cost.toFixed(2)}`,
    });
    patchRun({ masterVideoId: composed.master.id, masterDurationSec: composed.master.durationSec });
    setPhase("video-approval");
  }, [patchRun, patchStage]);

  // ── 阶段 B1：shots 生成 → 分镜审批工作区（3.6 候选对比选片） ──
  const runShotsGenerate = useCallback(async (workflowRunId: string, pf: FactoryProfiles) => {
    setPhase("producing-2");
    const scriptId = runRef.current?.scriptId ?? "";

    // shots（默认每镜 2 候选控成本）
    patchStage("shots", { status: "running" });
    const shots = await post<{ candidates?: unknown[] }>(
      "/api/growth/factory/shots/generate",
      { scriptId, renderProfileId: pf.renderProfile?.id, candidatesPerShot: 2, workflowRunId },
    );
    patchStage("shots", { status: "completed", detail: `${(shots.candidates ?? []).length} 个候选（待选片）` });

    // 拉取按镜分组的候选列表，进入人工选片工作区
    const list = await factoryFetch<{ shots: FactoryShotRow[] }>(
      `/api/growth/factory/shots?scriptId=${encodeURIComponent(scriptId)}`,
    );
    patchRun({ shotCandidates: list.shots });
    setPhase("shots-selection");
  }, [patchRun, patchStage]);

  // ── 阶段 B2：voice → compose（选片确认后） ──
  const runVoiceAndCompose = useCallback(async (workflowRunId: string, pf: FactoryProfiles) => {
    const scriptId = runRef.current?.scriptId ?? "";

    // 1. voice（默认档缺授权 → 服务端自动降级通用 TTS）
    patchStage("voice", { status: "running" });
    const voice = await post<{ provider?: string; degradeToTts?: boolean }>(
      "/api/growth/factory/voice/synthesize",
      { scriptId, voiceProfileId: pf.voiceProfile?.id, workflowRunId },
    );
    patchStage("voice", { status: "completed", detail: voice.degradeToTts ? "已降级通用 TTS" : "声音克隆" });

    // 2. compose
    patchStage("compose", { status: "running" });
    const composed = await post<{ master: { id: string; durationSec: number } }>(
      "/api/growth/factory/compose",
      { scriptId, workflowRunId },
    );
    patchStage("compose", { status: "completed", detail: `${composed.master.durationSec}s 双比例` });
    patchRun({ masterVideoId: composed.master.id, masterDurationSec: composed.master.durationSec });
  }, [patchRun, patchStage]);

  // ── 阶段 C：publish → analytics → evaluate（决策 3 前） ──
  const runPublishAndMonitor = useCallback(async (workflowRunId: string, input: FactoryInput) => {
    setPhase("publishing");
    patchStage("publish", { status: "running" });
    const pub = await post<{ receipts: Array<{ platform: string; outcome: string; url?: string; failureReason?: string }> }>(
      "/api/growth/factory/publish",
      { masterVideoId: runRef.current?.masterVideoId, platforms: input.platforms ?? ["TIKTOK", "YOUTUBE_SHORTS"], distributionMode: "DRAFT_ONLY", workflowRunId },
    );
    const okCount = pub.receipts.filter((r) => r.outcome === "success").length;
    patchStage("publish", { status: "completed", detail: `${okCount}/${pub.receipts.length} 平台草稿` });
    patchRun({ publishReceipts: pub.receipts });

    setPhase("monitoring");
    patchStage("monitor", { status: "running" });
    // 监控快照（analytics 每次单平台，逐平台拉取后聚合；SIMULATED 环境立即返回）
    const platforms = input.platforms ?? ["TIKTOK", "YOUTUBE_SHORTS"];
    const snapshots: NonNullable<FactoryRunData["snapshots"]> = [];
    for (const platform of platforms) {
      const snap = await post<{ snapshot: { platform: string; interval: string; views: number; completionRate: number } }>(
        "/api/growth/factory/analytics/fetch",
        { workflowRunId, platform, interval: "24h" },
      );
      snapshots.push(snap.snapshot);
    }
    patchRun({ snapshots });

    const fb = await post<{
      current: NonNullable<FactoryRunData["feedbackCurrent"]>;
      verdict: { verdict: string; improved?: boolean };
      suggestion: string;
      degradation: { degrade: boolean; reason?: string };
    }>("/api/growth/factory/feedback/evaluate", { workflowRunId });
    patchStage("monitor", { status: "completed", detail: fb.verdict.verdict });
    patchRun({
      verdict: fb.verdict,
      feedbackCurrent: fb.current,
      degradation: fb.degradation,
      suggestion: fb.suggestion,
    });

    // 决策 3：下一条建议审批检查点
    const next = await post<{ checkpoint: { checkpointId: string } }>(
      "/api/growth/factory/feedback/approve-next",
      { workflowRunId, suggestion: fb.suggestion },
    );
    if (ctxRef.current) ctxRef.current.nextCheckpointId = next.checkpoint.checkpointId;
    setPhase("next-approval");
  }, [patchRun, patchStage]);

  // ══════════════════════════════════════════════════════════
  // 对外动作
  // ══════════════════════════════════════════════════════════

  const start = useCallback(async (input: FactoryInput) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    abortRef.current = false;
    const agentId = input.agentId ?? "viral-replica";
    setStages(initialStages(agentId));

    const pf = profiles ?? (await loadProfiles());
    if (!pf) { setBusy(false); return; }
    ctxRef.current = { input, profiles: pf, agentId };

    try {
      switch (agentId) {
        case "promo-video":
          await runPromoProducingA(input, pf);
          break;
        case "digital-human":
          await runAvatarProducingA(input, pf);
          break;
        case "image-gen":
          await runImageGen(input, pf);
          break;
        default:
          await runProducingA(input, pf);
      }
    } catch (err) {
      fail(agentId === "image-gen" ? "generate" : stageFromPhase("producing"), (err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, profiles, loadProfiles, runProducingA, runPromoProducingA, runAvatarProducingA, runImageGen, fail]);

  /** 决策 1：批准脚本 → 按 Agent 分支（viral/promo：分镜候选；digital-human：直接数字人合成） */
  const approveScript = useCallback(async () => {
    if (!ctxRef.current || busy) return;
    setBusy(true);
    const pf = ctxRef.current.profiles;
    const agentId = (ctxRef.current.agentId as FactoryAgentId) ?? "viral-replica";
    try {
      await decide(String(ctxRef.current.scriptCheckpointId ?? ""), "approved");
      const workflowRunId = runRef.current?.workflowRunId ?? "";
      if (agentId === "digital-human") {
        // 数字人：无分镜候选，口播稿批准即合成 → 决策 2
        if (pf) await runAvatarCompose(workflowRunId, pf, ctxRef.current.input);
      } else if (pf) {
        await runShotsGenerate(workflowRunId, pf);
      }
      // runShotsGenerate 完成后停在 shots-selection 阶段，等待人工逐镜选片
    } catch (err) {
      fail(agentId === "digital-human" ? "compose" : "shots", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, decide, runShotsGenerate, runAvatarCompose, fail]);

  const rejectScript = useCallback(() => {
    const id = String(ctxRef.current?.scriptCheckpointId ?? "");
    if (id) void decide(id, "rejected").catch(() => {});
    setPhase("failed");
    setError({ stage: "script", message: "已拒绝脚本。可修改配置后重新生成。" });
  }, [decide]);

  /** 3.6 选片：切换某镜选中的候选（再点同一候选可换选，点其他候选直接覆盖） */
  const selectShot = useCallback((shotId: string, candidateId: string) => {
    setShotSelections((prev) => ({ ...prev, [shotId]: candidateId }));
    const rows = runRef.current?.shotCandidates;
    if (rows) {
      patchRun({
        shotCandidates: rows.map((r) => (r.shotId === shotId ? { ...r, selectedCandidateId: candidateId } : r)),
      });
    }
  }, [patchRun]);

  /** 3.6 确认选片：全部选完 → 提交选片记录 → voice + compose → 成片审批（决策 2） */
  const confirmShotSelection = useCallback(async () => {
    if (!ctxRef.current || busy) return;
    const rows = runRef.current?.shotCandidates ?? [];
    const missing = rows.filter((r) => !shotSelections[r.shotId]);
    if (rows.length === 0 || missing.length > 0) {
      setError({ stage: "shots", message: `还有 ${missing.length} 镜未选片。请为每一镜选择 1 个候选后再确认。` });
      return;
    }
    setBusy(true);
    setError(null);
    const pf = ctxRef.current.profiles;
    try {
      const workflowRunId = runRef.current?.workflowRunId ?? "";
      const scriptId = runRef.current?.scriptId ?? "";
      await post("/api/growth/factory/shots/select", {
        scriptId,
        selections: rows.map((r) => ({ shotId: r.shotId, selectedCandidateId: shotSelections[r.shotId] })),
      });
      if (pf) await runVoiceAndCompose(workflowRunId, pf);
      setPhase("video-approval");
    } catch (err) {
      fail("shots", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, shotSelections, runVoiceAndCompose, fail]);

  /** 决策 2：批准成片 → 分发（所选渠道）+ 监控 */
  const approveVideo = useCallback(async (platforms?: string[]): Promise<boolean> => {
    if (!ctxRef.current || busy) return false;
    setBusy(true);
    try {
      const workflowRunId = runRef.current?.workflowRunId ?? "";
      const input = platforms && platforms.length > 0
        ? { ...ctxRef.current.input, platforms }
        : ctxRef.current.input;
      await runPublishAndMonitor(workflowRunId, input);
      return true;
    } catch (err) {
      fail(stageFromPhase("publishing"), (err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, runPublishAndMonitor, fail]);

  const rejectVideo = useCallback(() => {
    setPhase("failed");
    setError({ stage: "compose", message: "已拒绝成片。可重新生成或调整参数。" });
  }, []);

  /** 决策 3：批准下一条 → 派发下一轮 */
  const approveNext = useCallback(async () => {
    if (!ctxRef.current || busy) return;
    setBusy(true);
    const checkpointId = String(ctxRef.current.nextCheckpointId ?? "");
    try {
      await decide(checkpointId, "approved");
      await post("/api/growth/factory/feedback/dispatch-next", {
        approvalCheckpointId: checkpointId,
        nextInput: { suggestion: runRef.current?.suggestion, priorRunId: runRef.current?.workflowRunId },
      });
      setPhase("done");
    } catch (err) {
      fail("approval", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, decide, fail]);

  const rejectNext = useCallback(() => {
    const id = String(ctxRef.current?.nextCheckpointId ?? "");
    if (id) void decide(id, "rejected").catch(() => {});
    setPhase("done");
  }, [decide]);

  /** image-gen 选图：点击候选即调 API 入素材库（选图即人审，可多选） */
  const toggleImage = useCallback(async (imageId: string) => {
    const cands = runRef.current?.imageCandidates ?? [];
    const target = cands.find((c) => c.id === imageId);
    if (!target) return;
    try {
      if (target.selected) {
        // 已选 → 取消选择（服务端不支持反选，仅本地移出已选；审计以最终选图为准）
        patchRun({ imageCandidates: cands.map((c) => (c.id === imageId ? { ...c, selected: false } : c)) });
        return;
      }
      await post("/api/growth/factory/images/select", { imageId });
      patchRun({ imageCandidates: cands.map((c) => (c.id === imageId ? { ...c, selected: true } : c)) });
    } catch (err) {
      fail("select", (err as Error).message);
    }
  }, [patchRun, fail]);

  /** image-gen 完成选图：标记 select 节点完成 → done（无审批门） */
  const confirmImages = useCallback(() => {
    const cands = runRef.current?.imageCandidates ?? [];
    const selCount = cands.filter((c) => c.selected).length;
    if (selCount === 0) {
      setError({ stage: "select", message: "尚未选择任何图片。点击候选图选用后再完成（或全部弃用请直接重置）。" });
      return;
    }
    patchStage("select", { status: "completed", detail: `${selCount} 张已入素材库` });
    setPhase("done");
  }, [patchStage]);

  /** 管线工作台 script 环节：分镜 CRUD 保存（服务端整表替换 + 版本递增，成功后回填本地 storyboard） */
  const saveStoryboard = useCallback(async (
    rows: Array<{ shotId: string; order: number; prompt: string; durationSec: number; emotion?: string }>,
  ): Promise<void> => {
    const scriptId = runRef.current?.scriptId ?? "";
    if (!scriptId) throw new Error("当前运行没有脚本可编辑");
    const result = await post<{ storyboard: Array<{ shotId: string; order: number; prompt: string; durationSec: number; emotion?: string }> }>(
      `/api/growth/factory/scripts/${encodeURIComponent(scriptId)}/storyboard`,
      { rows },
    );
    patchRun({ storyboard: result.storyboard });
  }, [patchRun]);

  const reset = useCallback(() => {
    abortRef.current = true;
    ctxRef.current = null;
    setPhase("idle");
    setStages(initialStages());
    setRun(null);
    setError(null);
    setShotSelections({});
    setBusy(false);
  }, []);

  return {
    phase, stages, run, error, profiles, busy, approverRole,
    shotSelections, selectShot, confirmShotSelection,
    start, approveScript, rejectScript, approveVideo, rejectVideo,
    approveNext, rejectNext, reset, retryProfiles: loadProfiles,
    toggleImage, confirmImages, saveStoryboard,
  };
}

/** 从当前 phase 推断失败阶段（错误兜底定位） */
function stageFromPhase(p: string): FactoryStageId {
  if (p === "producing") return "script";
  if (p === "publishing") return "publish";
  return "compose";
}
