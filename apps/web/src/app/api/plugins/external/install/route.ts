/**
 * POST /api/plugins/external/install
 * 安装外部技能（技能型注入到 SkillRegistry，SkillSource.EXTERNAL）。
 *
 * 决策：专用 external 通道 —— 复用 createSkillRecord 落库（与 /api/skills/install 同源），
 * 不走 installPack 全生命周期；保留安全/结构校验 + L2 自动化门禁 + AuditLog，幂等重装。
 *
 * 请求体：{ id: string, confirm?: boolean }
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit";
import { checkAutomationGate } from "@/lib/server/guardrail";
import {
  installExternalPlugin,
  isExternalInstalled,
  getExternalPlugin,
} from "@/lib/server/external-plugin-adapter";

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession();
  let id = "";
  try {
    const body = await request.json();
    id = String(body?.id || "");
    if (!id) return ApiResponse.error("缺少外部技能 id", 400);
    const plugin = await getExternalPlugin(id);
    if (!plugin) return ApiResponse.error(`外部技能不存在: ${id}`, 404);

    // L2 自动化门禁（用户点击【安装】后 confirm=true 才执行）
    const gate = await checkAutomationGate({
      automationLevel: "L2",
      riskLevel: "medium",
      confirmed: body?.confirm === true,
      actionName: `安装外部技能: ${plugin.name}`,
    });
    if (!gate.ok) return gate.response;

    const auditEntry = await createAuditEntry({
      actor,
      action: "plugin.external.install",
      targetType: "skill",
      targetId: id,
      detail: `安装外部技能（技能型注入）: ${plugin.name} (${plugin.repoUrl})`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      automationLevel: "L2",
      triggeredBy: "user",
    });

    // 幂等：已安装直接返回当前记录
    const before = await isExternalInstalled(id, ctx.workspaceId);
    if (before.installed) {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `外部技能已安装（幂等返回）: ${plugin.name}`,
      });
      return ApiResponse.ok({ skillId: before.skillId, reinstalled: false, alreadyInstalled: true });
    }

    const result = await installExternalPlugin(id, ctx.workspaceId);
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `外部技能安装成功: ${plugin.name} → skill ${result.skill.id}`,
    });
    return ApiResponse.ok({
      skillId: result.skill.id,
      reinstalled: result.reinstalled,
      alreadyInstalled: false,
    });
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : `安装外部技能失败: ${id}`, 500);
  }
}, "MEMBER");
