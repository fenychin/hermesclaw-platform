import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const memberWorkspaces = await prisma.workspaceMember.findMany({
      where: { userId: session.user.id },
      select: {
        workspace: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    // 数据链闭环：不再返回虚拟占位工作区。
    // 用户无任何 WorkspaceMember 关联时返回空数组，由前端展示空状态。
    // 登录路由会在用户首次登录时为其创建 workspaceId="default" 的成员关系，
    // 因此正常流程下此接口至少返回一条真实记录。
    const workspaces = memberWorkspaces.map((m) => m.workspace);
    return NextResponse.json(workspaces);
  } catch (error) {
    console.error("GET /api/workspace error:", error);
    return NextResponse.json({ error: "获取工作区列表失败" }, { status: 500 });
  }
}
