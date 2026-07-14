/** @deprecated 此路由不在 MVP 必做范围（PRD §9.2），计划在未来版本移除。 */
/**
 * GET /api/agents-md —— 读取 AGENTS.md 最高规则文档
 *
 * 读取项目根目录下的 AGENTS.md，以 JSON 返回全文内容。
 * AGENTS.md 是 HermesClaw-v2 的最高行为准则（AGENTS.md 第〇层元规则），
 * 该端点保证前端始终展示最新的规则内容，不存在过时硬编码。
 *
 * PERF(v3.44.00-dev)：增加进程级 LRU 缓存，避免每次请求都 readFileSync 阻塞事件循环。
 * AGENTS.md 不常变（运行时几乎不会改），缓存可永久有效；热更新走重启。
 */
import { readFileSync, statSync } from "fs"
import { logger } from '@/lib/logger';
import { join } from "path"
import { successResponse, errorResponse } from "@/lib/api-utils"

export const runtime = "nodejs"
// 启用路由段缓存（ISR 语义），AGENTS.md 不常变，1 小时内复用
export const revalidate = 3600

// ─── 进程级缓存 ──────────────────────────────────────────────────────
interface CachedAgentsMd {
  /** 文件 mtime，用于检测热更新 */
  mtimeMs: number
  /** 文件全文内容 */
  content: string
}
let cached: CachedAgentsMd | null = null

export async function GET() {
  try {
    const filePath = join(process.cwd(), "AGENTS.md")

    // PERF: 命中缓存（mtime 未变）→ 直接返回，零 I/O
    if (cached) {
      try {
        const currentMtime = statSync(filePath).mtimeMs
        if (currentMtime === cached.mtimeMs) {
          return successResponse({ content: cached.content })
        }
      } catch {
        // stat 失败（文件被删等），降级为重新读取
      }
    }

    // 缓存未命中或 mtime 已变 → 重新读取
    const content = readFileSync(filePath, "utf-8")
    const mtimeMs = statSync(filePath).mtimeMs
    cached = { mtimeMs, content }

    if (!content.trim()) {
      return errorResponse("AGENTS.md 文件为空", 500)
    }

    return successResponse({ content })
  } catch (error) {
    logger.error('GET /api/agents-md: 失败', { error: error instanceof Error ? error.message : '未知错误' })
    const message = error instanceof Error ? error.message : "未知错误"
    return errorResponse(`无法读取 AGENTS.md：${message}`, 500)
  }
}