// 运行时版本查询端点
//
// 解决的问题（2026-08-04）：
//   之前镜像无标签，无法追溯服务器跑的是哪个 commit。
//   部署脚本通过 /api/version 校验运行版本与目标 commit 一致。
//
// 镜像构建时由 Dockerfile ARG GIT_SHA 写入 /app/version.json
// 用 fs.readFileSync 运行时读取（不用 import，避免构建时解析失败）
import { NextResponse } from 'next/server'
import { readFileSync, existsSync } from 'node:fs'

export const dynamic = 'force-dynamic'

export async function GET() {
  const versionPath = '/app/version.json'
  try {
    if (!existsSync(versionPath)) {
      return NextResponse.json(
        {
          sha: 'unknown',
          error: 'version.json missing (not built via production Dockerfile)',
          hint: '本地开发环境无 version.json 是正常现象；生产环境若缺失说明镜像构建时未传 GIT_SHA',
        },
        { status: 200 },
      )
    }
    const version = JSON.parse(readFileSync(versionPath, 'utf-8'))
    return NextResponse.json(version)
  } catch (e) {
    return NextResponse.json(
      { sha: 'unknown', error: String(e) },
      { status: 200 },
    )
  }
}
