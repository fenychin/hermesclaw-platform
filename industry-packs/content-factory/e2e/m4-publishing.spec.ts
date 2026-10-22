/**
 * M4 发布审批链 E2E（实跑 production server）
 *
 * 被测面（Prompt 6 · 审核、发布包与安全分发）：
 * - S1  创建发布任务（DRAFT）+ 列表可见
 * - S2  fail-closed：未审批任务 schedule / mock-publish / export 全部 400 PUBLISH_NOT_APPROVED
 * - S3  发起审批 → 版本化审批点 acp-publish-{id}-r1（pending，requestedBy=发起人；
 *       PublishTask.approvalRevision 默认 1，CHANGES_REQUESTED 修订重提 +1）
 * - S4  自审隔离：发起人 decide → 403（PUBLISH_REVIEW 强制异人）
 * - S5  异人审批：approver decide approved → 任务 READY
 * - S6  Mock 发布 success → PUBLISHED + 回执 MockPublisher
 * - S7  Mock 发布 timeout → 同步 FAILED(MOCK_PUBLISH_TIMEOUT) 回执（mockPublish 阻塞语义，
 *       HTTP 响应即最终回执）→ retry → SCHEDULED
 * - S8  Mock 发布 failure → FAILED(MOCK_PUBLISH_FAILED)
 * - S9  导出真产物：channel=export 审批后打包 zip（manifest.files + 权限化下载端点
 *       bundleUrl GET 200/application-zip、匿名 401）+ channel≠mock 提交被拒
 *       （PUBLISH_CHANNEL_MISMATCH）+ ExportPackage 列表/冗余列
 * - S10 RBAC 矩阵：VIEWER 读 200 / 写 403 / decide 403
 * - S11 门禁负测：残缺 BrandKit（toneOfVoice NULL）发起审批 → 400 PUBLISH_GATE_BLOCKED
 * - S12 UI 刷新恢复：/growth/publishing 列表渲染 + reload 持久 + 截图存证
 *
 * 身份模型（自审隔离强制异人决策）：
 * - requester（page 登录）：创建任务 + 发起审批
 * - approver（独立 APIRequestContext）：异人决策
 * - viewer（独立 APIRequestContext）：RBAC 断言
 *
 * 运行方式（与 M3-B 同）：BASE_URL=http://localhost:3010 npx playwright test
 *   --project=chromium-content-factory m4-publishing.spec.ts
 */
import { expect, request as pwRequest, test, type APIRequestContext, type APIResponse } from "@playwright/test"
import {
  E2E_APPROVER_EMAIL,
  E2E_APPROVER_PASSWORD,
  E2E_USER_ID,
  E2E_VIEWER_EMAIL,
  E2E_VIEWER_PASSWORD,
  M4_ASSET_ID,
  M4_BAD_BRAND_KIT_ID,
  M4_BRAND_KIT_ID,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
  loginViaNextAuthAs,
  seedContentFactoryE2EFixtures,
  seedM4PublishFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// ── 响应 DTO（宽松面：只取断言所需字段）──
interface TaskDto {
  id: string
  status: string
  brandKitId: string | null
  approvalCheckpointId: string | null
  exportPackageUrl: string | null
  retryCount: number
  failureReason: unknown
  externalReference: { provider?: string; postedUrl?: string } | null
}
interface CheckpointDto {
  checkpointId: string
  decision: string
  requestedBy: string | undefined
}
interface PackageDto {
  id: string
  bundleUrl: string
  sizeBytes: number
  status: string
  manifest: { files: { path: string }[]; channel: string }
}

type TaskBody = { data: { task: TaskDto } }
type CheckpointBody = { data: { task: TaskDto; checkpoint: CheckpointDto } }
type PackageBody = { data: { package: PackageDto } }
type ErrorBody = { success: false; error: { code: string; message: string } | string }

/** AppException 错误断言（withRBAC 全局包裹：{ success:false, error:<消息>, code:<错误码> }，code 在顶层） */
async function expectAppErrorCode(res: APIResponse, status: number, code: string): Promise<void> {
  expect(res.status()).toBe(status)
  const body = (await res.json()) as { success: boolean; error?: unknown; code?: string }
  expect(body.success).toBe(false)
  expect(body.code).toBe(code)
}

test.describe("M4 发布审批链（审批 → Mock 发布 → 导出真产物）", () => {
  const ts = Date.now()
  let approverApi: APIRequestContext | undefined
  let viewerApi: APIRequestContext | undefined

  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM4PublishFixtures()
    // approver / viewer 用独立 APIRequestContext：session cookie 互不覆盖；
    // Origin 头显式注入（独立 context 不继承 project 的 extraHTTPHeaders，P1-6 CSRF 需要它）
    approverApi = await pwRequest.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Origin: BASE_URL },
    })
    viewerApi = await pwRequest.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Origin: BASE_URL },
    })
    await loginViaNextAuthAs(approverApi, E2E_APPROVER_EMAIL, E2E_APPROVER_PASSWORD)
    await loginViaNextAuthAs(viewerApi, E2E_VIEWER_EMAIL, E2E_VIEWER_PASSWORD)
  })

  test.afterAll(async () => {
    await approverApi?.dispose()
    await viewerApi?.dispose()
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("审批-发布-导出全链路与门禁矩阵", async ({ page }) => {
    test.setTimeout(240_000)
    await loginViaNextAuth(page)

    // ── 闭包 helpers（requester = page.request）──
    const createTask = async (payload: Record<string, unknown>): Promise<TaskDto> => {
      const res = await page.request.post(`${BASE_URL}/api/growth/publishing`, { data: payload })
      expect(res.status()).toBe(201)
      return ((await res.json()) as TaskBody).data.task
    }
    const requestApproval = async (taskId: string): Promise<CheckpointDto> => {
      const res = await page.request.post(`${BASE_URL}/api/growth/publishing/${taskId}/approval`, { data: {} })
      expect(res.status()).toBe(201)
      return ((await res.json()) as CheckpointBody).data.checkpoint
    }
    const approveAsApprover = async (checkpointId: string): Promise<void> => {
      const res = await approverApi!.post(`/api/approvals/${checkpointId}/decide`, {
        data: { decision: "approved", comment: "E2E M4 异人批准", confirm: true },
      })
      expect(res.status()).toBe(200)
      const body = (await res.json()) as { data: CheckpointDto & { lifecycleTransitionError: unknown } }
      expect(body.data.decision).toBe("approved")
      expect(body.data.lifecycleTransitionError).toBeNull()
    }
    const getTask = async (taskId: string): Promise<TaskDto> => {
      const res = await page.request.get(`${BASE_URL}/api/growth/publishing/${taskId}`)
      expect(res.status()).toBe(200)
      return ((await res.json()) as TaskBody).data.task
    }
    /** 快速造一个已审批通过的任务（Mock 三态/导出场景复用） */
    const createApprovedTask = async (title: string, channel: string): Promise<TaskDto> => {
      const task = await createTask({
        title,
        caption: "E2E M4 全链路验证文案，不含禁用词",
        hashtags: ["#e2e", "#m4"],
        channel,
        brandKitId: M4_BRAND_KIT_ID,
        contentAssetIds: [M4_ASSET_ID],
      })
      const checkpoint = await requestApproval(task.id)
      await approveAsApprover(checkpoint.checkpointId)
      return getTask(task.id)
    }

    // ══ S1 创建发布任务（DRAFT）══
    const title1 = `E2E M4 发布A ${ts}`
    const task1 = await createTask({
      title: title1,
      caption: "E2E M4 全链路验证文案，不含禁用词",
      hashtags: ["#e2e", "#m4"],
      channel: "mock",
      brandKitId: M4_BRAND_KIT_ID,
      contentAssetIds: [M4_ASSET_ID],
    })
    expect(task1.status).toBe("DRAFT")
    expect(task1.approvalCheckpointId).toBeNull()
    // brandKitId 落库（E2E 揭出缺陷的回归锚点：审批发起时门禁重跑依赖此列）
    expect(task1.brandKitId).toBe(M4_BRAND_KIT_ID)

    const listRes = await page.request.get(`${BASE_URL}/api/growth/publishing`)
    expect(listRes.status()).toBe(200)
    const list = (await listRes.json()) as { data: { tasks: TaskDto[] } }
    expect(list.data.tasks.map((t) => t.id)).toContain(task1.id)

    // ══ S2 fail-closed：未审批任务三端点全 400 ══
    const scheduleRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task1.id}/transition`, {
      data: { action: "schedule", scheduledAt: new Date(Date.now() + 3_600_000).toISOString() },
    })
    await expectAppErrorCode(scheduleRes, 400, "PUBLISH_NOT_APPROVED")

    const mockBlockedRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task1.id}/mock-publish`, {
      data: { outcome: "success" },
    })
    await expectAppErrorCode(mockBlockedRes, 400, "PUBLISH_NOT_APPROVED")

    const exportBlockedRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task1.id}/export`, {
      data: {},
    })
    await expectAppErrorCode(exportBlockedRes, 400, "PUBLISH_NOT_APPROVED")

    // ══ S3 发起审批 → 版本化审批点 r1 ══
    const checkpoint1 = await requestApproval(task1.id)
    expect(checkpoint1.checkpointId).toBe(`acp-publish-${task1.id}-r1`)
    expect(checkpoint1.decision).toBe("pending")
    expect(checkpoint1.requestedBy).toBe(E2E_USER_ID)

    // ══ S4 自审隔离：发起人 decide → 403 ══
    const selfRes = await page.request.post(`${BASE_URL}/api/approvals/${checkpoint1.checkpointId}/decide`, {
      data: { decision: "approved", comment: "发起人自审（应被拒）", confirm: true },
    })
    expect(selfRes.status()).toBe(403)
    const selfBody = (await selfRes.json()) as ErrorBody
    expect(String(selfBody.error)).toContain("reviewer other than the requester")

    // ══ S5 异人审批 → READY ══
    await approveAsApprover(checkpoint1.checkpointId)
    const ready = await getTask(task1.id)
    expect(ready.status).toBe("READY")

    // ══ S6 Mock 发布 success → PUBLISHED ══
    const pubRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task1.id}/mock-publish`, {
      data: { outcome: "success" },
    })
    expect(pubRes.status()).toBe(200)
    const published = ((await pubRes.json()) as TaskBody).data.task
    expect(published.status).toBe("PUBLISHED")
    expect(published.externalReference?.provider).toBe("MockPublisher")
    expect(published.externalReference?.postedUrl).toBeTruthy()

    // ══ S7 Mock 发布 timeout → 同步 FAILED 回执 → retry → SCHEDULED ══
    const task2 = await createApprovedTask(`E2E M4 发布B ${ts}`, "mock")
    expect(task2.status).toBe("READY")
    const timeoutRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task2.id}/mock-publish`, {
      data: { outcome: "timeout" },
    })
    expect(timeoutRes.status()).toBe(200)
    // mockPublish 同步阻塞语义：挂起 1500ms 后按失败落库，HTTP 响应即最终回执（无异步悬空窗口）
    const timedOutTask = ((await timeoutRes.json()) as TaskBody).data.task
    expect(timedOutTask.status).toBe("FAILED")
    expect(JSON.stringify(timedOutTask.failureReason)).toContain("MOCK_PUBLISH_TIMEOUT")

    const retryRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task2.id}/transition`, {
      data: { action: "retry" },
    })
    expect(retryRes.status()).toBe(200)
    const retried = ((await retryRes.json()) as TaskBody).data.task
    expect(retried.status).toBe("SCHEDULED")
    expect(retried.retryCount).toBeGreaterThanOrEqual(1)

    // ══ S8 Mock 发布 failure → FAILED ══
    const task3 = await createApprovedTask(`E2E M4 发布C ${ts}`, "mock")
    const failRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task3.id}/mock-publish`, {
      data: { outcome: "failure" },
    })
    expect(failRes.status()).toBe(200)
    const failed = ((await failRes.json()) as TaskBody).data.task
    expect(failed.status).toBe("FAILED")
    expect(JSON.stringify(failed.failureReason)).toContain("MOCK_PUBLISH_FAILED")

    // ══ S9 导出真产物 zip + bundleUrl GET 200 ══
    const task4 = await createApprovedTask(`E2E M4 导出 ${ts}`, "export")
    expect(task4.status).toBe("READY")

    // channel≠mock 的任务不可提交模拟发布（channel 检查先于审批检查）
    const mismatchRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task4.id}/mock-publish`, {
      data: { outcome: "success" },
    })
    await expectAppErrorCode(mismatchRes, 400, "PUBLISH_CHANNEL_MISMATCH")

    const exportRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task4.id}/export`, {
      data: {},
    })
    expect(exportRes.status()).toBe(201)
    const pkg = ((await exportRes.json()) as PackageBody).data.package
    expect(pkg.status).toBe("READY")
    expect(pkg.sizeBytes).toBeGreaterThan(0)
    const paths = pkg.manifest.files.map((f) => f.path)
    expect(paths).toContain("assets/01-e2e-m4-sample.png")
    expect(paths).toContain("metadata/title.txt")
    expect(paths).toContain("metadata/hashtags.txt")
    expect(paths).toContain("metadata/caption.md")
    expect(paths).toContain("manifest.json")

    // bundleUrl 为权限化下载端点（M4 安全分发）：登录态 GET 200 + zip 响应头；匿名 GET 401
    expect(pkg.bundleUrl).toMatch(/^\/api\/growth\/export-packages\/.+\/download$/)
    const bundleRes = await page.request.get(`${BASE_URL}${pkg.bundleUrl}`)
    expect(bundleRes.status()).toBe(200)
    expect(bundleRes.headers()["content-type"]).toContain("application/zip")
    expect((await bundleRes.body()).byteLength).toBeGreaterThan(0)
    const anonApi = await pwRequest.newContext()
    const anonRes = await anonApi.get(`${BASE_URL}${pkg.bundleUrl}`)
    expect(anonRes.status()).toBe(401)
    await anonApi.dispose()

    // ExportPackage 列表 + PublishTask 冗余列同步
    const pkgListRes = await page.request.get(`${BASE_URL}/api/growth/publishing/${task4.id}/export`)
    expect(pkgListRes.status()).toBe(200)
    const pkgList = (await pkgListRes.json()) as { data: { packages: PackageDto[] } }
    expect(pkgList.data.packages.map((p) => p.id)).toContain(pkg.id)
    const t4 = await getTask(task4.id)
    expect(t4.exportPackageUrl).toBe(pkg.bundleUrl)

    // ══ S10 RBAC 矩阵：VIEWER 读 200 / 写 403 / decide 403 ══
    const vList = await viewerApi!.get(`${BASE_URL}/api/growth/publishing`)
    expect(vList.status()).toBe(200)
    const vCreate = await viewerApi!.post(`${BASE_URL}/api/growth/publishing`, {
      data: { title: "viewer 禁止创建", channel: "mock" },
    })
    expect(vCreate.status()).toBe(403)
    const vDecide = await viewerApi!.post(`${BASE_URL}/api/approvals/${checkpoint1.checkpointId}/decide`, {
      data: { decision: "approved", confirm: true },
    })
    expect(vDecide.status()).toBe(403)

    // ══ S11 门禁负测：残缺 BrandKit（toneOfVoice NULL）双层拦截 ══
    // 第一层（创建预检）：runPublishGate 拦截 → 400 PUBLISH_GATE_BLOCKED，但仍 DRAFT
    // 建档留痕（details.publishTaskId 携带，响应不回 task 形状）
    const badCreateRes = await page.request.post(`${BASE_URL}/api/growth/publishing`, {
      data: {
        title: `E2E M4 残缺品牌 ${ts}`,
        caption: "E2E M4 全链路验证文案，不含禁用词",
        channel: "mock",
        brandKitId: M4_BAD_BRAND_KIT_ID,
        contentAssetIds: [M4_ASSET_ID],
      },
    })
    expect(badCreateRes.status()).toBe(400)
    const badCreateBody = (await badCreateRes.json()) as {
      code?: string
      details?: { publishTaskId?: string }
    }
    expect(badCreateBody.code).toBe("PUBLISH_GATE_BLOCKED")
    const badTaskId = badCreateBody.details?.publishTaskId
    expect(badTaskId).toBeTruthy()

    // 第二层（审批硬门禁）：对留痕 DRAFT 发起审批 → 门禁重跑仍拦（toneOfVoice 缺失不因重试消失）
    const badCpRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${badTaskId}/approval`, {
      data: {},
    })
    await expectAppErrorCode(badCpRes, 400, "PUBLISH_GATE_BLOCKED")

    // ══ S12 UI 刷新恢复：发布中心列表 + reload 持久 ══
    await page.goto(`${BASE_URL}/growth/publishing`)
    await expect(page.getByText(title1).first()).toBeVisible()
    await page.reload()
    await expect(page.getByText(title1).first()).toBeVisible()
    await page.screenshot({ path: `${SCREENSHOT_DIR}/m4-publishing.png`, fullPage: true })
  })
})
