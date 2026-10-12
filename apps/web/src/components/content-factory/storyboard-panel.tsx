"use client";

/**
 * 【分镜时间线面板】Storyboard 表格 + 逐镜头审批 + 整表编辑（M3-A Prompt 4 执行正文第 5 条）
 *
 * - 展示：sequence / durationSec / shotType / visualDescription / dialogue / caption /
 *   productVisibility / generationPrompt / approvalStatus，底部时长合计 vs 目标 ±10% 指示
 * - 逐镜头三态裁决（批准 / 驳回 / 要求修改）：仅 script draft 态可操作（服务端 assertScriptEditable 门禁）
 * - 整表编辑：镜头行卡片化编辑 + 新增 / 删除，保存走 PUT storyboard 整表替换（version 递增）
 */
import { useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { contentFactoryFetch } from "@/components/content-factory/client";
import type { VideoScript } from "@/generated/prisma-v3/client";

/** 镜头类型冻结词表（与 script-contract SHOT_TYPE_KEYS 对齐） */
const SHOT_TYPE_OPTIONS = [
  { value: "hook", label: "钩子" },
  { value: "product_closeup", label: "产品特写" },
  { value: "scene_demo", label: "场景演示" },
  { value: "talking_head", label: "口播" },
  { value: "detail", label: "细节" },
  { value: "cta", label: "行动号召" },
] as const;

const PRODUCT_VISIBILITY_OPTIONS = [
  { value: "full", label: "完整露出" },
  { value: "partial", label: "局部露出" },
  { value: "hidden", label: "无露出" },
] as const;

const SAFE_AREA_OPTIONS = [
  { value: "standard", label: "标准安全区" },
  { value: "vertical_full_bleed", label: "竖版全出血" },
] as const;

const SHOT_TYPE_META = Object.fromEntries(
  SHOT_TYPE_OPTIONS.map((o) => [o.value, o.label]),
) as Record<string, string>;

const SHOT_APPROVAL_META: Record<string, { label: string; className: string }> = {
  pending: { label: "待审", className: "text-muted-foreground" },
  approved: { label: "已批准", className: "text-emerald-600 dark:text-emerald-400" },
  rejected: { label: "已驳回", className: "text-destructive" },
  changes_requested: { label: "要求修改", className: "text-amber-600 dark:text-amber-400" },
};

interface StoryboardRow {
  shotId: string;
  durationSec: number;
  shotType: string;
  visualDescription: string;
  productVisibility: string;
  dialogue: string;
  caption: string;
  audioInstruction: string;
  generationPrompt: string;
  safeArea: string;
  assetReferences: string[];
  approvalStatus: string;
}

/** 编辑态行：assetReferences 以逗号串承载便于输入 */
interface EditableShot extends Omit<StoryboardRow, "assetReferences"> {
  rawAssets: string;
}

/** 防御透传：读取 storyboard Json，缺省字段按 M3-A 行结构回落（legacy 行不再出现在新建脚本） */
function rowsFromScript(script: VideoScript): StoryboardRow[] {
  const raw = Array.isArray(script.storyboard) ? script.storyboard : [];
  const rows: StoryboardRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const visualDescription =
      typeof row.visualDescription === "string" && row.visualDescription.trim()
        ? row.visualDescription
        : typeof row.prompt === "string"
          ? row.prompt
          : "";
    if (!visualDescription) continue;
    rows.push({
      shotId: typeof row.shotId === "string" ? row.shotId : "",
      durationSec:
        typeof row.durationSec === "number" && Number.isFinite(row.durationSec)
          ? row.durationSec
          : 1,
      shotType: typeof row.shotType === "string" ? row.shotType : "scene_demo",
      visualDescription,
      productVisibility:
        typeof row.productVisibility === "string" ? row.productVisibility : "full",
      dialogue: typeof row.dialogue === "string" ? row.dialogue : "",
      caption: typeof row.caption === "string" ? row.caption : "",
      audioInstruction:
        typeof row.audioInstruction === "string"
          ? row.audioInstruction
          : typeof row.emotion === "string"
            ? row.emotion
            : "",
      generationPrompt: typeof row.generationPrompt === "string" ? row.generationPrompt : "",
      safeArea: typeof row.safeArea === "string" ? row.safeArea : "standard",
      assetReferences: Array.isArray(row.assetReferences)
        ? row.assetReferences.filter((a): a is string => typeof a === "string")
        : [],
      approvalStatus: typeof row.approvalStatus === "string" ? row.approvalStatus : "pending",
    });
  }
  return rows;
}

function toEditable(rows: StoryboardRow[]): EditableShot[] {
  return rows.map((row) => ({
    ...row,
    rawAssets: row.assetReferences.join(", "),
  }));
}

function toRows(shots: EditableShot[]): StoryboardRow[] {
  return shots.map((shot) => ({
    shotId: shot.shotId,
    durationSec: Number(shot.durationSec) || 1,
    shotType: shot.shotType,
    visualDescription: shot.visualDescription,
    productVisibility: shot.productVisibility,
    dialogue: shot.dialogue,
    caption: shot.caption,
    audioInstruction: shot.audioInstruction,
    generationPrompt: shot.generationPrompt,
    safeArea: shot.safeArea,
    assetReferences: shot.rawAssets
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    approvalStatus: shot.approvalStatus,
  }));
}

function patchShot(shots: EditableShot[], index: number, patch: Partial<EditableShot>) {
  return shots.map((shot, i) => (i === index ? { ...shot, ...patch } : shot));
}

export function StoryboardPanel({
  script,
  onChanged,
}: {
  script: VideoScript;
  onChanged: () => void;
}) {
  const rows = rowsFromScript(script);
  const editable = script.status === "draft";
  const target = script.targetDurationSec ?? 0;

  const [editing, setEditing] = useState(false);
  const [shots, setShots] = useState<EditableShot[]>([]);
  const [saving, setSaving] = useState(false);
  const [busyShotId, setBusyShotId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const total = rows.reduce((sum, row) => sum + row.durationSec, 0);
  const lower = target * 0.9 - 1e-9;
  const upper = target * 1.1 + 1e-9;
  const durationOk = target > 0 && total >= lower && total <= upper;
  const allApproved = rows.length > 0 && rows.every((row) => row.approvalStatus === "approved");

  const startEditing = () => {
    setShots(toEditable(rows));
    setError(null);
    setEditing(true);
  };

  const decideShot = async (shot: StoryboardRow, decision: string) => {
    let reason: string | undefined;
    if (decision !== "approved") {
      const input = window.prompt(
        decision === "rejected"
          ? `驳回镜头 #${rows.findIndex((r) => r.shotId === shot.shotId) + 1} 的理由（可选，写入审计）：`
          : `镜头 #${rows.findIndex((r) => r.shotId === shot.shotId) + 1} 需要修改的说明（可选，写入审计）：`,
      );
      if (input === null) return;
      if (input.trim()) reason = input.trim();
    }
    setBusyShotId(shot.shotId);
    setError(null);
    try {
      await contentFactoryFetch(
        `/api/growth/scripts/${script.id}/shots/${encodeURIComponent(shot.shotId)}/decision`,
        { method: "POST", body: JSON.stringify({ decision, reason }) },
      );
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "镜头裁决失败");
    } finally {
      setBusyShotId(null);
    }
  };

  const saveStoryboard = async () => {
    setSaving(true);
    setError(null);
    try {
      await contentFactoryFetch(`/api/growth/scripts/${script.id}/storyboard`, {
        method: "PUT",
        body: JSON.stringify({ rows: toRows(shots) }),
      });
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "分镜保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t border-border pt-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">
            Storyboard 时间线（{rows.length} 镜头）
          </Label>
          {target > 0 && (
            <span
              className={cn(
                "text-xs",
                durationOk
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-destructive",
              )}
            >
              合计 {total}s / 目标 {target}s
              {durationOk ? "（±10% 内）" : "（超出 ±10%，生成门禁将拦截）"}
            </span>
          )}
          {allApproved && (
            <span className="text-xs text-emerald-600 dark:text-emerald-400">
              全镜头已批准
            </span>
          )}
        </div>
        {editable && !editing && (
          <Button size="sm" variant="outline" onClick={startEditing}>
            <Pencil className="mr-1 size-3.5" /> 编辑分镜
          </Button>
        )}
        {editing && (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setShots((prev) => [
                  ...prev,
                  {
                    shotId: `shot-new-${Date.now()}`,
                    durationSec: 5,
                    shotType: "scene_demo",
                    visualDescription: "",
                    productVisibility: "full",
                    dialogue: "",
                    caption: "",
                    audioInstruction: "",
                    generationPrompt: "",
                    safeArea: "standard",
                    rawAssets: "",
                    approvalStatus: "pending",
                  },
                ])
              }
            >
              <Plus className="mr-1 size-3.5" /> 新增镜头
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(false)}>
              取消
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void saveStoryboard()}>
              {saving ? (
                <Loader2 className="mr-1 size-3.5 animate-spin" />
              ) : (
                <Pencil className="mr-1 size-3.5" />
              )}
              保存整表
            </Button>
          </div>
        )}
      </div>

      {error && (
        <div className="mb-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      {!editing ? (
        rows.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">暂无分镜</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8 text-xs">#</TableHead>
                  <TableHead className="w-14 text-xs">时长</TableHead>
                  <TableHead className="w-20 text-xs">类型</TableHead>
                  <TableHead className="min-w-40 text-xs">画面描述</TableHead>
                  <TableHead className="min-w-28 text-xs">台词</TableHead>
                  <TableHead className="min-w-28 text-xs">字幕</TableHead>
                  <TableHead className="w-20 text-xs">产品露出</TableHead>
                  <TableHead className="min-w-32 text-xs">生成提示词</TableHead>
                  <TableHead className="w-20 text-xs">审批</TableHead>
                  {editable && <TableHead className="w-40 text-xs">裁决</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={row.shotId || index}>
                    <TableCell className="text-xs text-muted-foreground">{index + 1}</TableCell>
                    <TableCell className="text-xs">{row.durationSec}s</TableCell>
                    <TableCell className="text-xs">
                      {SHOT_TYPE_META[row.shotType] ?? row.shotType}
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-xs" title={row.visualDescription}>
                      {row.visualDescription}
                    </TableCell>
                    <TableCell className="max-w-40 truncate text-xs" title={row.dialogue}>
                      {row.dialogue || "—"}
                    </TableCell>
                    <TableCell className="max-w-40 truncate text-xs" title={row.caption}>
                      {row.caption || "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {row.productVisibility === "full"
                        ? "完整"
                        : row.productVisibility === "partial"
                          ? "局部"
                          : row.productVisibility === "hidden"
                            ? "无"
                            : row.productVisibility}
                    </TableCell>
                    <TableCell
                      className="max-w-48 truncate text-xs text-muted-foreground"
                      title={row.generationPrompt}
                    >
                      {row.generationPrompt || "—"}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-xs",
                          SHOT_APPROVAL_META[row.approvalStatus]?.className ??
                            "text-muted-foreground",
                        )}
                      >
                        {SHOT_APPROVAL_META[row.approvalStatus]?.label ?? row.approvalStatus}
                      </Badge>
                    </TableCell>
                    {editable && (
                      <TableCell>
                        {busyShotId === row.shotId ? (
                          <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                        ) : (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-xs text-emerald-600 dark:text-emerald-400"
                              disabled={busyShotId !== null || row.approvalStatus === "approved"}
                              onClick={() => void decideShot(row, "approved")}
                              title="批准"
                            >
                              批准
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-destructive"
                              disabled={busyShotId !== null || row.approvalStatus === "rejected"}
                              onClick={() => void decideShot(row, "rejected")}
                              title="驳回"
                            >
                              驳回
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-xs text-amber-600 dark:text-amber-400"
                              disabled={
                                busyShotId !== null ||
                                row.approvalStatus === "changes_requested"
                              }
                              onClick={() => void decideShot(row, "changes_requested")}
                              title="要求修改"
                            >
                              改稿
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : (
        <div className="grid gap-3">
          {shots.map((shot, index) => (
            <div key={shot.shotId} className="rounded-lg border p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  镜头 #{index + 1}
                  {shot.approvalStatus !== "pending" && (
                    <span className="ml-2 text-muted-foreground/70">
                      {SHOT_APPROVAL_META[shot.approvalStatus]?.label ?? shot.approvalStatus}
                    </span>
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-muted-foreground hover:text-destructive"
                  onClick={() => setShots((prev) => prev.filter((_, i) => i !== index))}
                  title="删除镜头"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <div className="grid gap-2">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">时长（秒）</Label>
                    <Input
                      type="number"
                      min={1}
                      max={60}
                      value={shot.durationSec}
                      onChange={(e) =>
                        setShots((prev) =>
                          patchShot(prev, index, { durationSec: Number(e.target.value) || 1 }),
                        )
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">镜头类型</Label>
                    <Select
                      value={shot.shotType}
                      onValueChange={(value) =>
                        setShots((prev) => patchShot(prev, index, { shotType: value ?? "scene_demo" }))
                      }
                    >
                      <SelectTrigger className="text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SHOT_TYPE_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">产品可见性</Label>
                    <Select
                      value={shot.productVisibility}
                      onValueChange={(value) =>
                        setShots((prev) =>
                          patchShot(prev, index, { productVisibility: value ?? "full" }),
                        )
                      }
                    >
                      <SelectTrigger className="text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PRODUCT_VISIBILITY_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">安全区</Label>
                    <Select
                      value={shot.safeArea}
                      onValueChange={(value) =>
                        setShots((prev) => patchShot(prev, index, { safeArea: value ?? "standard" }))
                      }
                    >
                      <SelectTrigger className="text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SAFE_AREA_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid gap-1">
                  <Label className="text-xs text-muted-foreground">画面描述（必填）</Label>
                  <Textarea
                    rows={2}
                    maxLength={500}
                    value={shot.visualDescription}
                    onChange={(e) =>
                      setShots((prev) =>
                        patchShot(prev, index, { visualDescription: e.target.value }),
                      )
                    }
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">台词</Label>
                    <Input
                      maxLength={500}
                      value={shot.dialogue}
                      onChange={(e) =>
                        setShots((prev) => patchShot(prev, index, { dialogue: e.target.value }))
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">屏幕字幕</Label>
                    <Input
                      maxLength={300}
                      value={shot.caption}
                      onChange={(e) =>
                        setShots((prev) => patchShot(prev, index, { caption: e.target.value }))
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">音频指令</Label>
                    <Input
                      maxLength={300}
                      value={shot.audioInstruction}
                      onChange={(e) =>
                        setShots((prev) =>
                          patchShot(prev, index, { audioInstruction: e.target.value }),
                        )
                      }
                    />
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">
                      生成提示词（P5 生成任务直接消费）
                    </Label>
                    <Textarea
                      rows={2}
                      maxLength={1000}
                      value={shot.generationPrompt}
                      onChange={(e) =>
                        setShots((prev) =>
                          patchShot(prev, index, { generationPrompt: e.target.value }),
                        )
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-xs text-muted-foreground">
                      素材引用（Asset ID 逗号分隔，须已授权）
                    </Label>
                    <Input
                      value={shot.rawAssets}
                      onChange={(e) =>
                        setShots((prev) => patchShot(prev, index, { rawAssets: e.target.value }))
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          ))}
          {shots.length === 0 && (
            <p className="py-4 text-center text-xs text-muted-foreground">
              已清空全部镜头，保存前请至少新增一个镜头
            </p>
          )}
        </div>
      )}
    </div>
  );
}
