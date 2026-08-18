import { withRBAC } from "@/lib/server/api-handler"
import { FACTORY_CONST_INFO } from "@/lib/growth/factory-const-info"

/**
 * 内容工厂 const_info 下发（阶段 3.3）：
 * 配置项（模型/时长档/分辨率/比例/风格/locale）的单一事实源。
 * 未来可按 workspace / 行业包定制差异配置；当前返回全局常量。
 */
export const GET = withRBAC(async () => {
  return Response.json(
    { success: true, data: FACTORY_CONST_INFO },
    { headers: { "Cache-Control": "private, max-age=300" } },
  )
}, "MEMBER")
