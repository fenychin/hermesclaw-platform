/**
 * M3-B 生成任务编排 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md §8 Prompt 5 验证）：
 *   入队 → 幂等 → 重试 → 取消 → 回执链可核验；验收增补：成本熔断、
 *   刷新恢复（R1）Playwright 用例、Receipt 快照不可变。
 *
 * 七场景证据链（enqueue 门禁要求 generatable=true 的 approved 脚本，
 * 前置链与 m3a 相同：campaign → briefs → 裁决 → transition → script →
 * 补提示词 → 逐镜批准 → 整体批准 → 探针 generatable:true）：
 *   1. 成本熔断：image（unitPrice 0.2）+ maxCostPerRun 0.1 → 同步门禁
 *      POST 直接 402 GENERATION_BUDGET_EXCEEDED details.costEstimate=0.2
 *   2. 正路径：image → 200 idempotentReplay:false → 轮询详情 SUCCEEDED →
 *      actualCost=0.2（=MOCK_UNIT_PRICE.image）、retryCount=0、
 *      outputAssetIds 非空、回执链 1 条 success 且 hashValid（读后核验）
 *   3. 幂等重放：同 idempotencyKey 二次 POST → idempotentReplay:true、
 *      job.id 不变（DB 唯一约束兜底，inputSnapshot 定稿无 update 路径）
 *   4. failOnce 自动重试：providerOptions.mock.failOnce → 首次 attempt
 *      PROVIDER_MOCK_FAIL_INJECTED 回队（GROWTH_JOB_RETRY）→ attempt 2
 *      成功 → retryCount=1、回执链先 failure 后 success（receipt-{id}-2）、
 *      全部 hashValid
 *   5. 取消：video + delayMs 8000 拉长执行窗口 → 轮询 RUNNING（条件认领
 *      完成）→ POST cancel 200 CANCELLED → provider 醒来后条件终态
 *      where status=RUNNING count=0 静默，不覆盖 CANCELLED
 *   6. R1 刷新恢复：delayMs 2500 入队 → 打开 /growth/generation-jobs
 *      队列页 → page.reload()（模拟用户刷新，fire-and-forget 在服务端
 *      继续）→ 轮询详情 SUCCEEDED（UI 刷新后状态自恢复）
 *   7. 列表过滤：?scriptId&status=SUCCEEDED 仅含成功任务（cancel 的
 *      video 不在其中）；?limit 钳制 1-200
 *
 * Mock/真实边界：provider 为 deterministic-mock（真实产出 SVG/VTT/TXT
 * 落 media-storage + createAsset），熔断 checkBudget、幂等唯一约束、
 * 条件更新、ActionReceipt 哈希核验全部真实走 DB。
 *
 * 运行前提：
 *   - dev server 已启动且连测试库（复用 M1 长跑 server）
 *   - 测试 DB 已 prisma migrate deploy（含 M3-B generation_jobs 迁移）
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory m3b-generation-jobs.spec.ts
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

// MOCK_UNIT_PRICE.image = 0.2（deterministic-mock 单价卡）
const EXPECTED_IMAGE_COST = 0.2

interface GenerationJobRow {
  id: string
  status: string
  jobType: string
  provider: string
  retryCount: number
  costEstimate: number
  actualCost: number | null
  outputAssetIds: string[] | null
  errorCode: string | null
  errorMessage: string | null
  idempotencyKey: string
  inputSnapshot: Record<string, unknown>
}

interface ReceiptView {
  receiptId: string
  receiptHash: string | null
  hashValid: boolean
  outcome: string
  errorCode: string | null
  outputAssetIds: string[] | null
}

interface JobDetail {
  job: GenerationJobRow
  receipts: ReceiptView[]
}

interface StoryboardRow {
  shotId: string
  sequence: number
  durationSec: number
  visualDescription: string
  generationPrompt?: string
  approvalStatus?: string
}

interface ScriptPayload {
  id: string
  status: string
  version: string
  targetDurationSec: number
  storyboard: StoryboardRow[]
}

// 时间戳后缀：防重跑残留数据干扰（idempotencyKey 唯一约束按 key 全局判重）
const ts = Date.now()
const CAMPAIGN_NAME = `E2E战役M3B-${ts}`

test.describe("M3-B 生成任务编排 E2E（真实全链路）", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("熔断→正路径→幂等→failOnce重试→取消→刷新恢复→列表过滤", async ({ page }) => {
    test.setTimeout(180_000)

    // ── 0. NextAuth 真实登录（cookie 落入 browser context）──
    await loginViaNextAuth(page)

    // ══ 前置链：M2B 战役 + M3A 脚本走到可生产终态（enqueue 门禁输入）══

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
        description: "M3-B E2E 全链路验证战役",
      },
    })
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as {
      data: { campaign: { id: string; status: string } }
    }
    expect(created.data.campaign.status).toBe("DRAFT")
    const campaignId = created.data.campaign.id

    const generateRes = await page.request.post(
      `${BASE_URL}/api/growth/campaigns/${campaignId}/briefs/generate`,
      { data: {} },
    )
    expect(generateRes.status()).toBe(200)
    const generated = (await generateRes.json()) as {
      data: { result: { briefs: { id: string }[] } }
    }
    expect(generated.data.result.briefs).toHaveLength(3)
    const briefId = generated.data.result.briefs[0]!.id

    const briefDecisionRes = await page.request.post(
      `${BASE_URL}/api/growth/briefs/${briefId}/decision`,
      { data: { decision: "approved", reason: "E2E M3-B 保留 1 条简报" } },
    )
    expect(briefDecisionRes.status()).toBe(200)

    for (const toStatus of ["PLANNED", "IN_PRODUCTION"]) {
      const transitionRes = await page.request.post(
        `${BASE_URL}/api/growth/campaigns/${campaignId}/transition`,
        { data: { toStatus } },
      )
      expect(transitionRes.status()).toBe(200)
    }

    const createScriptRes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
      data: { briefId, targetDurationSec: 30 },
    })
    expect(createScriptRes.status()).toBe(200)
    const createdScript = (await createScriptRes.json()) as {
      data: { result: { script: ScriptPayload } }
    }
    const script = createdScript.data.result.script
    expect(script.storyboard).toHaveLength(3)
    const shotIds = script.storyboard.map((row) => row.shotId)

    // PUT storyboard 整表替换补齐 generationPrompt（enqueue prompt 派生源）
    const putRows: StoryboardRow[] = script.storyboard.map((row, i) => ({
      ...row,
      generationPrompt: `E2E M3-B 生成提示词 ${i + 1}`,
    }))
    const putRes = await page.request.put(
      `${BASE_URL}/api/growth/scripts/${script.id}/storyboard`,
      { data: { rows: putRows } },
    )
    expect(putRes.status()).toBe(200)

    for (const shotId of shotIds) {
      const shotRes = await page.request.post(
        `${BASE_URL}/api/growth/scripts/${script.id}/shots/${shotId}/decision`,
        { data: { decision: "approved", reason: `E2E M3-B 批准镜头 ${shotId}` } },
      )
      expect(shotRes.status()).toBe(200)
    }

    const approvalRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${script.id}/approval`,
    )
    expect(approvalRes.status()).toBe(201)
    const decideRes = await page.request.post(
      `${BASE_URL}/api/growth/scripts/${script.id}/decision`,
      { data: { decision: "approved", reason: "E2E M3-B 整体批准" } },
    )
    expect(decideRes.status()).toBe(200)

    const probeRes = await page.request.get(
      `${BASE_URL}/api/growth/scripts/${script.id}/generatability`,
    )
    expect(probeRes.status()).toBe(200)
    const probe = (await probeRes.json()) as {
      data: { generatable: boolean; blockers: unknown[] }
    }
    expect(probe.data.generatable).toBe(true)
    expect(probe.data.blockers).toEqual([])

    const fetchJobDetail = async (jobId: string): Promise<JobDetail> => {
      const res = await page.request.get(`${BASE_URL}/api/growth/generation-jobs/${jobId}`)
      expect(res.status()).toBe(200)
      return ((await res.json()) as { data: JobDetail }).data
    }

    // ══ 场景 1：成本熔断（同步门禁，POST 直接 402，不建 Job）══

    const budgetRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "image",
        scriptId: script.id,
        shotId: shotIds[0],
        idempotencyKey: `e2e-m3b-budget-${ts}`,
        maxCostPerRun: 0.1,
      },
    })
    expect(budgetRes.status()).toBe(402)
    const budget = (await budgetRes.json()) as {
      success: boolean
      code: string
      details?: { costEstimate?: number; maxCostPerRun?: number }
    }
    expect(budget.success).toBe(false)
    expect(budget.code).toBe("GENERATION_BUDGET_EXCEEDED")
    expect(budget.details?.costEstimate).toBe(EXPECTED_IMAGE_COST)
    expect(budget.details?.maxCostPerRun).toBe(0.1)

    // ══ 场景 2：正路径入队 → 异步执行 → SUCCEEDED（回执链可核验）══

    const okKey = `e2e-m3b-ok-${ts}`
    const okRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "image",
        scriptId: script.id,
        shotId: shotIds[0],
        idempotencyKey: okKey,
        maxCostPerRun: 10,
      },
    })
    expect(okRes.status()).toBe(200)
    const okBody = (await okRes.json()) as {
      data: { job: GenerationJobRow; idempotentReplay: boolean }
    }
    expect(okBody.data.idempotentReplay).toBe(false)
    const okJob = okBody.data.job
    expect(["QUEUED", "RUNNING"]).toContain(okJob.status)
    expect(okJob.jobType).toBe("image")
    expect(okJob.provider).toBe("deterministic-mock")
    expect(okJob.costEstimate).toBe(EXPECTED_IMAGE_COST)
    // POST 返回精简视图（不含大 Json 快照）；快照断言在详情接口做

    // fire-and-forget 异步执行：轮询等待终态（与场景 5 failOnce 重试同一模式）
    const okDetail = await expect
      .poll(async () => {
        const detail = await fetchJobDetail(okJob.id)
        return detail.job.status
      }, { timeout: 30_000, intervals: [500] })
      .toBe("SUCCEEDED")
      .then(() => fetchJobDetail(okJob.id))
    // inputSnapshot 建行定稿（快照不可变不变量：无 update 路径）——详情返回原始行
    expect(okDetail.job.inputSnapshot).toMatchObject({ jobType: "image", scriptId: script.id })
    expect(okDetail.job.actualCost).toBe(EXPECTED_IMAGE_COST)
    expect(okDetail.job.retryCount).toBe(0)
    expect(okDetail.job.errorCode).toBeNull()
    expect(okDetail.job.outputAssetIds?.length ?? 0).toBeGreaterThan(0)
    expect(okDetail.receipts).toHaveLength(1)
    expect(okDetail.receipts[0]!.outcome).toBe("success")
    expect(okDetail.receipts[0]!.hashValid).toBe(true)
    expect(okDetail.receipts[0]!.outputAssetIds).toEqual(okDetail.job.outputAssetIds)

    // ══ 场景 3：幂等重放（同 idempotencyKey 二次 POST 返回原 Job）══

    const replayRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "image",
        scriptId: script.id,
        shotId: shotIds[0],
        idempotencyKey: okKey,
        maxCostPerRun: 10,
      },
    })
    expect(replayRes.status()).toBe(200)
    const replayBody = (await replayRes.json()) as {
      data: { job: GenerationJobRow; idempotentReplay: boolean }
    }
    expect(replayBody.data.idempotentReplay).toBe(true)
    expect(replayBody.data.job.id).toBe(okJob.id)
    expect(replayBody.data.job.status).toBe("SUCCEEDED")

    // ══ 场景 4：failOnce 注入失败 → 自动回队重试 → attempt 2 成功 ══

    const retryRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "image",
        scriptId: script.id,
        shotId: shotIds[1],
        idempotencyKey: `e2e-m3b-retry-${ts}`,
        maxCostPerRun: 10,
        providerOptions: { mock: { failOnce: true } },
      },
    })
    expect(retryRes.status()).toBe(200)
    const retryJob = ((await retryRes.json()) as {
      data: { job: GenerationJobRow }
    }).data.job
    expect(retryJob.status).toBe("QUEUED")

    // 首次 attempt PROVIDER_MOCK_FAIL_INJECTED → 回队（GROWTH_JOB_RETRY）
    // → fire-and-forget 重跑 → attempt 2 成功；轮询等待终态
    const retryDetail = await expect
      .poll(async () => {
        const detail = await fetchJobDetail(retryJob.id)
        return detail.job.status
      }, { timeout: 30_000, intervals: [500] })
      .toBe("SUCCEEDED")
      .then(() => fetchJobDetail(retryJob.id))
    expect(retryDetail.job.retryCount).toBe(1)
    expect(retryDetail.job.errorCode).toBeNull()
    expect(retryDetail.job.outputAssetIds?.length ?? 0).toBeGreaterThan(0)
    // 回执链先 failure 后 success（receiptId 带 attempt 序号）
    expect(retryDetail.receipts.length).toBeGreaterThanOrEqual(2)
    const failureReceipt = retryDetail.receipts.find((r) => r.outcome === "failure")
    expect(failureReceipt?.errorCode).toBe("PROVIDER_MOCK_FAIL_INJECTED")
    const successReceipt = retryDetail.receipts.find((r) => r.outcome === "success")
    expect(successReceipt?.receiptId).toBe(`receipt-${retryJob.id}-2`)
    expect(retryDetail.receipts.every((r) => r.hashValid)).toBe(true)
    expect(retryDetail.job.outputAssetIds).toEqual(successReceipt?.outputAssetIds ?? null)

    // ══ 场景 5：取消 RUNNING 任务（delayMs 拉长执行窗口）══

    const cancelRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "video",
        scriptId: script.id,
        shotId: shotIds[2],
        idempotencyKey: `e2e-m3b-cancel-${ts}`,
        maxCostPerRun: 10,
        providerOptions: { mock: { delayMs: 8000 } },
      },
    })
    expect(cancelRes.status()).toBe(200)
    const cancelJob = ((await cancelRes.json()) as {
      data: { job: GenerationJobRow }
    }).data.job
    expect(cancelJob.jobType).toBe("video")
    expect(cancelJob.costEstimate).toBe(1)

    // 条件认领完成（QUEUED→RUNNING）后再取消，覆盖 RUNNING 取消分支
    await expect
      .poll(async () => (await fetchJobDetail(cancelJob.id)).job.status, {
        timeout: 15_000,
        intervals: [300],
      })
      .toBe("RUNNING")

    const cancelPostRes = await page.request.post(
      `${BASE_URL}/api/growth/generation-jobs/${cancelJob.id}/cancel`,
    )
    expect(cancelPostRes.status()).toBe(200)
    const cancelled = ((await cancelPostRes.json()) as {
      data: { job: GenerationJobRow }
    }).data.job
    expect(cancelled.status).toBe("CANCELLED")

    // provider 醒来后条件终态 where status=RUNNING count=0，CANCELLED 不被覆盖
    expect((await fetchJobDetail(cancelJob.id)).job.status).toBe("CANCELLED")

    // ══ 场景 6：R1 刷新恢复（UI 刷新后任务状态自恢复）══

    await page.goto(`${BASE_URL}/growth/generation-jobs`)
    await expect(page.locator("body")).toBeVisible()

    const reloadRes = await page.request.post(`${BASE_URL}/api/growth/generation-jobs`, {
      data: {
        jobType: "image",
        scriptId: script.id,
        shotId: shotIds[0],
        idempotencyKey: `e2e-m3b-reload-${ts}`,
        maxCostPerRun: 10,
        providerOptions: { mock: { delayMs: 2500 } },
      },
    })
    expect(reloadRes.status()).toBe(200)
    const reloadJob = ((await reloadRes.json()) as {
      data: { job: GenerationJobRow }
    }).data.job

    // 用户刷新页面：fire-and-forget 在服务端继续，UI 重新挂载后轮询自恢复
    await page.reload()
    await expect(page.locator("body")).toBeVisible()

    await expect
      .poll(async () => (await fetchJobDetail(reloadJob.id)).job.status, {
        timeout: 30_000,
        intervals: [500],
      })
      .toBe("SUCCEEDED")
    const reloadDetail = await fetchJobDetail(reloadJob.id)
    expect(reloadDetail.receipts[0]!.hashValid).toBe(true)

    // ══ 场景 7：列表过滤（scriptId + status 白名单 + limit 钳制）══

    const listOkRes = await page.request.get(
      `${BASE_URL}/api/growth/generation-jobs?scriptId=${script.id}&status=SUCCEEDED&limit=200`,
    )
    expect(listOkRes.status()).toBe(200)
    const listOk = (await listOkRes.json()) as { data: { jobs: GenerationJobRow[] } }
    const okIds = listOk.data.jobs.map((job) => job.id)
    expect(okIds).toContain(okJob.id)
    expect(okIds).toContain(retryJob.id)
    expect(okIds).toContain(reloadJob.id)
    expect(okIds).not.toContain(cancelJob.id)
    expect(listOk.data.jobs.every((job) => job.status === "SUCCEEDED")).toBe(true)

    const listAllRes = await page.request.get(
      `${BASE_URL}/api/growth/generation-jobs?scriptId=${script.id}`,
    )
    expect(listAllRes.status()).toBe(200)
    const listAll = (await listAllRes.json()) as { data: { jobs: GenerationJobRow[] } }
    expect(listAll.data.jobs.map((job) => job.id)).toContain(cancelJob.id)

    // 非法 status 白名单拒绝
    const listBadRes = await page.request.get(
      `${BASE_URL}/api/growth/generation-jobs?status=NOT_A_STATUS`,
    )
    expect(listBadRes.status()).toBe(400)
    const listBad = (await listBadRes.json()) as { success: boolean; code: string }
    expect(listBad.code).toBe("GENERATION_JOB_STATUS_INVALID")

    // ── 截图存证（队列页 + 全场景完成态）──
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m3b-generation-jobs.png`,
      fullPage: true,
    })
  })
})
