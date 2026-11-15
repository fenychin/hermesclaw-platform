"use client";

/**
 * Assets 视图（KB-2 + 增删改查）
 * 展示资产从 Draft → Active 的状态，以及 owner / aclVersion / indexSnapshotId / auditTraceId。
 * 增删改查：
 * - 过滤：query（标题/owner/bizDomain 子串）/ status / kind
 * - 行内操作：查看详情 / 编辑元数据 / 撤销（软删）
 * - 内容不可变（KB-1 版本模型）：改内容请走上传新版本
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Eye, Pencil, ShieldOff, X, RotateCcw, RefreshCw, DatabaseZap, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import type { KnowledgeAssetView } from "@/lib/knowledge-types";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectList,
  SelectItem,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiClient } from "@/lib/api-client";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  scanning: "扫描中",
  parsed: "已解析",
  indexed: "已索引",
  evaluated: "已评估",
  approved: "已批准",
  active: "生效中",
  deprecated: "已废弃",
  revoked: "已撤销",
  quarantined: "已隔离",
  failed: "失败",
};

const SENSITIVITY_LABEL: Record<string, string> = {
  public: "公开",
  internal: "内部",
  confidential: "机密",
  restricted: "受限",
};

const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "parsed", label: "已解析" },
  { value: "indexed", label: "已索引" },
  { value: "evaluated", label: "已评估" },
  { value: "approved", label: "已批准" },
  { value: "active", label: "生效中" },
  { value: "deprecated", label: "已废弃" },
  { value: "revoked", label: "已撤销" },
];

const KIND_OPTIONS = [
  { value: "all", label: "全部类型" },
  { value: "document", label: "文档" },
  { value: "image", label: "图像" },
  { value: "video", label: "视频" },
  { value: "brand_design_system", label: "品牌系统" },
];

const SENSITIVITY_OPTIONS = [
  { value: "public", label: "公开" },
  { value: "internal", label: "内部" },
  { value: "confidential", label: "机密" },
  { value: "restricted", label: "受限" },
];

/** 分页大小（客户端分页；内存 store 全量拉取后本地切页）。 */
const PAGE_SIZE = 20;

export function AssetsView({ assets, loading }: { assets: KnowledgeAssetView[]; loading: boolean }) {
  const queryClient = useQueryClient();

  // 过滤状态（本地驱动；与后端 query/status/kind 同步在「应用」时拉取）
  const [queryInput, setQueryInput] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [page, setPage] = useState(0);

  // 编辑/详情/撤销状态
  const [viewing, setViewing] = useState<KnowledgeAssetView | null>(null);
  const [editing, setEditing] = useState<KnowledgeAssetView | null>(null);
  const [revoking, setRevoking] = useState<KnowledgeAssetView | null>(null);

  // 过滤（纯客户端：在已加载资产上做 substring/status/kind 过滤）
  const filtered = useMemo(() => {
    const q = queryInput.trim().toLowerCase();
    return assets.filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (kindFilter !== "all" && a.kind !== kindFilter) return false;
      if (q) {
        const hay = `${a.title}\n${a.owner}\n${a.businessDomain}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assets, queryInput, statusFilter, kindFilter]);

  // 过滤条件变化时回到第一页
  useEffect(() => {
    setPage(0);
  }, [queryInput, statusFilter, kindFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageItems = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // PATCH mutation
  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiClient.updateKnowledgeAsset(id, patch),
    onSuccess: () => {
      toast.success("资产元数据已更新");
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`更新失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  // DELETE mutation（软撤销）
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteKnowledgeAsset(id),
    onSuccess: () => {
      toast.success("资产已撤销（保留审计链与历史版本）");
      setRevoking(null);
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`撤销失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  // P3 治理动作：重新解析 / 构建索引（此前 API 存在但无前端入口）
  const parseMutation = useMutation({
    mutationFn: (id: string) => apiClient.parseKnowledgeAsset(id),
    onSuccess: () => {
      toast.success("已重新解析（分块完成，可重建索引）");
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`重新解析失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const indexMutation = useMutation({
    mutationFn: (id: string) => apiClient.indexKnowledgeAsset(id),
    onSuccess: (r) => {
      toast.success(`候选索引快照已构建（embedding=${r.embeddingModelVersion}），发布需评估+审批`);
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
      void queryClient.invalidateQueries({ queryKey: ["knowledge-index-snapshots"] });
    },
    onError: (e) => toast.error(`构建索引失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载资产中…</div>;
  }

  return (
    <div className="space-y-3">
      {/* 过滤条 */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          placeholder="搜索标题 / Owner / 业务域"
          value={queryInput}
          onChange={(e) => setQueryInput(e.target.value)}
          className="w-64"
          aria-label="搜索知识资产"
        />
        <Select value={statusFilter} onValueChange={(v) => v && setStatusFilter(v)}>
          <SelectTrigger className="w-36" aria-label="按状态过滤">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectList>
              {STATUS_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectList>
          </SelectContent>
        </Select>
        <Select value={kindFilter} onValueChange={(v) => v && setKindFilter(v)}>
          <SelectTrigger className="w-32" aria-label="按类型过滤">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectList>
              {KIND_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectList>
          </SelectContent>
        </Select>
        <div className="ml-auto text-xs text-muted-foreground">
          共 {filtered.length} / {assets.length} 条
        </div>
      </div>

      {assets.length === 0 ? (
        <div className="text-muted-foreground text-sm py-8 text-center">
          暂无知识资产。通过「上传与连接」或 API 登记首个文本资产。
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-muted-foreground text-sm py-8 text-center">无匹配资产</div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground text-xs border-b">
                  <th className="py-2 pr-3 font-medium">标题</th>
                  <th className="py-2 pr-3 font-medium">类型</th>
                  <th className="py-2 pr-3 font-medium">敏感级</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 pr-3 font-medium">Owner</th>
                  <th className="py-2 pr-3 font-medium">ACL 版本</th>
                  <th className="py-2 pr-3 font-medium">索引快照</th>
                  <th className="py-2 pr-3 font-medium">审计 Trace</th>
                  <th className="py-2 pr-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((a) => (
                <tr key={a.assetId} className="border-b last:border-0 hover:bg-accent/20" data-testid="asset-row">
                  <td className="py-2 pr-3 font-medium">{a.title}</td>
                  <td className="py-2 pr-3">{KIND_OPTIONS.find((o) => o.value === a.kind)?.label ?? a.kind}</td>
                  <td className="py-2 pr-3">{SENSITIVITY_LABEL[a.sensitivity] ?? a.sensitivity}</td>
                  <td className="py-2 pr-3">{STATUS_LABEL[a.status] ?? a.status}</td>
                  <td className="py-2 pr-3">{a.owner}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{a.aclVersion}</td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    {a.indexSnapshotId ? a.indexSnapshotId.slice(0, 8) : "—"}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs" title={a.auditTraceId}>
                    {a.auditTraceId.slice(0, 8)}
                  </td>
                  <td className="py-2 pr-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {a.status !== "revoked" && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            data-testid="asset-parse-btn"
                            disabled={parseMutation.isPending}
                            onClick={() => parseMutation.mutate(a.assetId)}
                            aria-label={`重新解析 ${a.title}`}
                            title="重新解析：重新分块（内容不变）"
                          >
                            <RefreshCw className="size-3 mr-1" />
                            重解析
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            data-testid="asset-index-btn"
                            disabled={indexMutation.isPending}
                            onClick={() => indexMutation.mutate(a.assetId)}
                            aria-label={`构建索引 ${a.title}`}
                            title="构建候选索引快照（含向量写入；发布需评估+审批）"
                          >
                            <DatabaseZap className="size-3 mr-1" />
                            建索引
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        data-testid="asset-view-btn"
                        onClick={() => setViewing(a)}
                        aria-label={`查看 ${a.title}`}
                      >
                        <Eye className="size-3 mr-1" />
                        查看
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        data-testid="asset-edit-btn"
                        onClick={() => setEditing(a)}
                        aria-label={`编辑 ${a.title}`}
                      >
                        <Pencil className="size-3 mr-1" />
                        编辑
                      </Button>
                      {a.status !== "revoked" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                          data-testid="asset-revoke-btn"
                          onClick={() => setRevoking(a)}
                          aria-label={`撤销 ${a.title}`}
                        >
                          <ShieldOff className="size-3 mr-1" />
                          撤销
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground px-2">已撤销</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          {/* 分页 */}
          {totalPages > 1 && (
            <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                aria-label="上一页"
              >
                <ChevronLeft className="size-3" />
              </Button>
              <span>第 {page + 1} / {totalPages} 页</span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={page >= totalPages - 1}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="下一页"
              >
                <ChevronRight className="size-3" />
              </Button>
            </div>
          )}
        </>
      )}

      {/* 查看详情 */}
      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{viewing?.title}</DialogTitle>
            <DialogDescription>资产详情（只读）</DialogDescription>
          </DialogHeader>
          {viewing && (
            <div className="space-y-2 text-sm">
              <DetailRow k="资产 ID" v={viewing.assetId} mono />
              <DetailRow k="类型" v={KIND_OPTIONS.find((o) => o.value === viewing.kind)?.label ?? viewing.kind} />
              <DetailRow k="敏感级" v={SENSITIVITY_LABEL[viewing.sensitivity] ?? viewing.sensitivity} />
              <DetailRow k="状态" v={STATUS_LABEL[viewing.status] ?? viewing.status} />
              <DetailRow k="业务域" v={viewing.businessDomain} />
              <DetailRow k="Owner" v={viewing.owner} />
              <DetailRow k="ACL 版本" v={viewing.aclVersion} mono />
              <DetailRow k="索引快照" v={viewing.indexSnapshotId ?? "—"} mono />
              <DetailRow k="审计 Trace" v={viewing.auditTraceId} mono />
              <DetailRow k="创建时间" v={viewing.createdAt} mono />
              {Object.keys(viewing.metadata ?? {}).length > 0 && (
                <DetailRow k="元数据" v={JSON.stringify(viewing.metadata, null, 2)} mono block />
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewing(null)}>
              <X className="size-3 mr-1" />关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑元数据 */}
      {editing && (
        <EditAssetDialog
          asset={editing}
          pending={updateMutation.isPending}
          onSave={(patch) => updateMutation.mutate({ id: editing.assetId, patch })}
          onClose={() => setEditing(null)}
        />
      )}

      {/* 撤销确认 */}
      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤销知识资产？</AlertDialogTitle>
            <AlertDialogDescription>
              将把「{revoking?.title}」状态置为「已撤销」，并写入审计事件。
              历史版本与文件不会被物理删除，后续查询 fail-closed。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              data-testid="confirm-revoke"
              onClick={() => revoking && deleteMutation.mutate(revoking.assetId)}
              className="bg-destructive hover:bg-destructive text-destructive-foreground"
            >
              <RotateCcw className="size-3 mr-1" />
              确认撤销
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function DetailRow({ k, v, mono, block }: { k: string; v: string; mono?: boolean; block?: boolean }) {
  return (
    <div className={`flex ${block ? "flex-col" : "items-baseline"} gap-2`}>
      <div className="text-xs text-muted-foreground w-24 shrink-0">{k}</div>
      <div className={`text-sm ${mono ? "font-mono text-xs" : ""} ${block ? "whitespace-pre-wrap break-all" : "break-all"}`}>{v}</div>
    </div>
  )
}

function EditAssetDialog({
  asset,
  pending,
  onSave,
  onClose,
}: {
  asset: KnowledgeAssetView
  pending: boolean
  onSave: (patch: Record<string, unknown>) => void
  onClose: () => void
}) {
  const [title, setTitle] = useState(asset.title)
  const [businessDomain, setBusinessDomain] = useState(asset.businessDomain)
  const [sensitivity, setSensitivity] = useState<string>(asset.sensitivity)
  const [aclVersion, setAclVersion] = useState(asset.aclVersion)
  const [metadataText, setMetadataText] = useState(JSON.stringify(asset.metadata ?? {}, null, 2))

  const metaValid = (() => {
    if (!metadataText.trim()) return true
    try {
      const parsed = JSON.parse(metadataText)
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    } catch {
      return false
    }
  })()

  const submit = () => {
    if (!title.trim()) return
    const patch: Record<string, unknown> = {
      title: title.trim(),
      businessDomain: businessDomain.trim() || "general",
      sensitivity,
      aclVersion: aclVersion.trim() || "1.0.0",
    }
    if (metadataText.trim()) {
      try {
        patch.metadata = JSON.parse(metadataText)
      } catch {
        // ignore; metaValid guard
      }
    } else {
      patch.metadata = {}
    }
    onSave(patch)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>编辑资产 · {asset.title}</DialogTitle>
          <DialogDescription>
            内容不可变（KB-1 版本模型），改内容请走「上传新版本」。此处仅更新元数据。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <div className="text-xs text-muted-foreground mb-1">标题</div>
            <Input data-testid="edit-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-xs text-muted-foreground mb-1">业务域</div>
              <Input data-testid="edit-domain" value={businessDomain} onChange={(e) => setBusinessDomain(e.target.value)} />
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">敏感级</div>
              <Select value={sensitivity} onValueChange={(v) => v && setSensitivity(v)}>
                <SelectTrigger data-testid="edit-sensitivity" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {SENSITIVITY_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground mb-1">ACL 版本</div>
            <Input data-testid="edit-acl" value={aclVersion} onChange={(e) => setAclVersion(e.target.value)} />
          </div>
          <div>
            <div className="text-xs text-muted-foreground mb-1">元数据（JSON 对象）</div>
            <Textarea
              data-testid="edit-metadata"
              value={metadataText}
              onChange={(e) => setMetadataText(e.target.value)}
              className="font-mono text-xs min-h-32"
            />
            {!metaValid && <div className="text-xs text-destructive mt-1">metadata 不是合法 JSON 对象</div>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button
            data-testid="edit-save"
            onClick={submit}
            disabled={pending || !title.trim() || !metaValid}
          >
            {pending ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
