/**
 * Clawhub 技能市场路由服务层（Phase 6 市场化通道）
 *
 * 承载 /api/plugins/clawhub/* 的业务逻辑（API Route 保持薄壳 ≤40 行）：
 *   - list：Runtime listSkills join Skill 表安装状态；Runtime 不可用时降级
 *     DB 已同步清单 + degraded 标记（D4：CLI 冷启动 30-40s 不白屏）
 *   - install：L2 自动化门禁 + 审计 + installClawhubSkill（D6 错误码映射）
 *   - uninstall：审计 + uninstallClawhubSkill（所有权校验 + 被绑定 409）
 */
import { ApiResponse } from "@/lib/server/api-response"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  CLAWHUB_CATEGORY_PREFIX,
  installClawhubSkill,
  uninstallClawhubSkill,
} from "@/lib/server/clawhub-sync"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

/** 市场清单（GET）：Runtime 清单 join DB 安装状态，失败降级 DB 清单 */
export async function handleClawhubList(workspaceId: string): Promise<Response> {
  const startedAt = Date.now()

  const records = await prisma.skill.findMany({
    where: { workspaceId, category: { startsWith: CLAWHUB_CATEGORY_PREFIX } },
    select: { id: true, name: true, description: true, status: true },
  })
  const recordMap = new Map(records.map((r) => [r.name, r]))

  try {
    const list = await createGatewayClient().listSkills()
    const skills = list.skills
      .filter((meta) => !meta.bundled && !meta.disabled && Boolean(meta.name))
      .map((meta) => {
        const record = recordMap.get(meta.name)
        return {
          name: meta.name,
          description: meta.description ?? "",
          emoji: meta.emoji ?? null,
          eligible: meta.eligible,
          source: meta.source ?? null,
          homepage: meta.homepage ?? null,
          blockedByAllowlist: meta.blockedByAllowlist ?? false,
          missing: meta.missing ?? null,
          installed: Boolean(record),
          installStatus: record?.status ?? null,
          skillId: record?.id ?? null,
        }
      })
    return ApiResponse.ok({
      skills,
      degraded: false,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    logger.warn(`[clawhub-market] Runtime 清单不可用，降级为 DB 清单: ${reason}`)
    const skills = records.map((r) => ({
      name: r.name,
      description: r.description,
      emoji: null,
      eligible: true,
      source: null,
      homepage: null,
      blockedByAllowlist: false,
      missing: null,
      installed: true,
      installStatus: r.status,
      skillId: r.id,
    }))
    return ApiResponse.ok({
      skills,
      degraded: true,
      degradedReason: reason,
      durationMs: Date.now() - startedAt,
    })
  }
}

/** 按需安装（POST）：L2 门禁 + 审计 + 安装，失败按语义映射状态码（D6） */
export async function handleClawhubInstall(
  workspaceId: string,
  name: string,
  confirm: boolean
): Promise<Response> {
  const actor = await actorFromSession()

  const gate = await checkAutomationGate({
    automationLevel: "L2",
    riskLevel: "medium",
    confirmed: confirm,
    actionName: `安装 clawhub 技能: ${name}`,
  })
  if (!gate.ok) return gate.response

  const auditEntry = await createAuditEntry({
    actor,
    action: "plugin.clawhub.install",
    targetType: "skill",
    targetId: name,
    detail: `按需安装 clawhub 技能: ${name}`,
    riskLevel: "medium",
    workspaceId,
    automationLevel: "L2",
    triggeredBy: "user",
  })

  try {
    const result = await installClawhubSkill(workspaceId, name)

    if (result.outcome === "created" || result.outcome === "updated") {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `clawhub 技能安装成功（${result.outcome === "created" ? "新增" : "刷新"}）: ${name}`,
      })
      return ApiResponse.ok({
        outcome: result.outcome,
        name,
        skillId: result.skillId ?? null,
      })
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: result.error ?? `安装结果: ${result.outcome}`,
    })
    const status =
      result.outcome === "not_found"
        ? 404
        : result.outcome === "conflict" || result.outcome === "blocked"
          ? 409
          : /timeout|超时/i.test(result.error ?? "")
            ? 504
            : 500
    return ApiResponse.error(result.error ?? `安装失败: ${name}`, status)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : `安装 clawhub 技能失败: ${name}`,
      500
    )
  }
}

/** 卸载（DELETE）：审计 + 卸载；被绑定 409（deleteSkillRecord 软删守卫） */
export async function handleClawhubUninstall(
  workspaceId: string,
  name: string
): Promise<Response> {
  const actor = await actorFromSession()

  const auditEntry = await createAuditEntry({
    actor,
    action: "plugin.clawhub.uninstall",
    targetType: "skill",
    targetId: name,
    detail: `卸载 clawhub 技能: ${name}`,
    riskLevel: "low",
    workspaceId,
    automationLevel: "L2",
    triggeredBy: "user",
  })

  try {
    const result = await uninstallClawhubSkill(workspaceId, name)

    if (result.outcome === "uninstalled") {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `clawhub 技能已卸载（软下线）: ${name}`,
      })
      return ApiResponse.ok({ outcome: result.outcome, name })
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: result.error ?? `卸载结果: ${result.outcome}`,
    })
    const status =
      result.outcome === "not_installed" ? 404 : result.outcome === "conflict" ? 409 : 500
    return ApiResponse.error(result.error ?? `卸载失败: ${name}`, status)
  } catch (error) {
    const msg = error instanceof Error ? error.message : "卸载 clawhub 技能失败"
    // 技能被智能体引用 → 409 冲突（deleteSkillRecord 守卫）
    const status = /正在被|解除绑定/.test(msg) ? 409 : 500
    return ApiResponse.error(msg, status)
  }
}
