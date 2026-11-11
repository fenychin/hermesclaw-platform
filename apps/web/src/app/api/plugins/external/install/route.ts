/**
 * POST /api/plugins/external/install
 * 安装外部插件（技能型注入到 SkillRegistry，SkillSource.EXTERNAL）。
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
import { installDevPlugin, getDevPluginDetail } from "@/lib/server/dev-marketplace";

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession();
  let id = "";
  try {
    const body = await request.json();
    id = String(body?.id || "");
    if (!id) return ApiResponse.error("缺少插件 id", 400);
    // dev: 前缀 → 本地 dev 市场安装/更新（详情页「安装」按钮同链路）
    if (id.startsWith("dev:")) {
      const devId = id.slice(4);
      const detail = await getDevPluginDetail(ctx.workspaceId, devId);
      if (!detail) return ApiResponse.error(`dev 插件不存在: ${id}`, 404);
      const gate = await checkAutomationGate({
        automationLevel: "L2",
        riskLevel: "medium",
        confirmed: body?.confirm === true,
        actionName: `${detail.upgradable ? "更新" : "安装"} dev 插件: ${detail.manifest.name}`,
      });
      if (!gate.ok) return gate.response;
      const auditEntry = await createAuditEntry({
        actor,
        action: "plugin.dev.install",
        targetType: "skill",
        targetId: devId,
        detail: `${detail.upgradable ? "更新" : "安装"} dev 市场插件: ${detail.manifest.name} (v${detail.manifest.version})`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        automationLevel: "L2",
        triggeredBy: "user",
      });
      const devResult = await installDevPlugin(devId, ctx.workspaceId);
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `dev 插件${devResult.updated ? "更新" : "安装"}成功: ${detail.manifest.name} v${devResult.version}`,
      });
      return ApiResponse.ok({ skillId: devResult.skillId, version: devResult.version, updated: devResult.updated, reinstalled: devResult.updated });
    }
    const plugin = await getExternalPlugin(id);
    if (!plugin) return ApiResponse.error(`外部插件不存在: ${id}`, 404);

    // L2 自动化门禁（用户点击【安装】后 confirm=true 才执行）
    const gate = await checkAutomationGate({
      automationLevel: "L2",
      riskLevel: "medium",
      confirmed: body?.confirm === true,
      actionName: `安装外部插件: ${plugin.name}`,
    });
    if (!gate.ok) return gate.response;

    const auditEntry = await createAuditEntry({
      actor,
      action: "plugin.external.install",
      targetType: "skill",
      targetId: id,
      detail: `安装外部插件（技能型注入）: ${plugin.name} (${plugin.repoUrl})`,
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
        detail: `外部插件已安装（幂等返回）: ${plugin.name}`,
      });
      return ApiResponse.ok({ skillId: before.skillId, reinstalled: false, alreadyInstalled: true });
    }

    const result = await installExternalPlugin(id, ctx.workspaceId);
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `外部插件安装成功: ${plugin.name} → skill ${result.skill.id}`,
    });
    return ApiResponse.ok({
      skillId: result.skill.id,
      reinstalled: result.reinstalled,
      alreadyInstalled: false,
    });
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : `安装外部插件失败: ${id}`, 500);
  }
}, "MEMBER");
