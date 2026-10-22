/**
 * GET /api/brain/kpi
 *
 * P0-3 修复:切换 KPI 从 demo 数据到真实数据源。
 * 之前 dataMode="demo" 但显示"自演化率 94.8%",与真实命中率 30% 严重背离,
 * 误导用户对"自我进化能力"的判断。
 *
 * 数据源对接:
 * - MemoryService.getMemoryStats → 命中率、命中次数、未命中次数
 * - prisma.memory.groupBy(type) → 短/中/长期记忆数量分布
 * - prisma.memoryRevision.count → KCL 修订次数
 * - prisma.learnedSkillDraft.groupBy(status) → 自学习提案统计
 * - prisma.auditLog.count(memory.* / compress.memory / merge.memory) → 治理活动计数
 *
 * 治理对齐:
 * - 不暴露具体 workspaceId 数据,仅聚合 system 级概览(安全)
 * - 单 workspace 维度统计通过 /api/memory/stats 已提供 RBAC 保护
 * - 响应字段保留向下兼容(stats/healthMetrics/evolutionSummary/funnel 结构)
 *
 * @module apps/web
 */
import { successResponse, errorResponse } from "@/lib/api-utils";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { buildWorkspaceContext, UnauthorizedError } from "@/lib/workspace";
import crypto from "crypto";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const traceId = `kpi-${crypto.randomUUID().slice(0, 8)}`;
  try {
    // P1 安全修复（2026-09-03）：原先无任何认证，且 workspaceId 取自查询串，
    // 匿名请求可枚举任意租户的记忆/审计统计。现在强制会话并锁定为调用方所属 workspace。
    const ctx = await buildWorkspaceContext(request);
    const workspaceId = ctx.workspaceId;

    // ── 并行采集真实数据 ──────────────────────────────────────
    const [
      accessByHit,
      memoryTypeCounts,
      revisionCount,
      draftGroupStats,
      recentMemoryAuditCount,
      recentCompressCount,
      recentMergeCount,
      frozenCount,
    ] = await Promise.all([
      // 1. 命中率统计(MemoryAccessLog 聚合,workspaceId 可选全系统)
      prisma.memoryAccessLog.groupBy({
        by: ["hit"],
        where: workspaceId ? { workspaceId } : {},
        _count: { id: true },
      }),

      // 2. 短/中/长期记忆数量分布
      prisma.memory.groupBy({
        by: ["type"],
        where: workspaceId ? { workspaceId } : {},
        _count: { id: true },
      }),

      // 3. KCL 修订次数(知识版本化活跃度)
      prisma.memoryRevision.count({
        where: workspaceId ? { workspaceId } : {},
      }),

      // 4. 自学习提案统计(LearnedSkillDraft)
      prisma.learnedSkillDraft.groupBy({
        by: ["status"],
        where: workspaceId ? { workspaceId } : {},
        _count: { id: true },
      }),

      // 5. 近 7 天 memory.* 治理活动计数
      prisma.auditLog.count({
        where: {
          action: { startsWith: "memory." },
          createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
          ...(workspaceId ? { workspaceId } : {}),
        },
      }),

      // 6. 近 30 天 compress.memory 升格次数
      prisma.auditLog.count({
        where: {
          action: "compress.memory",
          createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
          ...(workspaceId ? { workspaceId } : {}),
        },
      }),

      // 7. 近 30 天 merge.memory 去重次数
      prisma.auditLog.count({
        where: {
          action: "merge.memory",
          createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
          ...(workspaceId ? { workspaceId } : {}),
        },
      }),

      // 8. 冻结记忆数(治理防御性指标)
      prisma.memory.count({
        where: {
          frozen: true,
          ...(workspaceId ? { workspaceId } : {}),
        },
      }),
    ]);

    // ── 数据整形 ─────────────────────────────────────────────
    const typeMap: Record<string, number> = { short: 0, mid: 0, long: 0 };
    for (const t of memoryTypeCounts) {
      typeMap[t.type] = t._count.id;
    }
    const totalMemories = typeMap.short + typeMap.mid + typeMap.long;

    const draftStats: Record<string, number> = {
      pending_review: 0,
      approved: 0,
      rejected: 0,
    };
    for (const g of draftGroupStats) {
      draftStats[g.status] = g._count.id;
    }
    const totalDrafts =
      draftStats.pending_review + draftStats.approved + draftStats.rejected;
    // 自演化率 = 已审批通过的 draft / 总 draft(全 0 时为 0,不再 clamp 虚高)
    const selfEvolutionRate =
      totalDrafts > 0
        ? Math.round((draftStats.approved / totalDrafts) * 1000) / 10
        : 0;

    // 命中率聚合(与 MemoryService.getMemoryStats 同算法,但支持全系统聚合)
    const hitCount = accessByHit.find((r) => r.hit === true)?._count.id ?? 0;
    const missCount = accessByHit.find((r) => r.hit === false)?._count.id ?? 0;
    const totalAccess = hitCount + missCount;
    const hitRate = totalAccess > 0 ? hitCount / totalAccess : 0;
    const hitRatePercent = Math.round(hitRate * 1000) / 10;
    const memoryStats = { totalAccess, hitCount, missCount, hitRate };

    // 短期记忆占比(过高说明升格未跑通)
    const shortTermRatio =
      totalMemories > 0
        ? Math.round((typeMap.short / totalMemories) * 1000) / 10
        : 0;

    // 压缩率 = long 记忆 / (mid + long),反映升格效率
    const compressRatio =
      typeMap.mid + typeMap.long > 0
        ? Math.round((typeMap.long / (typeMap.mid + typeMap.long)) * 1000) / 10
        : 0;

    // ── 组装响应(保留原字段结构,向下兼容) ──────────────────
    const kpiData = {
      // P0-3 修复:从 "demo" 切换为 "live"
      dataMode: "live" as const,
      traceId,
      scope: workspaceId ? `workspace:${workspaceId}` : "system:all",
      demoNotice: null,
      generatedAt: new Date().toISOString(),

      // 核心大盘指标(全部基于真实数据)
      stats: [
        {
          title: "记忆命中率 (Memory Hit Rate)",
          value: `${hitRatePercent}%`,
          change: `${memoryStats.hitCount}/${memoryStats.totalAccess} 次召回`,
          desc: "MemoryAccessLog 真实聚合:命中次数 / (命中 + 未命中)",
          status: hitRate >= 0.5 ? "optimal" : hitRate >= 0.2 ? "warning" : "critical",
        },
        {
          title: "自演化率 (Self-Evolution Rate)",
          value: `${selfEvolutionRate}%`,
          change: `待审批 ${draftStats.pending_review} / 已通过 ${draftStats.approved} / 已拒绝 ${draftStats.rejected}`,
          desc: "LearnedSkillDraft 真实聚合:已审批通过 / 总提案数",
          status:
            totalDrafts === 0
              ? "warning"
              : selfEvolutionRate >= 50
                ? "optimal"
                : "warning",
        },
        {
          title: "长期记忆升格率 (Long-term Compression Rate)",
          value: `${compressRatio}%`,
          change: `mid=${typeMap.mid}, long=${typeMap.long}`,
          desc: "Memory 表真实聚合:long / (mid + long),反映 mid→long 升格效率",
          status:
            typeMap.mid + typeMap.long === 0
              ? "warning"
              : compressRatio >= 30
                ? "optimal"
                : "warning",
        },
      ],

      // 健康检查指标(全部基于真实数据)
      healthMetrics: [
        {
          name: "短期记忆占比",
          current: `${shortTermRatio}%`,
          target: "< 70%",
          status: shortTermRatio < 70 ? "optimal" : "warning",
        },
        {
          name: "KCL 修订次数",
          current: `${revisionCount}`,
          target: "≥ 1",
          status: revisionCount > 0 ? "optimal" : "warning",
        },
        {
          name: "近 7 天治理活动",
          current: `${recentMemoryAuditCount}`,
          target: "≥ 1",
          status: recentMemoryAuditCount > 0 ? "optimal" : "warning",
        },
        {
          name: "近 30 天升格次数",
          current: `${recentCompressCount}`,
          target: "≥ 1",
          status: recentCompressCount > 0 ? "optimal" : "warning",
        },
        {
          name: "近 30 天去重次数",
          current: `${recentMergeCount}`,
          target: "≥ 1",
          status: recentMergeCount > 0 ? "optimal" : "warning",
        },
        {
          name: "冻结记忆数",
          current: `${frozenCount}`,
          target: "≥ 0",
          status: "optimal",
        },
      ],

      // 闭环演化统计(全部基于真实数据)
      evolutionSummary: {
        proposalsCreated: totalDrafts,
        autoApproved: draftStats.approved,
        rollbackEvents: draftStats.rejected,
        pendingReview: draftStats.pending_review,
        canarySuccessRate: totalDrafts > 0
          ? Math.round((draftStats.approved / totalDrafts) * 1000) / 10
          : 0,
      },

      // 记忆体数量分布(新增字段,真实数据)
      memoryDistribution: {
        short: typeMap.short,
        mid: typeMap.mid,
        long: typeMap.long,
        total: totalMemories,
      },

      // 命中统计明细(新增字段,真实数据)
      hitStats: {
        totalAccess: memoryStats.totalAccess,
        hitCount: memoryStats.hitCount,
        missCount: memoryStats.missCount,
        hitRate: hitRate,
      },

      // 通用业务漏斗指标(保留 demo,与记忆体无关,标注 N/A)
      // P0-3 范围外:通用业务漏斗由 Industry Pack 提供,不在本次修复范围
      funnel: {
        inquiries: 0,
        intentions: 0,
        quotations: 0,
        deals: 0,
        note: "P0-3 范围外:通用业务漏斗由 Industry Pack 提供,已置 0,待 IPack 接入",
      },

      updatedAt: new Date().toISOString(),
    };

    const response = successResponse(kpiData);
    response.headers.set("X-Data-Mode", "live");
    response.headers.set("X-Trace-Id", traceId);
    return response;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return errorResponse("未登录或会话已过期", 401);
    }
    logger.error("GET /api/brain/kpi: 失败", {
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    });
    return errorResponse("服务器内部错误");
  }
}
