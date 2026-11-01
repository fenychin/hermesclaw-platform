import { ApiResponse } from '@/lib/server/api-response'; import { withRBAC } from '@/lib/server/api-handler'
import { checkAutomationGate } from '@/lib/server/guardrail'
import { installPack, listInstalledPacks, getPackInstallation, PackAlreadyInstalledError, PackManifestInvalidError, PackDependencyNotMetError, PackCoreVersionIncompatibleError, PackAssetConflictError, PackSignatureInvalidError } from '@/lib/server/industry-pack-loader'
import { runIdempotentPackMutation, PackIdempotencyConflictError } from '@/lib/server/pack-install-idempotency'
// P1-7 修复（AGENTS.md §2.3）：compilePackManifest 迁移至 Industry Pack SDK 层
import { compilePackManifest, clearCache } from '@orrix/agent-os/sdk'
import type { WorkspaceContext } from '@/lib/workspace'

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)
    const result = await listInstalledPacks(ctx.workspaceId, { targetIndustry: searchParams.get('targetIndustry') || undefined, status: searchParams.get('status') || undefined, page: parseInt(searchParams.get('page') || '1', 10), pageSize: parseInt(searchParams.get('pageSize') || '10', 10) })
    return ApiResponse.ok(result)
  } catch (error) { return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500) }
}, 'VIEWER')

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const body = await request.json(); const packId = body.packId || body.id
    if (!packId) return ApiResponse.error('缺少 packId', 400)
    const gate = await checkAutomationGate({ automationLevel: "L3", riskLevel: "medium", confirmed: body.confirm === true, actionName: `安装行业包: ${packId}` })
    if (!gate.ok) return gate.response
    // 清除 SDK 缓存，读取最新修改的 manifest.yaml 属性
    clearCache(packId)
    // 编译并丰富 Manifest，加载具体技能、连接器和工作流定义，再交给 loader 写库
    const manifest = compilePackManifest(packId)
    // B5：同一 Idempotency-Key 的重试返回首次结果，避免重复安装/重复审计
    const result = await runIdempotentPackMutation({
      workspaceId: ctx.workspaceId,
      scope: "pack.install",
      key: request.headers.get("idempotency-key"),
      request: { packId },
      fn: () => installPack(manifest, ctx.workspaceId, ctx.userId || "system"),
    })
    return ApiResponse.ok(result)
  } catch (error) {
    // 幂等处理：已安装时返回当前安装记录，而不是 409 错误
    // —— 解决"安装失败但实际已安装"的不一致体验：
    //   第一次安装可能因网络波动/Fast Refresh 导致前端收到错误，
    //   但后端实际已完成安装。重试时返回成功，前端显示"已安装"。
    if (error instanceof PackAlreadyInstalledError) {
      const body = await request.clone().json().catch(() => ({}))
      const packId = body.packId || body.id
      const existing = await getPackInstallation(packId, ctx.workspaceId)
      return ApiResponse.ok(existing)
    }
    if (error instanceof PackManifestInvalidError) return ApiResponse.error(error.message, 400)
    if (error instanceof PackDependencyNotMetError || error instanceof PackCoreVersionIncompatibleError) return ApiResponse.error(error.message, 400)
    // P0-1 修复：安装期资产冲突（同名 Skill 与 workspace 现有 CUSTOM/BUILTIN 资产冲突）fail-fast → 409
    if (error instanceof PackAssetConflictError) return ApiResponse.error(error.message, 409)
    if (error instanceof PackSignatureInvalidError) return ApiResponse.error(error.message, 400)
    if (error instanceof PackIdempotencyConflictError) return ApiResponse.error(error.message, 409)
    return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500)
  }
}, 'ADMIN')

