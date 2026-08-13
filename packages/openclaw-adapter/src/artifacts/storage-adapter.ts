/**
 * Artifact Storage Adapter — 本地文件系统适配器（开发环境）
 *
 * OpenClaw 是唯一文件生成与存储执行层。
 * 此适配器在开发环境使用受限 local filesystem，生产环境应替换为 S3/OSS 等 provider。
 *
 * 安全约束：
 * - storageRef 是不透明内部引用，格式为 `local:fs:{opaqueId}`
 * - 不向调用方暴露 bucket key / filesystem path / presigned URL
 * - opaqueId 使用 crypto.randomUUID()，不可猜测
 * - 文件存储在 {baseDir}/{workspaceId}/ 下，workspace 隔离
 */
import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile, rename, unlink, stat } from "node:fs/promises"
import { join } from "node:path"

/** Storage provider 类型标识 */
export const STORAGE_PROVIDER = "local" as const

/** storageRef 前缀 */
const STORAGE_REF_PREFIX = "local:fs:"

/** Storage adapter 接口 */
export interface ArtifactStorageAdapter {
  /** 持久化字节流，返回不透明 storageRef */
  persist(input: {
    workspaceId: string
    artifactId: string
    bytes: Buffer
  }): Promise<{ storageRef: string; byteSize: number }>

  /** 读取字节流（用于预览/下载） */
  read(storageRef: string, workspaceId: string): Promise<Buffer>

  /** 检查文件是否存在 */
  exists(storageRef: string, workspaceId: string): Promise<boolean>

  /** 删除文件（过期/隔离清理） */
  delete(storageRef: string, workspaceId: string): Promise<void>
}

/** Local filesystem adapter 配置 */
export interface LocalFilesystemAdapterOptions {
  /** 存储根目录（默认 .openclaw-artifacts） */
  baseDir?: string
}

/**
 * 创建本地文件系统 storage adapter。
 *
 * 开发环境使用，生产环境应替换为 S3/OSS adapter。
 * 文件路径：{baseDir}/{workspaceId}/{opaqueId}
 * storageRef：local:fs:{opaqueId}
 */
export function createLocalFilesystemAdapter(
  options?: LocalFilesystemAdapterOptions,
): ArtifactStorageAdapter {
  const baseDir = options?.baseDir ?? join(process.cwd(), ".openclaw-artifacts")

  /** 从 storageRef 提取 opaqueId（不暴露路径给调用方） */
  function extractOpaqueId(storageRef: string): string {
    if (!storageRef.startsWith(STORAGE_REF_PREFIX)) {
      throw new Error(`Invalid storageRef format: expected prefix ${STORAGE_REF_PREFIX}`)
    }
    return storageRef.slice(STORAGE_REF_PREFIX.length)
  }

  /** 构建 workspace 隔离的文件路径 */
  function buildPath(workspaceId: string, opaqueId: string): string {
    // 防止路径遍历：workspaceId 和 opaqueId 只允许字母数字和连字符
    const safeWorkspace = workspaceId.replace(/[^a-zA-Z0-9-]/g, "")
    const safeOpaque = opaqueId.replace(/[^a-zA-Z0-9-]/g, "")
    if (!safeWorkspace || !safeOpaque) {
      throw new Error("Invalid workspaceId or opaqueId: contains forbidden characters")
    }
    return join(baseDir, safeWorkspace, safeOpaque)
  }

  return {
    async persist({ workspaceId, artifactId, bytes }) {
      // 生成不可猜测的 opaqueId
      const opaqueId = randomUUID()
      const dir = join(baseDir, workspaceId.replace(/[^a-zA-Z0-9-]/g, ""))
      await mkdir(dir, { recursive: true })

      // 原子写入：先写临时文件，再 rename
      const tempPath = join(dir, `${opaqueId}.tmp`)
      const finalPath = join(dir, opaqueId)
      await writeFile(tempPath, bytes)
      await rename(tempPath, finalPath)

      return {
        storageRef: `${STORAGE_REF_PREFIX}${opaqueId}`,
        byteSize: bytes.length,
      }
    },

    async read(storageRef, workspaceId) {
      const opaqueId = extractOpaqueId(storageRef)
      const filePath = buildPath(workspaceId, opaqueId)
      return readFile(filePath)
    },

    async exists(storageRef, workspaceId) {
      try {
        const opaqueId = extractOpaqueId(storageRef)
        const filePath = buildPath(workspaceId, opaqueId)
        await stat(filePath)
        return true
      } catch {
        return false
      }
    },

    async delete(storageRef, workspaceId) {
      try {
        const opaqueId = extractOpaqueId(storageRef)
        const filePath = buildPath(workspaceId, opaqueId)
        await unlink(filePath)
      } catch {
        // 文件不存在视为已删除
      }
    },
  }
}

/**
 * 验证 storageRef 格式合法性。
 */
export function isValidStorageRef(storageRef: string): boolean {
  return (
    storageRef.startsWith(STORAGE_REF_PREFIX) &&
    storageRef.length > STORAGE_REF_PREFIX.length
  )
}
