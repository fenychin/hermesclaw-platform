import { withRBAC } from "@/lib/server/api-handler"
import { AVATAR_PRESETS } from "@/lib/server/growth/avatar-service"

/** 数字人：内置形象预设库（配置即路由，无 DB 依赖） */
export const GET = withRBAC(async () => {
  return Response.json({ success: true, data: { avatars: AVATAR_PRESETS } })
}, "VIEWER")
