import { prisma } from "@/lib/prisma"
import {
  loadIndustryManifest,
  loadIndustrySkills,
  loadIndustryWorkflow,
} from "@hermesclaw/industry-pack-sdk"
import {
  ScheduleTemplateSchema,
  USER_SCHEDULE_VERSION,
  type ScheduleTemplate,
  type ScheduleTemplateInput,
} from "@hermesclaw/event-contracts"
import { SUPPORTED_NODE_TYPES, mapNodeType } from "@/lib/server/workflow/runtime-engine"

const DEFAULT_CRON = "0 9 * * 1-5"

function toDbWorkflowCandidates(workspaceId: string, workflowId: string): string[] {
  return [
    `${workspaceId}:${workflowId}`,
    `wf-${workflowId}`,
    workflowId,
  ]
}

function collectInputs(steps: ReturnType<typeof loadIndustryWorkflow>["steps"]): ScheduleTemplateInput[] {
  const inputs = new Map<string, ScheduleTemplateInput>()
  for (const step of steps?.steps ?? []) {
    for (const input of step.inputs ?? []) {
      if (!inputs.has(input.key)) {
        inputs.set(input.key, {
          key: input.key,
          label: input.label,
          type: input.type,
          required: input.required,
          placeholder: input.placeholder,
          options: input.options,
        })
      }
    }
  }
  return [...inputs.values()]
}

function requiredSkillsAreInstalled(
  requiredSkills: string[],
  packSkills: Array<{ id: string; status?: string }>,
  dbSkills: Array<{ id: string; name: string; status: string; isValid: boolean }>,
): boolean {
  return requiredSkills.every((skillId) => {
    const asset = packSkills.find((skill) => skill.id === skillId)
    if (!asset || (asset.status && asset.status !== "active")) return false

    const candidates = new Set([
      skillId,
      `skill-${skillId}`,
      `skill-ft-${skillId}`,
    ])
    return dbSkills.some((skill) => (
      skill.status === "active" &&
      skill.isValid &&
      (candidates.has(skill.id) || skill.name === skillId)
    ))
  })
}

export async function listRunnableScheduleTemplates(workspaceId: string): Promise<ScheduleTemplate[]> {
  const installations = await prisma.industryPackInstallation.findMany({
    where: { workspaceId, status: "installed" },
    select: { packId: true, packVersion: true },
  })

  if (installations.length === 0) return []

  const dbSkills = await prisma.skill.findMany({
    where: { workspaceId, status: "active" },
    select: { id: true, name: true, status: true, isValid: true },
  })

  const templates: ScheduleTemplate[] = []

  for (const installation of installations) {
    const manifest = loadIndustryManifest(installation.packId)
    if (manifest.status !== "active" || manifest.version !== installation.packVersion) continue

    const packSkills = loadIndustrySkills(installation.packId)
    for (const workflowId of manifest.directory?.workflows ?? []) {
      const workflowAsset = loadIndustryWorkflow(installation.packId, workflowId)
      const { meta, dag, steps } = workflowAsset
      if (!dag || !steps) continue
      if (dag.automationLevel !== "L1" && dag.automationLevel !== "L2") continue
      if (dag.riskLevel !== "low" && dag.riskLevel !== "medium") continue
      if (dag.nodes.some((node) => !SUPPORTED_NODE_TYPES.includes(mapNodeType(node.config?.nodeType as string || node.kind)))) continue
      if (dag.nodes.some((node) => mapNodeType(node.config?.nodeType as string || node.kind) === "human-approval")) continue
      if (!requiredSkillsAreInstalled(dag.requiredSkills, packSkills, dbSkills)) continue

      const dbWorkflow = await prisma.workflow.findFirst({
        where: {
          workspaceId,
          status: "active",
          OR: [
            { id: { in: toDbWorkflowCandidates(workspaceId, workflowId) } },
            { templateId: dag.templateId ?? `ft-${workflowId}` },
          ],
        },
        select: { id: true },
      })
      if (!dbWorkflow) continue

      templates.push(ScheduleTemplateSchema.parse({
        version: USER_SCHEDULE_VERSION,
        id: `${installation.packId}:${workflowId}`,
        packId: installation.packId,
        packVersion: installation.packVersion,
        workflowId: dbWorkflow.id,
        title: meta.title,
        description: meta.description,
        defaultCron: DEFAULT_CRON,
        riskLevel: dag.riskLevel,
        requiredAutomationLevel: dag.automationLevel,
        inputs: collectInputs(steps),
      }))
    }
  }

  return templates
}

export async function getRunnableScheduleTemplate(
  workspaceId: string,
  templateId: string,
): Promise<ScheduleTemplate | null> {
  const templates = await listRunnableScheduleTemplates(workspaceId)
  return templates.find((template) => template.id === templateId) ?? null
}

export function validateTemplateInputs(
  template: ScheduleTemplate,
  inputContext: Record<string, unknown>,
): string[] {
  return template.inputs
    .filter((input) => input.required)
    .filter((input) => {
      const value = inputContext[input.key]
      return value === undefined || value === null || value === ""
    })
    .map((input) => input.label)
}
