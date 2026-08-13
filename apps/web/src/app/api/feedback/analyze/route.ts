/**
 * POST /api/feedback/analyze
 * —— LLM 分析用户反馈文本（识别意图 + 澄清描述）
 * —— 任何登录用户可调用（不限角色）
 */
import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { analyzeFeedback } from "@/lib/server/feedback-service"

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: "未登录" },
        { status: 401 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const { content } = body as { content?: string }

    if (!content || typeof content !== "string") {
      return NextResponse.json(
        { success: false, error: "content 字段必填" },
        { status: 400 },
      )
    }

    const analysis = await analyzeFeedback(content)

    return NextResponse.json({ success: true, data: analysis })
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "分析失败",
      },
      { status: 500 },
    )
  }
}
