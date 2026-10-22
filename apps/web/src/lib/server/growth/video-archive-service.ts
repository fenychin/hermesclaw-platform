/**
 * Video Archive Service — 爆款模板库视频转存抓取管线（方案②）
 *
 * 链路：yt-dlp 抓取 → ffmpeg 转 720p → 存储（本地/OSS）→ 回写 videoUrl/coverUrl
 *
 * 硬约束：
 *   - yt-dlp / ffmpeg 需在运行环境可执行（PATH 或 YTDLP_PATH / FFMPEG_PATH 指定）
 *   - 大陆服务器抓 TikTok/YouTube 依赖 OUTBOUND_PROXY（yt-dlp --proxy）
 *   - 版权：仅内部参考预览，禁止对外分发
 *
 * 状态机（videoArchiveStatus）：
 *   none → archiving → archived / failed
 *
 * 域：apps/web 集成层。抓取/转码是外部二进制能力，本服务仅编排与落库。
 */
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { prisma } from "@/lib/prisma";
import { getMediaStorage } from "./media-storage";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { logger } from "@/lib/logger";

const execFileAsync = promisify(execFile);

export type VideoArchiveStatus = "none" | "pending" | "archiving" | "archived" | "failed";

export interface ArchiveResult {
  id: string;
  status: "archived" | "failed";
  videoUrl?: string;
  coverUrl?: string;
  error?: string;
}

function ytdlpPath() {
  return process.env.YTDLP_PATH || "yt-dlp";
}
function ffmpegPath() {
  return process.env.FFMPEG_PATH || "ffmpeg";
}

/** yt-dlp 代理参数（大陆服务器访问 TikTok/YouTube 必需） */
function ytdlpProxyArgs(): string[] {
  const proxy = process.env.OUTBOUND_PROXY;
  return proxy ? ["--proxy", proxy] : [];
}

/** yt-dlp cookie 参数（YouTube bot 检测时需登录态，YTDLP_COOKIES 指向 cookie 文件路径） */
function ytdlpCookieArgs(): string[] {
  const cookies = process.env.YTDLP_COOKIES;
  return cookies ? ["--cookies", cookies] : [];
}

/** 归档单个爆款案例视频：抓取 → 转码 → 存储 → 回写 */
export async function archiveHotReference(workspaceId: string, id: string): Promise<ArchiveResult> {
  const rec = await prisma.hotReferenceVideo.findFirst({ where: { id, workspaceId } });
  if (!rec) return { id, status: "failed", error: `记录不存在或跨租户：${id}` };
  if (!rec.sourceUrl) return { id, status: "failed", error: "sourceUrl 为空，无法抓取" };

  await prisma.hotReferenceVideo.update({
    where: { id },
    data: { videoArchiveStatus: "archiving", videoArchiveError: null },
  });

  const tmp = await mkdtemp(join(tmpdir(), "video-archive-"));
  try {
    // 1. yt-dlp 抓取（选 ≤720p 或最佳，合并/转封装为 mp4）
    const rawPath = join(tmp, "raw.mp4");
    await execFileAsync(
      ytdlpPath(),
      [
        ...ytdlpProxyArgs(),
        ...ytdlpCookieArgs(),
        "--js-runtimes", "node",
        "-f", "bestvideo[height<=720]+bestaudio/best[height<=720]/best",
        "--merge-output-format", "mp4",
        "--no-playlist",
        "-o", rawPath,
        rec.sourceUrl,
      ],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 },
    );

    // 2. ffmpeg 转 720p（高度 ≤720 不放大，H.264 + faststart 保证浏览器直播）
    const videoPath = join(tmp, "video.mp4");
    await execFileAsync(
      ffmpegPath(),
      [
        "-y", "-i", rawPath,
        "-vf", "scale=-2:720",
        "-c:v", "libx264", "-crf", "23", "-preset", "fast",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        videoPath,
      ],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 },
    );

    // 3. ffmpeg 截帧封面（第 1 秒）
    const coverPath = join(tmp, "cover.jpg");
    await execFileAsync(
      ffmpegPath(),
      ["-y", "-i", rawPath, "-ss", "1", "-frames:v", "1", "-q:v", "2", coverPath],
      { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
    );

    // 4. 上传到存储（视频 + 封面）
    const storage = getMediaStorage();
    const [videoBuf, coverBuf] = await Promise.all([readFile(videoPath), readFile(coverPath)]);
    const videoKey = `hot-reference/${workspaceId}/${rec.videoId}.mp4`;
    const coverKey = `hot-reference/${workspaceId}/${rec.videoId}.jpg`;
    const [videoRes, coverRes] = await Promise.all([
      storage.put(videoKey, videoBuf, "video/mp4"),
      storage.put(coverKey, coverBuf, "image/jpeg"),
    ]);

    // 5. 回写
    await prisma.hotReferenceVideo.update({
      where: { id },
      data: {
        videoUrl: videoRes.url,
        coverUrl: coverRes.url,
        videoArchiveStatus: "archived",
        videoArchiveError: null,
      },
    });

    await writeAuditLog({
      actor: "system",
      action: AuditAction.GROWTH_PROSPECT_SCORE,
      targetType: "hot-reference-video",
      targetId: id,
      detail: `视频归档成功（${videoRes.provider}，720p 预览）`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: { videoUrl: videoRes.url, provider: videoRes.provider },
    });

    return { id, status: "archived", videoUrl: videoRes.url, coverUrl: coverRes.url };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.hotReferenceVideo.update({
      where: { id },
      data: { videoArchiveStatus: "failed", videoArchiveError: msg.slice(0, 500) },
    }).catch(() => {});
    logger.error("[video-archive] 归档失败", { id, sourceUrl: rec.sourceUrl, error: msg });
    return { id, status: "failed", error: msg };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** 批量归档（顺序执行，逐个返回结果） */
export async function archiveHotReferences(workspaceId: string, ids: string[]): Promise<ArchiveResult[]> {
  const results: ArchiveResult[] = [];
  for (const id of ids) {
    results.push(await archiveHotReference(workspaceId, id));
  }
  return results;
}

/** 查询待归档（未归档或失败）的记录，供批量触发 */
export async function listPendingArchive(workspaceId: string, limit = 50) {
  return prisma.hotReferenceVideo.findMany({
    where: {
      workspaceId,
      videoArchiveStatus: { in: ["none", "failed"] },
      sourceUrl: { not: "" },
    },
    select: { id: true, sourceUrl: true, title: true, videoArchiveStatus: true },
    orderBy: { trendScore: "desc" },
    take: limit,
  });
}

/** YouTube Shorts 热门项（yt-dlp 抓 hashtag #shorts，零成本无需 API） */
export interface YoutubeTrendingItem {
  url: string;
  title: string;
}

/**
 * 抓取 YouTube Shorts 热门列表（TOP N）。
 * 用 yt-dlp 抓 hashtag #shorts 页面的 flat-playlist（无需 API key），过滤 /shorts/ 直链。
 */
export async function fetchYoutubeShortsTrending(limit = 20): Promise<YoutubeTrendingItem[]> {
  const hashtags = ["shorts", "viral", "foryou", "fyp", "funny", "trending"];
  const items: YoutubeTrendingItem[] = [];
  const seen = new Set<string>();
  for (const tag of hashtags) {
    const { stdout } = await execFileAsync(
      ytdlpPath(),
      [
        ...ytdlpProxyArgs(),
        ...ytdlpCookieArgs(),
        "--js-runtimes", "node",
        "--flat-playlist",
        "--playlist-end", "50",
        "--print", "%(url)s\t%(title)s",
        `https://www.youtube.com/hashtag/${tag}`,
      ],
      { timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
    );
    for (const line of stdout.split("\n")) {
      const idx = line.indexOf("\t");
      if (idx < 0) continue;
      const url = line.slice(0, idx).trim();
      if (!url.includes("/shorts/")) continue;
      const title = line.slice(idx + 1).trim();
      const videoId = (url.split("/shorts/")[1] ?? "").split(/[?#]/)[0];
      if (videoId && !seen.has(videoId)) {
        seen.add(videoId);
        items.push({ url, title });
        if (items.length >= limit) return items;
      }
    }
  }
  return items;
}
