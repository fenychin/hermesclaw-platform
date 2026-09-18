"use client";

/**
 * Product 创建/编辑表单 Dialog（M1 品牌上下文层）
 *
 * 创建：POST /api/content-factory/products（brandKitId 必填 —— Product 必须挂在 BrandKit 下）
 * 编辑：PATCH /api/content-factory/products/[id]（brandKitId 不可变更，服务层 schema 不接受）
 */
import { useState, type ChangeEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  contentFactoryFetch,
  parseListInput,
  toJsonArray,
  type BrandKit,
  type Product,
} from "./client";

interface ProductFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 可挂载的 BrandKit 选项（未归档） */
  brandKits: BrandKit[];
  /** 从 BrandKit 详情发起时锁定归属 */
  lockedBrandKitId?: string;
  initial?: Product | null;
  onSaved: (row: Product) => void;
}

const EMPTY_FORM = {
  name: "",
  brandKitId: "",
  sku: "",
  category: "",
  productUrl: "",
  priceRange: "",
  regionLanguage: "",
  cta: "",
  sellingPoints: "",
  targetUsers: "",
  useCases: "",
};

type FormState = typeof EMPTY_FORM;

function toFormState(row: Product): FormState {
  return {
    name: row.name ?? "",
    brandKitId: row.brandKitId ?? "",
    sku: row.sku ?? "",
    category: row.category ?? "",
    productUrl: row.productUrl ?? "",
    priceRange: row.priceRange ?? "",
    regionLanguage: row.regionLanguage ?? "",
    cta: row.cta ?? "",
    sellingPoints: toJsonArray(row.sellingPoints).join("\n"),
    targetUsers: toJsonArray(row.targetUsers).join("\n"),
    useCases: toJsonArray(row.useCases).join("\n"),
  };
}

export function ProductFormDialog({
  open,
  onOpenChange,
  brandKits,
  lockedBrandKitId,
  initial,
  onSaved,
}: ProductFormDialogProps) {
  // 表单状态仅在挂载时初始化一次；父组件通过 key=open-id 强制 remount 实现打开时重置
  const [form, setForm] = useState<FormState>(() =>
    initial ? toFormState(initial) : { ...EMPTY_FORM, brandKitId: lockedBrandKitId ?? "" },
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setField =
    (key: keyof FormState) =>
    (
      e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement> | string | null,
    ) =>
      setForm((f) => ({
        ...f,
        [key]: typeof e === "string" ? e : e === null ? "" : e.target.value,
      }));

  const submit = async () => {
    const targetBrandKitId = initial ? initial.brandKitId : form.brandKitId;
    if (!form.name.trim()) {
      setError("Product 名称不能为空");
      return;
    }
    if (!initial && !targetBrandKitId) {
      setError("Product 必须挂在一个 BrandKit 下");
      return;
    }
    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      sku: form.sku || undefined,
      category: form.category || undefined,
      productUrl: form.productUrl || undefined,
      priceRange: form.priceRange || undefined,
      regionLanguage: form.regionLanguage || undefined,
      cta: form.cta || undefined,
      sellingPoints: parseListInput(form.sellingPoints),
      targetUsers: parseListInput(form.targetUsers),
      useCases: parseListInput(form.useCases),
    };
    try {
      const row = initial
        ? await contentFactoryFetch<Product>(
            `/api/content-factory/products/${initial.id}`,
            { method: "PATCH", body: JSON.stringify(payload) },
          )
        : await contentFactoryFetch<Product>("/api/content-factory/products", {
            method: "POST",
            body: JSON.stringify({ ...payload, brandKitId: targetBrandKitId }),
          });
      onSaved(row);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const brandKitLocked = !!initial || !!lockedBrandKitId;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "编辑 Product" : "新建 Product"}</DialogTitle>
          <DialogDescription>
            Product 必须挂在 BrandKit 下；卖点 / 目标人群 / 使用场景将注入脚本生成提示词
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label>
              所属 BrandKit <span className="text-destructive">*</span>
            </Label>
            {brandKitLocked ? (
              <Input
                value={
                  brandKits.find((b) => b.id === (initial?.brandKitId ?? lockedBrandKitId))
                    ?.name ?? "—"
                }
                disabled
              />
            ) : (
              <Select value={form.brandKitId} onValueChange={(v) => setField("brandKitId")(v)}>
                <SelectTrigger>
                  <SelectValue placeholder="选择 BrandKit" />
                </SelectTrigger>
                <SelectContent>
                  {brandKits.length === 0 ? (
                    <div className="px-3 py-2 text-sm text-muted-foreground">
                      暂无 BrandKit，请先在「品牌 Kit」页创建
                    </div>
                  ) : (
                    brandKits.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pd-name">
                商品名称 <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pd-name"
                value={form.name}
                onChange={setField("name")}
                placeholder="例如：AcadAI 学习机 Pro"
                maxLength={200}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-sku">SKU</Label>
              <Input
                id="pd-sku"
                value={form.sku}
                onChange={setField("sku")}
                placeholder="例如：ACADAI-PRO-001"
                maxLength={120}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pd-category">类目</Label>
              <Input
                id="pd-category"
                value={form.category}
                onChange={setField("category")}
                maxLength={120}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-price">价格区间</Label>
              <Input
                id="pd-price"
                value={form.priceRange}
                onChange={setField("priceRange")}
                placeholder="$29–$59"
                maxLength={120}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-region">区域 / 语言</Label>
              <Input
                id="pd-region"
                value={form.regionLanguage}
                onChange={setField("regionLanguage")}
                placeholder="US / en"
                maxLength={64}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pd-url">商品链接</Label>
              <Input
                id="pd-url"
                value={form.productUrl}
                onChange={setField("productUrl")}
                placeholder="https://…"
                maxLength={2048}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-cta">CTA（行动号召）</Label>
              <Input
                id="pd-cta"
                value={form.cta}
                onChange={setField("cta")}
                placeholder="点击评论区链接领取折扣"
                maxLength={500}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="pd-points">卖点（每行一条）</Label>
              <Textarea
                id="pd-points"
                rows={4}
                value={form.sellingPoints}
                onChange={setField("sellingPoints")}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-users">目标人群（每行一条）</Label>
              <Textarea
                id="pd-users"
                rows={4}
                value={form.targetUsers}
                onChange={setField("targetUsers")}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pd-cases">使用场景（每行一条）</Label>
              <Textarea
                id="pd-cases"
                rows={4}
                value={form.useCases}
                onChange={setField("useCases")}
              />
            </div>
          </div>
        </div>

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
            {initial ? "保存修改" : "创建"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
