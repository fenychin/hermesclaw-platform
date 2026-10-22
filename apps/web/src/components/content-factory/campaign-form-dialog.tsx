"use client";

/**
 * Campaign 创建/编辑表单 Dialog（M2-B 战役工作台）
 *
 * 创建：POST /api/growth/campaigns（brandKitId + industryPackId 必填）
 * 编辑：PATCH /api/growth/campaigns/[id]（brandKitId/industryPackId 创建后锁定，schema 不接受）
 */
import { useState, type ChangeEvent } from "react";
import { Loader2 } from "lucide-react";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { contentFactoryFetch, toJsonArray, type BrandKit, type Product } from "./client";
import type { Campaign } from "@/generated/prisma-v3/client";

/** businessGoal 四值白名单（与 campaign-service BUSINESS_GOALS 对齐） */
export const BUSINESS_GOAL_OPTIONS = [
  { value: "awareness", label: "认知曝光（awareness）" },
  { value: "lead_generation", label: "留资获客（lead_generation）" },
  { value: "conversion", label: "转化成交（conversion）" },
  { value: "retention", label: "复购留存（retention）" },
] as const;

/** 投放渠道十渠道词表（与 template-contract TEMPLATE_CHANNEL_KEYS 对齐） */
export const CHANNEL_OPTIONS = [
  { value: "alibaba", label: "阿里国际站" },
  { value: "made-in-china", label: "中国制造网" },
  { value: "website", label: "独立站" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "tiktok", label: "TikTok" },
  { value: "instagram", label: "Instagram" },
  { value: "youtube", label: "YouTube" },
  { value: "meta_ads", label: "Meta 广告" },
  { value: "google_ads", label: "Google 广告" },
  { value: "shopify", label: "Shopify" },
] as const;

interface CampaignFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 可绑定 BrandKit 选项（未归档） */
  brandKits: BrandKit[];
  /** 可关联 Product 选项（未归档） */
  products: Product[];
  /** 已安装行业包选项 */
  industryPacks: Array<{ packId: string; packName: string }>;
  initial?: Campaign | null;
  onSaved: (row: Campaign) => void;
}

const EMPTY_FORM = {
  name: "",
  brandKitId: "",
  industryPackId: "",
  businessGoal: "",
  productIds: [] as string[],
  description: "",
  targetAudience: "",
  channels: [] as string[],
  locale: "",
  budgetRange: "",
  deadline: "",
};

type FormState = typeof EMPTY_FORM;

function toFormState(row: Campaign): FormState {
  return {
    name: row.name ?? "",
    brandKitId: row.brandKitId ?? "",
    industryPackId: row.industryPackId ?? "",
    businessGoal: row.businessGoal ?? "",
    productIds: toJsonArray(row.productIds),
    description: row.description ?? "",
    targetAudience: row.targetAudience ?? "",
    channels: toJsonArray(row.channels),
    locale: row.locale ?? "",
    budgetRange: row.budgetRange ?? "",
    deadline: row.deadline
      ? new Date(row.deadline).toISOString().slice(0, 10)
      : "",
  };
}

export function CampaignFormDialog({
  open,
  onOpenChange,
  brandKits,
  products,
  industryPacks,
  initial,
  onSaved,
}: CampaignFormDialogProps) {
  // 表单状态仅在挂载时初始化一次；父组件通过 key=open-id 强制 remount 实现打开时重置
  const [form, setForm] = useState<FormState>(() =>
    initial ? toFormState(initial) : EMPTY_FORM,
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

  const toggleList =
    (key: "productIds" | "channels", value: string) =>
    (checked: boolean | string) =>
      setForm((f) => {
        const list = key === "productIds" ? f.productIds : f.channels;
        const next =
          checked === true ? [...list, value] : list.filter((v) => v !== value);
        return key === "productIds"
          ? { ...f, productIds: next }
          : { ...f, channels: next };
      });

  const submit = async () => {
    if (!form.name.trim()) {
      setError("Campaign 名称不能为空");
      return;
    }
    if (!initial && !form.brandKitId) {
      setError("Campaign 必须绑定一个 BrandKit");
      return;
    }
    if (!initial && !form.industryPackId) {
      setError("Campaign 必须归属一个行业包");
      return;
    }
    if (!initial && !form.businessGoal) {
      setError("请选择业务目标");
      return;
    }
    if (form.productIds.length === 0) {
      setError("至少选择一个 Product：Campaign 必须关联一个或多个商品");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // 编辑态：productIds 仅在用户改动过时提交，避免把已归档商品引用回传触发服务端 400
      let productIdsChanged = true;
      if (initial) {
        const before = toJsonArray(initial.productIds);
        productIdsChanged =
          before.length !== form.productIds.length ||
          before.some((id) => !form.productIds.includes(id));
      }
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        businessGoal: form.businessGoal || undefined,
        description: form.description || undefined,
        targetAudience: form.targetAudience || undefined,
        channels: form.channels.length > 0 ? form.channels : undefined,
        locale: form.locale || undefined,
        budgetRange: form.budgetRange || undefined,
        deadline: form.deadline || undefined,
      };
      if (!initial || productIdsChanged) payload.productIds = form.productIds;
      const row = initial
        ? await contentFactoryFetch<Campaign>(
            `/api/growth/campaigns/${initial.id}`,
            { method: "PATCH", body: JSON.stringify(payload) },
          )
        : await contentFactoryFetch<Campaign>("/api/growth/campaigns", {
            method: "POST",
            body: JSON.stringify({
              ...payload,
              brandKitId: form.brandKitId,
              industryPackId: form.industryPackId,
            }),
          });
      onSaved(row);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const contextLocked = !!initial;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "编辑 Campaign" : "新建 Campaign"}</DialogTitle>
          <DialogDescription>
            Campaign 绑定 BrandKit 与商品，作为策略编排（3 角度简报）的输入上下文
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="cp-name">
              Campaign 名称 <span className="text-destructive">*</span>
            </Label>
            <Input
              id="cp-name"
              value={form.name}
              onChange={setField("name")}
              placeholder="例如：Q4 机械键盘北美网红投放"
              maxLength={200}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label>
                所属 BrandKit <span className="text-destructive">*</span>
              </Label>
              {contextLocked ? (
                <Input
                  value={
                    brandKits.find((b) => b.id === initial?.brandKitId)?.name ??
                    "—"
                  }
                  disabled
                />
              ) : (
                <Select
                  value={form.brandKitId}
                  onValueChange={setField("brandKitId")}
                >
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
            <div className="grid gap-1.5">
              <Label>
                行业包 <span className="text-destructive">*</span>
              </Label>
              {contextLocked ? (
                <Input
                  value={
                    industryPacks.find(
                      (p) => p.packId === initial?.industryPackId,
                    )?.packName ?? "—"
                  }
                  disabled
                />
              ) : (
                <Select
                  value={form.industryPackId}
                  onValueChange={setField("industryPackId")}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择已安装行业包" />
                  </SelectTrigger>
                  <SelectContent>
                    {industryPacks.length === 0 ? (
                      <div className="px-3 py-2 text-sm text-muted-foreground">
                        暂无已安装行业包，请先在「行业包」页安装
                      </div>
                    ) : (
                      industryPacks.map((p) => (
                        <SelectItem key={p.packId} value={p.packId}>
                          {p.packName}
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label>
              业务目标 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={form.businessGoal}
              onValueChange={setField("businessGoal")}
              disabled={contextLocked}
            >
              <SelectTrigger>
                <SelectValue placeholder="选择业务目标" />
              </SelectTrigger>
              <SelectContent>
                {BUSINESS_GOAL_OPTIONS.map((g) => (
                  <SelectItem key={g.value} value={g.value}>
                    {g.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label>
              关联商品 <span className="text-destructive">*</span>
            </Label>
            {products.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                暂无可选商品，请先在「商品库」创建 Product
              </p>
            ) : (
              <div className="grid max-h-40 gap-1.5 overflow-y-auto rounded-md border border-border p-3">
                {products.map((p) => (
                  <label
                    key={p.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      checked={form.productIds.includes(p.id)}
                      onCheckedChange={toggleList("productIds", p.id)}
                    />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.sku && (
                      <span className="text-xs text-muted-foreground">
                        {p.sku}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cp-audience">目标人群</Label>
              <Input
                id="cp-audience"
                value={form.targetAudience}
                onChange={setField("targetAudience")}
                placeholder="例如：北美 25-40 岁桌面办公人群"
                maxLength={500}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cp-locale">区域 / 语言</Label>
              <Input
                id="cp-locale"
                value={form.locale}
                onChange={setField("locale")}
                placeholder="US / en"
                maxLength={32}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cp-budget">预算区间</Label>
              <Input
                id="cp-budget"
                value={form.budgetRange}
                onChange={setField("budgetRange")}
                placeholder="$5k–$20k"
                maxLength={120}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cp-deadline">截止日期</Label>
              <Input
                id="cp-deadline"
                type="date"
                value={form.deadline}
                onChange={setField("deadline")}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label>投放渠道（可选，多选）</Label>
            <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border p-3">
              {CHANNEL_OPTIONS.map((c) => (
                <label key={c.value} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.channels.includes(c.value)}
                    onCheckedChange={toggleList("channels", c.value)}
                  />
                  {c.label}
                </label>
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="cp-desc">描述</Label>
            <Textarea
              id="cp-desc"
              rows={3}
              value={form.description}
              onChange={setField("description")}
              placeholder="补充 Campaign 背景、卖点侧重等（选填）"
              maxLength={2000}
            />
          </div>
        </div>

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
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
