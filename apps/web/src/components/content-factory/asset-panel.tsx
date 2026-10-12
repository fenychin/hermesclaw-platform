"use client";

/**
 * Asset 关联面板（M1 品牌上下文层）—— 嵌在 BrandKit 详情 Dialog 内
 *
 * - GET /api/content-factory/assets?brandKitId=… 列出该 BrandKit 关联素材
 * - POST 登记素材（fileName 必填，licenseStatus 默认 undecided）
 * - 行内改授权状态：PATCH；归档：DELETE（软删除，GROWTH_ASSET_ARCHIVE 审计在服务端）
 */
import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { Archive, FileWarning, Loader2, Plus } from "lucide-react";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  contentFactoryFetch,
  LICENSE_STATUS_META,
  type Asset,
  type LicenseStatus,
  type Product,
} from "./client";

interface AssetPanelProps {
  brandKitId: string;
  /** 可选挂载到某个 Product */
  products: Product[];
}

const LICENSE_OPTIONS: LicenseStatus[] = ["declared", "undecided", "rejected"];

const EMPTY_UPLOAD = {
  fileName: "",
  fileType: "",
  fileUrl: "",
  purpose: "",
  source: "",
  licenseStatus: "undecided" as LicenseStatus,
  licenseNote: "",
  productId: "",
};

type UploadForm = typeof EMPTY_UPLOAD;

export function AssetPanel({ brandKitId, products }: AssetPanelProps) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [form, setForm] = useState<UploadForm>(EMPTY_UPLOAD);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAssets(
        await contentFactoryFetch<Asset[]>(
          `/api/content-factory/assets?brandKitId=${encodeURIComponent(brandKitId)}`,
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载素材失败");
    } finally {
      setLoading(false);
    }
  }, [brandKitId]);

  useEffect(() => {
    void load();
  }, [load]);

  const setField =
    (key: keyof UploadForm) =>
    (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement> | string | null) =>
      setForm((f) => ({
        ...f,
        [key]: typeof e === "string" ? e : e === null ? "" : e.target.value,
      }));

  const openUpload = () => {
    setForm(EMPTY_UPLOAD);
    setUploadOpen(true);
  };

  const submitUpload = async () => {
    if (!form.fileName.trim()) {
      setError("文件名不能为空");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await contentFactoryFetch<Asset>("/api/content-factory/assets", {
        method: "POST",
        body: JSON.stringify({
          fileName: form.fileName.trim(),
          fileType: form.fileType || undefined,
          fileUrl: form.fileUrl || undefined,
          purpose: form.purpose || undefined,
          source: form.source || undefined,
          licenseStatus: form.licenseStatus,
          licenseNote: form.licenseNote || undefined,
          brandKitId,
          productId: form.productId && form.productId !== "none" ? form.productId : undefined,
        }),
      });
      setUploadOpen(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "登记素材失败");
    } finally {
      setSaving(false);
    }
  };

  const changeLicense = async (asset: Asset, licenseStatus: LicenseStatus) => {
    setError(null);
    try {
      await contentFactoryFetch<Asset>(`/api/content-factory/assets/${asset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ licenseStatus }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "更新授权状态失败");
    }
  };

  const archiveAsset = async (asset: Asset) => {
    if (!window.confirm(`确认归档素材「${asset.fileName}」？归档后不可用于生产任务。`)) return;
    setError(null);
    try {
      await contentFactoryFetch(`/api/content-factory/assets/${asset.id}`, {
        method: "DELETE",
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "归档失败");
    }
  };

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">关联素材（Asset）</h4>
        <Button variant="outline" size="sm" onClick={openUpload}>
          <Plus className="mr-1 size-3.5" /> 登记素材
        </Button>
      </div>

      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="flex h-20 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> 加载素材…
        </div>
      ) : assets.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
          暂无关联素材；授权状态为「未声明 / 已拒绝 / 已归档」的素材将被生产链路硬门禁拦截
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {assets.map((asset) => {
            const meta = LICENSE_STATUS_META[asset.licenseStatus as LicenseStatus];
            return (
              <li
                key={asset.id}
                className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm"
              >
                {asset.licenseStatus !== "declared" && (
                  <FileWarning className="size-4 shrink-0 text-amber-500" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium" title={asset.fileName}>
                  {asset.fileName}
                </span>
                {asset.fileType && (
                  <span className="text-xs text-muted-foreground">{asset.fileType}</span>
                )}
                <Select
                  value={asset.licenseStatus}
                  onValueChange={(v) => {
                    if (v) void changeLicense(asset, v as LicenseStatus);
                  }}
                >
                  <SelectTrigger className="h-7 w-[110px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LICENSE_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {LICENSE_STATUS_META[s].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {meta && (
                  <Badge variant="outline" className={`text-xs ${meta.className}`}>
                    {meta.label}
                  </Badge>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-muted-foreground hover:text-destructive"
                  onClick={() => void archiveAsset(asset)}
                  title="归档素材"
                >
                  <Archive className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {/* 登记素材 Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>登记素材</DialogTitle>
            <DialogDescription>
              素材默认「未声明」授权，未声明授权不可进入生产任务
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            <div className="grid gap-1.5">
              <Label htmlFor="as-name">
                文件名 <span className="text-destructive">*</span>
              </Label>
              <Input
                id="as-name"
                value={form.fileName}
                onChange={setField("fileName")}
                placeholder="例如：demo-product-15s.mp4"
                maxLength={255}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="as-type">文件类型</Label>
                <Input
                  id="as-type"
                  value={form.fileType}
                  onChange={setField("fileType")}
                  placeholder="video/mp4"
                  maxLength={120}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="as-purpose">用途</Label>
                <Input
                  id="as-purpose"
                  value={form.purpose}
                  onChange={setField("purpose")}
                  placeholder="剪辑底片 / 口播素材"
                  maxLength={200}
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="as-url">素材 URL</Label>
              <Input
                id="as-url"
                value={form.fileUrl}
                onChange={setField("fileUrl")}
                placeholder="https://…"
                maxLength={2048}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>授权状态</Label>
                <Select
                  value={form.licenseStatus}
                  onValueChange={(v) => setField("licenseStatus")(v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LICENSE_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {LICENSE_STATUS_META[s].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>挂载到 Product（可选）</Label>
                <Select value={form.productId} onValueChange={(v) => setField("productId")(v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="不挂载" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">不挂载</SelectItem>
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="as-note">授权备注</Label>
              <Textarea
                id="as-note"
                rows={2}
                value={form.licenseNote}
                onChange={setField("licenseNote")}
                placeholder="授权来源、有效期等"
                maxLength={1000}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button onClick={submitUpload} disabled={saving}>
              {saving && <Loader2 className="mr-1 size-4 animate-spin" />}
              登记
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
