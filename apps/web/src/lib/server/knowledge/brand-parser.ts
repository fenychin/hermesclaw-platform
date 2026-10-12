/**
 * 品牌设计系统解析器（KB-3）
 *
 * 支持 JSON / Style Dictionary / Markdown 格式的品牌资产，解析为
 * BrandDesignSystemDerivative 结构化派生物。每个 Token、组件、规则必须绑定
 * assetVersionId 与 sourceDigest，且能回溯到 tokenPath 或 componentId。
 *
 * KB-3 不调用外部 Figma/OCR；仅本地解析结构化文本。
 */
import type {
  BrandDesignSystemDerivative,
  KnowledgeDerivative,
} from "./types"

/** 稳定 tokenPath 拼接。 */
function joinPath(parts: string[]): string {
  return parts.filter((p) => p.length > 0).join(".")
}

/**
 * 从 JSON 对象扁平化提取 Design Token（Style Dictionary 兼容）。
 * Style Dictionary 格式形如 { color: { brand: { primary: { value: "#0057FF", type: "color" } } } }
 * 也兼容扁平 { "color.brand.primary": "#0057FF" }。
 */
function extractTokens(
  json: Record<string, unknown>,
  basePath: string[] = [],
): Array<{ tokenPath: string; tokenType: string | null; tokenValue: string }> {
  const out: Array<{ tokenPath: string; tokenType: string | null; tokenValue: string }> = []
  for (const [key, raw] of Object.entries(json)) {
    const path = [...basePath, key]
    if (raw !== null && typeof raw === "object") {
      const obj = raw as Record<string, unknown>
      // Style Dictionary：value 字段是叶子
      if ("value" in obj) {
        const v = obj.value
        if (typeof v === "string" || typeof v === "number") {
          out.push({
            tokenPath: joinPath(path),
            tokenType: typeof obj.type === "string" ? obj.type : null,
            tokenValue: String(v),
          })
        }
      } else {
        out.push(...extractTokens(obj, path))
      }
    } else if (typeof raw === "string" || typeof raw === "number") {
      out.push({
        tokenPath: joinPath(path),
        tokenType: null,
        tokenValue: String(raw),
      })
    }
  }
  return out
}

/** 解析品牌资产内容，返回结构化派生（+ 可检索文本形式）。 */
export function parseBrandAsset(
  content: string,
  mimeType: string,
  assetVersionId: string,
  tenantId: string,
  sourceDigest: string,
): { derivatives: BrandDesignSystemDerivative[]; searchable: KnowledgeDerivative[] } {
  const derivatives: BrandDesignSystemDerivative[] = []
  const searchable: KnowledgeDerivative[] = []

  const isJson = mimeType.includes("json") || /^\s*[\[{]/.test(content)
  if (isJson) {
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(content) as Record<string, unknown>
    } catch {
      json = {}
    }

    // 组件文档：含 components 数组。
    const components = json.components
    if (Array.isArray(components)) {
      for (const c of components) {
        if (typeof c !== "object" || c === null) continue
        const comp = c as Record<string, unknown>
        const componentId = typeof comp.id === "string" ? comp.id : joinPath(["component", String(comp.name ?? "unnamed")])
        const componentName = typeof comp.name === "string" ? comp.name : null
        const derivative: BrandDesignSystemDerivative = {
          derivativeId: `${assetVersionId}-component-${componentId}`,
          assetVersionId,
          tenantId,
          kind: "component",
          tokenPath: null,
          tokenType: null,
          tokenValue: null,
          componentId,
          componentName,
          usageRule: typeof comp.usageRule === "string" ? comp.usageRule : null,
          prohibitionRule: typeof comp.prohibitionRule === "string" ? comp.prohibitionRule : null,
          accessibilityNote: typeof comp.accessibilityNote === "string" ? comp.accessibilityNote : null,
          sourceParagraph: 1,
          sourceDigest,
          version: null,
        }
        derivatives.push(derivative)
        const text = [componentName, derivative.usageRule, derivative.prohibitionRule, derivative.accessibilityNote]
          .filter(Boolean)
          .join(" ")
        searchable.push({
          derivativeId: derivative.derivativeId,
          assetVersionId,
          tenantId,
          kind: "component",
          index: 1,
          text,
          aclVersion: "1.0.0",
          principals: [],
          sensitivity: "internal",
          sourceDigest,
          locator: { type: "component", componentId },
        })
      }
    }

    // Design Token：全量扁平提取（排除 components 键）。
    const tokenJson: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(json)) {
      if (k !== "components") tokenJson[k] = v
    }
    for (const t of extractTokens(tokenJson)) {
      const derivative: BrandDesignSystemDerivative = {
        derivativeId: `${assetVersionId}-token-${t.tokenPath}`,
        assetVersionId,
        tenantId,
        kind: "design_token",
        tokenPath: t.tokenPath,
        tokenType: t.tokenType,
        tokenValue: t.tokenValue,
        componentId: null,
        componentName: null,
        usageRule: null,
        prohibitionRule: null,
        accessibilityNote: null,
        sourceParagraph: 1,
        sourceDigest,
        version: null,
      }
      derivatives.push(derivative)
      searchable.push({
        derivativeId: derivative.derivativeId,
        assetVersionId,
        tenantId,
        kind: "design_token",
        index: 1,
        text: `${t.tokenPath} ${t.tokenValue}`,
        aclVersion: "1.0.0",
        principals: [],
        sensitivity: "internal",
        sourceDigest,
        locator: { type: "design_token", tokenPath: t.tokenPath },
      })
    }
  } else {
    // Markdown 品牌规则文档：按段落提取规则。
    const paragraphs = content
      .split(/\n{2,}|\r\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    paragraphs.forEach((p, i) => {
      const derivative: BrandDesignSystemDerivative = {
        derivativeId: `${assetVersionId}-rule-${i + 1}`,
        assetVersionId,
        tenantId,
        kind: "brand_rule",
        tokenPath: null,
        tokenType: null,
        tokenValue: null,
        componentId: null,
        componentName: null,
        usageRule: p,
        prohibitionRule: p,
        accessibilityNote: null,
        sourceParagraph: i + 1,
        sourceDigest,
        version: null,
      }
      derivatives.push(derivative)
      searchable.push({
        derivativeId: derivative.derivativeId,
        assetVersionId,
        tenantId,
        kind: "brand_rule",
        index: i + 1,
        text: p,
        aclVersion: "1.0.0",
        principals: [],
        sensitivity: "internal",
        sourceDigest,
        locator: { type: "paragraph", paragraph: `${i + 1}` },
      })
    })
  }

  return { derivatives, searchable }
}
