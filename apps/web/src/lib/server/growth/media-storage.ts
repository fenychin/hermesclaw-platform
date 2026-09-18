/**
 * Media Storage — 视频归档存储抽象（转存 OSS 抓取管线的落盘层）
 *
 * 可插拔两种后端：
 *   - local：写 public/uploads（开发/无 OSS 凭证兜底），Next.js 静态资源直接服务
 *   - oss：阿里云 OSS（生产推荐，凭证后补即切），配 CDN 域名后走 CDN 播放
 *
 * 切换：环境变量 VIDEO_ARCHIVE_STORAGE=local|oss（默认 local）
 * OSS 凭证：OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_BUCKET / OSS_REGION
 *   OSS_CDN_DOMAIN 可选（配了走 CDN，否则走 OSS 默认域名）
 *
 * 设计约束：
 *   - OSS 用动态 import 懒加载（ali-oss 依赖未安装时，local 模式不受影响）
 *   - 本地写 public/uploads 与 file-upload-service 同约定，但子目录隔离
 */
import { mkdir, readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { logger } from "@/lib/logger";

export type MediaProvider = "local" | "oss";

export interface MediaPutResult {
  url: string;
  provider: MediaProvider;
}

export interface MediaStorage {
  provider: MediaProvider;
  /** 上传一个对象（视频/封面），返回可被 <video>/<img> 直接引用的播放 URL */
  put(key: string, buffer: Buffer, contentType: string): Promise<MediaPutResult>;
  /** 读取一个对象原始内容（M4 Export Package 打包真实文件用） */
  get(key: string): Promise<Buffer>;
}

/** 本地存储：public/uploads/<key> → URL /uploads/<key> */
class LocalMediaStorage implements MediaStorage {
  provider = "local" as const;

  async put(key: string, buffer: Buffer, _contentType: string): Promise<MediaPutResult> {
    const rel = `uploads/${key}`;
    const abs = join(process.cwd(), "public", rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, buffer);
    return { url: `/${rel}`, provider: "local" };
  }

  async get(key: string): Promise<Buffer> {
    const abs = join(process.cwd(), "public", "uploads", key);
    return readFile(abs);
  }
}

/** OSS 存储：ali-oss 懒加载，仅当切到 oss 模式时引入依赖 */
class OssMediaStorage implements MediaStorage {
  provider = "oss" as const;
  private client: unknown = null;
  private readonly baseUrl: string;

  constructor() {
    const bucket = process.env.OSS_BUCKET ?? "";
    const region = process.env.OSS_REGION ?? "";
    const cdn = process.env.OSS_CDN_DOMAIN ?? "";
    this.baseUrl = cdn
      ? cdn.replace(/\/+$/, "")
      : `https://${bucket}.${region}.aliyuncs.com`;
  }

  private async getClient() {
    if (this.client) return this.client as OssClient;
    const OSS = (await import("ali-oss")).default as unknown as new (opts: {
      region: string;
      accessKeyId: string;
      accessKeySecret: string;
      bucket: string;
    }) => OssClient;
    this.client = new OSS({
      region: process.env.OSS_REGION ?? "",
      accessKeyId: process.env.OSS_ACCESS_KEY_ID ?? "",
      accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET ?? "",
      bucket: process.env.OSS_BUCKET ?? "",
    });
    return this.client as OssClient;
  }

  async put(key: string, buffer: Buffer, contentType: string): Promise<MediaPutResult> {
    const client = await this.getClient();
    await client.put(key, buffer, { headers: { "Content-Type": contentType } });
    return { url: `${this.baseUrl}/${key}`, provider: "oss" };
  }

  async get(key: string): Promise<Buffer> {
    const client = await this.getClient();
    const res = await client.get(key);
    return res.content;
  }
}

/** ali-oss 懒加载客户端的最小类型面 */
interface OssClient {
  put(key: string, buffer: Buffer, options: unknown): Promise<unknown>;
  get(key: string): Promise<{ content: Buffer }>;
}

/** 根据环境变量返回存储后端（默认 local 兜底） */
export function getMediaStorage(): MediaStorage {
  const mode = (process.env.VIDEO_ARCHIVE_STORAGE ?? "local").toLowerCase();
  if (mode === "oss") {
    const missing = ["OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_BUCKET", "OSS_REGION"].filter(
      (k) => !process.env[k],
    );
    if (missing.length > 0) {
      logger.warn("[media-storage] OSS 模式缺少凭证，回退本地存储", { missing });
      return new LocalMediaStorage();
    }
    return new OssMediaStorage();
  }
  return new LocalMediaStorage();
}
