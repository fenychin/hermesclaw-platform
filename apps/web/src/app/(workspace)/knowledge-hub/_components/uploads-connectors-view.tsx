"use client";

/**
 * Uploads & Connectors 视图（KB-2 补全）
 *
 * 文本资产上传（内容内嵌，不假上传）+ 连接器注册与手动同步。
 * 前端只经 ORRIX Gateway API，不直连向量库/OCR/对象存储/连接器。
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload, Plug, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";

/** 四类资产的可选 kind。 */
const ASSET_KINDS = [
  { value: "document", label: "文本/文档" },
  { value: "image", label: "图像" },
  { value: "video", label: "视频" },
  { value: "brand_design_system", label: "品牌设计系统" },
] as const;

type AssetKind = (typeof ASSET_KINDS)[number]["value"];

export function UploadsConnectorsView() {
  const queryClient = useQueryClient();

  // 文本资产上传表单（含 kind 选择器 + 四类资产专属 metadata 字段）。
  const [assetForm, setAssetForm] = useState({
    kind: "document" as AssetKind,
    title: "",
    content: "",
    businessDomain: "general",
    sensitivity: "internal",
    principals: "",
    // 图像专属
    imageUsage: "",
    imageTags: "",
    imageCopyright: "",
    // 视频专属
    videoLanguage: "",
    videoDuration: "",
    videoCategory: "",
    // 品牌专属
    brandOwner: "",
    brandProductLine: "",
    brandVersion: "",
  });

  /** 按 kind 组装 metadata 字段。 */
  function buildMetadata(): Record<string, unknown> {
    const f = assetForm;
    if (f.kind === "image") {
      return { usage: f.imageUsage, tags: f.imageTags, copyright: f.imageCopyright };
    }
    if (f.kind === "video") {
      return { language: f.videoLanguage, durationMs: f.videoDuration ? Number(f.videoDuration) : undefined, category: f.videoCategory };
    }
    if (f.kind === "brand_design_system") {
      return { brandOwner: f.brandOwner, productLine: f.brandProductLine, officialVersion: f.brandVersion };
    }
    return {};
  }
  const [connectorForm, setConnectorForm] = useState({
    connectorId: "",
    sourceType: "generic",
    sourceRef: "",
    syncMode: "manual" as "manual" | "scheduled" | "event",
  });
  const [syncDocs, setSyncDocs] = useState("");
  const [lastConnectorId, setLastConnectorId] = useState<string | null>(null);

  const createAssetMutation = useMutation({
    mutationFn: () =>
      apiClient.createKnowledgeAsset({
        kind: assetForm.kind,
        title: assetForm.title || "未命名资产",
        content: assetForm.content,
        businessDomain: assetForm.businessDomain,
        sensitivity: assetForm.sensitivity,
        principals: assetForm.principals.split(",").map((s) => s.trim()).filter(Boolean),
        metadata: buildMetadata(),
        publishMode: "approval_required",
      }),
    onSuccess: () => {
      toast.success("知识资产已登记");
      setAssetForm({
        kind: "document", title: "", content: "", businessDomain: "general", sensitivity: "internal", principals: "",
        imageUsage: "", imageTags: "", imageCopyright: "",
        videoLanguage: "", videoDuration: "", videoCategory: "",
        brandOwner: "", brandProductLine: "", brandVersion: "",
      });
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`上传失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const createConnectorMutation = useMutation({
    mutationFn: () =>
      apiClient.createKnowledgeConnector({
        connectorId: connectorForm.connectorId || `conn-${Date.now()}`,
        sourceType: connectorForm.sourceType,
        sourceRef: connectorForm.sourceRef,
        syncMode: connectorForm.syncMode,
      }),
    onSuccess: () => {
      toast.success("连接器已注册");
      setLastConnectorId(connectorForm.connectorId || "conn");
    },
    onError: (e) => toast.error(`注册失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const syncMutation = useMutation({
    mutationFn: (connectorId: string) =>
      apiClient.syncKnowledgeConnector(connectorId, {
        documents: syncDocs.split("\n").filter(Boolean).map((line, i) => ({
          title: `外部文档 ${i + 1}`,
          content: line,
        })),
      }),
    onSuccess: (result) => {
      if (result.failureReason) {
        toast.error(`同步失败：${result.failureReason}`);
      } else {
        toast.success(`同步完成，生成 ${result.assetVersionIds.length} 个资产版本`);
      }
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`同步失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* 知识资产上传 */}
      <div className="border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <Upload className="size-4 text-muted-foreground" />
          <div className="font-medium text-sm">知识资产上传</div>
        </div>
        <div className="space-y-2">
          <select
            aria-label="资产类型"
            className="w-full border rounded-lg px-3 py-2 text-sm"
            value={assetForm.kind}
            onChange={(e) => setAssetForm({ ...assetForm, kind: e.target.value as AssetKind })}
          >
            {ASSET_KINDS.map((k) => (
              <option key={k.value} value={k.value}>{k.label}</option>
            ))}
          </select>
          <input
            className="w-full border rounded-lg px-3 py-2 text-sm"
            placeholder="标题"
            value={assetForm.title}
            onChange={(e) => setAssetForm({ ...assetForm, title: e.target.value })}
          />
          <textarea
            className="w-full border rounded-lg px-3 py-2 text-sm min-h-24"
            placeholder="知识内容（文本；图像/视频为结构化 JSON，品牌为 Token JSON/Markdown）"
            value={assetForm.content}
            onChange={(e) => setAssetForm({ ...assetForm, content: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              className="border rounded-lg px-3 py-2 text-sm"
              placeholder="业务域（如 product）"
              value={assetForm.businessDomain}
              onChange={(e) => setAssetForm({ ...assetForm, businessDomain: e.target.value })}
            />
            <select
              className="border rounded-lg px-3 py-2 text-sm"
              value={assetForm.sensitivity}
              onChange={(e) => setAssetForm({ ...assetForm, sensitivity: e.target.value })}
            >
              <option value="public">公开</option>
              <option value="internal">内部</option>
              <option value="confidential">机密</option>
              <option value="restricted">受限</option>
            </select>
          </div>
          <input
            className="w-full border rounded-lg px-3 py-2 text-sm"
            placeholder="ACL 主体（逗号分隔，留空=仅自己）"
            value={assetForm.principals}
            onChange={(e) => setAssetForm({ ...assetForm, principals: e.target.value })}
          />

          {/* 图像专属字段 */}
          {assetForm.kind === "image" && (
            <div className="space-y-2 border-t pt-2">
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="图像用途（如 产品主图）" value={assetForm.imageUsage} onChange={(e) => setAssetForm({ ...assetForm, imageUsage: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="品牌/业务标签（逗号分隔）" value={assetForm.imageTags} onChange={(e) => setAssetForm({ ...assetForm, imageTags: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="版权" value={assetForm.imageCopyright} onChange={(e) => setAssetForm({ ...assetForm, imageCopyright: e.target.value })} />
            </div>
          )}

          {/* 视频专属字段 */}
          {assetForm.kind === "video" && (
            <div className="space-y-2 border-t pt-2">
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="语言（如 zh-CN）" value={assetForm.videoLanguage} onChange={(e) => setAssetForm({ ...assetForm, videoLanguage: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="时长（毫秒）" value={assetForm.videoDuration} onChange={(e) => setAssetForm({ ...assetForm, videoDuration: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="类别（培训/营销/流程）" value={assetForm.videoCategory} onChange={(e) => setAssetForm({ ...assetForm, videoCategory: e.target.value })} />
            </div>
          )}

          {/* 品牌专属字段 */}
          {assetForm.kind === "brand_design_system" && (
            <div className="space-y-2 border-t pt-2">
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="品牌 Owner" value={assetForm.brandOwner} onChange={(e) => setAssetForm({ ...assetForm, brandOwner: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="适用产品线" value={assetForm.brandProductLine} onChange={(e) => setAssetForm({ ...assetForm, brandProductLine: e.target.value })} />
              <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="官方版本（如 1.0.0）" value={assetForm.brandVersion} onChange={(e) => setAssetForm({ ...assetForm, brandVersion: e.target.value })} />
            </div>
          )}

          <button
            type="button"
            disabled={!assetForm.content.trim() || createAssetMutation.isPending}
            onClick={() => createAssetMutation.mutate()}
            className="w-full bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm disabled:opacity-50"
          >
            {createAssetMutation.isPending ? "登记中…" : "登记资产"}
          </button>
        </div>
      </div>

      {/* 连接器注册与同步 */}
      <div className="border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <Plug className="size-4 text-muted-foreground" />
          <div className="font-medium text-sm">连接器注册与同步</div>
        </div>
        <div className="space-y-2">
          <input
            className="w-full border rounded-lg px-3 py-2 text-sm"
            placeholder="连接器 ID（如 conn-sharepoint）"
            value={connectorForm.connectorId}
            onChange={(e) => setConnectorForm({ ...connectorForm, connectorId: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              className="border rounded-lg px-3 py-2 text-sm"
              placeholder="源类型（如 sharepoint）"
              value={connectorForm.sourceType}
              onChange={(e) => setConnectorForm({ ...connectorForm, sourceType: e.target.value })}
            />
            <select
              className="border rounded-lg px-3 py-2 text-sm"
              value={connectorForm.syncMode}
              onChange={(e) => setConnectorForm({ ...connectorForm, syncMode: e.target.value as "manual" | "scheduled" | "event" })}
            >
              <option value="manual">手动</option>
              <option value="scheduled">定时</option>
              <option value="event">事件</option>
            </select>
          </div>
          <input
            className="w-full border rounded-lg px-3 py-2 text-sm"
            placeholder="源引用（如 site://docs）"
            value={connectorForm.sourceRef}
            onChange={(e) => setConnectorForm({ ...connectorForm, sourceRef: e.target.value })}
          />
          <button
            type="button"
            disabled={createConnectorMutation.isPending}
            onClick={() => createConnectorMutation.mutate()}
            className="w-full border border-primary text-primary rounded-lg px-4 py-2 text-sm disabled:opacity-50"
          >
            {createConnectorMutation.isPending ? "注册中…" : "注册连接器"}
          </button>

          <div className="border-t pt-2 mt-2">
            <div className="text-xs text-muted-foreground mb-1">手动同步（每行一个外部文档）</div>
            <textarea
              className="w-full border rounded-lg px-3 py-2 text-sm min-h-16"
              placeholder={"文档内容一行一条\n第二条内容"}
              value={syncDocs}
              onChange={(e) => setSyncDocs(e.target.value)}
            />
            <button
              type="button"
              disabled={!lastConnectorId || !syncDocs.trim() || syncMutation.isPending}
              onClick={() => lastConnectorId && syncMutation.mutate(lastConnectorId)}
              className="w-full bg-muted rounded-lg px-4 py-2 text-sm mt-2 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className="size-3" />
              {syncMutation.isPending ? "同步中…" : "手动同步"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
