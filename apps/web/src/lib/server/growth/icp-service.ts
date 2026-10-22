/**
 * Growth Pack ICP 服务（CC-3）——ICP 画像 CRUD，全部写审计
 *
 * 域：apps/web 集成层（复用 Prisma + writeAuditLog；业务校验用行业包 IcpProfileSchema）
 * 多租户隔离：所有查询/写入强制 workspaceId 过滤（cross-tenant 测试覆盖）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthSchemas } from "./pack-modules"

/**
 * 派生输入 schema 原为编译期初始化（IcpProfileSchema.omit/.partial().omit）；
 * P6-2 行业包动态化后改为惰性构建：首次调用时加载 schemas 模块派生并缓存。
 */
let derivedSchemas: {
  IcpCreateInputSchema: Awaited<ReturnType<typeof loadGrowthSchemas>>["IcpProfileSchema"]
  IcpUpdateInputSchema: Awaited<ReturnType<typeof loadGrowthSchemas>>["IcpProfileSchema"]
} | undefined

async function getIcpSchemas() {
  if (!derivedSchemas) {
    const schemas = await loadGrowthSchemas()
    const IcpProfileSchema = schemas.IcpProfileSchema
    derivedSchemas = {
      IcpCreateInputSchema: IcpProfileSchema.omit({ id: true, workspaceId: true, createdAt: true, updatedAt: true }),
      IcpUpdateInputSchema: IcpProfileSchema.partial().omit({ id: true, workspaceId: true, createdAt: true, updatedAt: true }),
    }
  }
  return derivedSchemas
}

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
  const { IcpCreateInputSchema } = await getIcpSchemas()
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
  const { IcpUpdateInputSchema } = await getIcpSchemas()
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
