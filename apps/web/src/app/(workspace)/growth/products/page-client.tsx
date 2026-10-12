"use client";

/**
 * 【商品库】Product 管理页（M1 品牌上下文层）
 *
 * - 列表（按 BrandKit 筛选）/ 创建（必须挂 BrandKit）/ 编辑 / 归档（软删除）
 * - API：/api/content-factory/products(+[id])、/api/content-factory/brand-kits
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Loader2,
  Pencil,
  Package,
  Plus,
  RotateCcw,
  Sparkles,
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
import { ProductFormDialog } from "@/components/content-factory/product-form-dialog";

export default function ProductsClient() {
  const [brandKits, setBrandKits] = useState<BrandKit[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [brandKitFilter, setBrandKitFilter] = useState("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 创建 / 编辑
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);

  // 详情
  const [selected, setSelected] = useState<Product | null>(null);

  const brandNameMap = useMemo(
    () => new Map(brandKits.map((b) => [b.id, b.name] as const)),
    [brandKits],
  );

  // BrandKit 选项始终取未归档列表（表单可挂载集合）；列表展示名称映射也用它兜底
  useEffect(() => {
    contentFactoryFetch<BrandKit[]>("/api/content-factory/brand-kits")
      .then(setBrandKits)
      .catch((e) => setError(e instanceof Error ? e.message : "加载 BrandKit 失败"));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (brandKitFilter !== "all") params.set("brandKitId", brandKitFilter);
      if (includeArchived) params.set("includeArchived", "true");
      setProducts(
        await contentFactoryFetch<Product[]>(
          `/api/content-factory/products${params.toString() ? `?${params}` : ""}`,
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [brandKitFilter, includeArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  const archiveProduct = async (product: Product) => {
    if (!window.confirm(`确认归档商品「${product.name}」？`)) return;
    setError(null);
    try {
      await contentFactoryFetch(`/api/content-factory/products/${product.id}`, {
        method: "DELETE",
      });
      setSelected(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "归档失败");
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <Package className="size-5 text-primary" />
              商品库
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Product 必须挂在 BrandKit 下；卖点与人群信息将注入脚本生成提示词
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
              <Plus className="mr-1 size-3.5" /> 新建 Product
            </Button>
          </div>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3">
        <Select value={brandKitFilter} onValueChange={(v) => setBrandKitFilter(v ?? "all")}>
          <SelectTrigger className="w-[220px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部 BrandKit</SelectItem>
            {brandKits.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox
            checked={includeArchived}
            onCheckedChange={(v) => setIncludeArchived(v === true)}
          />
          <RotateCcw className="size-3.5" /> 显示已归档
        </label>
        <span className="ml-auto text-sm text-muted-foreground">共 {products.length} 个</span>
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
        ) : products.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Sparkles className="size-8 text-muted-foreground/50" />
            <p>
              {brandKitFilter === "all"
                ? "还没有 Product，先创建一个商品"
                : "当前 BrandKit 下暂无 Product"}
            </p>
            {brandKits.length === 0 && brandKitFilter === "all" ? (
              <p className="text-xs">请先在「品牌 Kit」页创建 BrandKit</p>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="mr-1 size-3.5" /> 新建 Product
              </Button>
            )}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((p) => {
              const archived = !!p.archivedAt;
              return (
                <div key={p.id} className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setSelected(p)}
                    className={cn(
                      "flex flex-1 flex-col gap-2 rounded-lg border p-4 text-left transition-colors hover:border-primary/50 hover:bg-muted/40",
                      archived && "opacity-60",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                      {archived ? (
                        <Badge variant="outline" className="text-xs">
                          已归档
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs text-muted-foreground">
                          v{p.version}
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="secondary" className="max-w-40 truncate text-xs">
                        {brandNameMap.get(p.brandKitId) ?? p.brandKitId}
                      </Badge>
                      {p.sku && <span>{p.sku}</span>}
                      {p.priceRange && <span>{p.priceRange}</span>}
                    </div>
                    <p className="line-clamp-2 min-h-8 text-xs text-muted-foreground">
                      {toJsonArray(p.sellingPoints).join("；") || "—"}
                    </p>
                    <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
                      {p.category && <span>{p.category}</span>}
                      {p.regionLanguage && <span>· {p.regionLanguage}</span>}
                    </div>
                  </button>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-muted-foreground"
                      onClick={() => {
                        setEditing(p);
                        setFormOpen(true);
                      }}
                      disabled={archived}
                      title="编辑"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-muted-foreground hover:text-destructive"
                      onClick={() => void archiveProduct(p)}
                      title="归档"
                    >
                      <Archive className="size-3.5" />
                    </Button>
                  </div>
                </div>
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
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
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
                  挂载于 {brandNameMap.get(selected.brandKitId) ?? selected.brandKitId} · 更新于{" "}
                  {formatDateTime(selected.updatedAt)}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-1 text-sm">
                <InfoRows product={selected} />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 创建 / 编辑 Product（key 控制：打开即 remount，表单按目标重置） */}
      <ProductFormDialog
        key={formOpen ? `pd-open-${editing?.id ?? "new"}` : "pd-closed"}
        open={formOpen}
        onOpenChange={setFormOpen}
        brandKits={brandKits}
        initial={editing}
        onSaved={() => void load()}
      />
    </div>
  );
}

function InfoRows({ product }: { product: Product }) {
  const rows: Array<[string, string]> = [
    ["SKU", product.sku || "—"],
    ["类目", product.category || "—"],
    ["价格区间", product.priceRange || "—"],
    ["区域 / 语言", product.regionLanguage || "—"],
    ["商品链接", product.productUrl || "—"],
    ["CTA", product.cta || "—"],
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-0.5">
            <Label className="text-xs text-muted-foreground">{label}</Label>
            <span className="break-words">{value}</span>
          </div>
        ))}
      </div>
      <TermList label="卖点" terms={toJsonArray(product.sellingPoints)} />
      <TermList label="目标人群" terms={toJsonArray(product.targetUsers)} />
      <TermList label="使用场景" terms={toJsonArray(product.useCases)} />
    </>
  );
}

function TermList({ label, terms }: { label: string; terms: string[] }) {
  return (
    <div className="grid gap-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {terms.length === 0 ? (
        <span className="text-sm text-muted-foreground">—</span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {terms.map((t) => (
            <Badge key={t} variant="secondary" className="text-xs">
              {t}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
