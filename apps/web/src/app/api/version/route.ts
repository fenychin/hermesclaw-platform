// 运行时版本查询端点
//
// 解决的问题（2026-08-04）：
//   之前镜像无标签，无法追溯服务器跑的是哪个 commit。
//   部署脚本通过 /api/version 校验运行版本与目标 commit 一致。
//
// 镜像构建时由 Dockerfile ARG GIT_SHA 写入 /app/version.json
// 本端点读取并返回，部署脚本 smoke test 阶段校验
import { NextResponse } from 'next/server'

export const dynamic = 'force-static'
export const revalidate = false

export async function GET() {
  try {
    // @ts-expect-error version.json 由 Dockerfile 构建时生成，开发期不存在
    const version = await import('@/version.json')
    return NextResponse.json(version)
  } catch {
    return NextResponse.json(
      {
        sha: 'unknown',
        error: 'version.json missing (not built via production Dockerfile)',
        hint: '本地开发环境无 version.json 是正常现象；生产环境若缺失说明镜像构建时未传 GIT_SHA',
      },
      { status: 200 },
    )
  }
}
