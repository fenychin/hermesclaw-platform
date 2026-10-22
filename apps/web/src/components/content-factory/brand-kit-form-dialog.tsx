"use client";

/**
 * BrandKit 创建/编辑表单 Dialog（M1 品牌上下文层）
 *
 * 创建：POST /api/content-factory/brand-kits（ADMIN）
 * 编辑：PATCH /api/content-factory/brand-kits/[id]
 * 合规词库（禁用词 / 敏感主张）支持逗号或换行分隔批量录入
 */
import { useState, type ChangeEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
} from "./client";

interface BrandKitFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 传入则为编辑模式 */
  initial?: BrandKit | null;
  onSaved: (row: BrandKit) => void;
}

const EMPTY_FORM = {
  name: "",
  description: "",
  defaultLocale: "",
  toneOfVoice: "",
  primaryColor: "",
  secondaryColor: "",
  logoUrl: "",
  targetMarkets: "",
  disallowedTerms: "",
  sensitiveClaims: "",
  complianceNotes: "",
};

type FormState = typeof EMPTY_FORM;

function toFormState(row: BrandKit): FormState {
  return {
    name: row.name ?? "",
    description: row.description ?? "",
    defaultLocale: row.defaultLocale ?? "",
    toneOfVoice: row.toneOfVoice ?? "",
    primaryColor: row.primaryColor ?? "",
    secondaryColor: row.secondaryColor ?? "",
    logoUrl: row.logoUrl ?? "",
    targetMarkets: toJsonArray(row.targetMarkets).join("，"),
    disallowedTerms: toJsonArray(row.disallowedTerms).join("，"),
    sensitiveClaims: toJsonArray(row.sensitiveClaims).join("，"),
    complianceNotes: row.complianceNotes ?? "",
  };
}

export function BrandKitFormDialog({
  open,
  onOpenChange,
  initial,
  onSaved,
}: BrandKitFormDialogProps) {
  // 表单状态仅在挂载时初始化一次；父组件通过 key=open-id 强制 remount 实现打开时重置
  const [form, setForm] = useState<FormState>(() =>
    initial ? toFormState(initial) : EMPTY_FORM,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setField =
    (key: keyof FormState) =>
    (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async () => {
    if (!form.name.trim()) {
      setError("BrandKit 名称不能为空");
      return;
    }
    setSaving(true);
    setError(null);
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      description: form.description || undefined,
      defaultLocale: form.defaultLocale || undefined,
      toneOfVoice: form.toneOfVoice || undefined,
      primaryColor: form.primaryColor || undefined,
      secondaryColor: form.secondaryColor || undefined,
      logoUrl: form.logoUrl || undefined,
      targetMarkets: parseListInput(form.targetMarkets),
      disallowedTerms: parseListInput(form.disallowedTerms),
      sensitiveClaims: parseListInput(form.sensitiveClaims),
      complianceNotes: form.complianceNotes || undefined,
    };
    try {
      const row = initial
        ? await contentFactoryFetch<BrandKit>(
            `/api/content-factory/brand-kits/${initial.id}`,
            { method: "PATCH", body: JSON.stringify(payload) },
          )
        : await contentFactoryFetch<BrandKit>("/api/content-factory/brand-kits", {
            method: "POST",
            body: JSON.stringify(payload),
          });
      onSaved(row);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "编辑 BrandKit" : "新建 BrandKit"}</DialogTitle>
          <DialogDescription>
            品牌上下文将注入后续所有生产任务；禁用词与敏感主张会在文案生成时强制校验
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="bk-name">
              名称 <span className="text-destructive">*</span>
            </Label>
            <Input
              id="bk-name"
              value={form.name}
              onChange={setField("name")}
              placeholder="例如：AcadAI 官方品牌"
              maxLength={120}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="bk-desc">描述</Label>
            <Textarea
              id="bk-desc"
              rows={2}
              value={form.description}
              onChange={setField("description")}
              placeholder="品牌一句话定位、核心人群等"
              maxLength={2000}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="bk-locale">默认语言 / 地区</Label>
              <Input
                id="bk-locale"
                value={form.defaultLocale}
                onChange={setField("defaultLocale")}
                placeholder="例如：en-US"
                maxLength={16}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bk-markets">目标市场（逗号分隔）</Label>
              <Input
                id="bk-markets"
                value={form.targetMarkets}
                onChange={setField("targetMarkets")}
                placeholder="US, SEA"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="bk-primary">主色</Label>
              <Input
                id="bk-primary"
                value={form.primaryColor}
                onChange={setField("primaryColor")}
                placeholder="#RRGGBB"
                maxLength={32}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bk-secondary">辅色</Label>
              <Input
                id="bk-secondary"
                value={form.secondaryColor}
                onChange={setField("secondaryColor")}
                placeholder="#RRGGBB"
                maxLength={32}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bk-logo">Logo URL</Label>
              <Input
                id="bk-logo"
                value={form.logoUrl}
                onChange={setField("logoUrl")}
                placeholder="https://…"
                maxLength={2048}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="bk-tone">品牌语气（tone of voice）</Label>
            <Textarea
              id="bk-tone"
              rows={2}
              value={form.toneOfVoice}
              onChange={setField("toneOfVoice")}
              placeholder="例如：专业但克制，避免夸张营销话术"
              maxLength={2000}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="bk-banned" className="text-destructive">
                禁用词（逗号分隔）
              </Label>
              <Textarea
                id="bk-banned"
                rows={2}
                value={form.disallowedTerms}
                onChange={setField("disallowedTerms")}
                placeholder="最好、第一、特效药"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bk-claims" className="text-destructive">
                敏感主张（逗号分隔）
              </Label>
              <Textarea
                id="bk-claims"
                rows={2}
                value={form.sensitiveClaims}
                onChange={setField("sensitiveClaims")}
                placeholder="7 天见效、医学认证"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="bk-notes">合规备注</Label>
            <Textarea
              id="bk-notes"
              rows={2}
              value={form.complianceNotes}
              onChange={setField("complianceNotes")}
              placeholder="平台审核要点、法务口径等"
              maxLength={4000}
            />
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
