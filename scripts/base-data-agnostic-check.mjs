#!/usr/bin/env node
/**
 * 底座数据行业无关性检查（check:base-data）
 *
 * 目标：底座自身的数据（seed/演示/编队/市场映射）不得包含具体行业业务数据。
 * 行业数据只能存在于 industry-packs/**，通过包安装写入数据库。
 *
 * 扫描范围（运行时/演示数据源）：
 *   - prisma/seed*.ts（seed 数据）
 *   - apps/web/src/lib/fleet/fleet-blueprint.ts（演示编队）
 *   - apps/web/src/lib/compass/country-industry-const.ts（通用行业映射数据）
 *
 * 用法：node scripts/base-data-agnostic-check.mjs [--report]
 */
import { readFileSync, existsSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const REPORT_ONLY = process.argv.includes("--report")
const FILES = [
  "prisma/seed.ts",
  "prisma/seed-data.ts",
  "prisma/seed-llm-gateway.ts",
  "apps/web/src/lib/fleet/fleet-blueprint.ts",
  "apps/web/src/lib/compass/country-industry-const.ts",
  "apps/web/src/app/(auth)/onboarding/page.tsx",
  "apps/web/src/app/layout.tsx",
  "apps/web/src/components/agents/AgentCreationWizard.tsx",
  "apps/web/src/components/brain/agents/NewAgentDialog.tsx",
  "apps/web/src/components/brain/agents/AgentListClient.tsx",
  "apps/web/src/components/brain/agents/AutomationLevelBadge.tsx",
  "apps/web/src/components/common/connector-card.tsx",
  "apps/web/src/components/pages/new/quick-workflow-form.tsx",
  "apps/web/src/components/pages/new/quick-cards.tsx",
  "apps/web/src/components/pages/new/conversation-area.tsx",
  "apps/web/src/components/pages/new/command-box.tsx",
  "apps/web/src/components/pages/new/industry-pack-badge.tsx",
  "apps/web/src/components/pages/new/industry-pack-reminder.tsx",
  "apps/web/src/components/pages/new/suggestion-panel.tsx",
  "apps/web/src/components/pages/new/search-detect.ts",
  "apps/web/src/app/workspace/chat/page-client.tsx",
  "apps/web/src/app/mobile/approvals/page.tsx",
  "apps/web/src/app/brain/connectors/page.tsx",
  "apps/web/src/app/brain/knowledge/page.tsx",
  "apps/web/src/app/brain/kpi/page.tsx",
  "apps/web/src/app/(workspace)/industry-packs/page.tsx",
  "apps/web/src/app/(workspace)/dashboard/dashboard-client.tsx",
  "apps/web/src/app/(workspace)/projects/_components/new-project-dialog.tsx",
  "apps/web/src/app/(workspace)/projects/page-client.tsx",
  "apps/web/src/app/(workspace)/projects/_data/types.ts",
  "apps/web/src/app/(workspace)/settings/settings-page-client.tsx",
  "apps/web/src/app/(workspace)/settings/industry-packs/page.tsx",
  "apps/web/src/app/api/agents/wizard/analyze/route.ts",
  "apps/web/src/app/api/agents/wizard/preview/route.ts",
  "apps/web/src/lib/fleet/pilot-presets.ts",
  "apps/web/src/types/dashboard.ts",
]
const PATTERNS = [
  /外贸/g,
  /foreign[_-]?trade/gi,
  /询盘/g,
  /报价/g,
  /汇率/g,
  /海关/g,
  /跨境/g,
  /\binquiry\b/gi,
  /\bquotation\b/gi,
  /exchange[_-]?rate/gi,
  /\bFOB\b/g,
  /\bCIF\b/g,
  /incoterm/gi,
]

const hits = []
for (const rel of FILES) {
  const abs = resolve(ROOT, rel)
  if (!existsSync(abs)) continue
  const lines = readFileSync(abs, "utf8").split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const re of PATTERNS) {
      re.lastIndex = 0
      if (re.test(line)) {
        hits.push({ file: rel, line: i + 1, text: line.trim().slice(0, 140) })
        break
      }
    }
  })
}

if (hits.length === 0) {
  console.log(`✅ check:base-data 通过（${FILES.length} 个数据源，0 处行业业务数据）`)
  process.exit(0)
}
console.error(`❌ check:base-data 失败：${hits.length} 处行业数据残留在底座`)
for (const h of hits) console.error(`  ${h.file}:${h.line}  ${h.text}`)
if (!REPORT_ONLY) {
  console.error("修复：移到 industry-packs/<packId>/ 或改为行业无关表达（见 docs/orrix/data-policy.md）")
  process.exit(1)
}
