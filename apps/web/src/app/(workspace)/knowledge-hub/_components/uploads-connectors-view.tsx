"use client";

/**
 * Uploads & Connectors 视图（KB-2 补全）
 *
 * 文本资产上传（内容内嵌，不假上传）+ 连接器注册与手动同步。
 * 前端只经 ORRIX Gateway API，不直连向量库/OCR/对象存储/连接器。
 *
 * 2026-08-21 修复：
 *  - 统一使用设计系统的 Input / Textarea / Select / Button 与主题 token，
 *    修复原生表单控件在深色主题下"白底白字、文字不可见"的问题，并与其他模块下拉风格保持一致。
 *  - 连接器对接智慧大脑连接器数据链（/api/connectors），以"选择式连接器"为主：
 *    下拉展示已注册连接器名称，选中后以其 id 进行注册 / 同步。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload, Plug, RefreshCw, FileText } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";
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
import type { Connector, ConnectorStatus } from "@/types";

/** 四类资产的可选 kind。 */
const ASSET_KINDS = [
  { value: "document", label: "文本/文档", accept: ".txt,.md,.json,.pdf,.doc,.docx,text/plain,application/pdf" },
  { value: "image", label: "图像", accept: "image/*" },
  { value: "video", label: "视频", accept: "video/*" },
  { value: "brand_design_system", label: "品牌设计系统", accept: ".json,.md,.zip,application/json" },
] as const;

type AssetKind = (typeof ASSET_KINDS)[number]["value"];

/** 连接器状态说明（用于下拉里的状态标签） */
const CONNECTOR_STATUS_LABEL: Record<ConnectorStatus, string> = {
  connected: "已连接",
  available: "可用",
  error: "异常",
  connecting: "连接中",
};

/** 小的表单字段标签，统一样式 */
function FieldLabel({ children }: { children: ReactNode }) {
  return <label className="block text-xs text-muted-foreground mb-1">{children}</label>;
}

export function UploadsConnectorsView() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 待上传文件（多文件 / 单文件统一在 fileList 中管理）。
  const [fileList, setFileList] = useState<File[]>([]);

  // 文本资产上传表单（含 kind 选择器 + 四类资产专属 metadata 字段）。
  const [assetForm, setAssetForm] = useState({
    kind: "document" as AssetKind,
    title: "",
    content: "",
    businessDomain: "general",
    sensitivity: "internal",
    principals: "",
    // P4 领域文档类型（仅 document 类资产）
    docType: "general",
    contractCounterparty: "",
    contractEffectiveDate: "",
    contractExpiryDate: "",
    contractAmount: "",
    contractCurrency: "",
    minutesDate: "",
    paperPeriod: "",
    paperSubject: "",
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

  /** P4：docType → 结构化元数据（合同/会议纪要/底稿）。 */
  function buildDocMeta(): Record<string, unknown> | undefined {
    const f = assetForm;
    if (f.docType === "contract") {
      return {
        counterparty: f.contractCounterparty || undefined,
        effectiveDate: f.contractEffectiveDate || undefined,
        expiryDate: f.contractExpiryDate || undefined,
        amount: f.contractAmount ? Number(f.contractAmount) : undefined,
        currency: f.contractCurrency || undefined,
      };
    }
    if (f.docType === "meeting_minutes") {
      return { meetingDate: f.minutesDate || undefined };
    }
    if (f.docType === "working_paper") {
      return { period: f.paperPeriod || undefined, subject: f.paperSubject || undefined };
    }
    return undefined;
  }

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
    if (f.kind === "document" && f.docType !== "general") {
      return { docType: f.docType, docMeta: buildDocMeta() };
    }
    return {};
  }

  // ============================================================
  // 连接器：对接智慧大脑连接器数据链（/api/connectors）
  // ============================================================
  const { data: connectorsData } = useQuery({
    queryKey: ["brain-connectors"],
    queryFn: () => apiClient.getConnectors(),
  });
  const brainConnectors = (connectorsData?.connectors as Connector[] | undefined) ?? [];

  // P4 知识域 taxonomy（业务域 datalist 数据源；首访自动播种默认域）
  const { data: domainsData } = useQuery({
    queryKey: ["knowledge-domains"],
    queryFn: () => apiClient.getKnowledgeDomains(),
  });

  const [connectorForm, setConnectorForm] = useState({
    connectorId: "",
    sourceType: "generic",
    sourceRef: "",
    syncMode: "manual" as "manual" | "scheduled" | "event",
  });
  const [showManualConnector, setShowManualConnector] = useState(false);
  const [syncDocs, setSyncDocs] = useState("");
  const [lastConnectorId, setLastConnectorId] = useState<string | null>(null);

  // 智慧大脑已有连接器时：默认选中第一个可用/已连接连接器，以选择式连接器为主。
  useEffect(() => {
    if (brainConnectors.length > 0 && !connectorForm.connectorId) {
      const preferred = brainConnectors.find((c) => c.status === "connected") ?? brainConnectors[0];
      setConnectorForm((prev) => ({ ...prev, connectorId: preferred.id }));
      setLastConnectorId(preferred.id);
    }
  }, [brainConnectors, connectorForm.connectorId]);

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
        docType: "general", contractCounterparty: "", contractEffectiveDate: "", contractExpiryDate: "", contractAmount: "", contractCurrency: "",
        minutesDate: "", paperPeriod: "", paperSubject: "",
        imageUsage: "", imageTags: "", imageCopyright: "",
        videoLanguage: "", videoDuration: "", videoCategory: "",
        brandOwner: "", brandProductLine: "", brandVersion: "",
      });
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] });
    },
    onError: (e) => toast.error(`上传失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  // 当前 kind 的 accept 列表（驱动 file input）。
  const currentKindAccept = ASSET_KINDS.find((k) => k.value === assetForm.kind)?.accept ?? "";

  /**
   * 文件上传 mutation：批量 multipart 上传到后端，落本地存储 + ingest。
   * 上传成功后将文件清空，刷新知识资产列表。
   */
  const uploadFilesMutation = useMutation({
    mutationFn: async () => {
      const results: { name: string; assetId: string; assetVersionId: string; sourceRef: string | null }[] = []
      for (const f of fileList) {
        const r = await apiClient.uploadKnowledgeAsset({
          file: f,
          kind: assetForm.kind,
          title: assetForm.title || f.name,
          businessDomain: assetForm.businessDomain,
          sensitivity: assetForm.sensitivity,
          principals: assetForm.principals.split(",").map((s) => s.trim()).filter(Boolean),
          metadata: buildMetadata(),
        })
        results.push({ name: f.name, assetId: r.assetId, assetVersionId: r.assetVersionId, sourceRef: r.sourceRef })
      }
      return results
    },
    onSuccess: (results) => {
      toast.success(`已上传 ${results.length} 个文件，登记为知识资产`)
      setFileList([])
      if (fileInputRef.current) fileInputRef.current.value = ""
      void queryClient.invalidateQueries({ queryKey: ["knowledge-assets"] })
    },
    onError: (e) => toast.error(`文件上传失败：${e instanceof Error ? e.message : "未知错误"}`),
  })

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
      <div className="border rounded-lg p-4 bg-card">
        <div className="flex items-center gap-2 mb-3">
          <Upload className="size-4 text-muted-foreground" />
          <div className="font-medium text-sm text-foreground">知识资产上传</div>
        </div>
        <div className="space-y-3">
          <div>
            <FieldLabel>资产类型</FieldLabel>
            <Select
              value={assetForm.kind}
              onValueChange={(v) => setAssetForm((prev) => ({ ...prev, kind: v as AssetKind }))}
            >
              <SelectTrigger className="w-full" aria-label="资产类型">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectList>
                  {ASSET_KINDS.map((k) => (
                    <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>
                  ))}
                </SelectList>
              </SelectContent>
            </Select>
          </div>
          <div>
            <FieldLabel>标题</FieldLabel>
            <Input
              placeholder="资产标题"
              value={assetForm.title}
              onChange={(e) => setAssetForm({ ...assetForm, title: e.target.value })}
            />
          </div>
          <div>
            <FieldLabel>知识内容（文本；图像/视频为结构化 JSON，品牌为 Token JSON/Markdown）</FieldLabel>
            <Textarea
              placeholder="知识内容（文本；图像/视频为结构化 JSON，品牌为 Token JSON/Markdown）"
              value={assetForm.content}
              onChange={(e) => setAssetForm({ ...assetForm, content: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <FieldLabel>业务域（知识本体）</FieldLabel>
              <Input
                placeholder="业务域（选择或输入）"
                list="knowledge-domain-options"
                value={assetForm.businessDomain}
                onChange={(e) => setAssetForm({ ...assetForm, businessDomain: e.target.value })}
              />
              <datalist id="knowledge-domain-options">
                {(domainsData?.domains ?? []).map((d) => (
                  <option key={d.domainId} value={d.key}>{d.label}</option>
                ))}
              </datalist>
            </div>
            <div>
              <FieldLabel>敏感级</FieldLabel>
              <Select
                value={assetForm.sensitivity}
                onValueChange={(v) => v != null && setAssetForm({ ...assetForm, sensitivity: v })}
              >
                <SelectTrigger className="w-full" aria-label="敏感级">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    <SelectItem value="public">公开</SelectItem>
                    <SelectItem value="internal">内部</SelectItem>
                    <SelectItem value="confidential">机密</SelectItem>
                    <SelectItem value="restricted">受限</SelectItem>
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* P4 领域文档类型（仅 document 类资产） */}
          {assetForm.kind === "document" && (
            <div className="space-y-3 border-t pt-3">
              <div>
                <FieldLabel>文档类型（知识本体）</FieldLabel>
                <Select
                  value={assetForm.docType}
                  onValueChange={(v) => v != null && setAssetForm({ ...assetForm, docType: v })}
                >
                  <SelectTrigger className="w-full" aria-label="文档类型">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectList>
                      <SelectItem value="general">普通文档</SelectItem>
                      <SelectItem value="contract">合同</SelectItem>
                      <SelectItem value="meeting_minutes">会议纪要</SelectItem>
                      <SelectItem value="working_paper">底稿</SelectItem>
                    </SelectList>
                  </SelectContent>
                </Select>
              </div>
              {assetForm.docType === "contract" && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <FieldLabel>对方当事人</FieldLabel>
                    <Input placeholder="当事人" value={assetForm.contractCounterparty} onChange={(e) => setAssetForm({ ...assetForm, contractCounterparty: e.target.value })} />
                  </div>
                  <div>
                    <FieldLabel>金额 / 币种</FieldLabel>
                    <div className="flex gap-1">
                      <Input placeholder="金额" type="number" value={assetForm.contractAmount} onChange={(e) => setAssetForm({ ...assetForm, contractAmount: e.target.value })} />
                      <Input placeholder="USD" className="w-20" value={assetForm.contractCurrency} onChange={(e) => setAssetForm({ ...assetForm, contractCurrency: e.target.value })} />
                    </div>
                  </div>
                  <div>
                    <FieldLabel>生效日</FieldLabel>
                    <Input placeholder="2026-01-01" value={assetForm.contractEffectiveDate} onChange={(e) => setAssetForm({ ...assetForm, contractEffectiveDate: e.target.value })} />
                  </div>
                  <div>
                    <FieldLabel>到期日</FieldLabel>
                    <Input placeholder="2027-01-01" value={assetForm.contractExpiryDate} onChange={(e) => setAssetForm({ ...assetForm, contractExpiryDate: e.target.value })} />
                  </div>
                </div>
              )}
              {assetForm.docType === "meeting_minutes" && (
                <div>
                  <FieldLabel>会议日期</FieldLabel>
                  <Input placeholder="2026-10-23" value={assetForm.minutesDate} onChange={(e) => setAssetForm({ ...assetForm, minutesDate: e.target.value })} />
                </div>
              )}
              {assetForm.docType === "working_paper" && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <FieldLabel>所属期间 / 主题</FieldLabel>
                    <Input placeholder="期间（如 2026-Q4）" value={assetForm.paperPeriod} onChange={(e) => setAssetForm({ ...assetForm, paperPeriod: e.target.value })} />
                  </div>
                  <div>
                    <FieldLabel>主题</FieldLabel>
                    <Input placeholder="底稿主题" value={assetForm.paperSubject} onChange={(e) => setAssetForm({ ...assetForm, paperSubject: e.target.value })} />
                  </div>
                </div>
              )}
            </div>
          )}
          <div>
            <FieldLabel>ACL 主体（逗号分隔，留空=仅自己）</FieldLabel>
            <Input
              placeholder="例如 alice, bob"
              value={assetForm.principals}
              onChange={(e) => setAssetForm({ ...assetForm, principals: e.target.value })}
            />
          </div>

          {/* 图像专属字段 */}
          {assetForm.kind === "image" && (
            <div className="space-y-3 border-t pt-3">
              <div>
                <FieldLabel>图像用途</FieldLabel>
                <Input placeholder="图像用途（如 产品主图）" value={assetForm.imageUsage} onChange={(e) => setAssetForm({ ...assetForm, imageUsage: e.target.value })} />
              </div>
              <div>
                <FieldLabel>品牌/业务标签</FieldLabel>
                <Input placeholder="品牌/业务标签（逗号分隔）" value={assetForm.imageTags} onChange={(e) => setAssetForm({ ...assetForm, imageTags: e.target.value })} />
              </div>
              <div>
                <FieldLabel>版权</FieldLabel>
                <Input placeholder="版权" value={assetForm.imageCopyright} onChange={(e) => setAssetForm({ ...assetForm, imageCopyright: e.target.value })} />
              </div>
            </div>
          )}

          {/* 视频专属字段 */}
          {assetForm.kind === "video" && (
            <div className="space-y-3 border-t pt-3">
              <div>
                <FieldLabel>语言</FieldLabel>
                <Input placeholder="语言（如 zh-CN）" value={assetForm.videoLanguage} onChange={(e) => setAssetForm({ ...assetForm, videoLanguage: e.target.value })} />
              </div>
              <div>
                <FieldLabel>时长（毫秒）</FieldLabel>
                <Input placeholder="时长（毫秒）" value={assetForm.videoDuration} onChange={(e) => setAssetForm({ ...assetForm, videoDuration: e.target.value })} />
              </div>
              <div>
                <FieldLabel>类别</FieldLabel>
                <Input placeholder="类别（培训/营销/流程）" value={assetForm.videoCategory} onChange={(e) => setAssetForm({ ...assetForm, videoCategory: e.target.value })} />
              </div>
            </div>
          )}

          {/* 品牌专属字段 */}
          {assetForm.kind === "brand_design_system" && (
            <div className="space-y-3 border-t pt-3">
              <div>
                <FieldLabel>品牌 Owner</FieldLabel>
                <Input placeholder="品牌 Owner" value={assetForm.brandOwner} onChange={(e) => setAssetForm({ ...assetForm, brandOwner: e.target.value })} />
              </div>
              <div>
                <FieldLabel>适用产品线</FieldLabel>
                <Input placeholder="适用产品线" value={assetForm.brandProductLine} onChange={(e) => setAssetForm({ ...assetForm, brandProductLine: e.target.value })} />
              </div>
              <div>
                <FieldLabel>官方版本</FieldLabel>
                <Input placeholder="官方版本（如 1.0.0）" value={assetForm.brandVersion} onChange={(e) => setAssetForm({ ...assetForm, brandVersion: e.target.value })} />
              </div>
            </div>
          )}

          {/* 文件上传入口（支持文本/PDF/Word/图像/视频/品牌 Token） */}
          <div className="border-t pt-3 space-y-2">
            <FieldLabel>选择文件（{ASSET_KINDS.find((k) => k.value === assetForm.kind)?.label}）</FieldLabel>
            <Input
              ref={fileInputRef}
              type="file"
              multiple
              accept={currentKindAccept}
              data-testid="asset-file-input"
              aria-label="选择知识资产文件"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                setFileList(files)
              }}
              className="cursor-pointer file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1 file:text-xs file:font-medium file:text-foreground"
            />
            {fileList.length > 0 && (
              <div className="rounded-md border border-border/60 bg-accent/30 px-3 py-2 text-xs text-muted-foreground space-y-1">
                {fileList.map((f, i) => (
                  <div key={`${f.name}-${i}`} className="flex items-center gap-2">
                    <FileText className="size-3" />
                    <span className="truncate">{f.name}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground/80">{(f.size / 1024).toFixed(1)} KB</span>
                  </div>
                ))}
              </div>
            )}
            <Button
              type="button"
              variant="default"
              className="w-full"
              disabled={fileList.length === 0 || uploadFilesMutation.isPending}
              onClick={() => uploadFilesMutation.mutate()}
            >
              <Upload className="size-3.5 mr-1" />
              {uploadFilesMutation.isPending ? "上传中…" : `上传 ${fileList.length} 个文件`}
            </Button>
          </div>

          <div className="text-[10px] text-muted-foreground/80 text-center">— 或 —</div>

          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={!assetForm.content.trim() || createAssetMutation.isPending}
            onClick={() => createAssetMutation.mutate()}
          >
            {createAssetMutation.isPending ? "登记中…" : "登记内嵌文本资产"}
          </Button>
        </div>
      </div>

      {/* 连接器注册与同步 */}
      <div className="border rounded-lg p-4 bg-card mt-4 lg:mt-0">
        <div className="flex items-center gap-2 mb-3">
          <Plug className="size-4 text-muted-foreground" />
          <div className="font-medium text-sm text-foreground">连接器注册与同步</div>
        </div>
        <div className="space-y-3">
          {/* 智慧大脑选择式连接器（优先） */}
          <div>
            <FieldLabel>选择连接器（来自智慧大脑数据链）</FieldLabel>
            {brainConnectors.length > 0 ? (
              <Select
                value={connectorForm.connectorId}
                onValueChange={(v) => {
                  if (v == null) return;
                  setConnectorForm((prev) => ({ ...prev, connectorId: v }));
                  setLastConnectorId(v);
                }}
              >
                <SelectTrigger className="w-full" aria-label="选择连接器">
                  <SelectValue placeholder="选择连接器" />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {brainConnectors.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                        <span className="ml-2 text-muted-foreground text-xs">
                          · {CONNECTOR_STATUS_LABEL[c.status] ?? c.status}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            ) : (
              <div className="text-xs text-muted-foreground bg-accent/40 border border-border/60 rounded-lg px-3 py-2">
                智慧大脑暂无连接器，可展开下方&quot;手动登记源连接器&quot;。
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowManualConnector((v) => !v)}
              className="mt-1 text-xs text-brand hover:underline"
            >
              {showManualConnector ? "收起手动登记" : "手动登记源连接器"}
            </button>
          </div>

          {showManualConnector && (
            <div className="space-y-3 border-t pt-3">
              <div>
                <FieldLabel>连接器 ID</FieldLabel>
                <Input
                  placeholder="连接器 ID（如 conn-sharepoint）"
                  value={connectorForm.connectorId}
                  onChange={(e) => setConnectorForm({ ...connectorForm, connectorId: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <FieldLabel>源类型</FieldLabel>
                  <Input
                    placeholder="源类型（如 sharepoint）"
                    value={connectorForm.sourceType}
                    onChange={(e) => setConnectorForm({ ...connectorForm, sourceType: e.target.value })}
                  />
                </div>
                <div>
                  <FieldLabel>同步方式</FieldLabel>
                  <Select
                    value={connectorForm.syncMode}
                    onValueChange={(v) => setConnectorForm({ ...connectorForm, syncMode: v as "manual" | "scheduled" | "event" })}
                  >
                    <SelectTrigger className="w-full" aria-label="同步方式">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectList>
                        <SelectItem value="manual">手动</SelectItem>
                        <SelectItem value="scheduled">定时</SelectItem>
                        <SelectItem value="event">事件</SelectItem>
                      </SelectList>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <FieldLabel>源引用</FieldLabel>
                <Input
                  placeholder="源引用（如 site://docs）"
                  value={connectorForm.sourceRef}
                  onChange={(e) => setConnectorForm({ ...connectorForm, sourceRef: e.target.value })}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={!connectorForm.connectorId.trim() || createConnectorMutation.isPending}
                onClick={() => createConnectorMutation.mutate()}
              >
                {createConnectorMutation.isPending ? "注册中…" : "注册连接器"}
              </Button>
            </div>
          )}

          <div className="border-t pt-3">
            <div className="flex items-center justify-between mb-1">
              <div className="text-xs text-muted-foreground">手动同步（每行一个外部文档）</div>
              {lastConnectorId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs px-2"
                  data-testid="import-from-connector"
                  disabled={syncMutation.isPending}
                  onClick={() => syncMutation.mutate(lastConnectorId)}
                >
                  <Plug className="size-3 mr-1" />
                  从连接器导入
                </Button>
              )}
            </div>
            <Textarea
              placeholder={"文档内容一行一条\n第二条内容"}
              value={syncDocs}
              onChange={(e) => setSyncDocs(e.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              className="w-full mt-2 flex items-center justify-center gap-2"
              disabled={!lastConnectorId || !syncDocs.trim() || syncMutation.isPending}
              onClick={() => lastConnectorId && syncMutation.mutate(lastConnectorId)}
            >
              <RefreshCw className="size-3" />
              {syncMutation.isPending ? "同步中…" : "手动同步"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}