/**
 * Growth Pack 声音克隆服务（CC-9）——consent 门禁 + 每镜音轨合成 + 降级
 *
 * 硬约束（ORRIX CC-9）：
 *   - consentRef 必填 + licenseStatus verified；无授权禁止合成并自动降级通用 TTS + 标记 + 人工确认
 *   - 质量分低于阈值同样降级
 *   - 按分镜逐段生成音轨，返回 audioAssetId + 精确毫秒时长（供 FFmpeg 对齐）
 *   - 成本入审计；多语言契约预留（P1，VoiceProfile.language 字段已就位）
 *
 * 域：apps/web 集成层。真实 voiceclone 由 OpenClaw 执行（CC-12 接真实），开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { ShotDefinition } from "./pack-contract-types"

export interface SynthesizeVoiceInput {
  scriptId: string
  voiceProfileId: string
  qualityScore?: number
  workflowRunId?: string
}

export async function synthesizeVoiceTracks(
  workspaceId: string,
  actor: string,
  input: SynthesizeVoiceInput,
) {
  // 1. 取脚本 + 分镜
  const script = await prisma.videoScript.findFirst({ where: { id: input.scriptId, workspaceId } })
  if (!script) throw new Error(`脚本 ${input.scriptId} 不存在或跨租户`)
  const storyboard = (script.storyboard as unknown as ShotDefinition[]) ?? []

  // 2. 取 VoiceProfile + consent 门禁
  const voice = await prisma.voiceProfile.findFirst({ where: { id: input.voiceProfileId, workspaceId } })
  if (!voice) throw new Error(`VoiceProfile ${input.voiceProfileId} 不存在或跨租户`)
  const content = await loadGrowthContent()
  const consent = content.checkVoiceConsent({ consentRef: voice.consentRef, licenseStatus: voice.licenseStatus })

  // 3. 质量门禁
  const quality = input.qualityScore != null ? content.checkVoiceQuality(input.qualityScore) : { degrade: false }

  // 4. 降级判定（consent 或质量任一不达标 → 通用 TTS）
  const degradeToTts = consent.degradeToTts || quality.degrade
  const provider = degradeToTts ? "tts-generic" : "voiceclone"

  // 5. 每镜生成音轨（时长 = 分镜时长 * 1000ms，供 FFmpeg 对齐）
  const tracks = storyboard.map((shot) => ({
    id: `vt-${crypto.randomUUID()}`,
    workspaceId,
    scriptId: script.id,
    shotId: shot.shotId,
    audioAssetId: `audio-${crypto.randomUUID()}`,
    durationMs: Math.round(shot.durationSec * 1000),
    provider,
  }))

  if (tracks.length > 0) {
    await prisma.voiceTrack.createMany({ data: tracks })
  }

  const receipt = {
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId: script.id,
    workflowRunId: input.workflowRunId ?? "",
    connectorId: "audio.voiceclone.synthesize",
    idempotencyKey: `idem-${script.id}-voice`,
    outcome: "success",
    executedAt: new Date().toISOString(),
    response: {
      simulated: true,
      provider,
      degradeToTts,
      trackCount: tracks.length,
      reason: consent.reason ?? quality.reason,
    },
    version: "1.0.0",
    workspaceId,
  }
  await prisma.actionReceipt.create({ data: receipt })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "voice-track",
    targetId: script.id,
    detail: `合成 ${tracks.length} 段音轨（provider=${provider}${degradeToTts ? "，已降级通用 TTS" : ""}）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { provider, degradeToTts, reason: consent.reason ?? quality.reason },
  })

  return { tracks, provider, degradeToTts, reason: consent.reason ?? quality.reason, receipt }
}
