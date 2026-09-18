"use client";

/**
 * 【脚本工作台】Script + Storyboard 管理页（M3-A 脚本与分镜）
 *
 * - Script 列表（Campaign / 状态筛选）/ 生成（仅生产窗口 Campaign 的 approved Brief）
 * - 详情面板：文案编辑（版本递增）/ 参考解析快照 / 整体裁决（approved/rejected）/
 *   生成探针（assertScriptGeneratable blockers 可视化）/ Storyboard 时间线 + 逐镜头审批
 * - API：/api/growth/scripts(+[id]/storyboard/shots/[shotId]/decision/decision/approval/reference/generatability)
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Film,
  Loader2,
  Pencil,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  contentFactoryFetch,
  formatDateTime,
  toJsonArray,
  type Product,
} from "@/components/content-factory/client";
import { StoryboardPanel } from "@/components/content-factory/storyboard-panel";
import { ScriptEditDialog } from "@/components/content-factory/script-edit-dialog";
import type { Campaign, CreativeBrief, CreativeTemplate, VideoScript } from "@/generated/prisma-v3/client";

const SCRIPT_STATUS_META: Record<string, { label: string; className: string }> = {
  draft: { label: "草案", className: "text-muted-foreground" },
  approved: { label: "已批准", className: "text-emerald-600 dark:text-emerald-400" },
  rejected: { label: "已驳回", className: "text-destructive" },
  failed: { label: "合规拦截", className: "text-destructive" },
};

/** 生产窗口（与 script-factory-service isInProductionWindow 对齐）：IN_PRODUCTION 及之后，ARCHIVED 除外 */
const PRODUCTION_WINDOW_STATUSES = new Set([
  "IN_PRODUCTION",
  "REVIEW",
  "READY_TO_PUBLISH",
  "PUBLISHED",
  "MEASURING",
  "REVIEWED",
]);

/** ReferenceAnalysis 冻结词表中文标签（与 reference-analysis 词表对齐） */
const HOOK_TYPE_LABELS: Record<string, string> = {
  question: "提问",
  pain_point: "痛点",
  surprise: "反差",
  numbers: "数据",
  story: "故事",
  direct: "直给",
};

const NARRATIVE_LABELS: Record<string, string> = {
  problem_solution: "问题-方案",
  story_arc: "故事弧",
  listicle: "清单",
  demo_first: "演示先行",
  testimonial: "证言",
};

const SHOT_RHYTHM_LABELS: Record<string, string> = {
  fast_cuts: "快切",
  steady: "平稳",
  slow_build: "慢热",
  mixed: "混合",
};

const CTA_PATTERN_LABELS: Record<string, string> = {
  follow: "关注",
  comment: "评论",
  link_in_bio: "主页链接",
  direct_purchase: "直接购买",
  inquiry: "询盘咨询",
};

interface GenerateScriptResult {
  status: "generated" | "failed";
  script: VideoScript;
  compliance?: {
    blocked: boolean;
    matched: string[];
    matchedSensitiveClaims: string[];
    prohibitedMatched: string[];
    attempt: number;
  };
}

interface GeneratabilityProbe {
  generatable: boolean;
  blockers: Array<{ code: string; message: string; details?: unknown }>;
}

export default function ScriptsClient() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [templates, setTemplates] = useState<CreativeTemplate[]>([]);
  const [scripts, setScripts] = useState<VideoScript[]>([]);
  const [campaignFilter, setCampaignFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 详情 + 编辑 + 分镜刷新
  const [selected, setSelected] = useState<VideoScript | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTick, setDetailTick] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [busyDecision, setBusyDecision] = useState(false);
  const [probe, setProbe] = useState<GeneratabilityProbe | null>(null);
  const [probing, setProbing] = useState(false);

  // 生成 Script
  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateCampaignId, setGenerateCampaignId] = useState("");
  const [approvedBriefs, setApprovedBriefs] = useState<CreativeBrief[]>([]);
  const [briefsLoading, setBriefsLoading] = useState(false);
  const [briefId, setBriefId] = useState("");
  const [productId, setProductId] = useState("");
  const [templateId, setTemplateId] = useState("none");
  const [language, setLanguage] = useState("zh-CN");
  const [targetDurationSec, setTargetDurationSec] = useState("30");
  const [refEnabled, setRefEnabled] = useState(false);
  const [refTitle, setRefTitle] = useState("");
  const [refSummary, setRefSummary] = useState("");
  const [refTranscript, setRefTranscript] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  const campaignMap = useMemo(
    () => new Map(campaigns.map((c) => [c.id, c] as const)),
    [campaigns],
  );
  const productNameMap = useMemo(
    () => new Map(products.map((p) => [p.id, p.name] as const)),
    [products],
  );
  const templateNameMap = useMemo(
    () => new Map(templates.map((t) => [t.id, t.name] as const)),
    [templates],
  );
  const generateCampaign = generateCampaignId ? campaignMap.get(generateCampaignId) : undefined;
  const generateProducts = useMemo(() => {
    if (!generateCampaign) return [];
    return toJsonArray(generateCampaign.productIds)
      .map((id) => ({ id, name: productNameMap.get(id) ?? id }))
      .filter((p) => p.id);
  }, [generateCampaign, productNameMap]);

  // 表单选项数据源；辅助选项加载失败静默降级
  useEffect(() => {
    contentFactoryFetch<{ campaigns: Campaign[] }>("/api/growth/campaigns")
      .then((d) => setCampaigns(d.campaigns))
      .catch(() => {});
    contentFactoryFetch<Product[]>("/api/content-factory/products")
      .then(setProducts)
      .catch(() => {});
    contentFactoryFetch<CreativeTemplate[]>("/api/content-factory/templates")
      .then(setTemplates)
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (campaignFilter !== "all") params.set("campaignId", campaignFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      const qs = params.toString();
      const d = await contentFactoryFetch<{ scripts: VideoScript[] }>(
        `/api/growth/scripts${qs ? `?${qs}` : ""}`,
      );
      setScripts(d.scripts);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [campaignFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  // 详情打开 / detailTick 变化时重拉脚本行（编辑 / 裁决 / 分镜保存后统一走 tick 刷新）
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    if (!selectedId) return;
    setDetailLoading(true);
    contentFactoryFetch<{ script: VideoScript }>(`/api/growth/scripts/${selectedId}`)
      .then((d) => setSelected(d.script))
      .catch((e) => setError(e instanceof Error ? e.message : "加载脚本详情失败"))
      .finally(() => setDetailLoading(false));
  }, [selectedId, detailTick]);

  // 生成 Dialog：选中 Campaign 后拉取其 approved Brief（仅 approved 可生成 Script）
  useEffect(() => {
    setBriefId("");
    setProductId("");
    setApprovedBriefs([]);
    if (!generateCampaignId) return;
    setBriefsLoading(true);
    contentFactoryFetch<{ briefs: CreativeBrief[] }>(
      `/api/growth/campaigns/${generateCampaignId}/briefs`,
    )
      .then((d) => setApprovedBriefs(d.briefs.filter((b) => b.status === "approved")))
      .catch((e) =>
        setGenerateError(e instanceof Error ? e.message : "加载简报失败"),
      )
      .finally(() => setBriefsLoading(false));
  }, [generateCampaignId]);

  // 商品默认取 Campaign 关联的第一个
  useEffect(() => {
    if (!generateCampaign) {
      setProductId("");
      return;
    }
    const ids = toJsonArray(generateCampaign.productIds);
    setProductId(ids[0] ?? "");
  }, [generateCampaign]);

  const openDetail = (script: VideoScript) => {
    setSelected(script);
    setProbe(null);
    setDetailTick((t) => t + 1);
  };

  const refreshDetail = () => {
    setDetailTick((t) => t + 1);
    void load();
  };

  const decideScript = async (script: VideoScript, decision: "approved" | "rejected") => {
    if (
      !window.confirm(
        decision === "approved"
          ? `确认整体批准「${script.title || script.id}」？批准后脚本锁定，全镜头 approved 方可进入生成任务。`
          : `确认驳回「${script.title || script.id}」？`,
      )
    )
      return;
    let reason: string | undefined;
    if (decision === "rejected") {
      const input = window.prompt("驳回理由（可选，写入审计与 reviewNotes）：");
      if (input === null) return;
      if (input.trim()) reason = input.trim();
    }
    setBusyDecision(true);
    setError(null);
    try {
      await contentFactoryFetch(`/api/growth/scripts/${script.id}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision, reason }),
      });
      refreshDetail();
    } catch (e) {
      setError(e instanceof Error ? e.message : "整体裁决失败");
    } finally {
      setBusyDecision(false);
    }
  };

  const runProbe = async (script: VideoScript) => {
    setProbing(true);
    setError(null);
    try {
      const d = await contentFactoryFetch<GeneratabilityProbe>(
        `/api/growth/scripts/${script.id}/generatability`,
      );
      setProbe(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成探针执行失败");
    } finally {
      setProbing(false);
    }
  };

  const submitGenerate = async () => {
    if (!generateCampaignId || !briefId) {
      setGenerateError("请选择 Campaign 与 approved Brief");
      return;
    }
    setGenerating(true);
    setGenerateError(null);
    try {
      const body: Record<string, unknown> = {
        briefId,
        language: language.trim() || "zh-CN",
        targetDurationSec: Number(targetDurationSec) || 30,
      };
      if (productId) body.productId = productId;
      if (templateId !== "none") body.templateId = templateId;
      if (refEnabled && refSummary.trim()) {
        body.referenceInput = {
          title: refTitle.trim(),
          summary: refSummary.trim(),
          transcript: refTranscript.trim(),
        };
      }
      const d = await contentFactoryFetch<{ result: GenerateScriptResult }>(
        "/api/growth/scripts",
        { method: "POST", body: JSON.stringify(body) },
      );
      if (d.result.status === "failed") {
        const c = d.result.compliance;
        const parts: string[] = ["脚本生成被合规链拦截："];
        if (c?.matched.length) parts.push(`品牌禁用词：${c.matched.join("、")}`);
        if (c?.matchedSensitiveClaims.length)
          parts.push(`品牌敏感主张：${c.matchedSensitiveClaims.join("、")}`);
        if (c?.prohibitedMatched.length)
          parts.push(`行业禁用主张：${c.prohibitedMatched.join("、")}`);
        setGenerateError(parts.join("；") || "合规拦截（重试一次后仍未通过），已留痕为 failed");
        return;
      }
      setGenerateOpen(false);
      setGenerateCampaignId("");
      setRefEnabled(false);
      setRefTitle("");
      setRefSummary("");
      setRefTranscript("");
      await load();
    } catch (e) {
      setGenerateError(e instanceof Error ? e.message : "脚本生成失败");
    } finally {
      setGenerating(false);
    }
  };

  const refSnapshot = (selected?.referenceAnalysisSnapshot ?? null) as Record<string, unknown> | null;
  const refConstraints = Array.isArray(refSnapshot?.adaptationConstraints)
    ? (refSnapshot?.adaptationConstraints as unknown[]).filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  const selectedShotsTotal = useMemo(() => {
    if (!selected) return 0;
    return toJsonArray(selected.storyboard).length;
  }, [selected]);

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <Film className="size-5 text-primary" />
              脚本工作台
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Script 编辑与版本对比 / Storyboard 时间线 / 逐镜头与整体审批 / 生成门禁探针
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                setGenerateError(null);
                setGenerateOpen(true);
              }}
            >
              <Sparkles className="mr-1 size-3.5" /> 生成脚本
            </Button>
            <Button variant="outline" size="sm" onClick={() => (window.location.href = "/growth")}>
              <ArrowLeft className="mr-1 size-3.5" /> 返回内容工厂
            </Button>
          </div>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3">
        <Select value={campaignFilter} onValueChange={(value) => setCampaignFilter(value ?? "all")}>
          <SelectTrigger className="h-8 w-[190px] text-xs">
            <SelectValue placeholder="Campaign" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部 Campaign</SelectItem>
            {campaigns.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value ?? "all")}>
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue placeholder="状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            {Object.entries(SCRIPT_STATUS_META).map(([value, meta]) => (
              <SelectItem key={value} value={value}>
                {meta.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-sm text-muted-foreground">共 {scripts.length} 个脚本</span>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <AlertTriangle className="size-4" /> {error}
          </div>
        )}

        {loading ? (
          <div className="flex h-40 items-center justify-center text-muted-foreground">
            <Loader2 className="mr-2 size-5 animate-spin" /> 加载中…
          </div>
        ) : scripts.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Film className="size-8 text-muted-foreground/50" />
            <p>
              {campaignFilter === "all" && statusFilter === "all"
                ? "还没有脚本，点击右上角「生成脚本」从 approved Brief 生成"
                : "当前筛选条件下暂无脚本"}
            </p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {scripts.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => openDetail(s)}
                className="flex flex-col gap-2 rounded-lg border p-4 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {s.title || s.id}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "text-xs",
                      SCRIPT_STATUS_META[s.status ?? ""]?.className ?? "text-muted-foreground",
                    )}
                  >
                    {SCRIPT_STATUS_META[s.status ?? ""]?.label ?? s.status}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{s.language ?? "—"}</span>
                  <span>· 目标 {s.targetDurationSec ?? "—"}s</span>
                  <span>· {toJsonArray(s.tags).length} 标签</span>
                </div>
                <p className="line-clamp-2 min-h-8 text-xs text-muted-foreground">
                  {s.publishCopy || s.voiceover || "—"}
                </p>
                <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
                  <span>v{s.version}</span>
                  <span>· {formatDateTime(s.updatedAt)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 详情 Dialog：信息 + 文案 + 参考解析 + 整体裁决 + 探针 + 分镜面板 */}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span className="min-w-0 truncate">{selected.title || selected.id}</span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "text-xs",
                      SCRIPT_STATUS_META[selected.status ?? ""]?.className ??
                        "text-muted-foreground",
                    )}
                  >
                    {SCRIPT_STATUS_META[selected.status ?? ""]?.label ?? selected.status}
                  </Badge>
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    v{selected.version}
                  </Badge>
                </DialogTitle>
                <DialogDescription>
                  {campaignMap.get(selected.campaignId ?? "")?.name ?? "—"} · 更新于{" "}
                  {formatDateTime(selected.updatedAt)}
                </DialogDescription>
              </DialogHeader>

              {detailLoading && (
                <div className="flex items-center justify-center py-2 text-muted-foreground">
                  <Loader2 className="mr-2 size-4 animate-spin" /> 刷新中…
                </div>
              )}

              <div className="grid gap-4 py-1 text-sm">
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                  <InfoRow label="语言" value={selected.language ?? "—"} />
                  <InfoRow
                    label="目标时长"
                    value={selected.targetDurationSec ? `${selected.targetDurationSec}s` : "—"}
                  />
                  <InfoRow label="CTA" value={selected.cta || "—"} />
                  <InfoRow
                    label="模板"
                    value={
                      (selected.templateId && templateNameMap.get(selected.templateId)) ||
                      selected.templateId ||
                      "未使用"
                    }
                  />
                  <InfoRow
                    label="商品"
                    value={
                      (selected.productId && productNameMap.get(selected.productId)) ||
                      selected.productId ||
                      "—"
                    }
                  />
                  <InfoRow
                    label="Provider"
                    value={
                      selected.scriptProvider
                        ? `${selected.scriptProvider} v${selected.scriptProviderVersion ?? "?"}`
                        : "—"
                    }
                  />
                </div>

                {selected.voiceover && (
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">口播全文</Label>
                    <p className="whitespace-pre-wrap rounded-md bg-muted/40 px-3 py-2 text-xs">
                      {selected.voiceover}
                    </p>
                  </div>
                )}
                {toJsonArray(selected.captions).length > 0 && (
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">屏幕字幕</Label>
                    <ol className="grid gap-0.5 rounded-md bg-muted/40 px-3 py-2 text-xs">
                      {toJsonArray(selected.captions).map((line, i) => (
                        <li key={i}>
                          {i + 1}. {line}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {selected.publishCopy && (
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">发布文案</Label>
                    <p className="whitespace-pre-wrap rounded-md bg-muted/40 px-3 py-2 text-xs">
                      {selected.publishCopy}
                    </p>
                  </div>
                )}
                {toJsonArray(selected.tags).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {toJsonArray(selected.tags).map((tag, i) => (
                      <Badge key={i} variant="secondary" className="text-xs">
                        #{tag}
                      </Badge>
                    ))}
                  </div>
                )}
                {selected.reviewNotes && (
                  <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    审核备注：{selected.reviewNotes}
                  </p>
                )}
              </div>

              {refSnapshot && (
                <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                  <p className="mb-1.5 text-xs font-medium">参考解析快照（仅结构化摘要，不存储外部素材）</p>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                    <InfoRow
                      label="Hook 类型"
                      value={HOOK_TYPE_LABELS[String(refSnapshot.hookType)] ?? String(refSnapshot.hookType ?? "—")}
                    />
                    <InfoRow
                      label="叙事结构"
                      value={
                        NARRATIVE_LABELS[String(refSnapshot.narrativeStructure)] ??
                        String(refSnapshot.narrativeStructure ?? "—")
                      }
                    />
                    <InfoRow
                      label="镜头节奏"
                      value={
                        SHOT_RHYTHM_LABELS[String(refSnapshot.shotRhythm)] ??
                        String(refSnapshot.shotRhythm ?? "—")
                      }
                    />
                    <InfoRow
                      label="CTA 形式"
                      value={
                        CTA_PATTERN_LABELS[String(refSnapshot.ctaPattern)] ??
                        String(refSnapshot.ctaPattern ?? "—")
                      }
                    />
                  </div>
                  {refConstraints.length > 0 && (
                    <div className="mt-2 grid gap-0.5">
                      <Label className="text-xs text-muted-foreground">
                        防复刻改编约束（adaptationConstraints）
                      </Label>
                      <ul className="grid gap-0.5 text-xs text-muted-foreground">
                        {refConstraints.map((item, i) => (
                          <li key={i}>· {item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* 编辑 + 整体裁决 + 生成探针（仅 draft 可写；approved/rejected 锁定） */}
              {selected.status === "draft" && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyDecision || detailLoading}
                    onClick={() => setEditOpen(true)}
                  >
                    <Pencil className="mr-1 size-3.5" /> 编辑文案（v{Number(selected.version) + 1}）
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-emerald-600 dark:text-emerald-400"
                    disabled={busyDecision || detailLoading}
                    onClick={() => void decideScript(selected, "approved")}
                  >
                    <Check className="mr-1 size-3.5" /> 整体批准
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-muted-foreground hover:text-destructive"
                    disabled={busyDecision || detailLoading}
                    onClick={() => void decideScript(selected, "rejected")}
                  >
                    <X className="mr-1 size-3.5" /> 整体驳回
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {selectedShotsTotal > 0
                      ? "整体批准需全部镜头 approved（探针校验）"
                      : "尚无分镜镜头"}
                  </span>
                </div>
              )}

              {/* 生成门禁探针（assertScriptGeneratable 可视化，仅展示） */}
              <div className="border-t border-border pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={probing}
                    onClick={() => void runProbe(selected)}
                  >
                    {probing ? (
                      <Loader2 className="mr-1 size-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="mr-1 size-3.5" />
                    )}
                    检查可生成状态
                  </Button>
                  {probe && (
                    <span
                      className={cn(
                        "text-xs",
                        probe.generatable
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-destructive",
                      )}
                    >
                      {probe.generatable
                        ? "可通过生成门禁（P5 可创建 GenerationJob）"
                        : `存在 ${probe.blockers.length} 项拦截`}
                    </span>
                  )}
                </div>
                {probe && !probe.generatable && (
                  <ul className="mt-2 grid gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {probe.blockers.map((blocker, i) => (
                      <li key={i}>
                        [{blocker.code}] {blocker.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Storyboard 时间线 + 逐镜头审批（内部处理 draft 门禁与整表编辑） */}
              <StoryboardPanel script={selected} onChanged={refreshDetail} />
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 编辑文案（仅 draft，key 打开即 remount，表单按目标重置） */}
      {selected && (
        <ScriptEditDialog
          key={editOpen ? `se-open-${selected.id}-v${selected.version}` : "se-closed"}
          script={selected}
          open={editOpen}
          onOpenChange={setEditOpen}
          onSaved={refreshDetail}
        />
      )}

      {/* 生成 Script Dialog */}
      <Dialog open={generateOpen} onOpenChange={setGenerateOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>生成脚本</DialogTitle>
            <DialogDescription>
              从生产窗口内 Campaign 的 approved Brief 生成，产出经品牌与行业合规链校验
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 py-1">
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">Campaign（须 IN_PRODUCTION 及之后）</Label>
              <Select
                value={generateCampaignId || undefined}
                onValueChange={(value) => setGenerateCampaignId(value ?? "")}
              >
                <SelectTrigger className="text-xs">
                  <SelectValue placeholder="选择 Campaign" />
                </SelectTrigger>
                <SelectContent>
                  {campaigns
                    .filter((c) => PRODUCTION_WINDOW_STATUSES.has(c.status) && !c.archivedAt)
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">approved Brief（必选）</Label>
              {briefsLoading ? (
                <div className="flex h-9 items-center text-xs text-muted-foreground">
                  <Loader2 className="mr-2 size-3.5 animate-spin" /> 加载简报…
                </div>
              ) : (
                <Select
                  value={briefId || undefined}
                  onValueChange={(value) => setBriefId(value ?? "")}
                  disabled={!generateCampaignId}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue
                      placeholder={
                        generateCampaignId
                          ? approvedBriefs.length === 0
                            ? "该 Campaign 暂无 approved Brief"
                            : "选择 Brief"
                          : "先选择 Campaign"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {approvedBriefs.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        #{b.briefNo} {b.creativeAngle}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {generateProducts.length > 0 && (
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">商品</Label>
                <Select value={productId || undefined} onValueChange={(value) => setProductId(value ?? "")}>
                  <SelectTrigger className="text-xs">
                    <SelectValue placeholder="选择商品" />
                  </SelectTrigger>
                  <SelectContent>
                    {generateProducts.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">
                创意模板（不选则 generationPrompt 留空，无法通过生成门禁）
              </Label>
              <Select value={templateId} onValueChange={(value) => setTemplateId(value ?? "none")}>
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不使用模板</SelectItem>
                  {templates
                    .filter((t) => t.status === "published")
                    .map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">语言（BCP-47）</Label>
                <Input
                  value={language}
                  maxLength={12}
                  onChange={(e) => setLanguage(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">目标时长（秒，5-300）</Label>
                <Input
                  type="number"
                  min={5}
                  max={300}
                  value={targetDurationSec}
                  onChange={(e) => setTargetDurationSec(e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-md border border-border p-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={refEnabled} onCheckedChange={(v) => setRefEnabled(v === true)} />
                提供参考解析（仅结构化摘要 / 字幕文本，禁止复刻指令）
              </label>
              {refEnabled && (
                <div className="mt-2 grid gap-2">
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">参考标题（可选）</Label>
                    <Input
                      value={refTitle}
                      maxLength={200}
                      onChange={(e) => setRefTitle(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">结构化摘要（必填）</Label>
                    <Textarea
                      rows={3}
                      maxLength={2000}
                      value={refSummary}
                      onChange={(e) => setRefSummary(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">字幕文本（可选）</Label>
                    <Textarea
                      rows={2}
                      maxLength={5000}
                      value={refTranscript}
                      onChange={(e) => setRefTranscript(e.target.value)}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    复刻类指令（复刻画面 / 照搬 / 1:1 还原等）将被直接拒绝
                  </p>
                </div>
              )}
            </div>

            {generateError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {generateError}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" disabled={generating} onClick={() => setGenerateOpen(false)}>
              取消
            </Button>
            <Button disabled={generating || !briefId} onClick={() => void submitGenerate()}>
              {generating ? (
                <Loader2 className="mr-1 size-4 animate-spin" />
              ) : (
                <Sparkles className="mr-1 size-4" />
              )}
              生成
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <span className="break-words">{value}</span>
    </div>
  );
}
