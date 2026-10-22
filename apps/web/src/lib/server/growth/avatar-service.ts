/**
 * 数字人视频服务（P1 · digital-human Agent）
 *
 * 链路定位：口播稿（VideoScript）+ 预设形象 → 口型 TTS + 形象驱动 → MasterVideo
 *   → 复用成片审批 / 分发 / 监控 / 下一条建议全链路。
 *   替代爆款复刻的 shots(分镜候选) + voice(配音) 两阶段（数字人为单镜连续口播）。
 *
 * 硬约束：
 *   - 形象库为内置预设（const 内嵌，配置即路由）；自定义形象走后续资产通道
 *   - 成本熔断与 shot-service 同源（checkBudget：1 镜 × 1 候选口径）
 *   - 真实口型驱动/合成由 OpenClaw 执行，开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"

/** 数字人形象预设库（TikTok 原生感取向；v1 内置 4 款，后续可配置化下发） */
export interface AvatarPreset {
  id: string
  name: string
  /** 形象风格描述（展示 + 合成提示词同源） */
  style: string
  /** 口播语速倾向 */
  pace: "brisk" | "steady" | "calm"
  /** 适用场景标签（前端选择引导） */
  scenes: string[]
}

export const AVATAR_PRESETS: AvatarPreset[] = [
  {
    id: "ava-street",
    name: "街头达人",
    style: "街头潮流穿搭 · 手持产品近景 · 快切运镜",
    pace: "brisk",
    scenes: ["潮品种草", "开箱测评", "促销冲量"],
  },
  {
    id: "ava-hostess",
    name: "亲和主播",
    style: "暖调直播间布光 · 直视镜头 · 手势强调",
    pace: "steady",
    scenes: ["好物推荐", "功效讲解", "粉丝互动"],
  },
  {
    id: "ava-expert",
    name: "职场专家",
    style: "办公室场景 · 白衬衫 · 数据图表背景",
    pace: "calm",
    scenes: ["B2B 讲解", "行业洞察", "产品对比"],
  },
  {
    id: "ava-tech",
    name: "科技极客",
    style: "极简暗调背景 · 桌面产品阵列 · 冷光",
    pace: "steady",
    scenes: ["数码评测", "功能演示", "新品首发"],
  },
]

export function getAvatarPreset(id: string): AvatarPreset {
  const preset = AVATAR_PRESETS.find((a) => a.id === id)
  if (!preset) throw new Error(`数字人形象 ${id} 不存在（内置预设：${AVATAR_PRESETS.map((a) => a.id).join(" / ")}）`)
  return preset
}

export interface ComposeAvatarInput {
  scriptId: string
  avatarId: string
  renderProfileId: string
  workflowRunId?: string
}

/**
 * 数字人合成：口播稿 + 形象 → MasterVideo（单 variants，9:16 竖版优先）。
 * 口播 TTS 内嵌于合成（无独立 voice 阶段）；成本按 1 镜 × 1 候选熔断。
 */
export async function composeAvatarVideo(
  workspaceId: string,
  actor: string,
  input: ComposeAvatarInput,
) {
  const script = await prisma.videoScript.findFirst({ where: { id: input.scriptId, workspaceId } })
  if (!script) throw new Error(`口播稿 ${input.scriptId} 不存在或跨租户`)

  const avatar = getAvatarPreset(input.avatarId)

  const render = await prisma.renderProfile.findFirst({ where: { id: input.renderProfileId, workspaceId } })
  if (!render) throw new Error(`RenderProfile ${input.renderProfileId} 不存在或跨租户`)

  // 成本熔断：数字人按 1 镜 1 候选口径（与 shot-service 同源公式）
  const content = await loadGrowthContent()
  const budget = content.checkBudget(1, 1, render.unitPrice, render.maxCostPerRun)
  if (!budget.ok) throw new Error(budget.reason ?? "预估成本超预算，熔断暂停")

  const storyboard = (script.storyboard as unknown as Array<{ durationSec?: number }>) ?? []
  const durationSec = storyboard.reduce((sum, s) => sum + (s.durationSec ?? 3), 0) || 15

  const master = await prisma.masterVideo.create({
    data: {
      id: `master-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId ?? null,
      assetId: `avatar-${crypto.randomUUID()}`,
      durationSec,
      variants: [
        { ratio: "9:16", assetId: `av-${crypto.randomUUID()}`, avatar: avatar.id, style: avatar.style },
      ] as unknown as Prisma.InputJsonValue,
      ffmpegParams: "",
    },
  })

  const receipt = {
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId: master.id,
    workflowRunId: input.workflowRunId ?? "",
    connectorId: "avatar.video.compose",
    idempotencyKey: `idem-${master.id}-avatar.video.compose`,
    outcome: "success" as const,
    executedAt: new Date().toISOString(),
    response: { simulated: true, avatarId: avatar.id, durationSec, tts: "SIMULATED 口型驱动" },
    version: "1.0.0",
    workspaceId,
  }
  await prisma.actionReceipt.create({ data: receipt })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "master-video",
    targetId: master.id,
    detail: `数字人合成（形象「${avatar.name}」，${durationSec}s，成本 ${budget.totalCost}）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { avatarId: avatar.id, provider: render.provider, model: render.model, cost: budget.totalCost },
  })

  return { master: { id: master.id, durationSec }, avatar, cost: budget.totalCost, receipt }
}
