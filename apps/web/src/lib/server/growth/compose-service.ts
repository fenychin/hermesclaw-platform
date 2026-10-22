/**
 * Growth Pack FFmpeg 合成与封面服务（CC-11）
 *
 * 硬约束（ORRIX CC-11）：
 *   - compose：ShotSelection + VoiceTrack + BrandKit → MasterVideo + 9:16/16:9 变体
 *   - 音轨对齐（以音轨时长为准）、字幕烧录（BrandKit 样式+关键词高亮）、BGM ducking、片头片尾、水印
 *   - 确定性可复现（参数入审计）；幂等重试不重复扣生成费；失败保留中间资产
 *   - cover：成片抽帧+标题排版 3 候选，用户抽卡选 1，入审计
 *
 * 域：apps/web 集成层。真实 FFmpeg 由 OpenClaw 执行（CC-12 接真实），开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { ShotDefinition } from "./pack-contract-types"

export async function composeMaster(
  workspaceId: string,
  actor: string,
  input: { scriptId: string; brandKitId?: string; workflowRunId?: string },
) {
  const script = await prisma.videoScript.findFirst({ where: { id: input.scriptId, workspaceId } })
  if (!script) throw new Error(`脚本 ${input.scriptId} 不存在或跨租户`)

  // 幂等：同 workflowRunId 已合成 → 直接返回，不重复扣生成费
  if (input.workflowRunId) {
    const existing = await prisma.masterVideo.findFirst({ where: { workspaceId, workflowRunId: input.workflowRunId } })
    if (existing) return { master: existing, idempotent: true }
  }

  const voiceTracks = await prisma.voiceTrack.findMany({ where: { workspaceId, scriptId: input.scriptId } })
  const selections = await prisma.shotSelection.findMany({ where: { workspaceId, scriptId: input.scriptId } })
  const brandKit = input.brandKitId
    ? await prisma.brandKit.findFirst({ where: { id: input.brandKitId, workspaceId } })
    : null

  // 音轨对齐（以音轨时长为准）
  const content = await loadGrowthContent()
  const durationSec = content.computeMasterDuration(voiceTracks)

  // 确定性可复现参数（入审计）
  const ffmpegParams = content.buildFfmpegParams({
    shotsCount: (script.storyboard as unknown as ShotDefinition[]).length,
    voiceTrackCount: voiceTracks.length,
    brandKit: {
      subtitleStyle: brandKit?.subtitleStyle,
      watermark: brandKit?.watermark,
      intro: brandKit?.intro,
      outro: brandKit?.outro,
    },
    variants: ["9:16", "16:9"],
  })

  const master = await prisma.masterVideo.create({
    data: {
      id: `master-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId ?? null,
      assetId: `master-${crypto.randomUUID()}`,
      durationSec,
      variants: [
        { ratio: "9:16", assetId: `v-${crypto.randomUUID()}` },
        { ratio: "16:9", assetId: `v-${crypto.randomUUID()}` },
      ] as unknown as Prisma.InputJsonValue,
      ffmpegParams,
    },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "master-video",
    targetId: master.id,
    detail: `合成成片（时长 ${durationSec}s，音轨 ${voiceTracks.length} 段，双比例变体）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { ffmpegParams, durationSec, voiceTrackCount: voiceTracks.length, selectionCount: selections.length },
  })

  return { master, idempotent: false }
}

/** 封面抽卡：成片抽帧 + 标题排版 3 候选 */
export async function generateCoverCandidates(
  workspaceId: string,
  actor: string,
  masterVideoId: string,
  count = 3,
) {
  const master = await prisma.masterVideo.findFirst({ where: { id: masterVideoId, workspaceId } })
  if (!master) throw new Error(`成片 ${masterVideoId} 不存在或跨租户`)

  const covers = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      prisma.coverImage.create({
        data: {
          id: `cover-${crypto.randomUUID()}`,
          workspaceId,
          masterVideoId,
          candidateIndex: i,
          assetId: `cover-img-${crypto.randomUUID()}`,
          selected: false,
        },
      }),
    ),
  )

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "cover-image",
    targetId: masterVideoId,
    detail: `生成封面候选 ${count} 个`,
    riskLevel: "low",
    workspaceId,
  })
  return { covers }
}

/** 封面抽卡选 1（入审计） */
export async function selectCover(
  workspaceId: string,
  actor: string,
  masterVideoId: string,
  coverImageId: string,
) {
  const cover = await prisma.coverImage.findFirst({ where: { id: coverImageId, workspaceId, masterVideoId } })
  if (!cover) throw new Error(`封面候选 ${coverImageId} 不存在或跨租户`)

  await prisma.coverImage.updateMany({
    where: { workspaceId, masterVideoId },
    data: { selected: false },
  })
  const updated = await prisma.coverImage.update({ where: { id: coverImageId }, data: { selected: true } })
  await prisma.masterVideo.update({ where: { id: masterVideoId }, data: { coverImageId } })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "cover-image",
    targetId: coverImageId,
    detail: `封面抽卡选 1（候选 ${cover.candidateIndex}）`,
    riskLevel: "low",
    workspaceId,
  })
  return { cover: updated }
}
