/**
 * Prisma 客户端单例
 * —— 使用 PostgreSQL 异步驱动，不阻塞事件循环（CLAUDE.md §11.8 反模式 9）
 * —— Prisma 7.x 要求必须传入 adapter 或 accelerateUrl（engine type "client"）
 * —— 开发热重载时避免重复创建客户端实例
 *
 * 构建阶段安全（NEXT_PHASE = phase-production-build）：
 *   Next.js "Collecting page data" 阶段会加载所有路由模块，其中多个路由
 *   在顶层 import 了 @/lib/prisma。如果此时初始化 Prisma 客户端，会因
 *   缺少 DATABASE_URL 或连接占位地址导致构建失败。
 *   方案：检测 NEXT_PHASE，构建阶段返回 noop proxy，运行时正常初始化。
 */
import { PrismaClient } from "@/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient() {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }
  const pool = new Pool({ connectionString, max: 10 });
  const adapter = new PrismaPg(pool);
  return new PrismaClient({
    adapter,
    // 开发环境启 query 日志方便调试；生产环境仅记录 error 减少开销
    log:
      process.env["NODE_ENV"] === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });
}

/**
 * Next.js 构建阶段（Collecting page data）的环境变量检测。
 * NEXT_PHASE 由 Next.js 注入：
 *   - phase-production-build：构建阶段
 *   - phase-production-server：生产运行时
 *   - phase-development-server：开发运行时
 */
const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";

/**
 * 构建阶段用的 noop proxy：任何属性访问返回 noop proxy，
 * 任何函数调用返回 Promise.resolve(undefined)。
 * 让 "Collecting page data" 阶段安全加载模块而不触发数据库连接。
 */
function createNoopPrismaProxy(): PrismaClient {
  const handler: ProxyHandler<Function> = {
    get: () => createNoopPrismaProxy(),
    apply: () => Promise.resolve(undefined),
  };
  return new Proxy(function () {}, handler) as unknown as PrismaClient;
}

function getPrisma(): PrismaClient {
  // 构建阶段返回 noop proxy，避免初始化 Prisma 客户端
  if (isBuildPhase) {
    return createNoopPrismaProxy();
  }
  return globalForPrisma.prisma ?? createPrismaClient();
}

export const prisma = getPrisma();

if (process.env["NODE_ENV"] !== "production" && !isBuildPhase) {
  globalForPrisma.prisma = prisma;
}

// 启动时一次性校验默认 Workspace 存在性（从 buildWorkspaceContext 移出，避免每次请求重复查询）
// 测试环境跳过（避免干扰测试用 DB 初始化顺序）
// 构建阶段跳过（无数据库连接）
if (process.env["NODE_ENV"] !== "test" && !isBuildPhase) {
  prisma.workspace
    .findUnique({ where: { id: "default" } })
    .then((ws) => {
      if (!ws) {
        console.error(
          "[workspace] 启动检查：默认 Workspace 不存在，数据库可能未初始化（运行 prisma db seed）",
        );
      }
    })
    .catch((err: unknown) => {
      console.warn(
        "[workspace] 启动检查：默认 Workspace 查询失败",
        err instanceof Error ? err.message : err,
      );
    });
}
