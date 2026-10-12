-- MCP 健康巡检历史（2026-09-01）
-- /brain/mcp「一键巡检」与 user-cron-tick 定时扫描的结果持久化，append-only 运维情报。
-- workspaceId 可空：Gateway 全局单实例，定时扫描无租户上下文（参照 feedback_records 先例，不建外键）。
-- 仅新增 1 表 + 索引，不改动任何既有表。

-- CreateTable
CREATE TABLE "mcp_health_checks" (
    "id" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "serverName" TEXT NOT NULL,
    "transport" TEXT,
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "connected" BOOLEAN NOT NULL DEFAULT false,
    "toolsCount" INTEGER NOT NULL DEFAULT 0,
    "resourcesCount" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "error" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "workspaceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_health_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: checkId 幂等唯一
CREATE UNIQUE INDEX "mcp_health_checks_checkId_key" ON "mcp_health_checks"("checkId");

-- CreateIndex: 按 Server 查最近巡检历史（页面汇总/趋势）
CREATE INDEX "mcp_health_checks_serverName_createdAt_idx" ON "mcp_health_checks"("serverName", "createdAt");

-- CreateIndex: 时间维度清理/统计（定时扫描节流也查 createdAt）
CREATE INDEX "mcp_health_checks_createdAt_idx" ON "mcp_health_checks"("createdAt");

-- CreateIndex: workspace 维度检索
CREATE INDEX "mcp_health_checks_workspaceId_idx" ON "mcp_health_checks"("workspaceId");
