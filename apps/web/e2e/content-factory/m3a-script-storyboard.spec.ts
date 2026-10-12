/**
 * M3-A 脚本与分镜 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md §7 Prompt 4 验证）：
 *   测试镜头时长总和、必填 CTA、禁用词、无授权资产、审批拦截。
 *   E2E：Brief → Script → Storyboard → 审批一个可生产版本。
 *
 * 三脚本并行证据链（同一 approved brief 可多次 generateScript）：
 *   脚本 A 正路径：生成草案（mock provider 确定性输出 splitDurationSec(30)
 *     → [4,22,4]，无模板编译 → generationPrompt 为空串）→ generatability
 *     探针暴露串行门禁第一道（SCRIPT_NOT_GENERATABLE / details.scriptStatus
 *     ="draft"）→ PUT storyboard 补 generationPrompt → 逐镜批准（decideShot
 *     仅限 draft 态）→ POST approval 201（acp-script-{id} 审批点落库，
 *     decision=pending）→ POST decision approved（ensure-then-decide 落决）→
 *     GET 复核 status=approved → 探针 generatable:true（可生产终态）
 *   脚本 B 超预算：PUT durations [10,20,10]（sum 40 > 30×1.1=33，编辑期
 *     不强制预算）→ 逐镜批准 + 整体批准（状态/镜头/提示词门全过）→ 探针
 *     STORYBOARD_DURATION_BUDGET_EXCEEDED details{totalDurationSec:40,
 *     targetDurationSec:30}
 *   脚本 C 合规+复刻+镜头门：PATCH title 命中 BrandKit.disallowedTerms
 *     （fixtures 注入 ["E2E禁用词"]）→ 400 SCRIPT_COMPLIANCE_BLOCKED
 *     details.matched；reference summary 命中复刻模式词表 → 400
 *     REFERENCE_REPLICATION_REQUESTED（防照搬他人成片）；整体批准后 3 镜
 *     均 pending → 探针 SCRIPT_NOT_GENERATABLE details.pendingShotIds
 *     （元素格式 "shotId(approvalStatus)"）
 *
 * M2B 链经 API 重放（UI 路径已由 m2b-campaign-strategy.spec.ts 验证）：
 *   campaigns POST（DRAFT）→ briefs/generate（3 角度）→ briefs/[id]/decision
 *   approved → transition PLANNED → transition IN_PRODUCTION（脚本生成
 *   窗口开启；DRAFT/PLANNED 仅限简报生成）
 *
 * Mock/真实边界：strategy/script provider 均为确定性 mock（P9-1 接 LLM），
 * 合规链 / 审批点 / 门禁 / 审计全部真实走 DB。
 *
 * 运行前提：
 *   - dev server 已启动且连测试库（复用 M1 长跑 server）
 *   - 测试 DB 已 prisma migrate deploy（含 M3-A video_scripts 迁移）
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory m3a-script-storyboard.spec.ts
 */
import { test, expect } from "@playwright/test"
import {
  M2A_BRAND_KIT_ID,
  M2A_PACK_ID,
  M2A_PRODUCT_ID,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
  seedContentFactoryE2EFixtures,
  seedM2ATemplateFixtures,
  seedM2BCampaignFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// mock provider 确定性输出（splitDurationSec(30)：head=4 / body=22 / tail=4）
const EXPECTED_DURATIONS = [4, 22, 4]
const MOCK_SHOT_IDS = ["shot-1", "shot-2", "shot-3"]
// assertScriptGeneratable 镜头门 details.pendingShotIds 元素格式
const EXPECTED_PENDING_SHOT_IDS = ["shot-1(pending)", "shot-2(pending)", "shot-3(pending)"]

interface StoryboardRow {
  shotId: string
  sequence: number
  durationSec: number
  visualDescription: string
  dialogue?: string
  caption?: string
  audioInstruction?: string
  generationPrompt?: string
  assetReferences?: string[]
  approvalStatus?: string
}

interface ScriptPayload {
  id: string
  status: string
  version: string
  targetDurationSec: number
  storyboard: StoryboardRow[]
}

// 时间戳后缀：防重跑残留数据干扰
const ts = Date.now()
const CAMPAIGN_NAME = `E2E战役M3A-${ts}`

test.describe("M3-A 脚本与分镜 E2E（真实全链路）", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("Brief→Script→Storyboard→逐镜批准→整体批准→可生产探针（A 正路径 / B 超预算 / C 合规+复刻）", async ({
    page,
  }) => {
    test.setTimeout(180_000)

    // ── 0. NextAuth 真实登录（cookie 落入 browser context）──
    await loginViaNextAuth(page)

    // ── 1. M2B 链 API 重放：创建战役（初始 DRAFT）──
    const createRes = await page.request.post(`${BASE_URL}/api/growth/campaigns`, {
      data: {
        brandKitId: M2A_BRAND_KIT_ID,
        industryPackId: M2A_PACK_ID,
        name: CAMPAIGN_NAME,
        businessGoal: "awareness",
        productIds: [M2A_PRODUCT_ID],
        targetAudience: "E2E 目标人群",
        channels: ["tiktok", "instagram"],
        locale: "zh-CN",
        budgetRange: "5000-10000 USD",
        description: "M3-A E2E 全链路验证战役",
      },
    })
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as {
      data: { campaign: { id: string; status: string } }
    }
    expect(created.data.campaign.status).toBe("DRAFT")
    const campaignId = created.data.campaign.id

    // ── 2. 一键生成 3 角度简报（DRAFT 窗口期内；mockStrategyProvider 确定性 3 条）──
    const generateRes = await page.request.post(
      `${BASE_URL}/api/growth/campaigns/${campaignId}/briefs/generate`,
      { data: {} },
    )
    expect(generateRes.status()).toBe(200)
    const generated = (await generateRes.json()) as {
      data: { result: { status: string; briefs: { id: string }[] } }
    }
    expect(generated.data.result.status).toBe("generated")
    expect(generated.data.result.briefs).toHaveLength(3)
    const briefId = generated.data.result.briefs[0]!.id

    // ── 3. 人工裁决：保留简报 #1（BRIEF_DECISION_REVIEW 审批留痕）──
    const briefDecisionRes = await page.request.post(
      `${BASE_URL}/api/growth/briefs/${briefId}/decision`,
      { data: { decision: "approved", reason: "E2E M3-A 保留 1 条简报" } },
    )
    expect(briefDecisionRes.status()).toBe(200)
    const briefDecision = (await briefDecisionRes.json()) as {
      data: { checkpoint: { decision: string } }
    }
    expect(briefDecision.data.checkpoint.decision).toBe("approved")

    // ── 4. 状态流转 DRAFT→PLANNED→IN_PRODUCTION（脚本生成窗口开启）──
    for (const toStatus of ["PLANNED", "IN_PRODUCTION"]) {
      const transitionRes = await page.request.post(
        `${BASE_URL}/api/growth/campaigns/${campaignId}/transition`,
        { data: { toStatus } },
      )
      expect(transitionRes.status()).toBe(200)
      const transitioned = (await transitionRes.json()) as {
        data: { campaign: { status: string } }
      }
      expect(transitioned.data.campaign.status).toBe(toStatus)
    }

    // ══ 脚本 A：正路径（生成 → 补提示词 → 逐镜批准 → 整体批准 → 可生产）══

    // ── 5. 生成脚本草案（同一 approved brief 可多次 generateScript）──
    const createARes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
      data: { briefId, targetDurationSec: 30 },
    })
    expect(createARes.status()).toBe(200)
    const createdA = (await createARes.json()) as {
      data: { result: { status: string; script: ScriptPayload } }
    }
    expect(createdA.data.result.status).toBe("generated")
    const scriptA = createdA.data.result.script
    expect(scriptA.status).toBe("draft")
    expect(scriptA.targetDurationSec).toBe(30)
    expect(scriptA.storyboard).toHaveLength(3)
    expect(scriptA.storyboard.map((s) => s.shotId)).toEqual(MOCK_SHOT_IDS)
    expect(scriptA.storyboard.map((s) => s.durationSec)).toEqual(EXPECTED_DURATIONS)
    expect(scriptA.storyboard.map((s) => s.approvalStatus)).toEqual([
      "pending",
      "pending",
      "pending",
    ])
    // 无模板编译 → generationPrompt 为空串（emptyPromptShotIds 门禁的触发源）
    expect(scriptA.storyboard.every((s) => s.generationPrompt === "")).toBe(true)

    // ── 6. 探针（草稿态）：串行门禁第一道——脚本状态门 ──
    const probeA0Res = await page.request.get(
      `${BASE_URL}/api/growth/scripts/${scriptA.id}/generatability`,
    )
    expect(probeA0Res.status()).toBe(200)
    const probeA0 = (await probeA0Res.json()) as {
      data: {
        generatable: boolean
        blockers: { code: string; details?: { scriptId?: string; scriptStatus?: string } }[]
      }
    }
    expect(probeA0.data.generatable).toBe(false)
    expect(probeA0.data.blockers[0]!.code).toBe("SCRIPT_NOT_GENERATABLE")
    expect(probeA0.data.blockers[0]!.details?.scriptStatus).toBe("draft")

    // ── 7. PUT storyboard 整表替换：补齐 generationPrompt（时长保持 [4,22,4] 预算内）──
    const putARows: StoryboardRow[] = scriptA.storyboard.map((row, i) => ({
      ...row,
      generationPrompt: `E2E 生成提示词 A${i + 1}`,
    }))
    const putARes = await page.request.put(
      `${BASE_URL}/api/growth/scripts/${scriptA.id}/storyboard`,
      { data: { rows: putARows } },
    )
    expect(putARes.status()).toBe(200)
    const putA = (await putARes.json()) as { data: { script: ScriptPayload } }
    expect(
      putA.data.script.storyboard.every(
        (s) => typeof s.generationPrompt === "string" && s.generationPrompt.length > 0,
      ),
    ).toBe(true)
    expect(Number(putA.data.script.version)).toBeGreaterThan(Number(scriptA.version))

    // ── 8. 逐镜批准（decideShot 仅限 draft 态；重复裁决以最后一次为准）──
    for (const shotId of MOCK_SHOT_IDS) {
      const shotRes = await page.request.post(
        `${BASE_URL}/api/growth/scripts/${scriptA.id}/shots/${shotId}/decision`,
        { data: { decision: "approved", reason: `E2E 批准镜头 ${shotId}` } },
      )
      expect(shotRes.status()).toBe(200)
      const shotBody = (await shotRes.json()) as { data: { script: ScriptPayload } }
      const shot = shotBody.data.script.storyboard.find((s) => s.shotId === shotId)
      expect(shot?.approvalStatus).toBe("approved")
    }

    // ── 9. 整体审批：创建审批点（201；acp-script-{id}；BRIEF_DECISION_REVIEW 非
    //       自动白名单 → decision=pending）──
    const approvalARes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptA.id}/approval`,
    )
    expect(approvalARes.status()).toBe(201)
    const approvalA = (await approvalARes.json()) as {
      data: { checkpoint: { checkpointId: string; decision: string; triggerReason: string } }
    }
    expect(approvalA.data.checkpoint.checkpointId).toBe(`acp-script-${scriptA.id}`)
    expect(approvalA.data.checkpoint.decision).toBe("pending")
    expect(approvalA.data.checkpoint.triggerReason).toBe("brief.decision.review")

    // ── 10. 整体裁决 approved（ensure-then-decide：审批点已存在则直接落决）──
    const decideARes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptA.id}/decision`,
      { data: { decision: "approved", reason: "E2E 整体批准脚本 A" } },
    )
    expect(decideARes.status()).toBe(200)
    const decideA = (await decideARes.json()) as {
      data: { checkpoint: { decision: string } }
    }
    expect(decideA.data.checkpoint.decision).toBe("approved")

    // ── 11. 复核脚本状态 + 探针终态：状态/镜头/提示词/素材/合规五门全过 → 可生产 ──
    const getARes = await page.request.get(`${BASE_URL}/api/growth/scripts/${scriptA.id}`)
    expect(getARes.status()).toBe(200)
    const gotA = (await getARes.json()) as { data: { script: ScriptPayload } }
    expect(gotA.data.script.status).toBe("approved")

    const probeA1Res = await page.request.get(
      `${BASE_URL}/api/growth/scripts/${scriptA.id}/generatability`,
    )
    expect(probeA1Res.status()).toBe(200)
    const probeA1 = (await probeA1Res.json()) as {
      data: { scriptId: string; generatable: boolean; blockers: unknown[] }
    }
    expect(probeA1.data.scriptId).toBe(scriptA.id)
    expect(probeA1.data.generatable).toBe(true)
    expect(probeA1.data.blockers).toEqual([])

    // ══ 脚本 B：超预算门禁（时长 ±10% 强制在生成门禁，编辑期不强制）══

    const createBRes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
      data: { briefId, targetDurationSec: 30 },
    })
    expect(createBRes.status()).toBe(200)
    const createdB = (await createBRes.json()) as {
      data: { result: { script: ScriptPayload } }
    }
    const scriptB = createdB.data.result.script

    // ── 12. PUT durations [10,20,10]（sum 40 > 33）：编辑期放行，落库成功 ──
    const putBRows: StoryboardRow[] = scriptB.storyboard.map((row, i) => ({
      ...row,
      durationSec: [10, 20, 10][i]!,
      generationPrompt: `E2E 生成提示词 B${i + 1}`,
    }))
    const putBRes = await page.request.put(
      `${BASE_URL}/api/growth/scripts/${scriptB.id}/storyboard`,
      { data: { rows: putBRows } },
    )
    expect(putBRes.status()).toBe(200)
    const putB = (await putBRes.json()) as { data: { script: ScriptPayload } }
    expect(putB.data.script.storyboard.map((s) => s.durationSec)).toEqual([10, 20, 10])

    // ── 13. 逐镜批准 + 整体批准（状态/镜头/提示词门全过，仅剩时长门）──
    for (const shotId of MOCK_SHOT_IDS) {
      const shotRes = await page.request.post(
        `${BASE_URL}/api/growth/scripts/${scriptB.id}/shots/${shotId}/decision`,
        { data: { decision: "approved" } },
      )
      expect(shotRes.status()).toBe(200)
    }
    const approvalBRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptB.id}/approval`,
    )
    expect(approvalBRes.status()).toBe(201)
    const decideBRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptB.id}/decision`,
      { data: { decision: "approved" } },
    )
    expect(decideBRes.status()).toBe(200)

    // ── 14. 探针：STORYBOARD_DURATION_BUDGET_EXCEEDED details{totalDurationSec:40,
    //       targetDurationSec:30} ──
    const probeBRes = await page.request.get(
      `${BASE_URL}/api/growth/scripts/${scriptB.id}/generatability`,
    )
    expect(probeBRes.status()).toBe(200)
    const probeB = (await probeBRes.json()) as {
      data: {
        generatable: boolean
        blockers: {
          code: string
          details?: { totalDurationSec?: number; targetDurationSec?: number }
        }[]
      }
    }
    expect(probeB.data.generatable).toBe(false)
    expect(probeB.data.blockers[0]!.code).toBe("STORYBOARD_DURATION_BUDGET_EXCEEDED")
    expect(probeB.data.blockers[0]!.details?.totalDurationSec).toBe(40)
    expect(probeB.data.blockers[0]!.details?.targetDurationSec).toBe(30)

    // ══ 脚本 C：合规防线 + 复刻防御 + 镜头门（pendingShotIds）══

    const createCRes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
      data: { briefId, targetDurationSec: 30 },
    })
    expect(createCRes.status()).toBe(200)
    const createdC = (await createCRes.json()) as {
      data: { result: { script: ScriptPayload } }
    }
    const scriptC = createdC.data.result.script

    // ── 15. PATCH title 命中 BrandKit.disallowedTerms（["E2E禁用词"]）→ 400，
    //       details 为 runComplianceChain 完整合规结果（含 matched）──
    const patchCRes = await page.request.patch(
      `${BASE_URL}/api/growth/scripts/${scriptC.id}`,
      { data: { title: "E2E禁用词 违规标题" } },
    )
    expect(patchCRes.status()).toBe(400)
    const patchC = (await patchCRes.json()) as {
      success: boolean
      code: string
      details?: { blocked?: boolean; matched?: string[] }
    }
    expect(patchC.success).toBe(false)
    expect(patchC.code).toBe("SCRIPT_COMPLIANCE_BLOCKED")
    expect(patchC.details?.blocked).toBe(true)
    expect(patchC.details?.matched).toContain("E2E禁用词")

    // ── 16. reference 结构化摘要命中复刻模式词表（"复刻原"）→ 400（防照搬他人成片；
    //       仅接受用户填写的结构化摘要/字幕，不做外部抓取）──
    const refCRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptC.id}/reference`,
      {
        data: {
          title: "E2E 参考视频",
          summary: "希望复刻原视频的运镜节奏与口播结构，逐帧照搬原片",
          transcript: "",
        },
      },
    )
    expect(refCRes.status()).toBe(400)
    const refC = (await refCRes.json()) as { success: boolean; code: string }
    expect(refC.success).toBe(false)
    expect(refC.code).toBe("REFERENCE_REPLICATION_REQUESTED")

    // ── 17. 整体批准（3 镜均未裁决）→ 探针暴露串行门禁第二道：镜头门 ──
    const approvalCRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptC.id}/approval`,
    )
    expect(approvalCRes.status()).toBe(201)
    const decideCRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${scriptC.id}/decision`,
      { data: { decision: "approved" } },
    )
    expect(decideCRes.status()).toBe(200)

    const probeCRes = await page.request.get(
      `${BASE_URL}/api/growth/scripts/${scriptC.id}/generatability`,
    )
    expect(probeCRes.status()).toBe(200)
    const probeC = (await probeCRes.json()) as {
      data: {
        generatable: boolean
        blockers: { code: string; details?: { pendingShotIds?: string[] } }[]
      }
    }
    expect(probeC.data.generatable).toBe(false)
    expect(probeC.data.blockers[0]!.code).toBe("SCRIPT_NOT_GENERATABLE")
    expect(probeC.data.blockers[0]!.details?.pendingShotIds).toEqual(EXPECTED_PENDING_SHOT_IDS)

    // ── 18. 截图存证（会话健康 + 全链路完成态）──
    await page.goto(`${BASE_URL}/growth/campaigns`)
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m3a-script-storyboard.png`,
      fullPage: true,
    })
  })
})
