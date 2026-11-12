/**
 * 标准编队部署与查询服务（Standard Fleet Service）
 *
 * /brain/agents 套餐对齐（2026-10-17）：
 *   - deployFleet：按套餐（4+X / 6+X / AI知识库）幂等部署「主 Agent + 子 Agent」编队，
 *     确定性 ID（${workspaceId}:fleet-*）保证缺啥补啥；6+X 复用已部署的 4+X 主 Agent。
 *   - getFleetOverview：组装三套餐部署态 + 最新诊断蓝图三态（问卷确认/行业推荐/待访谈），
 *     供 /api/brain/fleet 管道与前端 AgentListClient（编排视图）消费。
 *
 * 七维配置完全对齐智慧大脑标准（2026-10-17 审查修复）：
 *   ① 技能绑定：bindSkills JSON + SkillBinding 表双写（installPack P0-3 范式）
 *   ② 连接器：bindConnectors 绑定工作区已装行业包连接器（未装自动跳过并告警）
 *   ③ 插件外挂：externalPluginHooks JSON（定义表声明，与包模板 ExternalPluginHook 同构）
 *   ④ 记忆权限：read-write（包模板标准）
 *   ⑤ 运行日志：每个部署/回填的 Agent 写一条 provision AgentLog（真实系统事件）
 *   ⑥ Harness：harnessVersion "1.0.0" + harnessConfigJson 预设（Phase2 面板数据源）
 *   ⑦ 自动化等级：主 L3 / 子 L2（对齐包模板分布）
 *   存量回填：已存在的编队 Agent（source=fleet）仅补齐 NULL/默认值字段，
 *   不覆盖用户自定义内容；重新部署（「补齐编队」按钮）即可修复历史裸记录。
 *   技能绑定回填（2026-11-12 修复）：存量编队若因「部署早于行业包安装 / 早于双写修复」
 *   导致 bindSkills='[]' 且 SkillBinding 表 0 行（详情页「已绑定技能(0)」假象），
 *   回填路径按标准声明 slug 解析已装包技能，bindSkills 并集合并 + SkillBinding 表补行，
 *   与 /brain/skills 技能库（Skill 表）同一数据闭环。
 *
 * 治理约定：
 *   - 审计动作 AuditAction.FLEET_DEPLOYED（fleet.deployed），二阶段审计（pending → success/failed）；
 *   - targetType="fleet"，targetId=packageMode，contextSnapshot 携带部署计数（§6.2.1 顶层字段约定）；
 *   - 编队 Agent 为预审标准资产（source="fleet"），不触发 canary/审批链
 *     （与 wizard-create 的意图式创建不同，后者保留完整治理链路）；
 *   - 技能/连接器绑定复用行业包安装产物，包未安装时跳过并告警，
 *     不阻断部署（§9.4 降级路径约定：配置缺失不污染审计链）。
 */

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import {
  CompassSubmissionSchema,
  type CompassSubmission,
} from "@orrix/agent-os/event-contracts";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { writeAgentLog } from "@/lib/server/agent-log";
import { deriveAgentBlueprint } from "@/lib/compass/compass-agent-blueprint";
import {
  FLEET_HARNESS_CONFIG,
  FLEET_HARNESS_VERSION,
  FLEET_MEMORY_PERMISSION,
  FLEET_PACKAGE_LABELS,
  FLEET_PACKAGE_MODES,
  getFleetPackage,
  type FleetDeployResult,
  type FleetMainDef,
  type FleetMainStatus,
  type FleetOverview,
  type FleetPackageMode,
  type FleetPackageStatus,
  type FleetPluginHook,
  type FleetSubDef,
  type FleetSubStatus,
} from "@/lib/fleet/fleet-blueprint";
import {
  getPilotPresetForIndustry,
  type FleetPilotAgentCustomization,
  type FleetPilotPreset,
} from "@/lib/fleet/pilot-presets";

// ── 输入类型（服务端专属）────────────────────────────────────────

export interface DeployFleetInput {
  workspaceId: string;
  packageMode: FleetPackageMode;
  /** 工作区行业 ID（落 Agent.industryId；行业包 slug 用于技能绑定） */
  industryId?: string;
  /** 操作者（审计 actor） */
  requestedBy: string;
  /**
   * 显式打样选择（pilot-presets 注册表 pilotId）。
   * 优先于工作区最新诊断的自动匹配 —— 打样是以选定蓝本客户的定制开样，
   * 不随工作区最新诊断漂移（如工作区最新诊断为其他行业时仍可指定医美蓝本）。
   */
  pilotId?: string;
}

export type { FleetDeployResult, FleetOverview, FleetPackageStatus, FleetMainStatus, FleetSubStatus };

// ── 内部工具 ─────────────────────────────────────────────────────

const toScopedAgentId = (workspaceId: string, templateId: string) =>
  `${workspaceId}:${templateId}`;

/**
 * 解析工作区内可绑定的行业包技能：slug → scoped skill id。
 * 行业包安装产物 source='EXTERNAL'（installPack 口径），避免误绑用户自建同名技能。
 */
async function resolvePackSkills(workspaceId: string): Promise<Map<string, string>> {
  const skills = await prisma.skill.findMany({
    where: { workspaceId, source: "EXTERNAL" },
    select: { id: true },
  });
  const map = new Map<string, string>();
  for (const skill of skills) {
    const slug = skill.id.replace(`${workspaceId}:skill-`, "").replace(/^skill-/, "");
    map.set(slug, skill.id);
  }
  return map;
}

/**
 * 解析工作区内可绑定的行业包连接器：slug → scoped connector id。
 * 行业包连接器安装产物 id 形如 ${workspaceId}:conn-<slug>（slug 自带 conn- 前缀），
 * 全局内置连接器（conn-real-*）无 workspace 前缀，天然被过滤。
 */
async function resolvePackConnectors(workspaceId: string): Promise<Map<string, string>> {
  const connectors = await prisma.connector.findMany({
    where: { workspaceId },
    select: { id: true },
  });
  const map = new Map<string, string>();
  for (const conn of connectors) {
    const slug = conn.id.replace(`${workspaceId}:`, "");
    if (slug !== conn.id && slug.startsWith("conn-")) map.set(slug, conn.id);
  }
  return map;
}

/** 将定义中的技能 slug 解析为 scoped id；未安装的 slug 记入 skipped（降级不阻断） */
function resolveSkillBindings(
  skillSlugs: string[],
  packSkills: Map<string, string>,
  result: FleetDeployResult,
): string[] {
  const bound: string[] = [];
  for (const slug of skillSlugs) {
    const scoped = packSkills.get(slug);
    if (scoped) {
      bound.push(scoped);
      result.boundSkillCount += 1;
    } else if (!result.skippedSkillSlugs.includes(slug)) {
      result.skippedSkillSlugs.push(slug);
      logger.warn(`[fleet-service] 技能 ${slug} 未安装（source=EXTERNAL），编队部署跳过该绑定`);
    }
  }
  return bound;
}

/** 将定义中的连接器 slug 解析为 scoped id；未安装的 slug 记入 skipped（降级不阻断） */
function resolveConnectorBindings(
  connectorSlugs: string[],
  packConnectors: Map<string, string>,
  result: FleetDeployResult,
): string[] {
  const bound: string[] = [];
  for (const slug of connectorSlugs) {
    const scoped = packConnectors.get(slug);
    if (scoped) {
      bound.push(scoped);
      result.boundConnectorCount += 1;
    } else if (!result.skippedConnectorSlugs.includes(slug)) {
      result.skippedConnectorSlugs.push(slug);
      logger.warn(`[fleet-service] 连接器 ${slug} 未安装，编队部署跳过该绑定`);
    }
  }
  return bound;
}

/** bindSkills JSON 与 SkillBinding 表双写（对齐 installPack P0-3 约定），upsert 幂等 */
async function createSkillBindings(workspaceId: string, agentId: string, skillIds: string[]) {
  for (const skillId of skillIds) {
    await prisma.skillBinding.upsert({
      where: { agentId_skillId: { agentId, skillId } },
      create: { workspaceId, agentId, skillId },
      update: {},
    });
  }
}

/** 部署/回填动作留运行日志（⑤ 运行日志维度：真实系统事件，非伪造执行） */
async function writeProvisionLog(
  workspaceId: string,
  agentId: string,
  agentName: string,
  action: "deployed" | "backfilled",
  packageMode: FleetPackageMode,
) {
  await writeAgentLog({
    workspaceId,
    agentId,
    source: "agent",
    taskName: action === "deployed" ? "标准编队部署就位" : "标准编队配置对齐（七维回填）",
    status: "success",
    duration: "0s",
    riskLevel: "low",
    detail: `${agentName} · ${FLEET_PACKAGE_LABELS[packageMode]} · ${action === "deployed" ? "部署就位" : "补齐缺失配置"}`,
  });
}

// ── 打样定制（以诊断罗盘产出的行业诊断为蓝本）──────────────────

/**
 * 打样解析：显式 pilotId 优先（注册表直查），否则按工作区最新诊断提案的行业
 * 匹配打样预设注册表。两者皆未命中返回 null —— 按通用标准定义部署，零回归。
 */
async function resolveWorkspacePilot(
  workspaceId: string,
  explicitPilotId?: string,
): Promise<{ preset: FleetPilotPreset; proposalTitle: string } | null> {
  if (explicitPilotId) {
    const preset = getPilotPresetForIndustry(explicitPilotId);
    // 注册表以 industryId 为键，显式 pilotId 同值直查
    return preset ? { preset, proposalTitle: `显式指定打样：${preset.label}` } : null;
  }
  const latest = await prisma.compassProposal.findFirst({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: { industryId: true, title: true },
  });
  const preset = getPilotPresetForIndustry(latest?.industryId);
  return preset && latest ? { preset, proposalTitle: latest.title } : null;
}

/** 描述追加打样场景锚点（幂等：已含锚点不重复追加） */
function withPilotDescription(
  description: string,
  pilotCustomization: FleetPilotAgentCustomization,
  preset: FleetPilotPreset,
): string {
  if (description.includes(pilotCustomization.sceneTag)) return description;
  return `${description}（${preset.clientName}打样：${pilotCustomization.sceneTag}）`;
}

/** 插件外挂按 id 去重并集（标准定义 + 打样追加） */
function mergePluginHooks(
  base: FleetPluginHook[],
  extra?: FleetPluginHook[],
): FleetPluginHook[] {
  if (!extra?.length) return base;
  const seen = new Set(base.map((h) => h.id));
  return [...base, ...extra.filter((h) => !seen.has(h.id))];
}

/** 安全解析 JSON 数组字段（Agent 表 canDo/cannotDo 等，脏数据容错为空数组） */
function parseJsonStringArray(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

// ── 部署 ─────────────────────────────────────────────────────────

/** 编队 Agent 的七维标准配置（创建路径全量写入；命中打样预设时叠加行业定制层） */
function buildStandardAgentData(input: {
  name: string;
  role: string;
  description: string;
  category: string[];
  automationLevel: "L2" | "L3";
  boundSkills: string[];
  boundConnectors: string[];
  pluginHooks: FleetPluginHook[];
  canDo: string[];
  cannotDo: string[];
  templateId: string;
  parentAgentId?: string;
  industryId?: string;
  pilotPreset?: FleetPilotPreset;
  pilotCustomization?: FleetPilotAgentCustomization;
}) {
  const pilot = input.pilotCustomization;
  return {
    name: input.name,
    role: input.role,
    // 打样命中：描述尾部追加场景锚点（幂等），未命中保持通用定义
    description: pilot
      ? withPilotDescription(input.description, pilot, input.pilotPreset!)
      : input.description,
    status: "active",
    source: "fleet",
    category: JSON.stringify(input.category),
    bindSkills: JSON.stringify(input.boundSkills),
    bindConnectors: JSON.stringify(input.boundConnectors),
    // ④ 记忆权限：对齐行业包模板标准
    memoryPermission: FLEET_MEMORY_PERMISSION,
    // ⑥ Harness 版本 + 运行时配置预设（无 v 前缀，对齐包落库口径）
    harnessVersion: FLEET_HARNESS_VERSION,
    // ⑦ 自动化等级：主 L3 / 子 L2
    automationLevel: input.automationLevel,
    canDo: JSON.stringify([...input.canDo, ...(pilot?.canDo ?? [])]),
    cannotDo: JSON.stringify([...input.cannotDo, ...(pilot?.cannotDo ?? [])]),
    statsJson: JSON.stringify({}),
    lastActive: new Date().toISOString(),
    // ③ 插件外挂能力声明（Phase1 精品化列；打样追加按 id 去重并集）
    externalPluginHooks: JSON.stringify(mergePluginHooks(input.pluginHooks, pilot?.pluginHooks)),
    // ⑥ Phase2 Harness 运行时配置（HarnessEnginePanel 数据源）
    harnessConfigJson: JSON.stringify(FLEET_HARNESS_CONFIG),
    ...(input.industryId ? { industryId: input.industryId } : {}),
    templateId: input.templateId,
    ...(input.parentAgentId ? { parentAgentId: input.parentAgentId } : {}),
  };
}

/**
 * 存量回填：已存在的编队 Agent（source=fleet）仅补齐 NULL/默认值字段 + 打样定制缺失项。
 * 不覆盖用户自定义内容（bindSkills/bindConnectors/canDo 采用并集合并）。
 * ① 技能绑定补写（2026-11-12 修复历史缺口）：标准声明 slug 解析为 scoped id，
 *    bindSkills JSON 并集合并 + SkillBinding 表补缺失行（以绑定表为真相源，幂等 upsert）。
 * @returns changed 是否发生了回填；newlyBoundSkillCount 本次实际补写的绑定行数
 */
async function backfillExistingFleetAgent(input: {
  existing: { description: string; canDo: string; cannotDo: string; memoryPermission: string; harnessVersion: string; automationLevel: string; bindSkills: string; bindConnectors: string; externalPluginHooks: string | null; harnessConfigJson: string | null; industryId: string | null };
  workspaceId: string;
  agentId: string;
  agentName: string;
  def: { automationLevel: "L2" | "L3"; skillSlugs: string[]; pluginHooks: FleetPluginHook[] };
  packSkills: Map<string, string>;
  boundConnectors: string[];
  industryId?: string;
  pilotPreset?: FleetPilotPreset;
  pilotCustomization?: FleetPilotAgentCustomization;
}): Promise<{ changed: boolean; newlyBoundSkillCount: number }> {
  const { existing } = input;
  const patch: Record<string, unknown> = {};

  // ④ 记忆权限：schema 默认 "read" → 标准.read-write（用户显式改过其他值则不动）
  if (existing.memoryPermission === "read") {
    patch.memoryPermission = FLEET_MEMORY_PERMISSION;
  }
  // ⑥ Harness 版本：schema 默认 "v1.0.0" → 标准口径（其余版本视为用户配置）
  if (existing.harnessVersion === "v1.0.0") {
    patch.harnessVersion = FLEET_HARNESS_VERSION;
  }
  // ⑥ Harness 运行时配置：空则补预设
  if (!existing.harnessConfigJson) {
    patch.harnessConfigJson = JSON.stringify(FLEET_HARNESS_CONFIG);
  }
  // ③ 插件外挂：标准定义 + 打样追加按 id 去重并集（空则全量补）
  const targetHooks = mergePluginHooks(input.def.pluginHooks, input.pilotCustomization?.pluginHooks);
  let existingHooks: FleetPluginHook[] = [];
  try {
    const parsed = JSON.parse(existing.externalPluginHooks || "[]");
    if (Array.isArray(parsed)) existingHooks = parsed;
  } catch {
    existingHooks = [];
  }
  const mergedHooks = mergePluginHooks(existingHooks, targetHooks);
  if (mergedHooks.length !== existingHooks.length) {
    patch.externalPluginHooks = JSON.stringify(mergedHooks);
  }
  // ⑦ 自动化等级：编队是标准资产，未对齐定义值时对齐
  if (existing.automationLevel !== input.def.automationLevel) {
    patch.automationLevel = input.def.automationLevel;
  }
  // ② 连接器：空则补绑定（已有绑定做并集，不删用户自加项）
  let existingConnectors: string[] = [];
  try {
    existingConnectors = JSON.parse(existing.bindConnectors || "[]");
  } catch {
    existingConnectors = [];
  }
  const mergedConnectors = [...new Set([...existingConnectors, ...input.boundConnectors])];
  if (mergedConnectors.length !== existingConnectors.length) {
    patch.bindConnectors = JSON.stringify(mergedConnectors);
  }
  // 行业归属：打样命中时对齐打样行业（标准资产口径）；否则空则补工作区行业
  if (input.pilotPreset && input.pilotCustomization) {
    if (existing.industryId !== input.pilotPreset.industryId) {
      patch.industryId = input.pilotPreset.industryId;
    }
  } else if (!existing.industryId && input.industryId) {
    patch.industryId = input.industryId;
  }
  // 打样定制合并（additive）：canDo/cannotDo 追加缺失项、描述补场景锚点
  const pilot = input.pilotCustomization;
  if (pilot && input.pilotPreset) {
    if (!existing.description.includes(pilot.sceneTag)) {
      patch.description = withPilotDescription(existing.description, pilot, input.pilotPreset);
    }
    const canDo = parseJsonStringArray(existing.canDo);
    const mergedCanDo = [...canDo, ...pilot.canDo.filter((item) => !canDo.includes(item))];
    if (mergedCanDo.length !== canDo.length) {
      patch.canDo = JSON.stringify(mergedCanDo);
    }
    const cannotDo = parseJsonStringArray(existing.cannotDo);
    const pilotCannot = pilot.cannotDo ?? [];
    const mergedCannotDo = [...cannotDo, ...pilotCannot.filter((item) => !cannotDo.includes(item))];
    if (mergedCannotDo.length !== cannotDo.length) {
      patch.cannotDo = JSON.stringify(mergedCannotDo);
    }
  }

  // ① 技能绑定回填：标准声明 slug → scoped id（包未安装的 slug 静默跳过，降级不阻断）。
  //    修复历史缺口：编队部署早于行业包安装 / 早于双写修复的存量 Agent，
  //    bindSkills='[]' 且 SkillBinding 表 0 行 → 详情页「已绑定技能(0)」假象。
  const existingSkillIds = parseJsonStringArray(existing.bindSkills);
  const declaredSkillIds: string[] = [];
  for (const slug of input.def.skillSlugs) {
    const scoped = input.packSkills.get(slug);
    if (scoped) declaredSkillIds.push(scoped);
  }
  // 审批链保护（§4.2 SkillBinding 审批语义）：rejected（用户经提案审批移除/驳回）
  // 与 pending（审批在途）的声明技能一律不回填 —— 编队回填是标准资产再对齐，
  // 不得绕过审批链复活用户明确撤销的绑定，也不得抢占在途审批的落盘权。
  const declaredRows = declaredSkillIds.length
    ? await prisma.skillBinding.findMany({
        where: { agentId: input.agentId, skillId: { in: declaredSkillIds } },
        select: { skillId: true, approvalStatus: true },
      })
    : [];
  const rowBySkillId = new Map(declaredRows.map((r) => [r.skillId, r]));
  const bindableSkillIds: string[] = [];
  for (const id of declaredSkillIds) {
    const row = rowBySkillId.get(id);
    if (row && (row.approvalStatus === "rejected" || row.approvalStatus === "pending")) {
      logger.warn(
        `[fleet-service] 技能绑定 ${id} 处于 ${row.approvalStatus} 审批状态，存量回填跳过（不复活/不抢占审批链裁决）`,
      );
      continue;
    }
    bindableSkillIds.push(id);
  }
  // bindSkills JSON 并集合并（不删用户自加项，不复活被审批链否决项）
  const mergedSkills = [...new Set([...existingSkillIds, ...bindableSkillIds])];
  if (mergedSkills.length !== existingSkillIds.length) {
    patch.bindSkills = JSON.stringify(mergedSkills);
  }
  // SkillBinding 表补行：可绑集合内无行的补齐（幂等 upsert，与 installPack P0-3 双写范式一致）
  let newlyBoundSkillCount = 0;
  const missingRows = bindableSkillIds.filter((id) => !rowBySkillId.has(id));
  if (missingRows.length > 0) {
    await createSkillBindings(input.workspaceId, input.agentId, missingRows);
    newlyBoundSkillCount = missingRows.length;
  }

  if (Object.keys(patch).length === 0 && newlyBoundSkillCount === 0) {
    return { changed: false, newlyBoundSkillCount: 0 };
  }
  if (Object.keys(patch).length > 0) {
    await prisma.agent.update({ where: { id: input.agentId }, data: patch });
  }
  return { changed: true, newlyBoundSkillCount };
}

/**
 * 幂等部署套餐编队：确定性 ID 缺啥补啥，已存在的 Agent 不覆盖（保留用户配置）。
 * 6+X 部署在 4+X 已开通的场景下自动复用核心 4 主，仅新增 HR/财务编队；
 * 已存在但配置不达标的存量编队 Agent 自动按七维标准回填缺失字段。
 */
export async function deployFleet(input: DeployFleetInput): Promise<FleetDeployResult> {
  const { workspaceId, packageMode, requestedBy } = input;
  const label = FLEET_PACKAGE_LABELS[packageMode];
  const mains = getFleetPackage(packageMode);
  // 打样解析：显式 pilotId 优先，否则按最新诊断行业自动匹配
  const pilotContext = await resolveWorkspacePilot(workspaceId, input.pilotId);
  const pilot = pilotContext?.preset ?? null;

  // 二阶段审计：预记录 pending（§3.5 配置与边界变更两阶段审计约定）
  const audit = await createAuditEntry({
    actor: requestedBy,
    action: AuditAction.FLEET_DEPLOYED,
    targetType: "fleet",
    targetId: packageMode,
    detail: pilot
      ? `部署标准编队：${label}（打样：${pilot.label}，蓝本诊断「${pilotContext!.proposalTitle}」）`
      : `部署标准编队：${label}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: {
      packageMode,
      phase: "pending",
      ...(pilot ? { pilotId: pilot.pilotId, proposalTitle: pilotContext!.proposalTitle } : {}),
    },
  });

  try {
    const [packSkills, packConnectors] = await Promise.all([
      resolvePackSkills(workspaceId),
      resolvePackConnectors(workspaceId),
    ]);
    const result: FleetDeployResult = {
      packageMode,
      createdMainCount: 0,
      createdSubCount: 0,
      backfilledCount: 0,
      reusedCount: 0,
      boundSkillCount: 0,
      boundConnectorCount: 0,
      skippedSkillSlugs: [],
      skippedConnectorSlugs: [],
    };

    for (const main of mains) {
      const mainAgentId = toScopedAgentId(workspaceId, main.templateId);
      const mainPilot = pilot?.mains[main.key] ?? null;
      const mainIndustryId = pilot?.industryId ?? input.industryId;
      const existingMain = await prisma.agent.findUnique({ where: { id: mainAgentId } });

      if (!existingMain) {
        const boundSkills = resolveSkillBindings(main.skillSlugs, packSkills, result);
        const boundConnectors = resolveConnectorBindings(main.connectorSlugs, packConnectors, result);
        await prisma.agent.create({
          data: {
            id: mainAgentId,
            workspaceId,
            ...buildStandardAgentData({
              name: main.name,
              role: main.role,
              description: main.description,
              category: main.category,
              automationLevel: main.automationLevel,
              boundSkills,
              boundConnectors,
              pluginHooks: main.pluginHooks,
              canDo: [
                `统筹「${main.name}」名下子 Agent 的任务编排与结果汇总`,
                main.description,
              ],
              cannotDo: [
                "未经审批的高危动作（资金、删除、对外承诺）",
                "绕过治理门禁直接执行 L3+ 高风险自动化动作",
              ],
              templateId: main.templateId,
              industryId: mainIndustryId,
              pilotPreset: pilot ?? undefined,
              pilotCustomization: mainPilot ?? undefined,
            }),
          },
        });
        result.createdMainCount += 1;
        await createSkillBindings(workspaceId, mainAgentId, boundSkills);
        await writeProvisionLog(workspaceId, mainAgentId, main.name, "deployed", packageMode);
      } else if (existingMain.source === "fleet") {
        // 存量回填：仅补齐缺失的七维标准字段 + 打样定制缺失项（含技能绑定补写）
        const boundConnectors = resolveConnectorBindings(main.connectorSlugs, packConnectors, result);
        const backfilled = await backfillExistingFleetAgent({
          existing: existingMain,
          workspaceId,
          agentId: mainAgentId,
          agentName: main.name,
          def: { automationLevel: main.automationLevel, skillSlugs: main.skillSlugs, pluginHooks: main.pluginHooks },
          packSkills,
          boundConnectors,
          industryId: mainIndustryId,
          pilotPreset: pilot ?? undefined,
          pilotCustomization: mainPilot ?? undefined,
        });
        if (backfilled.changed) {
          result.backfilledCount += 1;
          result.boundSkillCount += backfilled.newlyBoundSkillCount;
          await writeProvisionLog(workspaceId, mainAgentId, main.name, "backfilled", packageMode);
        } else {
          result.reusedCount += 1;
        }
      } else {
        // 同 ID 被非编队资产占用（理论不应发生，确定性 ID 带 fleet- 前缀）：跳过并告警
        result.reusedCount += 1;
        logger.warn(`[fleet-service] ID ${mainAgentId} 已被 source=${existingMain.source} 资产占用，跳过`);
      }

      for (const sub of main.subs) {
        const subAgentId = toScopedAgentId(workspaceId, sub.templateId);
        const subPilot = pilot?.subs[sub.key] ?? null;
        const existingSub = await prisma.agent.findUnique({ where: { id: subAgentId } });
        if (existingSub) {
          if (existingSub.source === "fleet") {
            const boundConnectors = resolveConnectorBindings(sub.connectorSlugs, packConnectors, result);
            const backfilled = await backfillExistingFleetAgent({
              existing: existingSub,
              workspaceId,
              agentId: subAgentId,
              agentName: sub.name,
              def: { automationLevel: sub.automationLevel, skillSlugs: sub.skillSlugs, pluginHooks: sub.pluginHooks },
              packSkills,
              boundConnectors,
              industryId: mainIndustryId,
              pilotPreset: pilot ?? undefined,
              pilotCustomization: subPilot ?? undefined,
            });
            if (backfilled.changed) {
              result.backfilledCount += 1;
              result.boundSkillCount += backfilled.newlyBoundSkillCount;
              await writeProvisionLog(workspaceId, subAgentId, sub.name, "backfilled", packageMode);
            } else {
              result.reusedCount += 1;
            }
          } else {
            result.reusedCount += 1;
          }
          continue;
        }
        const boundSkills = resolveSkillBindings(sub.skillSlugs, packSkills, result);
        const boundConnectors = resolveConnectorBindings(sub.connectorSlugs, packConnectors, result);
        await prisma.agent.create({
          data: {
            id: subAgentId,
            workspaceId,
            ...buildStandardAgentData({
              name: sub.name,
              role: `${main.name} · ${sub.name}`,
              description: sub.description,
              category: [main.stage, "fleet-sub", `fleet-${packageMode}`],
              automationLevel: sub.automationLevel,
              boundSkills,
              boundConnectors,
              pluginHooks: sub.pluginHooks,
              canDo: [sub.description],
              cannotDo: [
                "未经审批的高危动作（资金、删除、对外承诺）",
                "越权代理主 Agent 做出承诺性决策",
              ],
              templateId: sub.templateId,
              parentAgentId: mainAgentId,
              industryId: mainIndustryId,
              pilotPreset: pilot ?? undefined,
              pilotCustomization: subPilot ?? undefined,
            }),
          },
        });
        result.createdSubCount += 1;
        await createSkillBindings(workspaceId, subAgentId, boundSkills);
        await writeProvisionLog(workspaceId, subAgentId, sub.name, "deployed", packageMode);
      }
    }

    await updateAuditEntry({
      auditId: audit.auditId,
      status: "success",
      detail: pilot
        ? `部署完成：${label}（打样：${pilot.label}；新增主 ${result.createdMainCount}、子 ${result.createdSubCount}、回填 ${result.backfilledCount}、复用 ${result.reusedCount}）`
        : `部署完成：${label}（新增主 ${result.createdMainCount}、子 ${result.createdSubCount}、回填 ${result.backfilledCount}、复用 ${result.reusedCount}）`,
      contextSnapshot: {
        packageMode,
        createdMainCount: result.createdMainCount,
        createdSubCount: result.createdSubCount,
        backfilledCount: result.backfilledCount,
        reusedCount: result.reusedCount,
        boundSkillCount: result.boundSkillCount,
        boundConnectorCount: result.boundConnectorCount,
        ...(pilot ? { pilotId: pilot.pilotId, proposalTitle: pilotContext!.proposalTitle } : {}),
      },
    });
    return result;
  } catch (err) {
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "failed",
      detail: `部署失败：${label}（${err instanceof Error ? err.message : String(err)}）`,
      contextSnapshot: { packageMode, phase: "failed" },
    });
    throw err;
  }
}

// ── 总览查询 ─────────────────────────────────────────────────────

/**
 * 组装三套餐编队总览：部署态（Agent 表）+ 诊断三态（最新 CompassProposal 蓝图）。
 * 定义文案（名称/描述/头像/技能）由前端直接 import lib/fleet/fleet-blueprint，不在此重复下发。
 */
export async function getFleetOverview(workspaceId: string): Promise<FleetOverview> {
  const [fleetAgents, latestProposal] = await Promise.all([
    prisma.agent.findMany({
      where: { workspaceId, source: "fleet" },
      select: { id: true, templateId: true, status: true, parentAgentId: true },
    }),
    prisma.compassProposal.findFirst({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        country: true,
        industryName: true,
        packageMode: true,
        createdAt: true,
        submissionJson: true,
      },
    }),
  ]);

  const deployedByTemplate = new Map(fleetAgents.map((a) => [a.templateId, a]));

  // 最新诊断 → 蓝图三态（解析失败静默降级为无诊断，不阻断总览）
  let blueprintSkillMap: Map<string, { status: "active" | "recommended" | "pending"; reason?: string }> | null = null;
  let diagnosis: FleetOverview["diagnosis"] = null;
  if (latestProposal) {
    diagnosis = {
      proposalId: latestProposal.id,
      title: latestProposal.title,
      country: latestProposal.country,
      industryName: latestProposal.industryName,
      packageMode: latestProposal.packageMode,
      createdAt: latestProposal.createdAt.toISOString(),
      activeSkillTotal: 0,
      recommendedTotal: 0,
    };
    try {
      const parsed = CompassSubmissionSchema.safeParse(JSON.parse(latestProposal.submissionJson));
      if (parsed.success) {
        const blueprint = deriveAgentBlueprint(parsed.data as CompassSubmission);
        blueprintSkillMap = new Map(
          blueprint.agents.flatMap((agent) =>
            agent.skills.map((skill) => [
              skill.id,
              { status: skill.status, reason: skill.recommendationReason },
            ] as const),
          ),
        );
        diagnosis.activeSkillTotal = blueprint.activeSkillTotal;
        diagnosis.recommendedTotal = blueprint.recommendedTotal;
      }
    } catch {
      logger.warn("[fleet-service] 最新诊断快照解析失败，编队总览按无诊断降级");
    }
  }

  const packages: FleetPackageStatus[] = FLEET_PACKAGE_MODES.map((packageMode) => {
    const mains = getFleetPackage(packageMode);
    const mainStatuses: FleetMainStatus[] = mains.map((main: FleetMainDef & { subs: FleetSubDef[] }) => {
      const mainAgent = deployedByTemplate.get(main.templateId) ?? null;
      const subs: FleetSubStatus[] = main.subs.map((sub) => {
        const subAgent = deployedByTemplate.get(sub.templateId) ?? null;
        const blueprint = sub.questionId ? blueprintSkillMap?.get(sub.key) : undefined;
        return {
          key: sub.key,
          deployedAgentId: subAgent?.id ?? null,
          deployedStatus: subAgent?.status ?? null,
          blueprintStatus: blueprint?.status ?? null,
          recommendationReason: blueprint?.reason,
        };
      });
      return {
        key: main.key,
        deployedAgentId: mainAgent?.id ?? null,
        deployedSubCount: subs.filter((s) => s.deployedAgentId).length,
        subs,
      };
    });
    const deployedMainCount = mainStatuses.filter((m) => m.deployedAgentId).length;
    const deployedSubCount = mainStatuses.reduce((sum, m) => sum + m.deployedSubCount, 0);
    return {
      packageMode,
      label: FLEET_PACKAGE_LABELS[packageMode],
      deployedMainCount,
      deployedSubCount,
      isDeployed: deployedMainCount > 0,
      mains: mainStatuses,
    };
  });

  return { packages, diagnosis };
}
