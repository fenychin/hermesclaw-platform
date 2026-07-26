/**
 * @hermesclaw/hermes-kernel — Memory CRUD + 版本化
 *
 * 三域归属：Hermes Control Kernel
 *
 * 从 apps/web/src/lib/server/memory-service.ts 的 MemoryService 下沉而来，
 * 剥离 audit 日志（writeAuditLog）与 trace 编排（withTraceStep），仅保留纯 CRUD + KCL 版本化逻辑。
 * apps/web 包装层负责在调用前后追加审计与 trace。
 *
 * 设计约定：
 *   - 依赖注入：所有 Prisma 操作函数首参为 prisma（kernel 不持有 Prisma 依赖）
 *   - 不写 AuditLog（属 apps/web 编排层职责）
 *   - 不调用 withTraceStep（属 apps/web 编排层职责）
 *   - crypto.randomUUID() 为运行时全局可用（kernel 已有此约定）
 */

import type { CreateMemoryInput, UpdateMemoryInput } from "./types"

/**
 * 是否需要版本化快照
 * —— 仅限制 mid 或 long 类型的记忆发生了内容性更改（content / summary / confidence）
 *
 * 纯函数，无任何外部依赖。
 */
export function shouldVersion(
  type: string,
  changes: { content?: unknown; summary?: unknown; confidence?: unknown },
): boolean {
  if (type !== "mid" && type !== "long") return false
  return (
    changes.content !== undefined ||
    changes.summary !== undefined ||
    changes.confidence !== undefined
  )
}

/**
 * 创建记忆
 * —— 写入 Memory 的同时在同一事务中原子写入 MemoryRevision 初始快照 (version = 1)
 *
 * 注意：kernel 版本不写 AuditLog，apps/web 包装层负责在调用成功后追加审计。
 *
 * @param prisma      Prisma client（依赖注入）
 * @param workspaceId 当前 workspace
 * @param input       创建入参
 * @param actor       操作者
 */
export async function createMemory(
  prisma: any,
  workspaceId: string,
  input: CreateMemoryInput,
  actor: string,
): Promise<any> {
  const memory = await prisma.$transaction(async (tx: any) => {
    const memoryId = crypto.randomUUID()
    const tagsJson = JSON.stringify(input.tags || [])

    const newMemory = await tx.memory.create({
      data: {
        id: memoryId,
        workspaceId,
        type: input.type,
        content: input.content,
        summary: input.summary,
        source: input.source,
        relatedProject: input.relatedProject ?? null,
        relatedAgent: input.relatedAgent ?? null,
        confidence: input.confidence ?? 0.8,
        frozen: input.frozen ?? false,
        tags: tagsJson,
        projectId: input.projectId ?? null,
        version: 1,
        status: "active",
      },
    })

    // 强制写入首条修订快照作为初始版本
    await tx.memoryRevision.create({
      data: {
        workspaceId,
        memoryId: newMemory.id,
        version: 1,
        content: newMemory.content,
        summary: newMemory.summary,
        confidence: newMemory.confidence,
        editedBy: actor,
        reason: "初始创建",
        proposalId: input.proposalId ?? null,
      },
    })

    return newMemory
  })

  return memory
}

/**
 * 更新记忆
 * —— 针对 mid/long 级别的记忆，如果发生了内容变更，在同一个事务中先写入修订快照，再累加 version 并保存最新值
 *
 * 注意：kernel 版本不写 AuditLog，apps/web 包装层负责在调用成功后追加审计。
 *
 * @param prisma      Prisma client（依赖注入）
 * @param workspaceId 当前 workspace（用于归属校验）
 * @param id          记忆 ID
 * @param input       更新入参
 * @param actor       操作者
 */
export async function updateMemory(
  prisma: any,
  workspaceId: string,
  id: string,
  input: UpdateMemoryInput,
  actor: string,
): Promise<any> {
  const updated = await prisma.$transaction(async (tx: any) => {
    const existing = await tx.memory.findUnique({
      where: { id },
    })

    if (!existing) {
      throw new Error("Memory not found")
    }

    if (existing.workspaceId !== workspaceId) {
      throw new Error("Unauthorized workspace access to this memory")
    }

    const nextData: Record<string, unknown> = {}

    if (input.type !== undefined) nextData.type = input.type
    if (input.content !== undefined) nextData.content = input.content
    if (input.summary !== undefined) nextData.summary = input.summary
    if (input.source !== undefined) nextData.source = input.source
    if (input.relatedProject !== undefined) nextData.relatedProject = input.relatedProject
    if (input.relatedAgent !== undefined) nextData.relatedAgent = input.relatedAgent
    if (input.confidence !== undefined) nextData.confidence = input.confidence
    if (input.frozen !== undefined) nextData.frozen = input.frozen
    if (input.projectId !== undefined) nextData.projectId = input.projectId
    if (input.tags !== undefined) nextData.tags = JSON.stringify(input.tags)

    // 校验并执行版本化逻辑
    if (shouldVersion(existing.type, nextData)) {
      // 先为当前未修改前的数据版本拍摄快照写入 MemoryRevision
      await tx.memoryRevision.create({
        data: {
          workspaceId,
          memoryId: existing.id,
          version: existing.version,
          content: existing.content,
          summary: existing.summary,
          confidence: existing.confidence,
          editedBy: actor,
          reason: input.reason ?? "更新记忆内容",
          proposalId: input.proposalId ?? null,
        },
      })
      // version 属性自增 +1
      nextData.version = existing.version + 1
    }

    const updatedMemory = await tx.memory.update({
      where: { id },
      data: nextData,
    })

    return updatedMemory
  })

  return updated
}

/**
 * 删除记忆
 * —— 校验 workspace 归属后物理删除（连带级联删除修订记录由 schema 保证）
 *
 * 注意：kernel 版本不写 AuditLog，apps/web 包装层负责在调用成功后追加审计。
 *       返回被删除的 memory 对象，供 apps/web 包装层写入 audit log（type/summary 等字段）。
 *
 * @param prisma      Prisma client（依赖注入）
 * @param workspaceId 当前 workspace（用于归属校验）
 * @param id          记忆 ID
 * @param actor       操作者（kernel 当前不使用，但保留签名以便 apps/web 包装层透传与未来扩展）
 * @returns 被删除的 memory 对象（含 type/summary 等字段，供 apps/web 写审计）
 */
export async function deleteMemory(
  prisma: any,
  workspaceId: string,
  id: string,
  _actor?: string,
): Promise<any> {
  const deleted = await prisma.$transaction(async (tx: any) => {
    const existing = await tx.memory.findUnique({ where: { id } })
    if (!existing) {
      throw new Error("Memory not found")
    }
    if (existing.workspaceId !== workspaceId) {
      throw new Error("Unauthorized workspace access to this memory")
    }
    await tx.memory.delete({ where: { id } })
    return existing
  })
  return deleted
}
