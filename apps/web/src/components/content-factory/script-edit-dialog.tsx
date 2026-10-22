"use client";

/**
 * 【Script 编辑对话框】文案编辑 + 变更预览版本对比（M3-A Prompt 4 执行正文第 5 条）
 *
 * - 仅 draft 态可编辑（服务端 assertScriptEditable 门禁，UI 仅展示入口）
 * - 字段：title / voiceover / captions（一行一条）/ publishCopy / tags（逗号分隔）/
 *   cta / language / targetDurationSec
 * - 版本对比：提交前逐字段比对打开时快照，展示「原值 → 新值」变更预览，
 *   保存成功后服务端 version 递增并写审计（growth.script.update）
 */
import { useState } from "react";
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
import { contentFactoryFetch, toJsonArray } from "@/components/content-factory/client";
import type { VideoScript } from "@/generated/prisma-v3/client";

interface FormState {
  title: string;
  voiceover: string;
  captionsText: string;
  publishCopy: string;
  tagsText: string;
  cta: string;
  language: string;
  targetDurationSec: string;
}

function toFormState(script: VideoScript): FormState {
  return {
    title: script.title ?? "",
    voiceover: script.voiceover ?? "",
    captionsText: toJsonArray(script.captions).join("\n"),
    publishCopy: script.publishCopy ?? "",
    tagsText: toJsonArray(script.tags).join(", "),
    cta: script.cta ?? "",
    language: script.language ?? "zh-CN",
    targetDurationSec: script.targetDurationSec ? String(script.targetDurationSec) : "30",
  };
}

interface FieldDiff {
  label: string;
  from: string;
  to: string;
}

function buildDiffs(script: VideoScript, form: FormState): FieldDiff[] {
  const diffs: FieldDiff[] = [];
  const push = (label: string, from: string, to: string) => {
    if (from !== to) diffs.push({ label, from, to });
  };
  push("标题", script.title ?? "", form.title.trim());
  push("口播全文", script.voiceover ?? "", form.voiceover);
  push(
    "屏幕字幕",
    toJsonArray(script.captions).join("\n"),
    form.captionsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n"),
  );
  push("发布文案", script.publishCopy ?? "", form.publishCopy);
  push(
    "标签",
    toJsonArray(script.tags).join(", "),
    form.tagsText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .join(", "),
  );
  push("CTA", script.cta ?? "", form.cta.trim());
  push("语言", script.language ?? "", form.language.trim());
  push(
    "目标时长（秒）",
    script.targetDurationSec ? String(script.targetDurationSec) : "",
    form.targetDurationSec.trim(),
  );
  return diffs;
}

export function ScriptEditDialog({
  script,
  open,
  onOpenChange,
  onSaved,
}: {
  script: VideoScript;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => toFormState(script));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setField =
    <K extends keyof FormState>(key: K) =>
    (value: FormState[K]) =>
      setForm((prev) => ({ ...prev, [key]: value }));

  const diffs = buildDiffs(script, form);

  const submit = async () => {
    if (!form.title.trim()) {
      setError("标题不能为空");
      return;
    }
    if (!form.cta.trim()) {
      setError("CTA 不能为空（生成门禁必填）");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await contentFactoryFetch<{ script: VideoScript }>(
        `/api/growth/scripts/${script.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            title: form.title.trim(),
            voiceover: form.voiceover,
            captions: form.captionsText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
            publishCopy: form.publishCopy,
            tags: form.tagsText
              .split(/[,，]/)
              .map((item) => item.trim())
              .filter(Boolean),
            cta: form.cta.trim(),
            language: form.language.trim(),
            targetDurationSec: Number(form.targetDurationSec) || 30,
          }),
        },
      );
      onOpenChange(false);
      onSaved();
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
          <DialogTitle>编辑 Script</DialogTitle>
          <DialogDescription>
            保存后版本 v{script.version} → v{Number(script.version) + 1}，全部变更写入审计
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 py-1">
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">标题（必填）</Label>
            <Input
              value={form.title}
              maxLength={200}
              onChange={(e) => setField("title")(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">口播全文</Label>
            <Textarea
              rows={5}
              maxLength={5000}
              value={form.voiceover}
              onChange={(e) => setField("voiceover")(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">屏幕字幕（一行一条）</Label>
            <Textarea
              rows={3}
              value={form.captionsText}
              onChange={(e) => setField("captionsText")(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">发布文案</Label>
            <Textarea
              rows={3}
              maxLength={2000}
              value={form.publishCopy}
              onChange={(e) => setField("publishCopy")(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">标签（逗号分隔）</Label>
              <Input
                value={form.tagsText}
                onChange={(e) => setField("tagsText")(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">CTA（必填，生成门禁）</Label>
              <Input
                value={form.cta}
                maxLength={200}
                onChange={(e) => setField("cta")(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">语言（BCP-47）</Label>
              <Input
                value={form.language}
                maxLength={12}
                onChange={(e) => setField("language")(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">目标时长（秒，5-300）</Label>
              <Input
                type="number"
                min={5}
                max={300}
                value={form.targetDurationSec}
                onChange={(e) => setField("targetDurationSec")(e.target.value)}
              />
            </div>
          </div>

          {diffs.length > 0 && (
            <div className="rounded-md border border-border bg-muted/30 p-3">
              <p className="mb-1.5 text-xs font-medium">
                变更预览（{diffs.length} 个字段将递增版本）
              </p>
              <div className="grid gap-1.5">
                {diffs.map((diff) => (
                  <div key={diff.label} className="grid gap-0.5 text-xs">
                    <span className="text-muted-foreground">{diff.label}</span>
                    <span className="break-words text-muted-foreground/70 line-through">
                      {diff.from || "（空）"}
                    </span>
                    <span className="break-words">{diff.to || "（空）"}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={saving} onClick={() => void submit()}>
            {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
            保存（v{Number(script.version) + 1}）
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
