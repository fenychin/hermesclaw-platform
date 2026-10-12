import { ApiResponse } from '@/lib/server/api-response'; import { withRBAC } from '@/lib/server/api-handler'
import { withDeprecation } from '@/lib/server/capability-deprecation'
import { listCapabilities, registerCapability, InvalidVersionError, CapabilityAlreadyRegisteredError, CapabilityNotFoundError } from '@/lib/server/capability-registry'
import type { WorkspaceContext } from '@/lib/workspace'; import { z } from 'zod'
import { prisma } from "@/lib/prisma"
import type { CapabilityType, CapabilityStatus, HealthStatus } from "@orrix/agent-os/event-contracts"

// query 参数 → 契约枚举的候选值表（过滤非法字符串，替代 as any 强转）
const CAPABILITY_TYPE_VALUES = ['skill', 'connector', 'workflow', 'tool', 'channel', 'device'] as const
const CAPABILITY_STATUS_VALUES = ['deprecated', 'draft', 'active', 'yanked', 'available', 'degraded', 'unavailable', 'unregistered'] as const
const HEALTH_STATUS_VALUES = ['unknown', 'degraded', 'healthy', 'unhealthy'] as const

function parseCapabilityQueryValue<T extends string>(value: string | null, candidates: readonly T[]): T | undefined {
  return value && (candidates as readonly string[]).includes(value) ? (value as T) : undefined
}

const RegisterSchema = z.object({
  capabilityId: z.string(), capabilityType: z.enum(['skill', 'connector', 'workflow']), version: z.string(),
  displayName: z.string(), description: z.string().optional(), inputSchema: z.record(z.string(), z.any()),
  outputSchema: z.record(z.string(), z.any()), tags: z.array(z.string()).optional(), changelog: z.string().optional(),
})

export const GET = withDeprecation(withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)
    const skillId = searchParams.get('skillId')
    if (skillId) {
      const record = await prisma.capabilityVersion.findFirst({
        where: { capabilityId: skillId, workspaceId: ctx.workspaceId },
        orderBy: { version: 'desc' }
      })
      if (!record) {
        return ApiResponse.error(`Capability not found: ${skillId}`, 404)
      }
      return ApiResponse.ok({
        capabilityId: record.capabilityId,
        capabilityType: record.capabilityType,
        version: record.version,
        status: record.status,
        healthStatus: record.healthStatus,
      })
    }

    const result = await listCapabilities(ctx.workspaceId, {
      capabilityType: parseCapabilityQueryValue<CapabilityType>(searchParams.get('type'), CAPABILITY_TYPE_VALUES),
      status: parseCapabilityQueryValue<CapabilityStatus>(searchParams.get('status'), CAPABILITY_STATUS_VALUES),
      healthStatus: parseCapabilityQueryValue<HealthStatus>(searchParams.get('healthStatus'), HEALTH_STATUS_VALUES),
      tags: searchParams.get('tags')?.split(',').map(t => t.trim()).filter(Boolean),
      page: searchParams.get('page') ? parseInt(searchParams.get('page')!) : undefined,
      pageSize: searchParams.get('pageSize') ? parseInt(searchParams.get('pageSize')!) : undefined,
    })
    return ApiResponse.ok(result)
  } catch (error) { return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500) }
}, 'VIEWER'))

export const POST = withDeprecation(withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const body = await request.json(); const parsed = RegisterSchema.safeParse(body)
    if (!parsed.success) return ApiResponse.error('请求参数校验失败: ' + parsed.error.message, 400)
    const d = parsed.data
    const registration = await registerCapability({ capabilityId: d.capabilityId, capabilityType: d.capabilityType, version: d.version, workspaceId: ctx.workspaceId, displayName: d.displayName, description: d.description || '', inputSchema: d.inputSchema, outputSchema: d.outputSchema, tags: d.tags || [], changelog: d.changelog || '', publishedBy: ctx.userId || 'system', publishedAt: new Date() })
    return ApiResponse.ok(registration)
  } catch (error) {
    if (error instanceof InvalidVersionError) return ApiResponse.error(error.message, 400)
    if (error instanceof CapabilityAlreadyRegisteredError) return ApiResponse.error(error.message, 409)
    if (error instanceof CapabilityNotFoundError) return ApiResponse.error(error.message, 404)
    return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500)
  }
}, 'MEMBER'))
