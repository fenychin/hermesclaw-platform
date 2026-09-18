"use client";

/**
 * CreativeBrief 编辑 Dialog（M2-B 人工裁决：编辑平铺字段后再保留/驳回）
 * PATCH /api/growth/briefs/[id]（updateBriefInputSchema：字段全可选，creativeAngle 非空）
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
import { contentFactoryFetch } from "./client";
import type { CreativeBrief } from "@/generated/prisma-v3/client";

interface BriefEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  brief: CreativeBrief;
  onSaved: (row: CreativeBrief) => void;
}

type FormState = {
  creativeAngle: string;
  hook: string;
  keyMessage: string;
  proof: string;
  cta: string;
  riskNotes: string;
};

function toFormState(row: CreativeBrief): FormState {
  return {
    creativeAngle: row.creativeAngle ?? "",
    hook: row.hook ?? "",
    keyMessage: row.keyMessage ?? "",
    proof: row.proof ?? "",
    cta: row.cta ?? "",
    riskNotes: row.riskNotes ?? "",
  };
}

export function BriefEditDialog({
  open,
  onOpenChange,
  brief,
  onSaved,
}: BriefEditDialogProps) {
  const [form, setForm] = useState<FormState>(() => toFormState(brief));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setField =
    (key: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async () => {
    if (!form.creativeAngle.trim()) {
      setError("创意角度不能为空");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const row = await contentFactoryFetch<CreativeBrief>(
        `/api/growth/briefs/${brief.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            creativeAngle: form.creativeAngle.trim(),
            hook: form.hook || undefined,
            keyMessage: form.keyMessage || undefined,
            proof: form.proof || undefined,
            cta: form.cta || undefined,
            riskNotes: form.riskNotes || undefined,
          }),
        },
      );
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
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            编辑简报 #{brief.briefNo}
          </DialogTitle>
          <DialogDescription>
            编辑仅更新平铺字段；策略输出快照（strategyOutput）只读留作追溯
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="bf-angle">
              创意角度 <span className="text-destructive">*</span>
            </Label>
            <Input
              id="bf-angle"
              value={form.creativeAngle}
              onChange={setField("creativeAngle")}
              maxLength={200}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="bf-hook">钩子（开头 3 秒抓注意力）</Label>
            <Textarea
              id="bf-hook"
              rows={2}
              value={form.hook}
              onChange={setField("hook")}
              maxLength={300}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="bf-message">核心信息</Label>
            <Textarea
              id="bf-message"
              rows={2}
              value={form.keyMessage}
              onChange={setField("keyMessage")}
              maxLength={500}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="bf-proof">信任背书</Label>
            <Textarea
              id="bf-proof"
              rows={2}
              value={form.proof}
              onChange={setField("proof")}
              maxLength={500}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="bf-cta">CTA</Label>
              <Input
                id="bf-cta"
                value={form.cta}
                onChange={setField("cta")}
                maxLength={200}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="bf-risk">风险备注</Label>
            <Textarea
              id="bf-risk"
              rows={2}
              value={form.riskNotes}
              onChange={setField("riskNotes")}
              maxLength={500}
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
            保存修改
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
