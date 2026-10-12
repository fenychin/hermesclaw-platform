/**
 * GET /api/schedules/templates — 获取所有可用的自动化任务模板
 *
 * 三域归属：Hermes Control Kernel（查询接口）
 *
 * 安全约束：
 *   - 最低角色 VIEWER
 *   - 返回模板列表：18 张静态模板 + AI 对话生成的待确认模板
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { getEnabledTemplates } from "@/lib/server/scheduler/automation-templates";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withRBAC(async (_req, ctx) => {
  // 静态模板
  const staticTemplates = getEnabledTemplates().map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description,
    icon: t.icon,
    defaultCron: t.defaultCron,
    defaultCronLabel: t.defaultCronLabel,
    riskLevel: t.riskLevel,
    requiredAutomationLevel: t.requiredAutomationLevel,
    capabilityKey: t.capabilityKey,
    targetWorkflowTemplateId: t.targetWorkflowTemplateId,
    source: "static" as const,
    // v3.00.18.04-beta: 暴露新增字段,供前端表单展示与引导
    brandKeywordsPlaceholder: t.brandKeywordsPlaceholder,
    notifyChannelsDefault: t.notifyChannelsDefault,
    executionHint: t.executionHint,
    requiredUserInputs: t.requiredUserInputs,
    // v3.00.20.02-beta: 暴露新增字段,用于分组展示与简化表单
    category: t.category,
    instructionPrompt: t.instructionPrompt,
  }));

  // AI 对话生成的待确认模板
  const aiSchedules = await prisma.userSchedule.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      templateId: "__ai_generated__",
      enabled: false,
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      description: true,
      cronExpression: true,
      createdAt: true,
    },
  });

  const aiTemplates = aiSchedules.map((s) => ({
    id: `ai-${s.id}`,
    title: s.name,
    description: s.description ?? "AI 根据对话生成的定时任务模板",
    icon: "Sparkles",
    defaultCron: s.cronExpression,
    defaultCronLabel: s.cronExpression,
    riskLevel: "low" as const,
    requiredAutomationLevel: "L2" as const,
    capabilityKey: "ai-generated",
    targetWorkflowTemplateId: null,
    source: "ai_generated" as const,
    /** 原始 UserSchedule ID，用于确认启用时 PATCH */
    scheduleId: s.id,
    // v3.00.20.02-beta: AI 生成的模板默认归入 productivity(待用户调整)
    category: "productivity" as const,
    instructionPrompt: s.description ?? "AI 根据对话生成的定时任务模板",
    // AI 生成模板无品牌关键词,沿用静态模板的字段
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint: "AI 在对话中生成,待你确认。",
    requiredUserInputs: [],
  }));

  const allTemplates = [...aiTemplates, ...staticTemplates];

  return ApiResponse.ok({ templates: allTemplates, total: allTemplates.length });
}, "VIEWER");
