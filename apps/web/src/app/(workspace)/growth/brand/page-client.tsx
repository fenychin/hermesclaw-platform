"use client";

/**
 * 【品牌 Kit】BrandKit 管理页（M1 品牌上下文层）
 *
 * - 列表 / 创建 / 编辑 / 查看（详情含关联产品 + 关联素材）/ 归档（软删除）
 * - API：/api/content-factory/brand-kits(+[id])、/api/content-factory/products?brandKitId=…
 * - 页面路径 /growth/brand 与 legacy /growth/assets 等零冲突
 */
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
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
import { BrandKitFormDialog } from "@/components/content-factory/brand-kit-form-dialog";
import { ProductFormDialog } from "@/components/content-factory/product-form-dialog";
import { AssetPanel } from "@/components/content-factory/asset-panel";

export default function BrandClient() {
  const [brands, setBrands] = useState<BrandKit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  // 创建 / 编辑
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<BrandKit | null>(null);

  // 详情
  const [selected, setSelected] = useState<BrandKit | null>(null);
  const [detailProducts, setDetailProducts] = useState<Product[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [productFormOpen, setProductFormOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setBrands(
        await contentFactoryFetch<BrandKit[]>(
          `/api/content-factory/brand-kits${includeArchived ? "?includeArchived=true" : ""}`,
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [includeArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  // 详情打开时拉关联产品
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setDetailLoading(true);
    contentFactoryFetch<Product[]>(
      `/api/content-factory/products?brandKitId=${encodeURIComponent(selected.id)}`,
    )
      .then((rows) => {
        if (!cancelled) setDetailProducts(rows);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "加载关联产品失败");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const archiveBrand = async (brand: BrandKit) => {
    if (!window.confirm(`确认归档 BrandKit「${brand.name}」？归档后不可再挂载商品。`)) return;
    setError(null);
    try {
      await contentFactoryFetch(`/api/content-factory/brand-kits/${brand.id}`, {
        method: "DELETE",
      });
      setSelected(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "归档失败");
    }
  };

  const onBrandSaved = (row: BrandKit) => {
    // 编辑场景同步详情数据
    setSelected((prev) => (prev && prev.id === row.id ? row : prev));
    void load();
  };

  const onProductSaved = () => {
    if (selected) {
      // 重新拉详情产品列表
      contentFactoryFetch<Product[]>(
        `/api/content-factory/products?brandKitId=${encodeURIComponent(selected.id)}`,
      )
        .then(setDetailProducts)
        .catch(() => undefined);
    }
    void load();
  };

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <ShieldCheck className="size-5 text-primary" />
              品牌 Kit
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              BrandKit 是所有生产任务的品牌上下文来源；禁用词与敏感主张将在生成链路强制校验
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => (window.location.href = "/growth")}>
              <ArrowLeft className="mr-1 size-3.5" /> 返回内容工厂
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus className="mr-1 size-3.5" /> 新建 BrandKit
            </Button>
          </div>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="flex items-center gap-3 border-b border-border px-6 py-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox
            checked={includeArchived}
            onCheckedChange={(v) => setIncludeArchived(v === true)}
          />
          <RotateCcw className="size-3.5" /> 显示已归档
        </label>
        <span className="ml-auto text-sm text-muted-foreground">共 {brands.length} 个</span>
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
        ) : brands.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Sparkles className="size-8 text-muted-foreground/50" />
            <p>还没有 BrandKit，先创建一个品牌上下文</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus className="mr-1 size-3.5" /> 新建 BrandKit
            </Button>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {brands.map((brand) => {
              const banned = toJsonArray(brand.disallowedTerms);
              const claims = toJsonArray(brand.sensitiveClaims);
              const archived = !!brand.archivedAt;
              return (
                <button
                  key={brand.id}
                  type="button"
                  onClick={() => setSelected(brand)}
                  className={cn(
                    "flex flex-col gap-2 rounded-lg border p-4 text-left transition-colors hover:border-primary/50 hover:bg-muted/40",
                    archived && "opacity-60",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium">{brand.name}</span>
                    {archived ? (
                      <Badge variant="outline" className="text-xs">
                        已归档
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs text-muted-foreground">
                        v{brand.version}
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-2 min-h-8 text-xs text-muted-foreground">
                    {brand.description || "—"}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {toJsonArray(brand.targetMarkets).slice(0, 3).map((m) => (
                      <Badge key={m} variant="secondary" className="text-xs">
                        {m}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-auto flex items-center gap-3 pt-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <ShieldCheck className="size-3" /> 禁用词 {banned.length}
                    </span>
                    <span className="flex items-center gap-1">
                      <AlertTriangle className="size-3" /> 敏感主张 {claims.length}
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
                <DialogTitle className="flex items-center gap-2">
                  {selected.name}
                  <Badge variant="outline" className="text-xs">
                    v{selected.version}
                  </Badge>
                  {selected.archivedAt && (
                    <Badge variant="outline" className="text-xs">
                      已归档
                    </Badge>
                  )}
                </DialogTitle>
                <DialogDescription>
                  创建于 {formatDateTime(selected.createdAt)} · 更新于{" "}
                  {formatDateTime(selected.updatedAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-1">
                {/* 元信息 */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <Field label="默认语言">{selected.defaultLocale || "—"}</Field>
                  <Field label="目标市场">
                    {toJsonArray(selected.targetMarkets).join("、") || "—"}
                  </Field>
                  <Field label="主色">{selected.primaryColor || "—"}</Field>
                  <Field label="辅色">{selected.secondaryColor || "—"}</Field>
                  {selected.logoUrl && (
                    <div className="col-span-2">
                      <Field label="Logo">{selected.logoUrl}</Field>
                    </div>
                  )}
                  <div className="col-span-2">
                    <Field label="描述">{selected.description || "—"}</Field>
                  </div>
                  <div className="col-span-2">
                    <Field label="品牌语气">{selected.toneOfVoice || "—"}</Field>
                  </div>
                  <div className="col-span-2">
                    <Field label="合规备注">{selected.complianceNotes || "—"}</Field>
                  </div>
                </div>

                {/* 合规词库 */}
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    禁用词（生成时强制拦截）
                  </Label>
                  <TermBadges terms={toJsonArray(selected.disallowedTerms)} />
                  <Label className="mt-1 text-xs text-muted-foreground">
                    敏感主张（生成时强制拦截）
                  </Label>
                  <TermBadges terms={toJsonArray(selected.sensitiveClaims)} danger />
                </div>

                <Separator />

                {/* 关联产品 */}
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-medium">关联产品（Product）</h4>
                    {!selected.archivedAt && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setProductFormOpen(true)}
                      >
                        <Plus className="mr-1 size-3.5" /> 新建产品
                      </Button>
                    )}
                  </div>
                  {detailLoading ? (
                    <div className="flex h-16 items-center justify-center text-sm text-muted-foreground">
                      <Loader2 className="mr-2 size-4 animate-spin" /> 加载产品…
                    </div>
                  ) : detailProducts.length === 0 ? (
                    <p className="rounded-md border border-dashed px-3 py-3 text-center text-sm text-muted-foreground">
                      暂无关联产品
                    </p>
                  ) : (
                    <ul className="grid gap-1.5">
                      {detailProducts.map((p) => (
                        <li
                          key={p.id}
                          className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm"
                        >
                          <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                          {p.sku && (
                            <span className="text-xs text-muted-foreground">{p.sku}</span>
                          )}
                          {p.priceRange && (
                            <Badge variant="secondary" className="text-xs">
                              {p.priceRange}
                            </Badge>
                          )}
                          <span className="text-xs text-muted-foreground">v{p.version}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <Separator />

                {/* 关联素材 */}
                {!selected.archivedAt && (
                  <AssetPanel brandKitId={selected.id} products={detailProducts} />
                )}
              </div>

              {/* 操作 */}
              <div className="flex items-center justify-end gap-2 border-t pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => void archiveBrand(selected)}
                  disabled={!!selected.archivedAt}
                >
                  <Archive className="mr-1 size-3.5" /> 归档
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditing(selected);
                    setFormOpen(true);
                  }}
                  disabled={!!selected.archivedAt}
                >
                  <Pencil className="mr-1 size-3.5" /> 编辑
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 创建 / 编辑 BrandKit（key 控制：打开即 remount，表单按目标重置） */}
      <BrandKitFormDialog
        key={formOpen ? `bk-open-${editing?.id ?? "new"}` : "bk-closed"}
        open={formOpen}
        onOpenChange={setFormOpen}
        initial={editing}
        onSaved={onBrandSaved}
      />

      {/* 详情内新建 Product */}
      <ProductFormDialog
        key={productFormOpen ? `pf-open-${selected?.id ?? "new"}` : "pf-closed"}
        open={productFormOpen}
        onOpenChange={setProductFormOpen}
        brandKits={selected ? [selected] : []}
        lockedBrandKitId={selected?.id}
        onSaved={onProductSaved}
      />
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

function TermBadges({ terms, danger }: { terms: string[]; danger?: boolean }) {
  if (terms.length === 0) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {terms.map((t) => (
        <Badge
          key={t}
          variant="outline"
          className={danger ? "text-xs text-destructive" : "text-xs"}
        >
          {t}
        </Badge>
      ))}
    </div>
  );
}
