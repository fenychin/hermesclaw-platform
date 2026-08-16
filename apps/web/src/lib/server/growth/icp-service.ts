/**
 * Growth Pack ICP 服务（CC-3）——ICP 画像 CRUD，全部写审计
 *
 * 域：apps/web 集成层（复用 Prisma + writeAuditLog；业务校验用 SDK IcpProfileSchema）
 * 多租户隔离：所有查询/写入强制 workspaceId 过滤（cross-tenant 测试覆盖）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import { IcpProfileSchema } from "@hermesclaw/industry-pack-sdk"

const IcpCreateInputSchema = IcpProfileSchema.omit({ id: true, workspaceId: true, createdAt: true, updatedAt: true })
const IcpUpdateInputSchema = IcpProfileSchema.partial().omit({ id: true, workspaceId: true, createdAt: true, updatedAt: true })

export async function listIcpProfiles(workspaceId: string) {
  return prisma.icpProfile.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" } })
}

export async function getIcpProfile(workspaceId: string, id: string) {
  return prisma.icpProfile.findFirst({ where: { id, workspaceId } })
}

export async function createIcpProfile(
  workspaceId: string,
  actor: string,
  input: unknown,
) {
  const validated = IcpCreateInputSchema.parse(input)
  const id = `icp-${crypto.randomUUID()}`
  const created = await prisma.icpProfile.create({
    data: { id, workspaceId, ...validated },
  })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_ICP_CREATE,
    targetType: "icp-profile",
    targetId: id,
    detail: `创建 ICP 画像「${created.name}」`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { industry: created.industry },
  })
  return created
}

export async function updateIcpProfile(
  workspaceId: string,
  actor: string,
  id: string,
  input: unknown,
) {
  const existing = await getIcpProfile(workspaceId, id)
  if (!existing) return null
  const validated = IcpUpdateInputSchema.parse(input)
  const updated = await prisma.icpProfile.update({
    where: { id },
    data: validated,
  })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_ICP_UPDATE,
    targetType: "icp-profile",
    targetId: id,
    detail: `更新 ICP 画像「${updated.name}」`,
    riskLevel: "low",
    workspaceId,
  })
  return updated
}

export async function deleteIcpProfile(
  workspaceId: string,
  actor: string,
  id: string,
) {
  const existing = await getIcpProfile(workspaceId, id)
  if (!existing) return null
  await prisma.icpProfile.delete({ where: { id } })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_ICP_DELETE,
    targetType: "icp-profile",
    targetId: id,
    detail: `删除 ICP 画像「${existing.name}」`,
    riskLevel: "medium",
    workspaceId,
  })
  return existing
}
