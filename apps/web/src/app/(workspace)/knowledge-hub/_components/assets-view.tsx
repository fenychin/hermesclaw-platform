"use client";

/**
 * Assets 视图（KB-2）
 * 展示资产从 Draft → Active 的状态，以及 owner / aclVersion / indexSnapshotId / auditTraceId。
 */
import type { KnowledgeAssetView } from "@/lib/knowledge-types";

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

export function AssetsView({ assets, loading }: { assets: KnowledgeAssetView[]; loading: boolean }) {
  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载资产中…</div>;
  }
  if (assets.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-8 text-center">
        暂无知识资产。通过「上传与连接」或 API 登记首个文本资产。
      </div>
    );
  }
  return (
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
          </tr>
        </thead>
        <tbody>
          {assets.map((a) => (
            <tr key={a.assetId} className="border-b last:border-0">
              <td className="py-2 pr-3 font-medium">{a.title}</td>
              <td className="py-2 pr-3">{a.kind}</td>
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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
