/**
 * PR-4 — ResearchReportProfile Pack Source（Industry Pack 数据接入层）
 *
 * 实现 hermes-kernel/src/research/profile-registry.ts 的 PackProfileSource 接口，
 * 让 resolveResearchReportProfile 能读取当前 workspace 已安装 active pack 的 profiles/。
 *
 * 本文件在 apps/web/src/lib/server/，允许使用 prisma + @hermesclaw/industry-pack-sdk。
 */

import { prisma } from "@/lib/prisma"
import { loadIndustryResearchProfiles } from "@hermesclaw/industry-pack-sdk"
import type { PackProfileSource } from "@hermesclaw/hermes-kernel"
import {
  ResearchReportProfileSchema,
  type ResearchReportProfile,
} from "@hermesclaw/event-contracts"

export interface PackSourceDeps {
  prisma?: typeof prisma
}

/**
 * 创建 PackProfileSource 实例
 *
 *  - listActivePacks：查询 prisma.industryPackInstallation status='installed'
 *  - loadPackProfiles：调用 SDK loadIndustryResearchProfiles(packId)，并用 zod 二次校验
 */
export function createResearchProfilePackSource(
  deps: PackSourceDeps = {},
): PackProfileSource {
  const p = deps.prisma ?? prisma
  return {
    listActivePacks: async ({ workspaceId }) => {
      const rows = await p.industryPackInstallation.findMany({
        where: { workspaceId, status: "installed" },
        orderBy: { createdAt: "desc" },
      })
      // 去重：同一 packId 只取最新版本
      const seen = new Map<string, string>()
      for (const row of rows) {
        if (!seen.has(row.packId)) {
          seen.set(row.packId, row.packVersion)
        }
      }
      return Array.from(seen.entries()).map(([packId, packVersion]) => ({
        packId,
        packVersion,
      }))
    },

    loadPackProfiles: async ({ packId }) => {
      const rawProfiles = loadIndustryResearchProfiles(packId)
      const valid: ResearchReportProfile[] = []
      for (const raw of rawProfiles) {
        const parsed = ResearchReportProfileSchema.safeParse(raw)
        if (parsed.success) {
          valid.push(parsed.data)
        } else {
          console.error(`Pack ${packId} profile schema invalid:`, parsed.error.issues)
        }
      }
      return valid
    },
  }
}
