import { existsSync, promises as fs } from "fs"
import path from "path"

export const runtime = "nodejs"

/**
 * 通用户外静态资源路由：/marketing-reference/<path>
 *
 * 底座不再把营销参考素材放在 `apps/web/public`；素材正本位于
 * `industry-packs/marketing-reference/assets/`，由本路由按包 ID 通用地提供访问。
 * 这样行业/官方插件资产随包分发，底座 public 保持行业无关。
 */

const CONTENT_TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
}

function resolveAssetsRoot(): string {
  const cwd = process.cwd()
  const candidates = [
    path.join(cwd, "industry-packs"),
    path.resolve(cwd, "..", "industry-packs"),
    path.resolve(cwd, "..", "..", "industry-packs"),
  ]
  const packsDir =
    candidates.find((c) => existsSync(c)) ?? candidates[candidates.length - 1]
  return path.join(packsDir, "marketing-reference", "assets")
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const { path: segments } = await context.params
    if (!Array.isArray(segments) || segments.length === 0) {
      return new Response("Not Found", { status: 404 })
    }
    if (segments.some((seg) => seg === ".." || seg.includes("/") || seg.includes("\\"))) {
      return new Response("Bad Request", { status: 400 })
    }
    const root = resolveAssetsRoot()
    const target = path.resolve(root, ...segments)
    if (!target.startsWith(path.resolve(root) + path.sep)) {
      return new Response("Forbidden", { status: 403 })
    }
    const data = await fs.readFile(target)
    const ext = path.extname(target).toLowerCase()
    const isManifest = segments.join("/") === "manifest.json"
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": isManifest ? "public, max-age=300" : "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch {
    return new Response("Not Found", { status: 404 })
  }
}
