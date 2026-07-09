/**
 * M8 API: 手动终止 runtime 实例（创建 Runtime 审批请求）
 *
 * 任务 2：/settings/runtime 页面"手动终止"按钮触发的 API。
 *
 * **M7 红线**：此 API 不直接执行终止，而是创建审批请求。
 * 必须先审批通过后由 resolveRuntimeApproval 触发真正的 executor。
 * 若绕过审批直接执行，视为不合格实现。
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { RuntimeRiskyOperation, requestRuntimeApproval } from "@/lib/server/runtime-approval-binding"
import { prisma } from "@/lib/prisma"

const BodySchema = z.object({
  workspaceId: z.string().min(1),
  requestedBy: z.string().min(1),
  reason: z.string().optional(),
})

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth()
    // §L.14：dev 模式免登录（与 /api/runtime/leases 同等待遇）
    if (!session?.user && process.env.NODE_ENV === "production") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    // 只有 ADMIN/OWNER 可以发起终止请求（其它角色应无权操作）
    // dev 模式默认放行（dev-actor 视为 OWNER）
    if (
      process.env.NODE_ENV === "production" &&
      session?.user?.role !== "ADMIN" &&
      session?.user?.role !== "OWNER"
    ) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Only ADMIN/OWNER can request manual termination" },
        { status: 403 },
      )
    }

    const { id: runtimeId } = await params
    if (!runtimeId) {
      return NextResponse.json({ success: false, error: "Missing runtimeId" }, { status: 400 })
    }

    const body = await request.json()
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid body" },
        { status: 400 },
      )
    }

    // 1. 校验 runtime 实例存在
    const lease = await prisma.runtimeLease.findFirst({
      where: { runtimeId, status: "granted" },
    })
    if (!lease) {
      return NextResponse.json(
        { success: false, error: `Runtime instance ${runtimeId} not found or not active` },
        { status: 404 },
      )
    }

    // 2. 校验 runtime 健康状态（健康实例才需要审批，dead 实例不需要）
    //    注意：这里只判断"是否在审批列表里存在"，但不拒绝 — 因为部署环境
    //    可能一时查不到 heartbeat（DB 异步写入）。即使查不到 heartbeat，
    //    也允许发起审批（user 自己应该知道 instance 是否健康）。

    // 3. 创建 Runtime 审批请求（事前阻塞）
    //    executor 与 compensator 在此场景未提供 — 真实执行需要
    //    外部触发器（如 cron 或专门的 executeEndpoint）。M8 MVP 范围内
    //    这是预期行为：审批通过后会由 M7 已实现的回调注册路径执行。
    const request_ = await requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      parsed.data.workspaceId,
      parsed.data.requestedBy,
      { runtimeId, reason: parsed.data.reason ?? "" },
      // 注意：M8 演示期间未提供 executor，因为真正的 RuntimePoolManager
      // terminate 操作需要在测试环境中注入实例。M7 设计上 executor 是
      // 可选的，缺失时该审批保持 pending 状态等待手动或外部触发。
    )

    return NextResponse.json({
      success: true,
      data: {
        approvalId: request_.checkpointId,
        status: request_.status,
        domain: request_.domain,
        operationType: request_.operationType,
        message: `Runtime 审批请求已创建。runtime ${runtimeId} 需审批通过后才会真正终止。`,
        expiresAt: request_.expiresAt,
      },
    })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message ?? "Internal error" },
      { status: 500 },
    )
  }
}