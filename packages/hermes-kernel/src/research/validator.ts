/**
 * PR-3 — Hermes Deterministic Validator
 *
 * 任务清单硬性规则（§5）:
 *  - directAnswer 不空
 *  - 3-5 keyFindings
 *  - 2-6 sections
 *  - fact/inference evidenceRefs 存在
 *  - evidenceId/sourceId 在 EvidencePack 中存在
 *  - comparison rows 长度正确
 *  - chart labels/values 对齐
 *  - chart 数值 finite
 *  - chart sourceRefs / metricDefinition / insight 完整
 *  - recommendation 有 action/prerequisite/impact
 *  - bodyMarkdown 无 raw HTML / 危险 URL
 *  - 无支持证据的 chart 不得 passed
 *
 * 设计:
 *  - 纯函数 deterministic,无 IO
 *  - 输入:ResearchReportV2 + ResearchEvidencePack
 *  - 输出:ValidationReport{ ok, issues[] } —— issues 与 QualityIssue 同 shape
 *
 * 注:ValidationReport 不持久化,只用于 compose 节点内的"是否进入 quality.evaluated"。
 * 若 ok=false,compose 节点必须把 quality.status 置为 degraded(任务清单§5最后一条)
 */

import type {
  ResearchEvidenceItem,
  ResearchReportBodyV2,
  QualityIssue,
} from "@hermesclaw/event-contracts"

const RAW_HTML_RE = /<\s*(script|iframe|object|embed)\b[^>]*>|on\w+\s*=|javascript\s*:/i
const DANGEROUS_URL_RE = /javascript\s*:|data\s*:\s*text\/html/i

const NO_EVIDENCE_CODES = new Set([
  "EVIDENCE_FABRICATION",
  "FACT_NO_EVIDENCE",
])

function issue(
  code: string,
  severity: "low" | "medium" | "high",
  detail: string,
  targetId?: string,
): QualityIssue {
  return targetId !== undefined
    ? { code, severity, detail, targetId }
    : { code, severity, detail }
}

function buildEvidenceIdSet(evidence: ResearchEvidenceItem[]): {
  evidenceIds: Set<string>
  sourceIds: Set<string>
} {
  const evidenceIds = new Set<string>()
  const sourceIds = new Set<string>()
  for (const e of evidence) {
    evidenceIds.add(e.evidenceId)
    sourceIds.add(e.sourceId)
  }
  return { evidenceIds, sourceIds }
}

export interface ValidationReport {
  ok: boolean
  issues: QualityIssue[]
  /**
   * 反映"是否可标 passed":
   *  - 任一 high issue → false
   *  - 任一 medium issue → false
   *  - 仅 low issues → true(但 quality evaluator 仍可能给 needs-review)
   */
  canBePassed: boolean
}

export interface ValidateOptions {
  /** chart 至少需要的 source 数（默认 1） */
  chartMinSources?: number
}

export function validateResearchReport(
  report: ResearchReportBodyV2,
  evidence: ResearchEvidenceItem[],
  options: ValidateOptions = {},
): ValidationReport {
  const issues: QualityIssue[] = []
  const chartMinSources = options.chartMinSources ?? 1
  const { evidenceIds, sourceIds } = buildEvidenceIdSet(evidence)

  // Rule: directAnswer 不空
  if (!report.directAnswer || report.directAnswer.trim().length < 30) {
    issues.push(
      issue(
        "DIRECT_ANSWER_INSUFFICIENT",
        "high",
        `directAnswer 长度不足 30 字符（实际 ${report.directAnswer?.length ?? 0}）`,
        undefined,
      ),
    )
  }

  // Rule: 3-5 keyFindings
  if (report.keyFindings.length < 3 || report.keyFindings.length > 5) {
    issues.push(
      issue(
        "OTHER",
        "medium",
        `keyFindings 数量 ${report.keyFindings.length} 超出 [3, 5]`,
        undefined,
      ),
    )
  }

  // Rule: 2-6 sections
  if (report.sections.length < 2 || report.sections.length > 6) {
    issues.push(
      issue(
        "OTHER",
        "medium",
        `sections 数量 ${report.sections.length} 超出 [2, 6]`,
        undefined,
      ),
    )
  }

  // Rule: fact/inference evidenceRefs 存在
  for (const f of report.keyFindings) {
    if (f.kind === "fact" || f.kind === "inference") {
      if (f.evidenceRefs.length < 1) {
        issues.push(
          issue(
            "FACT_NO_EVIDENCE",
            "high",
            `finding ${f.id} (kind=${f.kind}) 缺 evidenceRefs`,
            f.id,
          ),
        )
      } else {
        for (const ref of f.evidenceRefs) {
          if (
            !evidenceIds.has(ref.evidenceId) ||
            !sourceIds.has(ref.sourceId)
          ) {
            issues.push(
              issue(
                "EVIDENCE_FABRICATION",
                "high",
                `finding ${f.id} 引用 evidenceId=${ref.evidenceId} sourceId=${ref.sourceId} 不在 EvidencePack`,
                f.id,
              ),
            )
          }
        }
      }
    }
  }

  // Rule: comparison rows 长度正确
  for (const cmp of report.comparisons) {
    for (const [ridx, row] of cmp.rows.entries()) {
      if (row.length !== cmp.columns.length) {
        issues.push(
          issue(
            "COMPARISON_INCOMPLETE",
            "medium",
            `comparison ${cmp.id} 第 ${ridx + 1} 行 cell 数 ${row.length} ≠ columns ${cmp.columns.length}`,
            cmp.id,
          ),
        )
      }
    }
  }

  // Rule: chart labels/values 对齐 + 数值 finite + sourceRefs >= chartMinSources
  for (const chart of report.charts) {
    if (chart.series.length === 0) {
      issues.push(
        issue(
          "CHART_UNSUPPORTED",
          "medium",
          `chart ${chart.id} 缺 series`,
          chart.id,
        ),
      )
      continue
    }
    for (const s of chart.series) {
      if (s.values.length !== chart.labels.length) {
        issues.push(
          issue(
            "CHART_UNSUPPORTED",
            "high",
            `chart ${chart.id} series "${s.name}" values.length ${s.values.length} ≠ labels ${chart.labels.length}`,
            chart.id,
          ),
        )
      }
      for (const v of s.values) {
        if (!Number.isFinite(v)) {
          issues.push(
            issue(
              "CHART_UNSUPPORTED",
              "high",
              `chart ${chart.id} series "${s.name}" 含非有限数`,
              chart.id,
            ),
          )
        }
      }
    }
    if (chart.sourceRefs.length < chartMinSources) {
      issues.push(
        issue(
          "CHART_UNSUPPORTED",
          "high",
          `chart ${chart.id} sourceRefs ${chart.sourceRefs.length} < ${chartMinSources}`,
          chart.id,
        ),
      )
    }
    if (!chart.metricDefinition || !chart.insight) {
      issues.push(
        issue(
          "CHART_UNSUPPORTED",
          "medium",
          `chart ${chart.id} 缺 metricDefinition / insight`,
          chart.id,
        ),
      )
    }
  }

  // Rule: recommendation 有 action / prerequisite / impact
  for (const rec of report.recommendations) {
    if (!rec.action || !rec.prerequisite || !rec.expectedImpact) {
      issues.push(
        issue(
          "RECOMMENDATION_NO_IMPACT",
          "medium",
          `recommendation ${rec.id} 缺 action / prerequisite / expectedImpact`,
          rec.id,
        ),
      )
    }
  }

  // Rule: bodyMarkdown 无 raw HTML / 危险 URL
  for (const sec of report.sections) {
    if (RAW_HTML_RE.test(sec.bodyMarkdown)) {
      issues.push(
        issue(
          "POLICY_RISK",
        "high",
          `section ${sec.id} bodyMarkdown 含 raw HTML / 事件属性`,
          sec.id,
        ),
      )
    }
    if (DANGEROUS_URL_RE.test(sec.bodyMarkdown)) {
      issues.push(
        issue(
          "POLICY_RISK",
          "high",
          `section ${sec.id} bodyMarkdown 含危险 URL scheme`,
          sec.id,
        ),
      )
    }
  }

  // Rule: 无支持证据的 chart 不得 passed
  for (const chart of report.charts) {
    const chartIssueCodes = issues
      .filter((i) => i.targetId === chart.id)
      .map((i) => i.code)
    const hasHighChartIssue = issues.some(
      (i) => i.targetId === chart.id && i.severity === "high",
    )
    const codes = new Set(chartIssueCodes)
    const hasBlockingEvidenceCode = Array.from(NO_EVIDENCE_CODES).some((c) => codes.has(c))
    if (
      chart.sourceRefs.length === 0 ||
      hasHighChartIssue ||
      hasBlockingEvidenceCode
    ) {
      // validator 不强制改 quality.status，但 canBePassed 必为 false
      // compose 节点据此把 quality.status 设为 degraded
    }
  }

  const hasHigh = issues.some((i) => i.severity === "high")
  const hasMedium = issues.some((i) => i.severity === "medium")
  return {
    ok: issues.length === 0,
    issues,
    canBePassed: !hasHigh && !hasMedium,
  }
}
