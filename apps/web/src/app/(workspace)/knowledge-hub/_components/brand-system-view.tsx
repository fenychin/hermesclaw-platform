"use client";

/**
 * Brand System 视图（KB-3）
 * 展示 Token 树、组件列表、官方状态、审批状态。
 * 未发布（Draft）版本明确标注，不展示为可信官方内容。
 */
import type { BrandAssetView } from "@/lib/knowledge-types";

export function BrandSystemView({ assets, loading }: { assets: BrandAssetView[]; loading: boolean }) {
  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载品牌系统中…</div>;
  }
  if (assets.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-8 text-center">
        暂无品牌设计系统资产。上传 Design Token JSON / Style Dictionary / 组件文档后，这里会展示结构化派生物。
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {assets.map((a) => {
        const tokens = a.derivatives.filter((d) => d.kind === "design_token");
        const components = a.derivatives.filter((d) => d.kind === "component");
        const rules = a.derivatives.filter((d) => d.kind === "brand_rule");
        return (
          <div key={a.assetId} className="border rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <div>
                <div className="font-medium">{a.title}</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {a.kind} · 敏感级 {a.sensitivity} · Owner {a.owner}
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={
                    a.isOfficial
                      ? "text-green-600 font-medium"
                      : "text-amber-600 font-medium"
                  }
                >
                  {a.isOfficial ? "官方版本" : "草稿（未发布）"}
                </span>
                <span className="text-muted-foreground">审批：{a.approvalStatus}</span>
              </div>
            </div>

            {tokens.length > 0 && (
              <div className="mt-3">
                <div className="text-xs font-medium text-muted-foreground mb-1">Design Tokens（{tokens.length}）</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {tokens.map((t) => (
                    <div key={t.derivativeId} className="text-xs bg-muted/40 rounded px-2 py-1 flex justify-between">
                      <span className="font-mono">{t.tokenPath}</span>
                      <span className="font-mono text-muted-foreground">{t.tokenValue}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {components.length > 0 && (
              <div className="mt-3">
                <div className="text-xs font-medium text-muted-foreground mb-1">组件（{components.length}）</div>
                <div className="space-y-1.5">
                  {components.map((c) => (
                    <div key={c.derivativeId} className="text-xs bg-muted/40 rounded px-2 py-1.5">
                      <div className="font-medium">{c.componentName ?? c.componentId}</div>
                      {c.usageRule && <div className="text-muted-foreground">使用：{c.usageRule}</div>}
                      {c.prohibitionRule && <div className="text-muted-foreground">禁用：{c.prohibitionRule}</div>}
                      {c.accessibilityNote && <div className="text-muted-foreground">可访问性：{c.accessibilityNote}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {rules.length > 0 && (
              <div className="mt-3">
                <div className="text-xs font-medium text-muted-foreground mb-1">品牌规则（{rules.length}）</div>
                <div className="space-y-1">
                  {rules.map((r) => (
                    <div key={r.derivativeId} className="text-xs bg-muted/40 rounded px-2 py-1">
                      段落 {r.sourceParagraph}：{r.usageRule ?? r.prohibitionRule}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
