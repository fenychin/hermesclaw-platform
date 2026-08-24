// P5-6 调研：找出从 @hermesclaw/industry-pack-sdk import growth 符号的所有消费方
const fs = require("fs")
const path = require("path")

const root = "d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src"
const syms = [
  "IcpProfile", "ComplianceProfile", "SequenceTemplate", "ProspectAssessment", "OutreachDraft",
  "PersonaProfile", "VoiceProfile", "BrandKit", "RenderProfile", "ReferenceAnalysis", "VideoScript",
  "ShotCandidate", "ShotSelection", "VoiceTrack", "MasterVideo", "CoverImage", "PerformanceSnapshot",
  "validateProspectImport", "dedupeProspects", "scoreAgainstIcp", "checkSuppression",
  "generateOutreachDraft", "computeDraftDiff", "checkProhibitedClaims", "generateIpScript",
  "validateReferenceLicense", "buildReferenceAnalysis", "checkVoiceConsent", "checkVoiceQuality",
  "checkBudget", "resolveShotFailure", "computeMasterDuration", "buildFfmpegParams",
  "checkDistributionMode", "summarizePerformance", "evaluateAgainstBaseline", "suggestNextTopic",
  "detectDegradation", "normalizeHotReference", "OutboundCampaignInput", "ContentFactoryInput",
  "ProspectRaw", "ProspectImportInput", "MAX_PROSPECT_IMPORT", "APPROVED_PROSPECT_SOURCES",
  "normalizeProspectKey", "minimizeProspectFields", "MINIMIZED_PROSPECT_FIELDS",
  "computeOriginalityCheck", "DISTRIBUTION_PLATFORMS", "HOT_REFERENCE_PLATFORMS", "HOT_REFERENCE_REGIONS",
  "parseCount", "parseVideoIdFromUrl", "computeTrendScore", "GrowthIndustrySchemas",
  "GROWTH_SCHEMA_COUNT", "PROHIBITED_CLAIMS", "HotReference", "NormalizedHotReference",
]

function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    const st = fs.statSync(p)
    if (st.isDirectory()) {
      if (f === "generated" || f === "node_modules") continue
      walk(p)
    } else if (/\.(ts|tsx)$/.test(f)) {
      const c = fs.readFileSync(p, "utf8")
      if (!c.includes("@hermesclaw/industry-pack-sdk")) continue
      const hits = syms.filter((s) => new RegExp("\\b" + s + "\\b").test(c))
      if (hits.length) console.log(p.replace(root + "/", "") + " :: " + hits.join(","))
    }
  }
}
walk(root)
console.log("--- done ---")
