/**
 * POST /api/browser/sessions/[sessionId]/resize
 *
 * 2026-09-16 卡顿根治：服务端视口 resize。
 *
 * 背景：noVNC 客户端发起的 SetDesktopSize 在 x11vnc 0.9.16 下必然被拒
 * （无 setDesktopSizeHook，实测返回 "Resize is administratively prohibited"），
 * 因此改为「前端面板量尺寸 → 本路由转发 → orchestrator 在画像容器内
 * exec xrandr --fb WxH → x11vnc(-randr) 跟随 → NewFBSize 推给客户端」。
 * 面板尺寸=画布尺寸后，帧缓冲从 1280x800 降到约 440x760（像素量 ~1/3），
 * 带宽/编码/解码开销同比大降 —— 与网络位置无关（国内外通吃）的根治路径。
 *
 * 三域边界：apps/web 路由薄壳。仅做鉴权+归属校验+参数校验；docker 操作只在
 * orchestrator（唯一 docker.sock 持有者），分辨率兜底校验也在 orchestrator 侧。
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { resizeProfileContainer } from "@/lib/server/browser/orchestrator-client"

const ResizeSchema = z.object({
  /** 面板 canvas 实际像素尺寸（与 orchestrator 侧 200~4096 校验一致） */
  width: z.number().int().min(200).max(4096),
  height: z.number().int().min(200).max(4096),
})

export const POST = withRBAC<{ params: Promise<{ sessionId: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { sessionId } = await params
      if (!sessionId) return errorResponse("缺少 sessionId", 400)

      const rawBody = await request.json().catch(() => null)
      const parsed = ResizeSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse("非法分辨率（width/height 需为 200~4096 的整数）", 400)
      }
      const { width, height } = parsed.data

      // 1. 反查 session（必须属于当前 user+workspace）
      const session = await prisma.liveBrowserSession.findFirst({
        where: {
          sessionId,
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
        },
      })
      if (!session) {
        return errorResponse("LiveBrowserSession 不存在或无权访问", 404)
      }

      // 2. 状态校验：终止态不 resize
      if (
        session.status === "stopped" ||
        session.status === "expired" ||
        session.status === "failed"
      ) {
        return errorResponse(`会话已处于终止状态（${session.status}）`, 410)
      }

      // 3. 仅 per-profile 模式支持：共享容器（legacy 模式）是多人共用实例，
      //    单方面改分辨率会互相干扰；此时前端保持 scaleViewport 缩放即可。
      if (session.engineStack !== "vnc-per-profile" || !session.profileId) {
        return errorResponse("当前会话模式不支持动态调整分辨率", 409)
      }

      // 4. 转发 orchestrator（session.profileId = BrowserProfile.id = profileDbId）。
      //    超时 15s > orchestrator 内 xrandr 10s 上限。失败抛错 → 统一 500；
      //    前端对失败不敏感（下一次 ResizeObserver 触发会带最新尺寸重试）。
      const result = await resizeProfileContainer(session.profileId, width, height)

      return successResponse({ sessionId, ...result })
    } catch (error) {
      logger.error("[browser/sessions/resize] 失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("调整浏览器分辨率失败", 500)
    }
  },
  "MEMBER",
)
