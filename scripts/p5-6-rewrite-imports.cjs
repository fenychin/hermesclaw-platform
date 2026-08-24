/**
 * P5-6 工具（v2）：全目录扫描 web 源码，把 @hermesclaw/industry-pack-sdk
 * import 中的 growth 符号自动拆分到 @foreign-trade/growth-{schemas,logic,content}
 *
 * 用法：node scripts/p5-6-rewrite-imports.cjs          （执行改写）
 *       node scripts/p5-6-rewrite-imports.cjs --dry   （仅打印计划）
 */
const fs = require("fs")
const path = require("path")

const DRY = process.argv.includes("--dry")
const ROOT = "d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src"

const GROWTH_SCHEMAS = new Set([
  "IcpProfile", "ComplianceProfile", "SequenceTemplate", "Prospect", "ProspectAssessment",
  "OutreachDraft", "PersonaProfile", "VoiceProfile", "BrandKit", "RenderProfile",
  "ReferenceAnalysis", "VideoScript", "ShotCandidate", "ShotSelection", "VoiceTrack",
  "MasterVideo", "CoverImage", "PerformanceSnapshot", "OutboundCampaignInput",
  "ContentFactoryInput", "GrowthIndustrySchemas", "GROWTH_SCHEMA_COUNT",
  "IcpProfileSchema", "ComplianceProfileSchema", "SequenceTemplateSchema", "ProspectSchema",
  "ProspectAssessmentSchema", "OutreachDraftSchema", "PersonaProfileSchema", "VoiceProfileSchema",
  "BrandKitSchema", "RenderProfileSchema", "ReferenceAnalysisSchema", "VideoScriptSchema",
  "ShotCandidateSchema", "ShotSelectionSchema", "VoiceTrackSchema", "MasterVideoSchema",
  "CoverImageSchema", "PerformanceSnapshotSchema", "OutboundCampaignInputSchema",
  "ContentFactoryInputSchema",
])
const GROWTH_LOGIC = new Set([
  "MAX_PROSPECT_IMPORT", "APPROVED_PROSPECT_SOURCES", "ProspectRawSchema",
  "ProspectImportInputSchema", "validateProspectImport", "normalizeProspectKey",
  "dedupeProspects", "minimizeProspectFields", "MINIMIZED_PROSPECT_FIELDS", "scoreAgainstIcp",
  "checkSuppression", "generateOutreachDraft", "computeDraftDiff", "ApprovedProspectSource",
  "ProspectRaw", "ProspectImportInput", "ImportValidationResult", "IcpScoringContext",
  "ExplainableScore", "OutreachDraftInput", "OutreachDraftResult",
])
const GROWTH_CONTENT = new Set([
  "PROHIBITED_CLAIMS", "checkProhibitedClaims", "generateIpScript", "validateReferenceLicense",
  "computeOriginalityCheck", "buildReferenceAnalysis", "checkVoiceConsent", "checkVoiceQuality",
  "checkBudget", "resolveShotFailure", "computeMasterDuration", "buildFfmpegParams",
  "checkDistributionMode", "DISTRIBUTION_PLATFORMS", "summarizePerformance",
  "evaluateAgainstBaseline", "suggestNextTopic", "detectDegradation", "HOT_REFERENCE_PLATFORMS",
  "HOT_REFERENCE_REGIONS", "parseCount", "parseVideoIdFromUrl", "computeTrendScore",
  "normalizeHotReference", "ProhibitedClaimCheck", "IpScriptInput", "IpScriptResult",
  "ShotDefinition", "ReferenceIngestInput", "DeconstructResult", "VoiceConsentCheck",
  "QualityCheck", "BudgetCheck", "ShotFailureDecision", "FfmpegComposeInput",
  "DistributionPlatform", "DistributionMode", "DistributionModeCheck", "PerformanceMetric",
  "PerformanceSummary", "EvaluationVerdict", "AttributionDimension", "DegradationSignal",
  "HotReferencePlatform", "HotReferenceRaw", "NormalizedHotReference", "HotReferenceNormalizeResult",
])

const IMPORT_RE = /import(\s+type)?\s*\{([^}]*)\}\s*from\s*["']@hermesclaw\/industry-pack-sdk["'](\s*;?)/g

function classify(name) {
  if (GROWTH_SCHEMAS.has(name)) return "schemas"
  if (GROWTH_LOGIC.has(name)) return "logic"
  if (GROWTH_CONTENT.has(name)) return "content"
  return "sdk"
}

let changed = 0
function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    const st = fs.statSync(p)
    if (st.isDirectory()) {
      if (f === "node_modules" || f === "generated" || f === ".next") continue
      walk(p)
    } else if (/\.(ts|tsx)$/.test(f)) {
      let src = fs.readFileSync(p, "utf8")
      if (!src.includes("@hermesclaw/industry-pack-sdk")) continue
      const buckets = { sdk: [], schemas: [], logic: [], content: [] }
      let matched = false
      const newSrc = src.replace(IMPORT_RE, (_m, typeKw, symbols, semi) => {
        matched = true
        const wholeTypeOnly = Boolean(typeKw)
        for (let raw of symbols.split(",")) {
          const s = raw.trim()
          if (!s) continue
          let isType = wholeTypeOnly
          let name = s
          if (name.startsWith("type ")) { isType = true; name = name.slice(5).trim() }
          const aliasMatch = name.match(/^(\w+)\s+as\s+(\w+)$/)
          const base = aliasMatch ? aliasMatch[1] : name
          const bucket = classify(base)
          buckets[bucket].push(isType ? { name, type: true } : { name, type: false })
        }
        const lines = []
        if (buckets.sdk.length) {
          const kw = wholeTypeOnly ? "import type" : "import"
          lines.push(`${kw} { ${buckets.sdk.map((x) => x.name).join(", ")} } from "@hermesclaw/industry-pack-sdk"`)
        }
        const fmtGrowth = (list, from) => {
          if (!list.length) return
          const names = list.map((x) => (x.type ? `type ${x.name}` : x.name))
          lines.push(`import { ${names.join(", ")} } from "${from}"`)
        }
        fmtGrowth(buckets.schemas, "@foreign-trade/growth-schemas")
        fmtGrowth(buckets.logic, "@foreign-trade/growth-logic")
        fmtGrowth(buckets.content, "@foreign-trade/growth-content")
        return lines.join("\n") + (semi || "")
      })
      if (!matched) return
      const growthCount = buckets.schemas.length + buckets.logic.length + buckets.content.length
      if (growthCount === 0) return
      changed++
      console.log(`${DRY ? "[dry] " : ""}REWRITE ${p.replace(ROOT + "/", "")}  (schemas:${buckets.schemas.length} logic:${buckets.logic.length} content:${buckets.content.length})`)
      if (!DRY) fs.writeFileSync(p, newSrc, "utf8")
    }
  }
}
walk(ROOT)
console.log(`--- done: ${changed} file(s) ${DRY ? "planned" : "rewritten"} ---`)
