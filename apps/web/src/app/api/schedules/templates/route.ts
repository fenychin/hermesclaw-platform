/**
 * GET /api/schedules/templates — 获取所有可用的自动化任务模板
 *
 * 三域归属：Hermes Control Kernel（查询接口）
 *
 * 安全约束：
 *   - 最低角色 VIEWER
 *   - 返回模板列表（不含敏感信息）
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { getEnabledTemplates } from "@/lib/server/scheduler/automation-templates";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withRBAC(async () => {
  const templates = getEnabledTemplates().map((t) => ({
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
  }));
  return ApiResponse.ok({ templates, total: templates.length });
}, "VIEWER");
