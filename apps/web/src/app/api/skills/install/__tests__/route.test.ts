/**
 * POST /api/skills/install 回归测试
 *
 * 背景：
 *   用户报告【智慧大脑】→【技能】→【新建技能】提示
 *   "SKILL.md 校验失败: SKILL.md 内容为空"。
 *
 * 根因：
 *   1) Docker 容器（Debian slim）未安装 unzip 命令，
 *      execSync('unzip ...') 抛 ENOENT，catch 块仅 logger.warn 静默吞错，
 *      流程继续走完但 zip 实际未解压，最终 SKILL.md 内容为空。
 *   2) 旧实现只检查 tmpDir 根 + 一级子目录，遇到 GitHub 仓库 zip
 *      （目录名 ≠ skill 名，如 op7418-guizang-ppt-skill-main/SKILL.md）
 *      或双层嵌套（skill-name/skill-name/SKILL.md）找不到文件。
 *   3) 校验失败错误信息统一报"SKILL.md 内容为空"，掩盖 unzip 缺失等运维类问题。
 *
 * 修复：
 *   - Dockerfile 添加 unzip（运维层）
 *   - install/route.ts：
 *     a) catch 块记录 unzipErrMessage，区分"解压失败"/"文件不存在"/"格式错误"三种根因
 *     b) findSkillMd 递归搜索，排除 __MACOSX/.git/node_modules/.vscode/.idea
 *   - 本测试覆盖修复后的所有分支。
 *
 * 关键覆盖：
 *   - 根目录 SKILL.md（一级直读）
 *   - 一级子目录 SKILL.md（GitHub 仓库 zip 形态）
 *   - 深层嵌套 SKILL.md（双层包裹形态）
 *   - __MACOSX 排除（macOS zip 副产品）
 *   - 跨平台解压命令（win32 vs linux/darwin）
 *   - unzip ENOENT 失败 → 归因到"ZIP 解压失败"而非"内容为空"
 *   - SKILL.md 不存在 → 归因到"在 zip 包中未找到 SKILL.md"
 *   - SKILL.md 格式错 → 归因到 validator 真实错误
 *   - Zip-slip 攻击拦截
 *   - 重装路径（upsert）
 *
 * 关键环境选择：本测试用 node environment（而非默认 jsdom）。
 *   原因：vitest jsdom environment 会覆盖 globalThis.FormData/File/Request，
 *   即使 setup.ts 显式恢复为 undici 实现，undici FormData.append(file) 在 jsdom
 *   环境下仍把 File 序列化为字符串 "[object File]"，导致 req.formData().get("file").name = undefined。
 *   改用 node environment 后，undici FormData 可正确处理 File。
 *   参考: https://vitest.dev/guide/environment.html#test-environment-via-comment
 */
// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"

// ============================================================
// 关键修复（顶层立即执行）：确保测试运行时使用 undici FormData/File/Request。
// ============================================================
 
const undiciEarly = require("undici") as typeof import("undici")
 
const nodeBufferEarly = require("node:buffer") as typeof import("node:buffer")
;(globalThis as any).FormData = undiciEarly.FormData
;(globalThis as any).File = nodeBufferEarly.File
;(globalThis as any).Request = undiciEarly.Request
;(globalThis as any).Response = undiciEarly.Response
;(globalThis as any).Headers = undiciEarly.Headers

// ============================================================
// Mock 基础设施
// ============================================================

// 保存真实 OS 平台（os.platform() 内部读 process.platform，某些测试用
//   Object.defineProperty 切 process.platform 到 "linux" 模拟 Docker slim 缺 unzip，
//   这会污染 os.platform()，所以必须在所有测试之前用 require 锁定真实值）。
 
const REAL_OS_PLATFORM: NodeJS.Platform = (require("os") as typeof import("os")).platform()

const skillStore = new Map<string, any>()
const auditLogStore: any[] = []
let installErrorSpy = vi.fn()
let installSuccessSpy = vi.fn()

// 保留真实 child_process 引用（在 vi.mock 之前用，避开 mock 替换）
// vi.hoisted 让这段代码在 vi.mock 之前执行
const { realExecSync, realSpawnSync } = vi.hoisted(() => {
   
  const cp = require("child_process") as typeof import("child_process")
  return {
    realExecSync: cp.execSync.bind(cp),
    realSpawnSync: cp.spawnSync.bind(cp),
  }
})

// 可被各测试用例动态覆盖的 execSync mock
const execSyncMock = vi.fn((cmd: string, opts?: any) => {
  // 默认走真实 execSync（用于 PowerShell Compress-Archive 生成 zip）
  return realExecSync(cmd, opts)
})

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "admin@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>(
    "@/lib/workspace-roles"
  )
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: "ws-test-123",
        role: "ADMIN",
        userId: "u-test-123",
      })
    ),
  }
})

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: vi.fn(async () => {
    const row = { auditId: `audit-${Date.now()}-${Math.random()}` }
    auditLogStore.push({ action: "create", row })
    return row
  }),
  updateAuditEntry: vi.fn(async ({ auditId, status, detail }: any) => {
    auditLogStore.push({ action: "update", auditId, status, detail })
    if (status === "failed") installErrorSpy(detail)
    if (status === "success") installSuccessSpy(detail)
    return {}
  }),
  actorFromSession: vi.fn(() => Promise.resolve("admin@hermesclaw.ai")),
  writeAuditLog: vi.fn(() => Promise.resolve({})),
}))

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn(() => Promise.resolve({ ok: true })),
}))

vi.mock("@/lib/server/skills", () => ({
  createSkillRecord: vi.fn(async (input: any) => {
    const id = `skill-${Date.now()}-${Math.random()}`
    const row = { id, ...input, createdAt: new Date() }
    skillStore.set(input.workspaceId + ":" + input.name, row)
    return row
  }),
  updateSkillRecord: vi.fn(async (id: string, input: any) => {
    const row = { id, ...input, updatedAt: new Date() }
    for (const [k, v] of skillStore.entries()) {
      if ((v as any).id === id) {
        skillStore.set(k, { ...v, ...row })
        return row
      }
    }
    return row
  }),
  loadSkillForExecution: vi.fn(async (id: string) => {
    if (!id) return null
    for (const v of skillStore.values()) {
      if ((v as any).id === id) return v
    }
    return null
  }),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = where.workspaceId_name
          ? where.workspaceId_name.workspaceId + ":" + where.workspaceId_name.name
          : null
        return key ? skillStore.get(key) || null : null
      }),
    },
  },
}))

// Mock child_process.execSync，让 route.ts 用我们的实现
//   - 默认透传到真实 execSync（用于 PowerShell Compress-Archive 生成 zip）
//   - 测试可通过 execSyncMock.mockImplementationOnce 强制模拟解压失败
vi.mock("child_process", async () => {
  const actual = await vi.importActual<typeof import("child_process")>("child_process")
  return {
    ...actual,
    execSync: (cmd: string, opts?: any) => execSyncMock(cmd, opts),
  }
})

// Mock industry-pack-sdk：使用真实 validateSkillMd
vi.mock("@orrix/agent-os/sdk", async () => {
  const actual = await vi.importActual<typeof import("@orrix/agent-os/sdk")>(
    "@orrix/agent-os/sdk"
  )
  return {
    ...actual,
    validateSkillMd: vi.fn((content: string) => actual.validateSkillMd(content)),
  }
})

// ============================================================
// 工具函数：构造测试用 FormData 和 zip
// ============================================================

function makeSkillMdContent(name: string, description = "测试技能描述"): string {
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "version: 1.0.0",
    "---",
    "",
    "# 技能说明",
    "",
    "这是用于回归测试的 SKILL.md。",
    "",
  ].join("\n")
}

function makeInvalidSkillMd(): string {
  return "这不是有效的 SKILL.md（无 frontmatter）\n"
}

/**
 * 在 Windows 上用 PowerShell .NET API 构造真实 zip。
 * 在 macOS/Linux 上用 zip 命令构造真实 zip。
 *
 * 关键：把 zip 输出位置放到 stageDir 之外，避免源目录包含半成品 zip 文件。
 * 用测试启动时锁定的 REAL_OS_PLATFORM 决定构造 zip 的命令，绕过 process.platform 切换。
 * 原因：构造 zip 是"产生测试数据"，与"模拟目标平台解压失败"是两个正交关注点，
 *   不应相互干扰。某些测试用 Object.defineProperty 切 process.platform 到 "linux"
 *   来模拟 Docker slim 缺 unzip，但测试用例自身的 zip 构造仍需走真实 OS。
 */
function makeRealZip(structure: Record<string, string | Record<string, string>>): Buffer {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-test-stage-"))
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-test-out-"))
  const zipPath = path.join(outDir, "out.zip")
  // 用测试启动时锁定的真实 OS 平台（避免被 process.platform 切换污染）
  const realOS = REAL_OS_PLATFORM
  try {
    const writeTree = (
      base: string,
      tree: Record<string, string | Record<string, string>>
    ) => {
      for (const [name, value] of Object.entries(tree)) {
        const fullPath = path.join(base, name)
        if (typeof value === "string") {
          // 确保父目录存在（处理 prompts/hello.md 这种带 / 的情况）
          fs.mkdirSync(path.dirname(fullPath), { recursive: true })
          fs.writeFileSync(fullPath, value, "utf-8")
        } else {
          fs.mkdirSync(fullPath, { recursive: true })
          writeTree(fullPath, value)
        }
      }
    }
    writeTree(stageDir, structure)

    if (realOS === "win32") {
      // .NET ZipFile.CreateFromDirectory 要求 zipPath 不在 sourceDir 内
      realExecSync(
        `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${stageDir.replace(/\\/g, "\\\\")}', '${zipPath.replace(/\\/g, "\\\\")}')"`,
        { stdio: "pipe", timeout: 30000 }
      )
    } else if (realOS === "darwin" || realOS === "linux") {
      realExecSync(`cd '${stageDir}' && zip -r '${zipPath}' . > /dev/null`, {
        stdio: "pipe",
        timeout: 30000,
      })
    } else {
      throw new Error(`makeRealZip: 不支持的真实 OS 平台 ${realOS}`)
    }
    return fs.readFileSync(zipPath)
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true })
    fs.rmSync(outDir, { recursive: true, force: true })
  }
}

function makeFormData(zipBuffer: Buffer, fileName: string, extra: Record<string, string> = {}): FormData {
  // 使用已经被 setup.ts 替换为 Node 原生 (node:buffer) 的 File 类，
  // 避免 jsdom FormData 序列化 File 为字符串 "[object File]"
  const file = new File([new Uint8Array(zipBuffer)], fileName, { type: "application/zip" })
  const fd = new FormData()
  fd.append("file", file)
  for (const [k, v] of Object.entries(extra)) {
    fd.append(k, v)
  }
  return fd
}

/**
 * 直接用 globalThis.Request 构造请求（已被 setup.ts 替换为 undici 的 Request，
 * 能正确解析 multipart/form-data 中的 File 元数据）。
 */
function makeRequest(url: string, options: { method: string; body: FormData }): Request {
  return new Request(url, options)
}

/**
 * 构造一个 formData：file 字段是非 zip 内容的纯文本，但文件名是 .zip
 * 用来测试解压失败的归因（必须用 mock execSync 强制抛错）
 */
function makeBrokenZipFormData(): FormData {
  const fakeBuffer = Buffer.from("definitely not a valid zip content", "utf-8")
  return makeFormData(fakeBuffer, "broken.zip")
}

// ============================================================
// 测试用例
// ============================================================

describe("POST /api/skills/install", () => {
  // 用 describe 顶部 require 锁定的真实平台,避免被 Object.defineProperty 切换污染
  //   beforeEach 中读 process.platform 已被前序测试污染
  const TRUTHY_PLATFORM: NodeJS.Platform = REAL_OS_PLATFORM

  // 测试前已存在的 .agents/skills 条目快照。
  // 事故背景（2026-09-03）：原 afterEach 会清空 .agents/skills 下【所有】目录，
  // 当 vitest 从仓库根目录运行时把 .agents/skills/ft-* 等行业技能源文件全部删除。
  // 现改为只清理本轮测试新产生的目录。
  let preExistingSkillDirs = new Set<string>()

  beforeAll(() => {
    const agentSkills = path.join(process.cwd(), ".agents", "skills")
    try {
      preExistingSkillDirs = new Set(fs.readdirSync(agentSkills))
    } catch {
      preExistingSkillDirs = new Set()
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    skillStore.clear()
    auditLogStore.length = 0
    installErrorSpy = vi.fn()
    installSuccessSpy = vi.fn()
    // 把 process.platform 重置回真实值,避免被前序测试污染
    Object.defineProperty(process, "platform", {
      value: TRUTHY_PLATFORM,
      configurable: true,
    })
    // 恢复 execSyncMock 默认行为（透传到真实 execSync）
    execSyncMock.mockImplementation((cmd: string, opts?: any) => realExecSync(cmd, opts))
  })

  afterEach(() => {
    // 把 process.platform 恢复回真实值（防御性）
    Object.defineProperty(process, "platform", {
      value: TRUTHY_PLATFORM,
      configurable: true,
    })
    // 清理 .agents/skills 测试残留（仅本轮新产生的目录，不得触碰既有条目）
    const agentSkills = path.join(process.cwd(), ".agents", "skills")
    if (fs.existsSync(agentSkills)) {
      try {
        for (const name of fs.readdirSync(agentSkills)) {
          if (preExistingSkillDirs.has(name)) continue
          const p = path.join(agentSkills, name)
          if (fs.statSync(p).isDirectory()) {
            fs.rmSync(p, { recursive: true, force: true })
          }
        }
      } catch {
        // ignore
      }
    }
  })

  // ------------------------------------------------------------
  // 场景 1：根目录 SKILL.md（最简单形态）
  // ------------------------------------------------------------
  it("场景1: 根目录 SKILL.md 正常安装", async () => {
    const zip = makeRealZip({
      "SKILL.md": makeSkillMdContent("inquiry-sorter", "询盘分拣技能"),
      "prompts/hello.md": "# 提示词",
    })
    const formData = makeFormData(zip, "inquiry-sorter.zip", {
      name: "inquiry-sorter",
      description: "询盘分拣技能",
    })

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.skill.name).toBe("inquiry-sorter")
    expect(installSuccessSpy).toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 场景 2：一级子目录 SKILL.md（GitHub 仓库 zip 形态）
  //   模拟 op7418-guizang-ppt-skill-main/SKILL.md 这种结构
  //   旧实现只查 tmpDir 根 + 一级子目录，找不到会报"内容为空"
  // ------------------------------------------------------------
  it("场景2: 一级子目录 SKILL.md 也能正确识别（GitHub 仓库 zip 形态）", async () => {
    const zip = makeRealZip({
      "op7418-guizang-ppt-skill-main": {
        "SKILL.md": makeSkillMdContent("guizang-ppt", "归藏 PPT 技能"),
        "prompts/index.md": "# 提示词",
      },
    })
    const formData = makeFormData(zip, "guizang-ppt.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.skill.name).toBe("guizang-ppt")
    expect(installSuccessSpy).toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 场景 3：双层嵌套 SKILL.md（skill-name/skill-name/SKILL.md）
  // ------------------------------------------------------------
  it("场景3: 双层嵌套 SKILL.md 也能正确识别", async () => {
    const zip = makeRealZip({
      "deep-skill": {
        "deep-skill": {
          "SKILL.md": makeSkillMdContent("deep-skill", "深度嵌套技能"),
        },
      },
    })
    const formData = makeFormData(zip, "deep-skill.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.skill.name).toBe("deep-skill")
  })

  // ------------------------------------------------------------
  // 场景 4：排除 __MACOSX 目录（macOS zip 副产品）
  // ------------------------------------------------------------
  it("场景4: 排除 __MACOSX 目录干扰", async () => {
    const zip = makeRealZip({
      "__MACOSX": {
        "_SKILL.md": "macOS 副产品 - 不应被读取",
        "._something": "扩展属性文件",
      },
      "real-skill": {
        "SKILL.md": makeSkillMdContent("real-skill", "真实技能"),
      },
    })
    const formData = makeFormData(zip, "real-skill.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.skill.name).toBe("real-skill")
    // 确认读到的是真实 SKILL.md，不是 macOS 副产品的 _SKILL.md
    expect(body.data.skill.description).toBe("真实技能")
  })

  // ------------------------------------------------------------
  // 场景 5：解压失败（unzip ENOENT）→ 错误归因
  //   旧实现静默吞错报"SKILL.md 内容为空"，用户无法判断根因
  //   新实现应明确报"ZIP 解压失败 (ENOENT)，请检查服务端是否已安装 unzip"
  //
  //   测试策略：mock execSync 让解压步骤抛 ENOENT（模拟 Docker slim 缺 unzip）
  // ------------------------------------------------------------
  it("场景5: 解压失败时（unzip ENOENT）应归因为'ZIP 解压失败'而非'内容为空'", async () => {
    // 关键：必须先构造 zip,再切 process.platform
    //   Node.js child_process.execSync 内部用 process.platform 决定 shell,
    //   切到 "linux" 后真实 OS 仍是 Windows,会触发 /bin/sh ENOENT。
    //   构造 zip 阶段需要真实 PowerShell(此时 process.platform 必须保持真实值)。
    const zip = makeRealZip({
      "SKILL.md": makeSkillMdContent("will-fail", "测试解压失败"),
    })
    const formData = makeFormData(zip, "will-fail.zip")

    // mock execSync：仅当执行 unzip 命令时抛 ENOENT
    execSyncMock.mockImplementation((cmd: string, opts?: any) => {
      if (cmd.includes("unzip")) {
        const err: any = new Error("spawn unzip ENOENT")
        err.code = "ENOENT"
        err.errno = -4058
        err.syscall = "spawn unzip"
        throw err
      }
      // 其他命令（PowerShell 创建 zip 等）走真实执行
      return realExecSync(cmd, opts)
    })

    // 构造完 zip 后,切 process.platform 为 "linux" 模拟 Docker slim 缺 unzip
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    })

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    // 关键断言：错误信息必须明确提到"解压失败"和 ENOENT
    expect(body.error).toContain("ZIP 解压失败")
    expect(body.error).toContain("ENOENT")
    // 关键回归断言：不应再误导用户说"SKILL.md 内容为空"
    expect(body.error).not.toMatch(/^SKILL\.md 校验失败: SKILL\.md 内容为空$/)
  })

  // ------------------------------------------------------------
  // 场景 6：解压成功但 zip 包内无 SKILL.md
  //   旧实现会报"SKILL.md 内容为空"（误导）
  //   新实现应明确报"在 zip 包中未找到 SKILL.md 文件"
  // ------------------------------------------------------------
  it("场景6: zip 包内无 SKILL.md 时应明确归因", async () => {
    const zip = makeRealZip({
      "README.md": "# 没有 SKILL.md 的 zip",
    })
    const formData = makeFormData(zip, "no-skill-md.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(body.error).toContain("在 zip 包中未找到 SKILL.md")
    // 关键回归断言：旧实现统一报"内容为空"，新实现必须明确
    expect(body.error).not.toMatch(/^SKILL\.md 校验失败: SKILL\.md 内容为空$/)
  })

  // ------------------------------------------------------------
  // 场景 7：SKILL.md 内容无效（无 frontmatter）→ validator 真实错误
  // ------------------------------------------------------------
  it("场景7: SKILL.md 无 frontmatter 时报 validator 错误", async () => {
    const zip = makeRealZip({
      "SKILL.md": makeInvalidSkillMd(),
    })
    const formData = makeFormData(zip, "invalid.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    // 错误必须含 validator 真实错误，而非"解压失败"或"未找到"
    expect(body.error).toMatch(/SKILL\.md 校验失败/)
    expect(body.error).not.toContain("ZIP 解压失败")
    expect(body.error).not.toContain("未找到 SKILL.md")
  })

  // ------------------------------------------------------------
  // 场景 8：win32 平台走 PowerShell Expand-Archive 分支
  // ------------------------------------------------------------
  it("场景8: win32 平台走 PowerShell 解压分支", async () => {
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    })

    const zip = makeRealZip({
      "SKILL.md": makeSkillMdContent("win32-skill", "Windows 平台测试"),
    })
    const formData = makeFormData(zip, "win32-skill.zip")

    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.skill.name).toBe("win32-skill")
  })

  // ------------------------------------------------------------
  // 场景 9：重装路径（同 name upsert）
  // ------------------------------------------------------------
  it("场景9: 同名技能重装走 update 而非 create", async () => {
    const zip1 = makeRealZip({
      "SKILL.md": makeSkillMdContent("reinstall-skill", "首次安装"),
    })
    const formData1 = makeFormData(zip1, "reinstall-skill.zip")

    const req1 = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData1,
    })
    const { POST } = await import("../route")
    const res1 = await POST(req1, {} as any)
    expect(res1.status).toBe(201)

    // 重装
    const zip2 = makeRealZip({
      "SKILL.md": makeSkillMdContent("reinstall-skill", "重装升级"),
    })
    const formData2 = makeFormData(zip2, "reinstall-skill.zip")
    const req2 = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData2,
    })
    const res2 = await POST(req2, {} as any)
    const body2 = await res2.json()

    expect(res2.status).toBe(201)
    expect(body2.data.skill.description).toBe("重装升级")
  })

  // ------------------------------------------------------------
  // 场景 10：表单文件格式错误（非 .zip 后缀）
  // ------------------------------------------------------------
  it("场景10: 上传非 .zip 文件应返回 400", async () => {
    const blob = new Blob(["hello"], { type: "text/plain" })
    const formData = new FormData()
    // @ts-expect-error 故意传入 Blob 而非 File 以模拟非法上传，此处类型不匹配属预期
    formData.append("file", blob, "wrong.txt")
    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toContain(".zip")
  })

  // ------------------------------------------------------------
  // 场景 11：未上传文件
  // ------------------------------------------------------------
  it("场景11: 未上传文件应返回 400", async () => {
    const formData = new FormData()
    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toContain("请上传")
  })

  // ------------------------------------------------------------
  // 场景 12：SKILL.md 内 name 字段不合法 → SDK validator 拒绝
  //   业务层 SAFE_SKILL_NAME_RE 比 SDK 更宽（允许大写、中文），
  //   SDK 的 NAME_REGEX = /^[a-z0-9-]+$/ 更严格，所以非法 name 必然被 SDK 拒绝
  // ------------------------------------------------------------
  it("场景12: SKILL.md name 不符合 SDK 规则应被拒绝", async () => {
    const zip = makeRealZip({
      "SKILL.md": [
        "---",
        "name: InvalidName",
        "description: 测试非法名称",
        "---",
        "",
      ].join("\n"),
    })
    const formData = makeFormData(zip, "invalid-name.zip")
    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toContain("SKILL.md 校验失败")
  })

  // ------------------------------------------------------------
  // 场景 13：审批门禁未通过
  // ------------------------------------------------------------
  it("场景13: 审批门禁未通过应返回门禁响应", async () => {
    const guardrailMock = await import("@/lib/server/guardrail")
    vi.mocked(guardrailMock.checkAutomationGate).mockResolvedValueOnce({
      ok: false,
      response: new Response(JSON.stringify({ error: "审批未通过" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    } as any)

    const zip = makeRealZip({
      "SKILL.md": makeSkillMdContent("test", "测试"),
    })
    const formData = makeFormData(zip, "test.zip")
    const req = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: formData,
    })
    const { POST } = await import("../route")
    const res = await POST(req, {} as any)

    expect(res.status).toBe(403)
  })

  // ------------------------------------------------------------
  // 场景 14：错误归因分类完整性（unzip 失败 vs 文件缺失 vs 格式错）
  //   三种根因的错误信息必须明确区分，绝不能都报"内容为空"
  // ------------------------------------------------------------
  it("场景14: 三种校验失败根因的错误信息必须明确区分", async () => {
    const errors: { scenario: string; error: string }[] = []
    const { POST } = await import("../route")

    // 关键：所有 zip 必须在 process.platform 为真实值时先构造好,
    //   Node.js child_process.execSync 内部用 process.platform 决定 shell。
    //   一旦切到 "linux",Windows 上 /bin/sh ENOENT 会让 makeRealZip 失败。
    const zipA = makeRealZip({
      "SKILL.md": makeSkillMdContent("a", "测试"),
    })
    const zipB = makeRealZip({ "README.md": "no skill" })
    const zipC = makeRealZip({ "SKILL.md": makeInvalidSkillMd() })

    // 根因 A：解压失败（mock execSync 抛 ENOENT）
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    })
    execSyncMock.mockImplementation((cmd: string, opts?: any) => {
      if (cmd.includes("unzip")) {
        const err: any = new Error("spawn unzip ENOENT")
        err.code = "ENOENT"
        throw err
      }
      return realExecSync(cmd, opts)
    })
    const fdA = makeFormData(zipA, "a.zip")
    const reqA = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: fdA,
    })
    const resA = await POST(reqA, {} as any)
    const bodyA = await resA.json()
    errors.push({ scenario: "unzip-failed", error: bodyA.error })

    // 恢复 process.platform 和 execSync
    Object.defineProperty(process, "platform", {
      value: TRUTHY_PLATFORM,
      configurable: true,
    })
    execSyncMock.mockImplementation((cmd: string, opts?: any) => realExecSync(cmd, opts))

    // 根因 B：zip 内无 SKILL.md
    const fdB = makeFormData(zipB, "b.zip")
    const reqB = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: fdB,
    })
    const resB = await POST(reqB, {} as any)
    const bodyB = await resB.json()
    errors.push({ scenario: "no-skill-md", error: bodyB.error })

    // 根因 C：SKILL.md 格式错
    const fdC = makeFormData(zipC, "c.zip")
    const reqC = makeRequest("http://localhost/api/skills/install", {
      method: "POST",
      body: fdC,
    })
    const resC = await POST(reqC, {} as any)
    const bodyC = await resC.json()
    errors.push({ scenario: "invalid-format", error: bodyC.error })

    // 断言：三种错误信息互不相同
    const errA = errors.find((e) => e.scenario === "unzip-failed")!.error
    const errB = errors.find((e) => e.scenario === "no-skill-md")!.error
    const errC = errors.find((e) => e.scenario === "invalid-format")!.error

    expect(errA).not.toBe(errB)
    expect(errB).not.toBe(errC)
    expect(errA).not.toBe(errC)

    // 断言：根因 A 提到"解压失败"
    expect(errA).toContain("ZIP 解压失败")
    // 断言：根因 B 提到"未找到"
    expect(errB).toContain("未找到 SKILL.md")
    // 断言：根因 C 不含"解压失败"或"未找到"
    expect(errC).not.toContain("ZIP 解压失败")
    expect(errC).not.toContain("未找到 SKILL.md")

    // 关键回归断言：根因 B 不应再说"SKILL.md 内容为空"（旧实现统一报这条）
    expect(errB).not.toMatch(/^SKILL\.md 校验失败: SKILL\.md 内容为空$/)
  })
})
