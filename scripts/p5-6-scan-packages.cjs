// P5-6 调研：packages 下（除 industry-pack-sdk 自身）是否引用 growth 符号
const fs = require("fs")
const path = require("path")

const root = "d:/Users/frankfeny/Desktop/HermesClaw-v3/packages"
const syms = [
  "IcpProfile", "ComplianceProfile", "SequenceTemplate", "ProspectAssessment", "OutreachDraft",
  "PersonaProfile", "VoiceProfile", "BrandKit", "RenderProfile", "ReferenceAnalysis", "VideoScript",
  "ShotCandidate", "ShotSelection", "VoiceTrack", "MasterVideo", "CoverImage", "PerformanceSnapshot",
  "validateProspectImport", "dedupeProspects", "scoreAgainstIcp", "checkSuppression",
  "generateOutreachDraft", "computeDraftDiff", "checkProhibitedClaims", "generateIpScript",
  "validateReferenceLicense", "buildReferenceAnalysis", "checkVoiceConsent", "checkBudget",
  "resolveShotFailure", "computeMasterDuration", "buildFfmpegParams", "checkDistributionMode",
  "summarizePerformance", "evaluateAgainstBaseline", "suggestNextTopic", "detectDegradation",
  "normalizeHotReference", "OutboundCampaignInput", "ContentFactoryInput", "ProspectRaw",
  "MAX_PROSPECT_IMPORT", "APPROVED_PROSPECT_SOURCES", "normalizeProspectKey", "GrowthIndustrySchemas",
  "GROWTH_SCHEMA_COUNT", "PROHIBITED_CLAIMS", "HOT_REFERENCE_PLATFORMS", "growth-schemas",
  "growth-logic", "growth-content",
]

function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    const st = fs.statSync(p)
    if (st.isDirectory()) {
      if (f === "node_modules" || f === "dist") continue
      walk(p)
    } else if (/\.ts$/.test(f)) {
      const c = fs.readFileSync(p, "utf8")
      const hits = syms.filter((s) => new RegExp("\\b" + s + "\\b").test(c))
      if (hits.length) console.log(p.replace(root + "/", "") + " :: " + hits.join(","))
    }
  }
}
walk(root)
console.log("--- done ---")
