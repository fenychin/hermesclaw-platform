"use client";

/**
 * 【战役工作台】Campaign + CreativeBrief 管理页（M2-B 策略编排）
 *
 * - Campaign 列表（状态筛选）/ 创建 / 编辑 / 9 态线性状态流转
 * - 详情面板：一键生成 3 角度简报（仅 DRAFT / PLANNED）→ 人工裁决（编辑 / 保留 / 驳回）
 * - API：/api/growth/campaigns(+[id]/transition/briefs(+generate))、/api/growth/briefs(+[id]/decision)
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Loader2,
  Megaphone,
  Pencil,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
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
  type BrandKit,
  type Product,
} from "@/components/content-factory/client";
import {
  CampaignFormDialog,
  BUSINESS_GOAL_OPTIONS,
  CHANNEL_OPTIONS,
} from "@/components/content-factory/campaign-form-dialog";
import { BriefEditDialog } from "@/components/content-factory/brief-edit-dialog";
import type { Campaign, CreativeBrief } from "@/generated/prisma-v3/client";

/** 9 态状态机展示文案（与 campaign-state CAMPAIGN_STATUSES 对齐） */
const CAMPAIGN_STATUS_META: Record<string, { label: string }> = {
  DRAFT: { label: "草案" },
  PLANNED: { label: "已计划" },
  IN_PRODUCTION: { label: "生产中" },
  REVIEW: { label: "审核中" },
  READY_TO_PUBLISH: { label: "待发布" },
  PUBLISHED: { label: "已发布" },
  MEASURING: { label: "衡量中" },
  REVIEWED: { label: "已复盘" },
  ARCHIVED: { label: "已归档" },
};

/** 线性状态机的唯一后继动作文案（key = 当前状态，与 ALLOWED_TRANSITIONS 对齐） */
const NEXT_TRANSITION_LABEL: Record<string, string> = {
  DRAFT: "转入计划",
  PLANNED: "进入生产",
  IN_PRODUCTION: "送审",
  REVIEW: "标记待发布",
  READY_TO_PUBLISH: "标记已发布",
  PUBLISHED: "开始衡量",
  MEASURING: "复盘完成",
  REVIEWED: "归档",
};

const BRIEF_STATUS_META: Record<string, string> = {
  draft: "草案",
  approved: "已保留",
  rejected: "已驳回",
  failed: "合规拦截",
};

const BRIEF_STATUS_CLASS: Record<string, string> = {
  draft: "text-muted-foreground",
  approved: "text-emerald-600 dark:text-emerald-400",
  rejected: "text-destructive",
  failed: "text-destructive",
};

/** 与 strategy-service GENERATABLE_STATUSES 对齐：仅这两态可生成简报 */
const GENERATABLE_STATUSES = new Set(["DRAFT", "PLANNED"]);

export default function CampaignsClient() {
  const [brandKits, setBrandKits] = useState<BrandKit[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [industryPacks, setIndustryPacks] = useState<
    Array<{ packId: string; packName: string }>
  >([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 创建 / 编辑 Campaign
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Campaign | null>(null);

  // 详情 + 简报面板
  const [selected, setSelected] = useState<Campaign | null>(null);
  const [briefs, setBriefs] = useState<CreativeBrief[]>([]);
  const [briefsLoading, setBriefsLoading] = useState(false);
  const [briefsTick, setBriefsTick] = useState(0);
  const [busyBriefId, setBusyBriefId] = useState<string | null>(null);
  const [briefFormOpen, setBriefFormOpen] = useState(false);
  const [briefEditing, setBriefEditing] = useState<CreativeBrief | null>(null);

  const brandNameMap = useMemo(
    () => new Map(brandKits.map((b) => [b.id, b.name] as const)),
    [brandKits],
  );
  const productNameMap = useMemo(
    () => new Map(products.map((p) => [p.id, p.name] as const)),
    [products],
  );
  const packNameMap = useMemo(
    () => new Map(industryPacks.map((p) => [p.packId, p.packName] as const)),
    [industryPacks],
  );

  // 表单选项数据源（BrandKit / Product / 已安装行业包）；辅助选项加载失败静默降级
  useEffect(() => {
    contentFactoryFetch<BrandKit[]>("/api/content-factory/brand-kits")
      .then(setBrandKits)
      .catch(() => {});
    contentFactoryFetch<Product[]>("/api/content-factory/products")
      .then(setProducts)
      .catch(() => {});
    contentFactoryFetch<{
      packs: Array<{ packId: string; packName: string }>;
    }>("/api/industry-packs?status=installed&pageSize=100")
      .then((d) => setIndustryPacks(d.packs))
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (includeArchived) params.set("includeArchived", "true");
      const d = await contentFactoryFetch<{ campaigns: Campaign[] }>(
        `/api/growth/campaigns${params.toString() ? `?${params}` : ""}`,
      );
      setCampaigns(d.campaigns);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, includeArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  // 详情打开 / briefsTick 变化时重拉简报（裁决 / 生成 / 编辑后统一走 tick 刷新）
  useEffect(() => {
    if (!selected) return;
    setBriefsLoading(true);
    contentFactoryFetch<{ briefs: CreativeBrief[] }>(
      `/api/growth/campaigns/${selected.id}/briefs`,
    )
      .then((d) => setBriefs(d.briefs))
      .catch((e) =>
        setError(e instanceof Error ? e.message : "加载简报失败"),
      )
      .finally(() => setBriefsLoading(false));
  }, [selected, briefsTick]);

  const transition = async (campaign: Campaign, toStatus: string) => {
    const label = NEXT_TRANSITION_LABEL[campaign.status] ?? toStatus;
    if (
      !window.confirm(
        `确认将「${campaign.name}」${label}（${campaign.status} → ${toStatus}）？`,
      )
    )
      return;
    setError(null);
    try {
      const d = await contentFactoryFetch<{ campaign: Campaign }>(
        `/api/growth/campaigns/${campaign.id}/transition`,
        { method: "POST", body: JSON.stringify({ toStatus }) },
      );
      setSelected((prev) => (prev?.id === d.campaign.id ? d.campaign : prev));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "状态流转失败");
    }
  };

  const generate = async (campaign: Campaign) => {
    if (
      !window.confirm(
        `确认为「${campaign.name}」一键生成 3 个创意角度简报？生成结果将经过品牌合规校验。`,
      )
    )
      return;
    setBusyBriefId("generate");
    setError(null);
    try {
      const d = await contentFactoryFetch<{
        result: { status: string; briefs: CreativeBrief[] };
      }>(`/api/growth/campaigns/${campaign.id}/briefs/generate`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (d.result.status === "failed") {
        setError("生成完成，但简报未通过品牌合规校验（已标记为合规拦截，可查看风险备注）");
      }
      setBriefsTick((t) => t + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成失败");
    } finally {
      setBusyBriefId(null);
    }
  };

  const decide = async (brief: CreativeBrief, decision: "approved" | "rejected") => {
    let reason: string | null = null;
    if (decision === "rejected") {
      reason = window.prompt(
        `驳回简报 #${brief.briefNo}「${brief.creativeAngle}」\n驳回原因（可选，最多 500 字，写入审批留痕）`,
      );
      if (reason === null) return;
    }
    setBusyBriefId(brief.id);
    setError(null);
    try {
      await contentFactoryFetch(`/api/growth/briefs/${brief.id}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision, ...(reason ? { reason } : {}) }),
      });
      setBriefsTick((t) => t + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "裁决失败");
    } finally {
      setBusyBriefId(null);
    }
  };

  const nextStatusOf = (status: string): string | null => {
    switch (status) {
      case "DRAFT":
        return "PLANNED";
      case "PLANNED":
        return "IN_PRODUCTION";
      case "IN_PRODUCTION":
        return "REVIEW";
      case "REVIEW":
        return "READY_TO_PUBLISH";
      case "READY_TO_PUBLISH":
        return "PUBLISHED";
      case "PUBLISHED":
        return "MEASURING";
      case "MEASURING":
        return "REVIEWED";
      case "REVIEWED":
        return "ARCHIVED";
      default:
        return null;
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <Megaphone className="size-5 text-primary" />
              战役工作台
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Campaign 绑定 BrandKit 与商品 → 一键生成 3 角度简报 → 人工裁决后进入生产
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => (window.location.href = "/growth")}
            >
              <ArrowLeft className="mr-1 size-3.5" /> 返回内容工厂
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus className="mr-1 size-3.5" /> 新建 Campaign
            </Button>
          </div>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3">
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v ?? "all")}>
          <SelectTrigger className="w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            {Object.entries(CAMPAIGN_STATUS_META).map(([value, meta]) => (
              <SelectItem key={value} value={value}>
                {meta.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox
            checked={includeArchived}
            onCheckedChange={(v) => setIncludeArchived(v === true)}
          />
          显示已归档
        </label>
        <span className="ml-auto text-sm text-muted-foreground">
          共 {campaigns.length} 个
        </span>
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
        ) : campaigns.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Sparkles className="size-8 text-muted-foreground/50" />
            <p>
              {statusFilter === "all"
                ? "还没有 Campaign，先创建一个战役"
                : "当前状态下暂无 Campaign"}
            </p>
            {(brandKits.length === 0 || products.length === 0) &&
            statusFilter === "all" ? (
              <p className="text-xs">
                请先在「品牌 Kit」页创建 BrandKit，并在「商品库」添加 Product
              </p>
            ) : (
              statusFilter === "all" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditing(null);
                    setFormOpen(true);
                  }}
                >
                  <Plus className="mr-1 size-3.5" /> 新建 Campaign
                </Button>
              )
            )}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {campaigns.map((c) => {
              const archived = !!c.archivedAt;
              return (
                <div key={c.id} className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setSelected(c)}
                    className={cn(
                      "flex flex-1 flex-col gap-2 rounded-lg border p-4 text-left transition-colors hover:border-primary/50 hover:bg-muted/40",
                      archived && "opacity-60",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {c.name}
                      </span>
                      <Badge variant="outline" className="text-xs">
                        {CAMPAIGN_STATUS_META[c.status]?.label ?? c.status}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="secondary" className="max-w-40 truncate text-xs">
                        {brandNameMap.get(c.brandKitId) ?? c.brandKitId}
                      </Badge>
                      <span>
                        {BUSINESS_GOAL_OPTIONS.find(
                          (g) => g.value === c.businessGoal,
                        )?.label ?? c.businessGoal}
                      </span>
                    </div>
                    <p className="line-clamp-2 min-h-8 text-xs text-muted-foreground">
                      {toJsonArray(c.productIds)
                        .map((id) => productNameMap.get(id) ?? id)
                        .join("；") || "—"}
                    </p>
                    <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
                      <span>v{c.version}</span>
                      <span>· {formatDateTime(c.updatedAt)}</span>
                    </div>
                  </button>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-muted-foreground"
                      onClick={() => {
                        setEditing(c);
                        setFormOpen(true);
                      }}
                      disabled={archived}
                      title="编辑"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 详情 Dialog：信息 + 状态流转 + 简报裁决面板 */}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {selected.name}
                  <Badge variant="outline" className="text-xs">
                    {CAMPAIGN_STATUS_META[selected.status]?.label ?? selected.status}
                  </Badge>
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    v{selected.version}
                  </Badge>
                </DialogTitle>
                <DialogDescription>
                  {brandNameMap.get(selected.brandKitId) ?? selected.brandKitId} · 更新于{" "}
                  {formatDateTime(selected.updatedAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-1 text-sm">
                <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                  <InfoRow
                    label="业务目标"
                    value={
                      BUSINESS_GOAL_OPTIONS.find(
                        (g) => g.value === selected.businessGoal,
                      )?.label ?? selected.businessGoal
                    }
                  />
                  <InfoRow
                    label="行业包"
                    value={
                      packNameMap.get(selected.industryPackId) ??
                      selected.industryPackId
                    }
                  />
                  <InfoRow
                    label="关联商品"
                    value={
                      toJsonArray(selected.productIds)
                        .map((id) => productNameMap.get(id) ?? id)
                        .join("、") || "—"
                    }
                  />
                  <InfoRow
                    label="投放渠道"
                    value={
                      toJsonArray(selected.channels)
                        .map(
                          (ch) =>
                            CHANNEL_OPTIONS.find((o) => o.value === ch)?.label ??
                            ch,
                        )
                        .join("、") || "—"
                    }
                  />
                  <InfoRow label="目标人群" value={selected.targetAudience || "—"} />
                  <InfoRow label="区域 / 语言" value={selected.locale || "—"} />
                  <InfoRow label="预算区间" value={selected.budgetRange || "—"} />
                  <InfoRow
                    label="截止日期"
                    value={
                      selected.deadline ? formatDateTime(selected.deadline) : "—"
                    }
                  />
                </div>
                {selected.description && (
                  <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    {selected.description}
                  </p>
                )}
              </div>

              {/* 状态流转（9 态线性推进，唯一后继） */}
              <div className="flex items-center gap-2 border-t border-border pt-3">
                <Label className="text-xs text-muted-foreground">状态流转</Label>
                {(() => {
                  const next = nextStatusOf(selected.status);
                  if (!next) {
                    return (
                      <span className="text-xs text-muted-foreground">
                        终态（{CAMPAIGN_STATUS_META[selected.status]?.label ?? selected.status}）
                      </span>
                    );
                  }
                  return (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyBriefId !== null}
                        onClick={() => void transition(selected, next)}
                      >
                        {NEXT_TRANSITION_LABEL[selected.status] ?? next}
                        <span className="ml-1 text-xs text-muted-foreground">
                          → {CAMPAIGN_STATUS_META[next]?.label ?? next}
                        </span>
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        仅可按 9 态线性推进
                      </span>
                    </>
                  );
                })()}
              </div>

              {/* 简报裁决面板 */}
              <div className="border-t border-border pt-3">
                <div className="mb-2 flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">
                    创意简报（策略编排 3 角度草案）
                  </Label>
                  {GENERATABLE_STATUSES.has(selected.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyBriefId !== null}
                      onClick={() => void generate(selected)}
                    >
                      {busyBriefId === "generate" ? (
                        <Loader2 className="mr-1 size-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="mr-1 size-3.5" />
                      )}
                      一键生成 3 角度
                    </Button>
                  )}
                </div>
                {!GENERATABLE_STATUSES.has(selected.status) &&
                  briefs.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      仅 DRAFT / PLANNED 状态可生成简报
                    </p>
                  )}
                {briefsLoading ? (
                  <div className="flex h-20 items-center justify-center text-muted-foreground">
                    <Loader2 className="mr-2 size-4 animate-spin" /> 加载中…
                  </div>
                ) : briefs.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    暂无简报
                    {GENERATABLE_STATUSES.has(selected.status)
                      ? "，点击右上角「一键生成 3 角度」"
                      : ""}
                  </p>
                ) : (
                  <div className="grid gap-2">
                    {briefs.map((b) => (
                      <div
                        key={b.id}
                        className={cn(
                          "rounded-lg border p-3",
                          b.status !== "draft" && b.status !== "approved" && "opacity-70",
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <span className="shrink-0 text-xs font-medium text-muted-foreground">
                            #{b.briefNo}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">
                            {b.creativeAngle}
                          </span>
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-xs",
                              BRIEF_STATUS_CLASS[b.status] ?? "text-muted-foreground",
                            )}
                          >
                            {BRIEF_STATUS_META[b.status] ?? b.status}
                          </Badge>
                        </div>
                        <div className="mt-1.5 grid gap-0.5 text-xs text-muted-foreground">
                          {b.hook && <p>钩子：{b.hook}</p>}
                          {b.keyMessage && <p>核心信息：{b.keyMessage}</p>}
                          {b.proof && <p>信任背书：{b.proof}</p>}
                          {b.cta && <p>CTA：{b.cta}</p>}
                          {b.riskNotes && <p>风险备注：{b.riskNotes}</p>}
                        </div>
                        {b.status === "draft" && (
                          <div className="mt-2 flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-muted-foreground"
                              disabled={busyBriefId !== null}
                              onClick={() => {
                                setBriefEditing(b);
                                setBriefFormOpen(true);
                              }}
                              title="编辑"
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-emerald-600 dark:text-emerald-400"
                              disabled={busyBriefId !== null}
                              onClick={() => void decide(b, "approved")}
                              title="保留（approved）"
                            >
                              <Check className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-muted-foreground hover:text-destructive"
                              disabled={busyBriefId !== null}
                              onClick={() => void decide(b, "rejected")}
                              title="驳回（rejected）"
                            >
                              <X className="size-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 创建 / 编辑 Campaign（key 控制：打开即 remount，表单按目标重置） */}
      <CampaignFormDialog
        key={formOpen ? `cf-open-${editing?.id ?? "new"}` : "cf-closed"}
        open={formOpen}
        onOpenChange={setFormOpen}
        brandKits={brandKits}
        products={products}
        industryPacks={industryPacks}
        initial={editing}
        onSaved={() => void load()}
      />

      {/* 编辑简报（仅 draft 态可编辑） */}
      {briefEditing && (
        <BriefEditDialog
          key={briefFormOpen ? `bf-open-${briefEditing.id}` : "bf-closed"}
          open={briefFormOpen}
          onOpenChange={setBriefFormOpen}
          brief={briefEditing}
          onSaved={() => setBriefsTick((t) => t + 1)}
        />
      )}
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
