/**
 * GET /api/skills/list
 *
 * v3.44.07-dev：返回当前工作空间内所有 active Skill，供对话框 `+` 菜单的
 * "技能"子菜单展示 + 勾选挂载。
 *
 * 数据范围（与 pluginSkillIds 的区别）：
 *   - pluginSkillIds /api/plugins/external：仅 EXTERNAL 外部技能（GitHub agent-plugins 精选）
 *   - selectedSkillIds 本端点：本工作空间任意 active Skill
 *     （EXTERNAL + BUILTIN + CUSTOM，三者都允许挂载到本轮对话）
 *
 * 用途：
 *   - P2 常驻目录：chat-route-service 拼接"技能能力总览"注入 system prompt
 *   - P1 显式挂载：用户勾选后 selectedSkillIds 走 /api/chat，注入完整 SKILL.md
 *
 * RBAC：VIEWER（只读，不变更工作空间状态）
 *
 * 字段（轻量）：id / name / description / source / version / automationLevel / icon
 *   skillMdContent 故意不返回（避免长 payload），仅在勾选后由后端按需加载
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";

export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  try {
    // P0 安全：workspace 隔离 + 仅 active（status != "inactive"）
    const skills = await prisma.skill.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        status: { not: "inactive" },
      },
      // P1 性能：仅返回轻量字段，避免把 50KB 的 SKILL.md 全量下发
      select: {
        id: true,
        name: true,
        description: true,
        source: true,
        version: true,
        category: true,
        automationLevel: true,
        isValid: true,
        createdAt: true,
        updatedAt: true,
      },
      // P1 性能：限制单次返回上限，避免 workspace 装了几十条技能时阻塞对话框
      take: 100,
      // 排序：内置优先 → 外部 → 用户创建；同 source 内按名称稳定排序
      orderBy: [{ source: "asc" }, { name: "asc" }],
    });

    // 来源标签中文映射（前端二次展示 + 日志归类）
    const SOURCE_LABELS: Record<string, string> = {
      BUILTIN: "内置",
      EXTERNAL: "外部",
      CUSTOM: "自建",
      INDUSTRY: "行业",
    };

    const items = skills.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      source: s.source,
      sourceLabel: SOURCE_LABELS[s.source] ?? s.source,
      version: s.version,
      category: s.category,
      automationLevel: s.automationLevel,
      isValid: s.isValid,
      // 来源图标占位（前端可按 source 渲染不同 lucide 图标）
      icon:
        s.source === "BUILTIN"
          ? "Shield"
          : s.source === "EXTERNAL"
            ? "Globe"
            : "Sparkles",
    }));

    return ApiResponse.ok({
      skills: items,
      total: items.length,
      // 用于"按 source 分组"渲染时由前端 groupBy
      sourceLabels: SOURCE_LABELS,
    });
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "未知错误",
      500,
    );
  }
}, "VIEWER");
