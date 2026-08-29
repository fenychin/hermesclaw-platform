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
  const pool = new Pool({
    connectionString,
    max: 10,
    // T-C1 配套（阶段 0 决策 3）：空闲连接 30s 回收，避免 PG 端连接堆积
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // T-C1 修复：pg Pool 空闲客户端发生连接错误（DB 重启 / 网络抖动）会以
  // 'error' 事件异步抛出，不监听将升级为 uncaughtException 直接击穿 Node 进程
  pool.on("error", (err) => {
    console.error("[prisma] PostgreSQL Pool 空闲客户端错误:", err.message);
  });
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
  const handler: ProxyHandler<(...args: unknown[]) => unknown> = {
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

// T-R8 修复：生产环境同样入 globalThis。
// Next.js 可能为不同 bundle / 路由组各自实例化模块，不缓存会导致
// 多个 Pool 并存（连接数翻倍）且停机钩子只覆盖其中一个实例。
if (!isBuildPhase) {
  globalForPrisma.prisma = prisma;
}

// ── T-C1：停机时释放连接池 ─────────────────────────────────────────
// 构建阶段（noop proxy，无真实连接）与测试环境跳过；
// 信号只注册一次（本模块可能被多个 bundle 重复加载）。
if (!isBuildPhase && process.env["NODE_ENV"] !== "test") {
  const globalForShutdown = globalThis as unknown as {
    __hermesPrismaShutdownHooked?: boolean;
  };
  if (!globalForShutdown.__hermesPrismaShutdownHooked) {
    globalForShutdown.__hermesPrismaShutdownHooked = true;

    const disconnect = () => {
      prisma
        .$disconnect()
        .catch(() => {
          // 停机路径吞错，避免掩盖原始退出原因
        });
    };

    process.on("beforeExit", disconnect);

    // SIGTERM/SIGINT：注册监听会抑制默认终止行为，因此断开后必须显式退出，
    // 否则容器停机会悬挂。断开设 3s 上限，避免 PG 不可达时阻塞停机。
    const shutdown = (signal: string) => {
      Promise.race([
        prisma.$disconnect().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 3_000)),
      ]).finally(() => {
        process.exit(0);
      });
      // 兜底：5s 后强制退出（防止 race 卡死）
      setTimeout(() => process.exit(0), 5_000).unref();
      void signal;
    };
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    process.once("SIGINT", () => shutdown("SIGINT"));
  }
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
