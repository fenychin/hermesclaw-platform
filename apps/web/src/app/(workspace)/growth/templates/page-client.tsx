"use client";

/**
 * 【创意模板】CreativeTemplate 浏览页（M2-A 模板合同层）
 *
 * - Pack / 类别 / 渠道三维筛选 + 卡片网格 + Dialog 详情
 * - 详情展示：可替换槽位（required / optional 分组）、输出规格、合规 policy 三基线
 * - 参考封面：marketing-reference 素材库（/marketing-reference/manifest.json，
 *   scripts/sync-reference-assets.mjs 抓取 higgsfield marketing-studio 公开模板产出），
 *   卡片/详情展示参考图与视频预览并支持下载，属待替换占位（正式商用须换自产素材）
 * - 参考素材库视图：浏览/检索全部本地参考素材（224 条：presets + styles + hero）
 * - API：/api/content-factory/templates（GET 列表）、/api/content-factory/packs（GET Pack 列表）
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Film,
  ImageIcon,
  Layers,
  Library,
  Loader2,
  PenLine,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { CreativeTemplate, IndustryPack } from "@/generated/prisma-v3/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  contentFactoryFetch,
  formatDateTime,
  toJsonArray,
  type Product,
} from "@/components/content-factory/client";
import {
  refUrl,
  useMarketingReference,
  type ReferenceItem,
  type ReferenceLibrary,
} from "@/hooks/use-marketing-reference";

export default function TemplatesClient() {
  const [packs, setPacks] = useState<IndustryPack[]>([]);
  const [templates, setTemplates] = useState<CreativeTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 参考素材库（public/marketing-reference，加载失败静默降级为合同视图）
  const { manifest: refManifest, byCode: refByCode } = useMarketingReference();
  const [view, setView] = useState<"contract" | "library">("contract");
  const [libSelected, setLibSelected] = useState<ReferenceItem | null>(null);

  // 三维筛选（Select 用 "all" 哨兵：Radix 不允许空串 value）
  const [packFilter, setPackFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");

  // 详情
  const [selected, setSelected] = useState<CreativeTemplate | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (packFilter !== "all") params.set("packId", packFilter);
      if (categoryFilter !== "all") params.set("category", categoryFilter);
      if (channelFilter !== "all") params.set("channel", channelFilter);
      const qs = params.toString();
      const [packRows, templateRows] = await Promise.all([
        contentFactoryFetch<IndustryPack[]>("/api/content-factory/packs"),
        contentFactoryFetch<CreativeTemplate[]>(
          `/api/content-factory/templates${qs ? `?${qs}` : ""}`,
        ),
      ]);
      setPacks(packRows);
      setTemplates(templateRows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [packFilter, categoryFilter, channelFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const packNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of packs) map.set(p.id, p.name);
    return map;
  }, [packs]);

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <Layers className="size-5 text-primary" />
              创意模板
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              模板即创意合同：按行业包浏览，查看可替换槽位、输出规格与品牌/合规规则
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => (window.location.href = "/growth")}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回内容工厂
          </Button>
        </div>
      </div>

      {/* 工具栏：Pack / 类别 / 渠道 三维筛选 */}
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3">
        <div className="flex items-center gap-1.5">
          <Layers className="size-3.5 text-muted-foreground" />
          <Select value={packFilter} onValueChange={(value) => setPackFilter(value ?? "all")}>
            <SelectTrigger className="h-8 w-[170px] text-xs">
              <SelectValue placeholder="行业包" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部行业包</SelectItem>
              {packs.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Select value={categoryFilter} onValueChange={(value) => setCategoryFilter(value ?? "all")}>
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue placeholder="类别" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部类别</SelectItem>
            {CATEGORY_OPTIONS.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={channelFilter} onValueChange={(value) => setChannelFilter(value ?? "all")}>
          <SelectTrigger className="h-8 w-[150px] text-xs">
            <SelectValue placeholder="渠道" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部渠道</SelectItem>
            {CHANNEL_OPTIONS.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-1 rounded-lg border p-0.5">
          <button
            type="button"
            onClick={() => setView("contract")}
            className={cn(
              "flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors",
              view === "contract"
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Layers className="size-3.5" /> 模板合同
          </button>
          <button
            type="button"
            onClick={() => setView("library")}
            disabled={!refManifest}
            title={refManifest ? "浏览本地参考素材库" : "参考素材库未安装（运行 sync-reference-assets.mjs）"}
            className={cn(
              "flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              view === "library"
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Library className="size-3.5" /> 参考素材库
            {refManifest && (
              <span className="text-[10px] text-muted-foreground">{refManifest.counts.total}</span>
            )}
          </button>
        </div>
        <span className="text-sm text-muted-foreground">
          {view === "contract"
            ? `共 ${templates.length} 个模板`
            : `共 ${refManifest?.counts.total ?? 0} 个参考素材（视频 ${refManifest?.counts.withVideo ?? 0}）`}
        </span>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <AlertTriangle className="size-4" /> {error}
          </div>
        )}

        {view === "library" && refManifest ? (
          <ReferenceLibraryView
            manifest={refManifest}
            onSelect={setLibSelected}
          />
        ) : loading ? (
          <div className="flex h-40 items-center justify-center text-muted-foreground">
            <Loader2 className="mr-2 size-5 animate-spin" /> 加载中…
          </div>
        ) : templates.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Sparkles className="size-8 text-muted-foreground/50" />
            <p>没有符合筛选条件的模板</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPackFilter("all");
                setCategoryFilter("all");
                setChannelFilter("all");
              }}
            >
              <RotateCcw className="mr-1 size-3.5" /> 重置筛选
            </Button>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {templates.map((t) => {
              const ref = refByCode.get(t.code);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelected(t)}
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border p-4 text-left transition-colors hover:border-primary/50 hover:bg-muted/40",
                    t.status === "archived" && "opacity-60",
                  )}
                >
                  {ref?.file && (
                    <div className="relative overflow-hidden rounded-md border bg-muted">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={refUrl(ref.file)}
                        alt={t.name}
                        loading="lazy"
                        className="aspect-[3/4] w-full object-cover"
                      />
                      <span className="absolute left-1.5 top-1.5 rounded bg-background/85 px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                        参考封面
                      </span>
                      {ref.videoFile && (
                        <span className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded bg-background/85 px-1.5 py-0.5 text-[10px] text-foreground">
                          <Film className="size-3" /> 视频
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <Layers className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                    <Badge variant="outline" className="text-xs text-muted-foreground">
                      v{t.version}
                    </Badge>
                  </div>
                  <p className="line-clamp-2 min-h-8 text-xs text-muted-foreground">
                    {t.objective || "—"}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    <Badge variant="secondary" className="text-xs">
                      {categoryLabel(t.category)}
                    </Badge>
                    {t.status !== "published" && (
                      <Badge variant="outline" className="text-xs">
                        {STATUS_LABELS[t.status] ?? t.status}
                      </Badge>
                    )}
                    {t.isSystemTemplate && (
                      <Badge variant="outline" className="text-xs text-muted-foreground">
                        系统
                      </Badge>
                    )}
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
                    {toJsonArray(t.channels)
                      .slice(0, 3)
                      .map((ch) => (
                        <Badge key={ch} variant="outline" className="text-xs text-muted-foreground">
                          {channelLabel(ch)}
                        </Badge>
                      ))}
                    <span className="ml-auto text-xs text-muted-foreground">
                      必填槽位 {toSlotList(t.requiredSlots).length}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 详情 Dialog */}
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
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {selected.name}
                  <Badge variant="secondary" className="text-xs">
                    {categoryLabel(selected.category)}
                  </Badge>
                  <Badge variant="outline" className="text-xs">
                    {STATUS_LABELS[selected.status] ?? selected.status}
                  </Badge>
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    v{selected.version}
                  </Badge>
                </DialogTitle>
                <DialogDescription>
                  {selected.code} · 创建于 {formatDateTime(selected.createdAt)} · 更新于{" "}
                  {formatDateTime(selected.updatedAt)}
                </DialogDescription>
              </DialogHeader>
              <TemplateDetail
                template={selected}
                packName={packNameById.get(selected.industryPackId) ?? ""}
                reference={refByCode.get(selected.code) ?? null}
              />
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 参考素材预览 Dialog（素材库视图点击卡片） */}
      <Dialog
        open={!!libSelected}
        onOpenChange={(open) => {
          if (!open) setLibSelected(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          {libSelected && <ReferenceAssetDetail item={libSelected} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ---------- 详情子组件与 JSON 合同展示 ---------- */

function TemplateDetail({
  template,
  packName,
  reference,
}: {
  template: CreativeTemplate;
  packName: string;
  reference: ReferenceItem | null;
}) {
  const requiredSlots = toSlotList(template.requiredSlots);
  const optionalSlots = toSlotList(template.optionalSlots);
  const output = toOutputContractView(template.outputContract);
  const policy = toPolicyView(template.policy);
  const brandRules = Object.entries(policy?.brandPresence ?? {});

  // 绑定校验（m2-8）：Dialog 打开时按需加载 Product 选项，选择后 POST validate-binding
  const [products, setProducts] = useState<Product[]>([]);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [productId, setProductId] = useState("");
  const [checking, setChecking] = useState(false);
  const [bindingError, setBindingError] = useState<string | null>(null);
  const [report, setReport] = useState<BindingReportView | null>(null);

  const loadProducts = useCallback(async () => {
    setProductsError(null);
    try {
      setProducts(await contentFactoryFetch<Product[]>("/api/content-factory/products"));
    } catch {
      setProductsError("Product 列表加载失败，无法进行绑定校验");
    }
  }, []);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const runBindingCheck = useCallback(async () => {
    if (!productId) return;
    setChecking(true);
    setBindingError(null);
    setReport(null);
    try {
      setReport(
        await contentFactoryFetch<BindingReportView>(
          `/api/content-factory/templates/${template.id}/validate-binding`,
          { method: "POST", body: JSON.stringify({ productId }) },
        ),
      );
    } catch (e) {
      setBindingError(e instanceof Error ? e.message : "绑定校验失败");
    } finally {
      setChecking(false);
    }
  }, [productId, template.id]);

  return (
    <div className="grid gap-4 py-1">
      {/* 参考封面（marketing-reference 本地素材库，待逐一替换为自产素材） */}
      {reference ? (
        <div className="grid gap-2">
          <div className="overflow-hidden rounded-lg border bg-muted">
            {reference.videoFile ? (
              <video
                src={refUrl(reference.videoFile)}
                poster={reference.file ? refUrl(reference.file) : undefined}
                controls
                muted
                loop
                playsInline
                preload="metadata"
                className="max-h-[420px] w-full bg-black object-contain"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={refUrl(reference.file ?? "")}
                alt={template.name}
                className="max-h-[420px] w-full object-contain"
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {reference.file && (
              <a href={refUrl(reference.file)} download>
                <Button size="sm" variant="outline">
                  <Download className="mr-1 size-3.5" /> 下载封面图
                  {reference.fileBytes ? `（${formatBytes(reference.fileBytes)}）` : ""}
                </Button>
              </a>
            )}
            {reference.videoFile && (
              <a href={refUrl(reference.videoFile)} download>
                <Button size="sm" variant="outline">
                  <Download className="mr-1 size-3.5" /> 下载参考视频
                  {reference.videoFileBytes
                    ? `（${formatBytes(reference.videoFileBytes)}）`
                    : ""}
                </Button>
              </a>
            )}
            <span className="text-xs text-muted-foreground">
              参考素材（待替换）· {reference.name} · {reference.category} · 源：higgsfield.ai/marketing-studio
            </span>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          <ImageIcon className="size-5 shrink-0" />
          <div className="grid gap-0.5">
            <span>占位封面（MVP）</span>
            <span className="text-xs">
              真实封面 AI 生成属 P9-2 范围；当前不展示视觉稿，以合同信息为准
            </span>
          </div>
        </div>
      )}

      {/* 元信息 */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Field label="模板编码">{template.code}</Field>
        <Field label="所在行业包">{packName || "—"}</Field>
        <Field label="画幅">{template.aspectRatio || "—"}</Field>
        <Field label="时长">{template.durationSec ? `${template.durationSec}s` : "—"}</Field>
        <Field label="投放渠道">
          {toJsonArray(template.channels).map(channelLabel).join("、") || "—"}
        </Field>
        <Field label="版本 / 状态">
          v{template.version} · {STATUS_LABELS[template.status] ?? template.status}
        </Field>
        <div className="col-span-2">
          <Field label="使用目标（objective）">{template.objective || "—"}</Field>
        </div>
      </div>

      <Separator />

      {/* 可替换槽位 */}
      <div className="grid gap-2">
        <h4 className="text-sm font-medium">可替换槽位（Slot 合同）</h4>
        <Label className="text-xs text-muted-foreground">
          必填槽位（缺失时生成链路将拒绝执行）
        </Label>
        <SlotList slots={requiredSlots} empty="—（合同异常：必填槽位不能为空）" />
        <Label className="mt-1 text-xs text-muted-foreground">可选槽位</Label>
        <SlotList slots={optionalSlots} empty="无可选槽位" />
      </div>

      <Separator />

      {/* 绑定校验（m2-8）：模板 × Product（经 BrandKit）→ 缺失槽位提示 */}
      <div className="grid gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-medium">
          <ClipboardCheck className="size-4 text-muted-foreground" />
          绑定校验（选择 Product 评估槽位满足性）
        </h4>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={productId}
            onValueChange={(value) => {
              setProductId(value ?? "");
              setReport(null);
              setBindingError(null);
            }}
          >
            <SelectTrigger className="h-8 w-[230px] text-xs">
              <SelectValue placeholder="选择 Product" />
            </SelectTrigger>
            <SelectContent>
              {products.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={!productId || checking}
            onClick={() => void runBindingCheck()}
          >
            {checking ? (
              <Loader2 className="mr-1 size-3.5 animate-spin" />
            ) : (
              <ClipboardCheck className="mr-1 size-3.5" />
            )}
            校验槽位
          </Button>
          {productsError && <span className="text-xs text-destructive">{productsError}</span>}
        </div>
        {bindingError && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="size-3.5" /> {bindingError}
          </div>
        )}
        {report && <BindingReport report={report} />}
      </div>

      <Separator />

      {/* 输出规格 */}
      <div className="grid gap-2">
        <h4 className="text-sm font-medium">输出规格（outputContract）</h4>
        {output ? (
          <div className="flex flex-wrap items-center gap-2">
            {output.deliverables.map((d) => (
              <Badge key={d} variant="secondary" className="text-xs">
                {d}
              </Badge>
            ))}
            {output.resolution && (
              <Badge variant="outline" className="text-xs text-muted-foreground">
                {output.resolution}
              </Badge>
            )}
            {output.subtitle && (
              <Badge variant="outline" className="text-xs text-muted-foreground">
                字幕：{SUBTITLE_LABELS[output.subtitle] ?? output.subtitle}
              </Badge>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">—</p>
        )}
      </div>

      <Separator />

      {/* 品牌 / 合规规则（policy 三基线） */}
      <div className="grid gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-medium">
          <ScrollText className="size-4 text-muted-foreground" />
          品牌 / 合规规则（policy 三基线）
        </h4>
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="size-3.5 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">版权基线</span>
            {policy?.copyright?.noReferenceReplication ? (
              <Badge variant="secondary" className="text-xs">
                不复刻参考内容画面/人物/品牌/音乐
              </Badge>
            ) : (
              <Badge variant="outline" className="text-xs text-destructive">
                版权声明缺失（合同异常）
              </Badge>
            )}
          </div>
          {policy?.copyright?.notes && (
            <p className="pl-6 text-xs text-muted-foreground">{policy.copyright.notes}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="size-3.5 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">品牌露出</span>
            {brandRules.length === 0 ? (
              <Badge variant="outline" className="text-xs text-destructive">
                品牌露出规则缺失（合同异常）
              </Badge>
            ) : (
              brandRules.map(([key, on]) => (
                <Badge
                  key={key}
                  variant={on ? "secondary" : "outline"}
                  className={cn("text-xs", !on && "text-muted-foreground line-through")}
                >
                  {key}：{on ? "必须可见" : "不可见"}
                </Badge>
              ))
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="size-3.5 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">人工审批</span>
            {policy?.humanReviewRequired ? (
              <Badge variant="secondary" className="text-xs">
                生成后必须人工审批（R4 对齐）
              </Badge>
            ) : (
              <Badge variant="outline" className="text-xs text-destructive">
                人工审批缺失（合同异常）
              </Badge>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="whitespace-pre-wrap break-words">{children}</span>
    </div>
  );
}

function SlotList({ slots, empty }: { slots: SlotView[]; empty: string }) {
  if (slots.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="grid gap-1.5">
      {slots.map((s) => (
        <li key={s.key} className="rounded-md border px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{s.label}</span>
            <Badge variant="outline" className="text-xs text-muted-foreground">
              {s.key}
            </Badge>
          </div>
          {s.description && (
            <p className="mt-0.5 text-xs text-muted-foreground">{s.description}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ---------- 绑定校验报告（m2-8：satisfied / missing / manual 三态槽位） ---------- */

type BindingSlotView = {
  key: string;
  label: string;
  status: "satisfied" | "missing" | "manual";
  source: "product" | "brandKit" | "manual";
  required: boolean;
  reason?: string;
};

type BindingReportView = {
  product: { id: string; name: string; brandKitId: string };
  brandKit: { id: string; name: string };
  slots: BindingSlotView[];
  missingRequired: string[];
  missingOptional: string[];
  ready: boolean;
};

const SLOT_STATUS_META: Record<
  BindingSlotView["status"],
  { label: string; icon: typeof CheckCircle2; className: string }
> = {
  satisfied: {
    label: "已满足",
    icon: CheckCircle2,
    className: "text-emerald-600 dark:text-emerald-400",
  },
  missing: { label: "缺失", icon: AlertTriangle, className: "text-destructive" },
  manual: { label: "人工补齐", icon: PenLine, className: "text-muted-foreground" },
};

const SLOT_SOURCE_LABELS: Record<BindingSlotView["source"], string> = {
  product: "来自 Product",
  brandKit: "来自 BrandKit",
  manual: "生成时人工填写",
};

function BindingReport({ report }: { report: BindingReportView }) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {report.ready ? (
          <Badge
            variant="outline"
            className="border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-600 dark:text-emerald-400"
          >
            <CheckCircle2 className="mr-1 size-3" /> 就绪：必填槽位全部满足
          </Badge>
        ) : (
          <Badge
            variant="outline"
            className="border-destructive/40 bg-destructive/10 text-xs text-destructive"
          >
            <AlertTriangle className="mr-1 size-3" /> 未就绪：{report.missingRequired.length}{" "}
            个必填槽位缺失
          </Badge>
        )}
        <span className="text-xs text-muted-foreground">
          Product：{report.product.name} · BrandKit：{report.brandKit.name}
        </span>
      </div>
      {report.missingRequired.length > 0 && (
        <p className="text-xs text-destructive">
          缺失必填槽位：{report.missingRequired.join("、")}
        </p>
      )}
      {report.missingOptional.length > 0 && (
        <p className="text-xs text-muted-foreground">
          缺失可选槽位：{report.missingOptional.join("、")}（不阻塞生成）
        </p>
      )}
      <ul className="grid gap-1.5">
        {report.slots.map((s) => {
          const meta = SLOT_STATUS_META[s.status];
          const Icon = meta.icon;
          return (
            <li key={s.key} className="rounded-md border px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Icon className={cn("size-3.5 shrink-0", meta.className)} />
                <span className="text-sm font-medium">{s.label}</span>
                <Badge variant="outline" className="text-xs text-muted-foreground">
                  {s.key}
                </Badge>
                <Badge
                  variant={s.status === "missing" ? "destructive" : "secondary"}
                  className="text-xs"
                >
                  {meta.label}
                  {!s.required && s.status !== "manual" ? "（可选）" : ""}
                </Badge>
                <Badge variant="outline" className="ml-auto text-xs text-muted-foreground">
                  {SLOT_SOURCE_LABELS[s.source]}
                </Badge>
              </div>
              {s.reason && <p className="mt-0.5 text-xs text-destructive">{s.reason}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- 展示元数据与 JSON 合同解析（客户端侧防御式解析） ---------- */

type SlotView = { key: string; label: string; description?: string };

type OutputContractView = {
  deliverables: string[];
  resolution?: string;
  subtitle?: "none" | "optional" | "required";
};

type PolicyView = {
  copyright?: { noReferenceReplication?: boolean; notes?: string };
  brandPresence?: Record<string, boolean>;
  humanReviewRequired?: boolean;
};

const CATEGORY_OPTIONS = [
  { value: "ugc_video", label: "UGC 视频" },
  { value: "product_shot", label: "产品图" },
  { value: "ad_image", label: "广告图" },
  { value: "founder_ip", label: "创始人 IP" },
] as const;

const CHANNEL_OPTIONS = [
  { value: "alibaba", label: "阿里国际站" },
  { value: "made-in-china", label: "中国制造网" },
  { value: "website", label: "独立站官网" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "tiktok", label: "TikTok" },
  { value: "instagram", label: "Instagram" },
  { value: "youtube", label: "YouTube" },
  { value: "meta_ads", label: "Meta 广告" },
  { value: "google_ads", label: "Google 广告" },
  { value: "shopify", label: "Shopify 独立站" },
] as const;

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

const SUBTITLE_LABELS: Record<string, string> = {
  none: "无字幕",
  optional: "可选字幕",
  required: "必须字幕",
};

function categoryLabel(value: string) {
  return CATEGORY_OPTIONS.find((c) => c.value === value)?.label ?? value;
}

function channelLabel(value: string) {
  return CHANNEL_OPTIONS.find((c) => c.value === value)?.label ?? value;
}

/** Json 列 → 槽位视图（key/label 缺失的脏数据项过滤） */
function toSlotList(value: unknown): SlotView[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is SlotView =>
      !!item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>).key === "string" &&
      typeof (item as Record<string, unknown>).label === "string",
  );
}

/** Json 列 → 输出规格视图（deliverables 非数组视为脏数据返回 null） */
function toOutputContractView(value: unknown): OutputContractView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.deliverables)) return null;
  const subtitle = row.subtitle;
  return {
    deliverables: row.deliverables.filter((d): d is string => typeof d === "string"),
    resolution: typeof row.resolution === "string" ? row.resolution : undefined,
    subtitle:
      subtitle === "none" || subtitle === "optional" || subtitle === "required"
        ? subtitle
        : undefined,
  };
}

/** Json 列 → policy 视图（写入侧已经 parseTemplateContract 校验，展示侧防御透传） */
function toPolicyView(value: unknown): PolicyView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as PolicyView;
}

/* ---------- 参考素材库视图组件（数据类型与 refUrl 见 hooks/use-marketing-reference） ---------- */

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${bytes}B`;
}

const REF_GROUP_LABELS: Record<string, string> = {
  presets: "精选模板",
  styles: "样式目录",
  hero: "分类横幅",
};

function ReferenceLibraryView({
  manifest,
  onSelect,
}: {
  manifest: ReferenceLibrary;
  onSelect: (item: ReferenceItem) => void;
}) {
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of manifest.items) {
      const key = item.category ?? "未分类";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [manifest]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return manifest.items.filter((item) => {
      if (category !== "all" && (item.category ?? "未分类") !== category) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [manifest, category, query]);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索参考素材名称…"
          className="h-8 w-52 rounded-md border bg-background px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
        <button
          type="button"
          onClick={() => setCategory("all")}
          className={cn(
            "rounded-full border px-2.5 py-1 text-xs transition-colors",
            category === "all"
              ? "border-primary/50 bg-primary/10 font-medium text-primary"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          全部 {manifest.counts.total}
        </button>
        {categories.map(([name, count]) => (
          <button
            key={name}
            type="button"
            onClick={() => setCategory(name)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-xs transition-colors",
              category === name
                ? "border-primary/50 bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {name} {count}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        全部素材抓取自 {manifest.source} 公开页面，仅作内部参考占位；正式商用前请逐一替换为自产素材（点击卡片可预览与下载）。
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {filtered.map((item) => (
          <ReferenceTile key={`${item.group}/${item.name}/${item.file}`} item={item} onSelect={onSelect} />
        ))}
      </div>
      {filtered.length === 0 && (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
          没有匹配的参考素材
        </div>
      )}
    </div>
  );
}

function ReferenceTile({
  item,
  onSelect,
}: {
  item: ReferenceItem;
  onSelect: (item: ReferenceItem) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="group overflow-hidden rounded-lg border text-left transition-colors hover:border-primary/50"
      title={`${item.name} · ${item.category ?? ""}`}
    >
      <div className="relative aspect-[3/4] bg-muted">
        {item.file && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={refUrl(item.file)}
            alt={item.name}
            loading="lazy"
            className="size-full object-cover transition-transform group-hover:scale-105"
          />
        )}
        {item.videoFile && (
          <span className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded bg-background/85 px-1.5 py-0.5 text-[10px] text-foreground">
            <Film className="size-3" />
          </span>
        )}
        {item.templateCode && (
          <span className="absolute left-1.5 top-1.5 rounded bg-primary/90 px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">
            已映射模板
          </span>
        )}
        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-xs text-white">
          {item.name}
        </span>
      </div>
      <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[10px] text-muted-foreground">
        <span className="truncate">{REF_GROUP_LABELS[item.group] ?? item.group}</span>
        <span className="shrink-0">{item.category ?? ""}</span>
      </div>
    </button>
  );
}

function ReferenceAssetDetail({ item }: { item: ReferenceItem }) {
  return (
    <div className="grid gap-3">
      <DialogHeader>
        <DialogTitle className="flex flex-wrap items-center gap-2">
          {item.name}
          {item.category && (
            <Badge variant="secondary" className="text-xs">
              {item.category}
            </Badge>
          )}
          <Badge variant="outline" className="text-xs text-muted-foreground">
            {REF_GROUP_LABELS[item.group] ?? item.group}
          </Badge>
          {item.templateCode && (
            <Badge variant="outline" className="text-xs text-primary">
              映射模板 {item.templateCode}
            </Badge>
          )}
        </DialogTitle>
        <DialogDescription>
          {item.width && item.height ? `${item.width}×${item.height} · ` : ""}
          本地参考素材 · 待替换
        </DialogDescription>
      </DialogHeader>
      <div className="overflow-hidden rounded-lg border bg-muted">
        {item.videoFile ? (
          <video
            src={refUrl(item.videoFile)}
            poster={item.file ? refUrl(item.file) : undefined}
            controls
            muted
            loop
            playsInline
            preload="metadata"
            className="max-h-[440px] w-full bg-black object-contain"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={refUrl(item.file ?? "")}
            alt={item.name}
            className="max-h-[440px] w-full object-contain"
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.file && (
          <a href={refUrl(item.file)} download>
            <Button size="sm" variant="outline">
              <Download className="mr-1 size-3.5" /> 下载图片
              {item.fileBytes ? `（${formatBytes(item.fileBytes)}）` : ""}
            </Button>
          </a>
        )}
        {item.videoFile && (
          <a href={refUrl(item.videoFile)} download>
            <Button size="sm" variant="outline">
              <Download className="mr-1 size-3.5" /> 下载视频
              {item.videoFileBytes ? `（${formatBytes(item.videoFileBytes)}）` : ""}
            </Button>
          </a>
        )}
      </div>
    </div>
  );
}
