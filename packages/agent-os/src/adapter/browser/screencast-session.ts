/**
 * Screencast Browser Session —— CDP Screencast 双向转发
 *
 * Phase 5.8.1：不依赖 Docker/VNC 的完整浏览器交互方案。
 *
 * 原理：
 *   - 后端启动 Chromium（headless=false），通过 CDP `Page.startScreencast` 持续抓帧
 *   - 帧数据（base64 JPEG）通过 WebSocket 推送给前端
 *   - 前端在 canvas 上渲染帧，捕获鼠标/键盘事件通过 WebSocket 回传
 *   - 后端用 CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` 转发事件到浏览器
 *
 * 弹窗处理（Phase 5.8.3）：
 *   - 不拦截弹窗（关闭弹窗会破坏 Google OAuth 的 window.opener 回调）
 *   - 弹窗创建时，screencast 自动切换到弹窗 page，右栏跟随显示弹窗内容
 *   - 弹窗关闭后，screencast 自动切回主 page
 *   - 所有输入事件也转发到当前活跃 page
 *
 * 交互协议（JSON over WebSocket）：
 *   后端 → 前端：
 *     { type: "frame", data: "<base64 JPEG>", width, height, sessionId }
 *     { type: "url", url }
 *     { type: "title", title }
 *     { type: "ready" }
 *     { type: "error", message }
 *
 *   前端 → 后端：
 *     { type: "mouse", action: "move|down|up|wheel", x, y, button?, deltaX?, deltaY?, clickCount? }
 *     { type: "key", action: "down|up", key, code, keyCode, modifiers? }
 *     { type: "text", text }  // 输入文本（处理输入法/粘贴）
 *     { type: "focus" }
 *     { type: "resize", width, height }
 */

import type { Browser, BrowserContext, Page, CDPSession, Response } from "playwright-core"
import { chromium } from "playwright-core"
import path from "node:path"
import os from "node:os"
import fs from "node:fs"
import net from "node:net"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import type {
  BrowserSession,
  BrowserPageContent,
  BrowserInputDescriptor,
  BrowserClickableDescriptor,
  ScreenshotOptions,
} from "./types"

/**
 * 支持的 Chromium 内核浏览器类型。
 *
 * 设计说明（2026-07-24）：
 *   动态浏览器仅支持 Chromium 内核浏览器，因为 CDP Screencast 架构依赖 Chromium 特有的
 *   Page.startScreencast 协议。Firefox 不支持 CDP（用 Juggler 协议），不在支持范围内。
 *
 *   优先级：Chrome > Edge > Brave > Chromium
 *   - Chrome：Google 自家产品，登录 Google 账号最可信
 *   - Edge：Microsoft 出品，Chromium 内核，Google 信任
 *   - Brave：Chromium 内核，隐私增强，Google 可能对部分登录流程有额外校验但仍可用
 *   - Chromium：开源版本，无数字签名，Google 可能更严格校验
 */
export type SupportedBrowserType = "chrome" | "edge" | "brave" | "chromium"

interface BrowserPathResult {
  /** 可执行文件绝对路径 */
  path: string
  /** 浏览器类型 */
  type: SupportedBrowserType
  /** 友好显示名（用于日志） */
  displayName: string
}

/**
 * 查找系统安装的 Chromium 内核浏览器路径（Windows/macOS/Linux）
 *
 * 检测顺序（按 Google 登录信任度从高到低）：
 *   1. Google Chrome（最可信）
 *   2. Microsoft Edge（Chromium 内核，Google 信任）
 *   3. Brave Browser（Chromium 内核，隐私增强）
 *   4. Chromium（开源版本，最后回退）
 *
 * 返回 null 表示系统未安装任何受支持的 Chromium 内核浏览器。
 */
function findBrowserPath(): BrowserPathResult | null {
  const platform = process.platform
  // 候选项按优先级排序：Chrome → Edge → Brave → Chromium
  const candidates: Array<{ path: string; type: SupportedBrowserType; displayName: string }> = []

  if (platform === "win32") {
    const programFiles = process.env["PROGRAMFILES"] ?? "C:\\Program Files"
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)"
    const localAppData = process.env["LOCALAPPDATA"] ?? ""

    // 1. Google Chrome（多个可能位置）
    candidates.push(
      { path: path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"), type: "chrome", displayName: "Google Chrome" },
      { path: path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"), type: "chrome", displayName: "Google Chrome" },
      { path: path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"), type: "chrome", displayName: "Google Chrome" },
    )
    // 2. Microsoft Edge（Windows 默认预装）
    candidates.push(
      { path: path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"), type: "edge", displayName: "Microsoft Edge" },
      { path: path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"), type: "edge", displayName: "Microsoft Edge" },
    )
    // 3. Brave Browser
    candidates.push(
      { path: path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"), type: "brave", displayName: "Brave Browser" },
      { path: path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"), type: "brave", displayName: "Brave Browser" },
      { path: path.join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"), type: "brave", displayName: "Brave Browser" },
    )
    // 4. Chromium（开源版本）
    candidates.push(
      { path: path.join(programFiles, "Chromium", "Application", "chrome.exe"), type: "chromium", displayName: "Chromium" },
      { path: path.join(programFilesX86, "Chromium", "Application", "chrome.exe"), type: "chromium", displayName: "Chromium" },
      { path: path.join(localAppData, "Chromium", "Application", "chrome.exe"), type: "chromium", displayName: "Chromium" },
    )
  } else if (platform === "darwin") {
    candidates.push(
      { path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", type: "chrome", displayName: "Google Chrome" },
      { path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", type: "edge", displayName: "Microsoft Edge" },
      { path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", type: "brave", displayName: "Brave Browser" },
      { path: "/Applications/Chromium.app/Contents/MacOS/Chromium", type: "chromium", displayName: "Chromium" },
    )
  } else {
    // Linux：各发行版二进制名可能不同，列全所有常见名称
    candidates.push(
      { path: "/usr/bin/google-chrome", type: "chrome", displayName: "Google Chrome" },
      { path: "/usr/bin/google-chrome-stable", type: "chrome", displayName: "Google Chrome" },
      { path: "/usr/bin/microsoft-edge", type: "edge", displayName: "Microsoft Edge" },
      { path: "/usr/bin/brave", type: "brave", displayName: "Brave Browser" },
      { path: "/usr/bin/brave-browser", type: "brave", displayName: "Brave Browser" },
      { path: "/usr/bin/chromium", type: "chromium", displayName: "Chromium" },
      { path: "/usr/bin/chromium-browser", type: "chromium", displayName: "Chromium" },
    )
    // 修复（2026-08-04 v3）：Docker 容器环境支持
    //   容器内通常没有系统级 chrome，但有 Playwright 自带的 Chromium。
    //   按优先级查找 PLAYWRIGHT_BROWSERS_PATH 下的 chromium。
    //   注：screencast 模式用 CDP Page.startScreencast 抓帧推送到前端 canvas，
    //   不需要桌面显示器，headless 容器也能正常工作。
    const pwCache = process.env.PLAYWRIGHT_BROWSERS_PATH
    const pwPaths = [
      // 环境变量指定路径
      ...(pwCache ? [path.join(pwCache, "chromium-1228", "chrome-linux64", "chrome")] : []),
      // 默认路径（容器内 hermes 用户）
      "/home/hermes/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome",
      // root 用户路径
      "/root/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome",
    ]
    for (const p of pwPaths) {
      candidates.push({ path: p, type: "chromium", displayName: "Playwright Chromium" })
    }
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate.path)) {
        return candidate
      }
    } catch {}
  }
  return null
}

/**
 * 分配一个空闲端口（动态分配，避免多 session 冲突）
 */
function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = server.address()
      if (typeof port === "object" && port !== null) {
        const portNum = port.port
        server.close(() => resolve(portNum))
      } else {
        server.close()
        reject(new Error("无法分配端口"))
      }
    })
  })
}

/**
 * 等待 CDP endpoint 可达（轮询 http://127.0.0.1:port/json/version）
 *
 * 改进（防止 Chrome 启动后立即退出导致 15 秒空等）：
 *   - 同时监听 childProcess exit 事件，Chrome 提前退出立即 resolve(false)
 *   - 解决"Chrome 单实例机制"场景：user-data-dir 被占用时新 Chrome 立即退出
 *
 * 诊断增强（2026-07-23）：
 *   - 通过 exitInfo 回传 exit code + signal，让调用方知道 Chrome 如何退出
 */
async function waitForCdpReady(
  port: number,
  timeoutMs = 15000,
  childProcess?: ChildProcess | null,
  exitInfo?: { code: number | null; signal: NodeJS.Signals | null },
): Promise<boolean> {
  const url = `http://127.0.0.1:${port}/json/version`
  const deadline = Date.now() + timeoutMs
  // Chrome 提前退出 → 立即失败
  let exited = false
  let exitHandler: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null
  if (childProcess) {
    exitHandler = (code, signal) => {
      exited = true
      if (exitInfo) {
        exitInfo.code = code
        exitInfo.signal = signal
      }
    }
    childProcess.once("exit", exitHandler)
  }
  try {
    while (Date.now() < deadline) {
      if (exited) return false
      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 2000)
        const res = await fetch(url, { signal: controller.signal })
        clearTimeout(timeout)
        if (res.ok) return true
      } catch {}
      await new Promise((r) => setTimeout(r, 500))
    }
    return false
  } finally {
    if (childProcess && exitHandler) {
      try { childProcess.removeListener("exit", exitHandler) } catch {}
    }
  }
}

/**
 * 杀掉 spawn 启动的浏览器整个进程树（跨平台）。
 *
 * 关键修复（2026-07-23）：
 *   - Node.js child_process.kill() 在 Windows 上等价于 TerminateProcess，
 *     只杀单个进程，不递归杀子进程
 *   - Chromium 内核浏览器多进程架构（main + renderer + GPU + utility + crashpad），
 *     只 kill 父进程会留下 6~13 个孤儿进程继续运行，导致：
 *     1) user-data-dir 被占用 → 下次 spawn 启动的浏览器立即退出
 *     2) CDP 端口未释放 → waitForCdpReady 超时
 *     3) 长时间运行 dev server 累积数百个孤儿进程，耗尽系统资源
 *   - 修复：Windows 用 taskkill /T /F /PID 递归杀整个进程树；
 *     POSIX 用 process.kill(-pid, SIGKILL)（进程组 kill）
 *
 *   适用于所有 Chromium 内核浏览器（Chrome/Edge/Brave/Chromium），均采用相同多进程架构。
 */
function killChromeProcessTree(childProcess: ChildProcess): void {
  const pid = childProcess.pid
  if (!pid) return
  try {
    if (process.platform === "win32") {
      // Windows: taskkill /T (递归) /F (强制) /PID
      // 同步执行，避免在 close() 路径中遗漏
      spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
      })
    } else {
      // POSIX: 进程组 kill（假设 spawn 时未 setsid，仍 fallback 单进程 kill）
      try {
        process.kill(-pid, "SIGKILL")
      } catch {
        try { process.kill(pid, "SIGKILL") } catch {}
      }
    }
  } catch {
    // 兜底：尝试 Node.js 原生 kill
    try { childProcess.kill("SIGKILL") } catch {}
  }
}

/**
 * 清理浏览器 user-data-dir 中的 lockfile/SingletonLock/SingletonSocket
 *
 * 关键修复（2026-07-24）：Chromium 内核浏览器单实例机制会在 user-data-dir 中创建 lockfile，
 * 即使进程已退出，lockfile 可能残留，导致下次 spawn 的浏览器立即退出
 * （"已有另一个会话正在打开"）
 *
 * 适用于所有 Chromium 内核浏览器（Chrome/Edge/Brave/Chromium），均使用相同的 lockfile 机制。
 *
 * 本函数在 killChromeProcessTree 之后调用，确保 lockfile 被清理
 */
function cleanupChromeLockfiles(userDataDir: string): void {
  const lockFiles = ["lockfile", "SingletonLock", "SingletonSocket", "SingletonCookie"]
  for (const name of lockFiles) {
    const lockPath = path.join(userDataDir, name)
    try {
      if (fs.existsSync(lockPath)) {
        fs.unlinkSync(lockPath)
      }
    } catch {
      // ignore：lockfile 可能被 OS 持有，删除失败不影响主流程
    }
  }
}

/**
 * 预清理：终止使用同一 profileId 的泄漏 Chrome 进程
 *
 * 场景（2026-07-24 P0 修复）：dev server 异常重启（如 kill 进程 / HMR 崩溃 / .next 清理）时，
 *   close() 路径不触发 → 旧 Chrome 进程泄漏 → 下次创建 session 时 user-data-dir 被占用
 *   → spawnChrome 启动的新 Chrome 立即退出 → HTTP 500。
 *
 * 本函数在 createScreencastBrowserSession 开头（spawnChrome 之前）调用，
 * 通过命令行参数匹配 profileId 精准定位泄漏进程并终止，避免误杀用户常规 Chrome。
 *
 * best-effort：失败不阻塞主流程（spawnChrome 有自己的错误处理和阶段3回退）。
 *
 * @param profileId  BrowserProfile ID（格式 bp-uuid，唯一且安全）
 */
function killStaleChromeProcesses(profileId: string): void {
  // 防注入校验：profileId 应为 bp-uuid 格式（字母数字+连字符）
  if (!/^[\w-]+$/.test(profileId)) {
    console.warn(`[screencast-session] killStaleChromeProcesses: profileId 格式异常，跳过预清理: ${profileId}`)
    return
  }
  try {
    let pids: number[] = []
    if (process.platform === "win32") {
      // PowerShell 查找命令行包含 profileId 的 chrome.exe 进程
      const result = spawnSync("powershell", [
        "-NoProfile", "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profileId}*' } | Select-Object -ExpandProperty ProcessId`,
      ], { encoding: "utf8", windowsHide: true, timeout: 8000 })
      pids = (result.stdout || "").trim().split(/\s+/).filter(Boolean).map(Number).filter((n: number) => n > 0)
      for (const pid of pids) {
        try {
          spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true })
        } catch {}
      }
    } else {
      // POSIX: pgrep -f <profileId> 查找 chrome 进程
      const result = spawnSync("pgrep", ["-f", profileId], { encoding: "utf8", timeout: 5000 })
      pids = (result.stdout || "").trim().split(/\s+/).filter(Boolean).map(Number).filter((n: number) => n > 0)
      for (const pid of pids) {
        try { process.kill(pid, "SIGKILL") } catch {}
      }
    }
    if (pids.length > 0) {
      console.log(`[screencast-session] 预清理：终止 ${pids.length} 个泄漏 Chrome 进程 (profileId=${profileId})`)
      // P0 修复（2026-07-24）：taskkill 后同步等待 800ms，
      //   确保 Windows 进程树完全退出 + user-data-dir 锁文件释放。
      //   不等待会导致：新 spawn 的 Chrome 检测到旧实例仍持有锁 → 立即退出 (exitCode=0)
      //   → CDP 未就绪 → 阶段1 失败 → 阶段3 launchPersistentContext 也失败 → 500。
      spawnSync("powershell", ["-NoProfile", "-Command", "Start-Sleep -Milliseconds 800"], { stdio: "ignore", windowsHide: true, timeout: 3000 })
    }
  } catch {
    // best-effort，失败不阻塞
  }
}

/**
 * spawn 启动真实 Chromium 内核浏览器（不通过 Playwright，不带 --enable-automation）
 *
 * 这是解决 Google "浏览器不安全" 检测的核心方案：
 * - 浏览器以"正常"方式启动（无 --enable-automation）→ navigator.webdriver = false
 * - 使用持久化用户数据目录 → 保存登录状态、历史记录、扩展
 * --remote-debugging-port 让 Playwright 通过 CDP 接管
 *
 * 支持的浏览器（按优先级自动检测，见 findBrowserPath）：
 *   Chrome / Edge / Brave / Chromium（均为 Chromium 内核，支持 CDP）
 *
 * 对比 Playwright launch()：
 * - launch() 会加 --enable-automation → navigator.webdriver = true → Google 检测到
 * - spawn() 启动的浏览器和用户手动启动的完全一样 → Google 信任
 */
/**
 * 检测当前是否运行在 Docker 容器内。
 *
 * 用于决定 Chrome 是否需要 headless 模式：
 *   - 容器内（无显示器）→ 必须 headless
 *   - 桌面环境（macOS/Linux/Windows）→ 弹出可见窗口
 *
 * 检测方法：
 *   1. /.dockerenv 文件存在（Docker 容器特征文件）
 *   2. /proc/1/cgroup 包含 docker / kubepods 字符串
 */
function isRunningInDockerContainer(): boolean {
  try {
    if (fs.existsSync("/.dockerenv")) return true
  } catch {}
  try {
    if (fs.existsSync("/proc/1/cgroup")) {
      const cgroup = fs.readFileSync("/proc/1/cgroup", "utf8")
      if (cgroup.includes("docker") || cgroup.includes("kubepods")) return true
    }
  } catch {}
  return false
}

/**
 * 决定 Chrome 是否使用 headless 模式。
 *
 * 优先级：
 *   1. 环境变量 LIVE_BROWSER_HEADLESS 显式控制（"true" / "false"）
 *   2. Docker 容器内 → 默认 headless=true（容器无显示器）
 *   3. 桌面环境 → 默认 headless=false（弹出可见 Chrome 窗口，便于本地调试和人工操作）
 *
 * 注：screencast 模式用 CDP Page.startScreencast 抓帧推送前端 canvas，
 *     headless 与否不影响 frame 推送，但影响用户能否看到独立 Chrome 窗口。
 */
function resolveHeadlessPreference(): boolean {
  const envVal = process.env.LIVE_BROWSER_HEADLESS
  if (envVal === "true") return true
  if (envVal === "false") return false
  // 默认：Docker 容器内 headless；桌面环境弹窗
  return isRunningInDockerContainer()
}

async function spawnChrome(
  userDataDir: string,
  port: number,
): Promise<{ childProcess: ChildProcess; port: number }> {
  const browserInfo = findBrowserPath()
  if (!browserInfo) {
    throw new Error(
      "未找到任何受支持的 Chromium 内核浏览器（Chrome / Edge / Brave / Chromium）。" +
      "请安装其中任意一个：https://www.google.com/chrome/ 或 https://www.microsoft.com/edge",
    )
  }

  // 决定是否使用 headless 模式
  // - 桌面环境（macOS/Linux/Windows）：false → 弹出可见 Chrome 窗口
  // - Docker 容器：true → headless 模式（容器内无显示器）
  // - 可通过 LIVE_BROWSER_HEADLESS 环境变量显式覆盖
  const useHeadless = resolveHeadlessPreference()
  console.log(`[screencast-session] spawn 启动 ${browserInfo.displayName}: ${browserInfo.path} (headless=${useHeadless})`)
  // Phase 8.7 阶段2：原生窗口贴附模式
  //   浏览器窗口初始位置不重要（前端连接后会通过 set_window_bounds 精准贴附到右栏）
  //   保留 --force-device-scale-factor=1 避免 DPI 缩放导致坐标偏移
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    // Phase 8.7：固定 DPI 缩放为 1，确保前端计算的屏幕坐标与浏览器窗口坐标一致
    "--force-device-scale-factor=1",
    // 修复（2026-08-04 v3 → 2026-08-05 v4）：容器环境必需参数 + headless 动态化
    //   --no-sandbox：容器内不能使用 sandbox（无 SYS_ADMIN 权限）
    //   --disable-dev-shm-usage：避免 /dev/shm 不足导致崩溃
    //   --disable-gpu：容器内无 GPU，避免 GPU 进程崩溃
    //   --headless=new：仅在容器内或显式 LIVE_BROWSER_HEADLESS=true 时启用
    //     桌面环境默认不加，让 Chrome 弹出可见独立窗口（用户期望的行为）
    //     注：screencast 模式用 CDP Page.startScreencast 抓帧，headless 与否都能工作
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    ...(useHeadless ? ["--headless=new"] : []),
    // 注意：不加 --enable-automation（这是 Google 检测的关键）
    // 注意：不加 --disable-extensions（保留扩展，让指纹更真实）
  ]

  // 诊断（2026-07-23）：捕获浏览器 stderr/stdout，
  //   当浏览器立即退出时（如 user-data-dir 锁定/端口冲突/profile 损坏），
  //   浏览器会把错误信息写到 stderr。之前 stdio:"ignore" 丢失了这些信息，
  //   导致无法定位真实根因。
  const childProcess = spawn(browserInfo.path, args, {
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false, // 显示窗口（用户可以在桌面或网页右栏操作）
  })

  // 累积浏览器 stderr/stdout（限制大小防止内存泄漏）
  const MAX_CAPTURE = 8192
  let stderrBuf = ""
  let stdoutBuf = ""
  childProcess.stderr?.on("data", (chunk: Buffer) => {
    if (stderrBuf.length < MAX_CAPTURE) {
      stderrBuf += chunk.toString("utf8").slice(0, MAX_CAPTURE - stderrBuf.length)
    }
  })
  childProcess.stdout?.on("data", (chunk: Buffer) => {
    if (stdoutBuf.length < MAX_CAPTURE) {
      stdoutBuf += chunk.toString("utf8").slice(0, MAX_CAPTURE - stdoutBuf.length)
    }
  })

  childProcess.on("error", (err) => {
    console.error(`[screencast-session] ${browserInfo.displayName} 进程错误:`, err)
  })

  // 等待 CDP 就绪（同时监听 childProcess exit，浏览器提前退出立即失败）
  const exitInfo = { code: null as number | null, signal: null as NodeJS.Signals | null }
  const ready = await waitForCdpReady(port, 15000, childProcess, exitInfo)
  if (!ready) {
    // 杀整个进程树（Windows: taskkill /T /F；POSIX: 进程组 kill）
    // 关键：Node.js childProcess.kill() 在 Windows 上不递归杀子进程，
    // 会导致 renderer/GPU 孤儿进程残留，占用 user-data-dir
    killChromeProcessTree(childProcess)
    // 清理 lockfile（防止下次 spawn 因单实例冲突失败）
    cleanupChromeLockfiles(userDataDir)
    // 打印浏览器退出诊断信息（帮助定位真实根因）
    console.error(`[screencast-session] ${browserInfo.displayName} 退出诊断:`)
    console.error(`  exit code: ${exitInfo.code}, signal: ${exitInfo.signal}`)
    console.error(`  stderr (前 ${MAX_CAPTURE} 字符): ${stderrBuf || "(空)"}`)
    console.error(`  stdout (前 ${MAX_CAPTURE} 字符): ${stdoutBuf || "(空)"}`)
    throw new Error(
      `${browserInfo.displayName} 启动后 CDP 未就绪 (port=${port}, exitCode=${exitInfo.code}, signal=${exitInfo.signal})` +
      (stderrBuf ? `\n  ${browserInfo.displayName} stderr: ${stderrBuf.slice(0, 2000)}` : ""),
    )
  }

  console.log(`[screencast-session] ${browserInfo.displayName} CDP 就绪 (port=${port})`)
  return { childProcess, port }
}

/** Screencast session 创建依赖 */
export interface ScreencastSessionDeps {
  /** 会话 ID（由调用方注入） */
  sessionId: string
  /**
   * BrowserProfile ID（用于持久化 user-data-dir，保留 Cookie/登录状态）。
   *
   * 关键设计（2026-07-24）：user-data-dir 按 profileId 隔离，同一 profile 的多次 session 共享同一目录，
   * 实现 Cookie 记忆功能。
   * - 必填（Cookie 记忆依赖此字段）
   * - 进程冲突保护：close 时通过 killChromeProcessTree 杀整个进程树 + cleanupChromeLockfiles 清理 lockfile，
   *   确保下次同 profile 创建 session 时不会因 Chrome 单实例机制失败
   * - 不删除目录本身：只清理 lockfile/SingletonLock/SingletonSocket/SingletonCookie，
   *   保留 Cookies/Login Data/History 等用户数据
   */
  profileId: string
  /**
   * 是否 headless（仅 fallback launch 模式有效）。
   * - true：headless=new
   * - false（默认）：非 headless
   * 注意：spawn + connectOverCDP 模式忽略此参数（始终非 headless）
   */
  headless?: boolean
  /**
   * CDP endpoint（可选）。
   * - 设置且可达：用 chromium.connectOverCDP(endpoint) 连接用户已启动的 Chromium 内核浏览器
   * - 未设置（默认）：自动 spawn 启动真实浏览器 + connectOverCDP（推荐）
   *   这是解决 Google "浏览器不安全" 检测的核心方案：
   *   spawn 启动的浏览器不带 --enable-automation → navigator.webdriver = false → Google 信任
   *
   * 自动检测顺序（见 findBrowserPath）：Chrome → Edge → Brave → Chromium
   */
  cdpEndpoint?: string
  /**
   * 当前 profile 的已解密 Cookie（可选，来自 BrowserProfile.encryptedCookies）。
   *
   * user-data-dir 按 profileId 隔离，登录态在多次会话间持久保留。
   * 提供 cookies 时会在 context 建立后通过 `context.addCookies` 注入，
   * 让新会话直接携带该 profile 的登录态（与 img 模式的 decryptedCookies 语义一致）。
   */
  cookies?: Array<{
    name: string
    value: string
    domain: string
    path: string
    expires?: number
    httpOnly?: boolean
    secure?: boolean
    sameSite?: "Strict" | "Lax" | "None"
  }>
}

/**
 * Viewer 抽象（前端 WS 连接的抽象接口）。
 * WS 服务器在连接建立时调用 attachViewer，把 viewer 注入 session。
 */
export interface ScreencastViewer {
  /** 发送消息给前端（JSON 字符串） */
  send: (data: string) => void
  /** 关闭连接 */
  close: () => void
  /** 注册消息处理器（前端 → 后端事件） */
  onMessage: (handler: (data: string) => void) => void
  /** 注册关闭处理器 */
  onClose: (handler: () => void) => void
}

/** 前端 → 后端事件消息类型 */
type ClientMessage =
  | { type: "mouse"; action: "move" | "down" | "up" | "wheel"; x: number; y: number; button?: "left" | "right" | "middle"; deltaX?: number; deltaY?: number; clickCount?: number }
  | { type: "key"; action: "down" | "up"; key: string; code: string; keyCode: number; modifiers?: number }
  | { type: "text"; text: string }
  | { type: "focus" }
  | { type: "resize"; width: number; height: number }
  | { type: "navigate"; url: string }
  | { type: "set_window_bounds"; x: number; y: number; width: number; height: number }

/** 后端 → 前端事件消息类型 */
type ServerMessage =
  | { type: "frame"; data: string; width: number; height: number; sessionId: string }
  | { type: "url"; url: string }
  | { type: "title"; title: string }
  | { type: "ready" }
  | { type: "navigate_result"; success: boolean; url?: string; error?: string }
  | { type: "error"; message: string }

interface ResponseMeta {
  statusCode: number
  headers: Record<string, string>
}

/** Stealth init script：抹除自动化指纹（仅 launch 模式注入，connect 模式不需要） */
async function injectStealthScript(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined })
    // @ts-expect-error — window.chrome 在非 chrome 环境不存在，强制注入
    window.chrome = { runtime: {} }
    const originalQuery = window.navigator.permissions?.query
    if (originalQuery) {
      window.navigator.permissions.query = (parameters: PermissionDescriptor) =>
        parameters.name === "notifications"
          ? Promise.resolve({ state: "prompt" } as PermissionStatus)
          : originalQuery(parameters)
    }
    Object.defineProperty(navigator, "plugins", {
      get: () => [
        { name: "Chrome PDF Plugin" },
        { name: "Chrome PDF Viewer" },
        { name: "Native Client" },
      ],
    })
    Object.defineProperty(navigator, "languages", {
      get: () => ["en-US", "en"],
    })
  })
}

/**
 * 创建 Screencast BrowserSession —— 启动 Chromium + CDP screencast
 *
 * 用法：
 *   const session = await createScreencastBrowserSession({
 *     sessionId: "sess-xxx",
 *     profileId: "bp-xxx",  // 必填：用于持久化 user-data-dir，保留 Cookie
 *   })
 *   await session.goto("https://www.youtube.com")
 *   // WS 服务器在连接时：
 *   session.attachViewer(viewer)
 */
export async function createScreencastBrowserSession(
  deps: ScreencastSessionDeps,
): Promise<BrowserSession & { attachViewer: (viewer: ScreencastViewer) => void; detachViewer: () => void }> {
  const { sessionId, profileId, headless = false, cdpEndpoint } = deps

  // === 浏览器启动策略（三阶段，从优到劣）===
  //
  // 阶段 1（推荐）：spawn Chromium 内核浏览器 + connectOverCDP
  //   自动用 child_process.spawn 启动真实浏览器（不带 --enable-automation）
  //   → navigator.webdriver = false → Google 信任，无"不安全"检测
  //   用户无需手动启动浏览器，体验最好
  //   自动检测顺序（见 findBrowserPath）：Chrome → Edge → Brave → Chromium
  //
  // 阶段 2：连接外部 CDP endpoint（用户手动启动的 Chromium 内核浏览器）
  //   仅当 cdpEndpoint 配置且可达时
  //
  // 阶段 3（最后回退）：launchPersistentContext
  //   Playwright 启动 Chromium 内核浏览器（带 --enable-automation）→ Google 可能检测到
  //   仅在 spawn 失败（如未安装任何 Chromium 内核浏览器）时使用

  let context: BrowserContext | undefined
  let connectedBrowser: Browser | null = null
  let isConnectMode = false
  let chromeChildProcess: ChildProcess | null = null

  // 持久化用户数据目录（保存登录状态、cookies、扩展）
  //
  // 设计演进（2026-07-24）：user-data-dir 按 profileId 隔离，而非 sessionId。
  //
  // ❌ 历史 Bug：之前按 sessionId 隔离（每个 session 一个新目录）
  //    → 每次创建新会话都是"全新"Chrome，Cookie/登录状态全部丢失
  //    → 用户报告"输入的账号没有 Cookie 记忆功能"
  //
  // ✅ 修复：按 profileId 隔离
  //    → 同一 BrowserProfile 的所有 session 共享同一个 user-data-dir
  //    → Cookie/登录状态/扩展/历史记录跨 session 保留
  //    → 不同 profile 完全隔离（不同账号、不同指纹）
  //
  // ❗ 进程冲突保护（替代 sessionId 隔离的方案）：
  //    历史上 sessionId 隔离是为了规避 Chrome 单实例机制（lockfile 冲突）。
  //    现在通过以下机制确保同 profile 复用目录时不会冲突：
  //    1. close 路径调用 killChromeProcessTree（Windows taskkill /T /F 递归杀进程树）
  //       确保 Chrome 主进程+renderer+GPU+utility 全部退出
  //    2. close 路径调用 cleanupChromeLockfiles（清理 lockfile/SingletonLock/SingletonSocket/SingletonCookie）
  //       确保下次 spawn 不会因残留 lockfile 立即退出
  //    3. 启动失败路径同样调用上述两个清理函数（见 spawnChrome catch 块）
  //
  // ❗ 保护机制（防止回归）：禁止再用 sessionId 构建 userDataDir。
  //    如需新增临时会话隔离需求，应使用 BrowserProfile 机制（创建临时 profile），而非破坏 cookie 持久化。
  if (!profileId || typeof profileId !== "string" || profileId.trim() === "") {
    // 防御性校验：profileId 必填，缺失则报错而非静默降级到 sessionId（避免悄悄丢 Cookie）
    throw new Error(
      `[screencast-session] createScreencastBrowserSession 必须传入 profileId（用于持久化 user-data-dir 保留 Cookie）。` +
      ` 收到 profileId=${JSON.stringify(profileId)}。请检查调用方是否正确传递 profileId。`,
    )
  }
  const userDataDir = path.join(os.tmpdir(), "hermesclaw-browser-profile", profileId)
  try { fs.mkdirSync(userDataDir, { recursive: true }) } catch {}
  console.log(`[screencast-session] user-data-dir (按 profileId 隔离): ${userDataDir}`)

  // P0 修复（2026-07-24）：预清理同 profileId 的泄漏 Chrome 进程 + 锁文件
  //   场景：dev server 异常重启时 close() 不触发，旧 Chrome 占用 user-data-dir
  //   → spawnChrome 新 Chrome 立即退出 → 500。预清理确保 spawn 前环境干净。
  killStaleChromeProcesses(profileId)
  cleanupChromeLockfiles(userDataDir)

  // === 阶段 1：spawn Chrome + connectOverCDP（推荐）===
  //   macOS 兼容（2026-07-27）：macOS 上 Chrome 单实例机制比 Windows 更严格，
  //   spawn 启动的 Chrome 可能在 CDP 就绪后立即关闭（user-data-dir 冲突/SingletonLock）。
  //   解决方案：connectOverCDP 后验证 context 可用性（尝试 newPage），失败则回退到阶段3。
  if (!cdpEndpoint) {
    try {
      const port = await allocatePort()
      console.log(`[screencast-session] 阶段1：spawn Chrome (port=${port})`)
      const { childProcess } = await spawnChrome(userDataDir, port)
      chromeChildProcess = childProcess
      const endpoint = `http://127.0.0.1:${port}`
      connectedBrowser = await chromium.connectOverCDP(endpoint)
      isConnectMode = true

      // 监听 disconnected 事件：Chrome 可能在 CDP 就绪后立即关闭（macOS 单实例冲突）
      let chromeDisconnected = false
      connectedBrowser.on("disconnected", () => {
        chromeDisconnected = true
        console.warn("[screencast-session] Chrome disconnected（可能是 macOS 单实例冲突）")
      })

      const contexts = connectedBrowser.contexts()
      if (contexts.length > 0) {
        context = contexts[0]
        console.log(`[screencast-session] spawn+connect 成功，使用已有 context`)
      } else {
        context = await connectedBrowser.newContext()
      }

      // macOS 兼容（2026-07-28 强化）：disconnected 事件可能来不及触发，
      // 必须主动验证 Chrome 进程 + CDP session + context 三者都真正可用。
      // 否则后续 newBrowserCDPSession / newPage 会报 "Target page, context or browser has been closed"。
      if (chromeDisconnected) {
        throw new Error("Chrome disconnected after connectOverCDP（disconnected 事件）")
      }
      if (chromeChildProcess?.killed || chromeChildProcess?.exitCode !== null) {
        throw new Error(
          `Chrome 进程已退出 (killed=${chromeChildProcess?.killed}, exitCode=${chromeChildProcess?.exitCode})`,
        )
      }
      // 主动测试 CDP session 真正可用（disconnected 事件异步触发可能晚于 newBrowserCDPSession 调用）
      let testCdp: CDPSession | null = null
      try {
        testCdp = await connectedBrowser.newBrowserCDPSession()
        await testCdp.detach()
      } catch (err) {
        throw new Error(
          `Chrome CDP session 验证失败: ${err instanceof Error ? err.message : err}`,
        )
      }
      // 主动测试 context 可用（防止 context 实际已关闭但 disconnected 事件未触发）
      try {
        const pages = context.pages()
        console.log(
          `[screencast-session] 阶段1验证通过：CDP+context 可用，已有 ${pages.length} 个 page`,
        )
      } catch (err) {
        throw new Error(
          `Chrome context 验证失败: ${err instanceof Error ? err.message : err}`,
        )
      }
      // spawn 模式不注入 stealth 脚本（真实 Chrome 已有真实指纹）
    } catch (err) {
      console.warn(`[screencast-session] 阶段1 spawn 失败:`, err instanceof Error ? err.message : err)
      // 清理可能残留的子进程树（Windows taskkill /T /F 递归杀整个进程树）
      // 关键：childProcess.kill() 在 Windows 上不杀子进程，会留下 Chrome 孤儿进程
      if (chromeChildProcess) {
        killChromeProcessTree(chromeChildProcess)
        chromeChildProcess = null
      }
      // 清理 lockfile（防止阶段3 launchPersistentContext 因单实例冲突失败）
      cleanupChromeLockfiles(userDataDir)
      // macOS 兼容（2026-07-28）：Chrome 多进程架构退出较慢，等待 1500ms
      //   确保 main + renderer + GPU + utility + crashpad 全部退出 + 锁文件释放。
      //   500ms 不够，会导致阶段3 launchPersistentContext 再次因 user-data-dir 冲突失败。
      await new Promise((r) => setTimeout(r, 1500))
      // 阶段3前再次预清理（防止 macOS 上 Chrome 进程退出延迟）
      killStaleChromeProcesses(profileId)
      cleanupChromeLockfiles(userDataDir)
      // 重置 context，让流程继续到阶段3
      context = undefined
      connectedBrowser = null
      isConnectMode = false
    }
  }

  // === 阶段 2：连接外部 CDP endpoint ===
  if (!isConnectMode && cdpEndpoint) {
    let cdpReachable = false
    try {
      const versionUrl = cdpEndpoint.replace(/\/$/, "") + "/json/version"
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 3000)
      const res = await fetch(versionUrl, { signal: controller.signal })
      clearTimeout(timeout)
      cdpReachable = res.ok
    } catch {
      cdpReachable = false
    }

    if (cdpReachable) {
      console.log(`[screencast-session] 阶段2：连接外部 CDP ${cdpEndpoint}`)
      try {
        connectedBrowser = await chromium.connectOverCDP(cdpEndpoint)
        isConnectMode = true
        const contexts = connectedBrowser.contexts()
        context = contexts.length > 0 ? contexts[0] : await connectedBrowser.newContext()
      } catch (err) {
        console.warn(`[screencast-session] 阶段2 connectOverCDP 失败:`, err)
      }
    } else {
      console.warn(`[screencast-session] 阶段2：CDP ${cdpEndpoint} 不可达`)
    }
  }

  // === 阶段 3：launchPersistentContext（最后回退）===
  if (!context) {
    console.log("[screencast-session] 阶段3：launchPersistentContext（回退）")
    // P0 修复（2026-07-24）：阶段3 前再次预清理 + 等待，
    //   防止阶段1 kill 的 Chrome 进程树未完全退出导致 launchPersistentContext 失败。
    killStaleChromeProcesses(profileId)
    cleanupChromeLockfiles(userDataDir)
    const launchArgs = [
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--start-maximized",
    ]
    if (headless) {
      launchArgs.push("--headless=new")
    }
    const fallbackOptions = {
      headless,
      args: launchArgs,
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "America/New_York",
      extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
    }
    try {
      context = await chromium.launchPersistentContext(userDataDir, { ...fallbackOptions, channel: "chrome" })
    } catch {
      context = await chromium.launchPersistentContext(userDataDir, fallbackOptions)
    }
    await injectStealthScript(context)
  }

  // 确保 context 已赋值
  if (!context) {
    throw new Error("BrowserContext 初始化失败")
  }
  const ctx: BrowserContext = context

  // 注入当前 profile 的已解密 Cookie（实现登录态复用；解密由 apps/web 层负责）
  // 安全：user-data-dir 已按 profileId 隔离，再注入 cookie 即会话只携带本 profile 登录态。
  if (deps.cookies && deps.cookies.length > 0) {
    try {
      await ctx.addCookies(
        deps.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
        })),
      )
      console.log(`[screencast-session] 已注入 profile cookie ${deps.cookies.length} 条 (sessionId=${sessionId})`)
    } catch (err) {
      console.warn("[screencast-session] 注入 profile cookie 失败（best-effort）:", err)
    }
  }

  // 创建 browser-level CDP session（用于 Browser.setWindowBounds 等浏览器级命令）
  // 注意：Browser.* 命令必须在 browser-level session 上调用，page-level session 不支持
  let browserCdp: CDPSession | null = null
  try {
    if (connectedBrowser) {
      browserCdp = await connectedBrowser.newBrowserCDPSession()
      console.log("[screencast-session] browser-level CDP session 创建成功")
    } else {
      // launch 模式：尝试从 context 获取 browser
      const browser = ctx.browser()
      if (browser) {
        browserCdp = await browser.newBrowserCDPSession()
        console.log("[screencast-session] browser-level CDP session 创建成功（launch 模式）")
      }
    }
  } catch (err) {
    // macOS 兼容（2026-07-28）：如果阶段1的 connectedBrowser 已死（disconnected 事件晚于调用），
    // newBrowserCDPSession 会失败。这里 browserCdp 是可选的（仅 Browser.setWindowBounds 用），
    // 失败不阻塞主流程，但需要重置 connectedBrowser 防止后续误用。
    console.warn("[screencast-session] 创建 browser-level CDP session 失败:", err)
    if (connectedBrowser && !ctx.browser()) {
      console.warn("[screencast-session] connectedBrowser 已死，重置 isConnectMode=false")
      isConnectMode = false
    }
  }

  // 获取或创建 mainPage
  let mainPage: Page
  if (isConnectMode) {
    // connect 模式：优先用已有 page（用户可能已打开 YouTube）
    const pages = ctx.pages()
    mainPage = pages.length > 0 ? pages[0] : await ctx.newPage()
  } else {
    mainPage = await ctx.newPage()
  }

  // 加载真实起始页（确保 Cookie 保存 + headless 下正常渲染）
  // 修复（2026-08-07 v3）：
  //   之前用 setContent 设置自定义 HTML 占位页，存在两个问题：
  //   1. headless 模式下 chrome://new-tab-page/ 渲染为空白页，用户以为浏览器没启动
  //   2. 自定义 HTML 页面虽然能保存 Cookie，但缺乏真实网站的 Cookie 上下文，
  //      下次 LLM 交互搜索时无法利用起始页 Cookie
  //   修复：导航到真实网站 https://www.baidu.com
  //   好处：
  //   1. 真实页面 headless 下正常渲染，用户看到百度首页知道浏览器已就绪
  //   2. baidu.com 的 Cookie 正确保存到 user-data-dir
  //   3. 下次 LLM 交互时能利用 baidu.com Cookie 进行搜索
  //   4. 如果用户之前已导航到其他网站（非空白页），不打扰，保持当前页面
  const currentUrl = mainPage.url()
  const isBlankPage = !currentUrl || currentUrl === "about:blank" || currentUrl.startsWith("chrome://")
  if (isBlankPage) {
    console.log("[screencast-session] 起始页为空白，导航到 baidu.com 确保 Cookie 保存")
    await mainPage
      .goto("https://www.baidu.com/", { timeout: 15000, waitUntil: "domcontentloaded" })
      .catch((err: unknown) => {
        console.warn("[screencast-session] 起始页导航失败，回退到 setContent:", err instanceof Error ? err.message : err)
        // 回退方案：如果 baidu.com 不可达，用 setContent 设置占位页
        return mainPage
          .setContent(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><title>实时浏览器 已就绪</title>` +
              `<style>body{font-family:system-ui,sans-serif;padding:48px;background:#f6f6f6;color:#222;text-align:center}` +
              `h1{font-weight:600;margin:0 0 12px;font-size:20px}` +
              `p{margin:0;color:#666;font-size:14px}</style></head>` +
              `<body><h1>🌐 实时浏览器已就绪</h1>` +
              `<p>请在对话框输入目标网址，或等待 AI 工具驱动浏览器。</p></body></html>`,
            { waitUntil: "domcontentloaded" },
          )
          .catch(() => {})
      })
  }

  // 4. 活跃 page / CDP session 管理（可切换：弹窗创建时切到弹窗，弹窗关闭后切回主 page）
  let activePage: Page = mainPage
  let activeCdp: CDPSession = await ctx.newCDPSession(mainPage)

  // Phase 8.7 阶段2：记录主 page 的 targetId（用于 Browser.getWindowForTarget 移动窗口）
  // 必须固定这个 targetId，不能用 Target.getTargets 动态查找（会找到新建的 newtab，导致 windowId 漂移）
  let mainPageTargetId: string | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const targetInfo = await (activeCdp as any).send("Target.getTargetInfo") as { targetInfo: { targetId: string } }
    mainPageTargetId = targetInfo.targetInfo.targetId
    console.log(`[screencast-session] 主 page targetId: ${mainPageTargetId}`)
  } catch (err) {
    console.warn("[screencast-session] 获取主 page targetId 失败:", err)
  }

  // 修复（2026-08-05）：强制设置 Chrome viewport = screencast 默认尺寸
  //   根因：spawn + connectOverCDP 模式没有设置 viewport。
  //   - 桌面 macOS：Chrome 创建真实窗口，默认 viewport ~1200x800，点击基本能用
  //   - Docker headless：Chrome 默认 viewport 800x600，但 screencast 抓帧 1600x900
  //     → 前端 mapCoordinates 按 1600x900 反推坐标，落到 Chrome viewport 之外 → 点击无效
  //   修复：调用 Page.setDeviceMetricsOverride 让 viewport = 1600x900（与 screencastWidth/Height 一致）
  //   注：仅 connectOverCDP 模式需要（launchPersistentContext 在 options 中已设 viewport）
  //   注意：实际调用移到 screencastWidth/Height 声明之后（避免 use-before-declaration）

  // 5. 跟踪 HTTP 状态
  let lastResponseMeta: ResponseMeta | null = null
  activePage.on("response", (response: Response) => {
    if (response.request().resourceType() === "document") {
      lastResponseMeta = {
        statusCode: response.status(),
        headers: response.headers(),
      }
    }
  })

  // 6. Viewer 管理（单 viewer：一个 session 对应一个前端面板）
  let viewer: ScreencastViewer | null = null
  let viewerMessageHandler: ((data: string) => void) | null = null
  let viewerCloseHandler: (() => void) | null = null

  // 7. Screencast 状态
  let screencastActive = false
  // 当前 screencast 帧尺寸（由 resize 消息动态更新，匹配前端 canvas 比例）
  // 修复（2026-08-06）：从 1280x720 增大到 1600x900，确保登录界面完整显示
  //   1280x720 部分网站登录界面会被裁切，1600x900 是大多数电商网站的标准桌面视口
  let screencastWidth = 1600
  let screencastHeight = 900

  // 修复（2026-08-05）：强制设置 Chrome viewport = screencast 默认尺寸
  //   根因：spawn + connectOverCDP 模式没有设置 viewport。
  //   - 桌面 macOS：Chrome 创建真实窗口，默认 viewport ~1200x800，点击基本能用
  //   - Docker headless：Chrome 默认 viewport 800x600，但 screencast 抓帧 1600x900
  //     → 前端 mapCoordinates 按 1600x900 反推坐标，落到 Chrome viewport 之外 → 点击无效
  //   修复：调用 Page.setDeviceMetricsOverride 让 viewport = 1600x900（与 screencastWidth/Height 一致）
  //   注：仅 connectOverCDP 模式需要（launchPersistentContext 在 options 中已设 viewport）
  if (isConnectMode) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await activeCdp.send("Page.setDeviceMetricsOverride", {
        width: screencastWidth,
        height: screencastHeight,
        deviceScaleFactor: 1,
        mobile: false,
      } as any)
      console.log(`[screencast-session] viewport 已设置为 ${screencastWidth}x${screencastHeight}`)
    } catch (err) {
      console.warn("[screencast-session] 设置 viewport 失败:", err)
    }
  }

  /**
   * 绑定 CDP 监听 + URL/title 变化通知。
   * 在 switchToPage 中调用：移除旧 CDP 监听 → 创建新 CDP session → 绑定新监听。
   *
   * Phase 8.7 阶段3（混合模式）：恢复 Page.screencastFrame 抓帧。
   *   右栏 canvas 显示 Chrome 画面（真正嵌入），AI 通过 CDP 操作，
   *   用户需要登录时点"人工介入"切换到桌面 Chrome 窗口。
   */
  // 帧计数器（诊断用）：每 2 秒输出一次帧数，确认 screencast 在工作
  let frameCount = 0
  let frameStatsTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    if (frameCount > 0) {
      console.log(`[screencast-session] screencast 帧统计: ${frameCount} 帧/2s, 尺寸=${screencastWidth}x${screencastHeight}, active=${screencastActive}, url=${activePage.url().slice(0, 60)}`)
      frameCount = 0
    }
  }, 2000)

  function bindCdpListeners(cdp: CDPSession, page: Page) {
    // Phase 8.7 阶段3：恢复 Page.screencastFrame 抓帧
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    cdp.on("Page.screencastFrame", (payload: any) => {
      const frameData: string = payload.data
      const frameSessionId: string = payload.sessionId
      const deviceWidth: number = payload.metadata?.deviceWidth ?? 1600
      const deviceHeight: number = payload.metadata?.deviceHeight ?? 900
      frameCount++
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        cdp.send("Page.screencastFrameAck", { sessionId: frameSessionId } as any)
      } catch {}
      if (viewer) {
        const msg: ServerMessage = {
          type: "frame",
          data: frameData,
          width: deviceWidth,
          height: deviceHeight,
          sessionId: frameSessionId,
        }
        try { viewer.send(JSON.stringify(msg)) } catch {}
      }
    })

    // URL 变化通知 viewer（保留：前端控制面板需要显示当前 URL）
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        const url = page.url()
        session.currentUrl = url
        if (viewer) {
          try { viewer.send(JSON.stringify({ type: "url", url } as ServerMessage)) } catch {}
        }
      }
    })
  }

  /**
   * 切换 active page 到新 page（弹窗创建时调用）。
   * 1. 停止旧 page 的 screencast（如启用）
   * 2. 创建新 page 的 CDP session
   * 3. 绑定 URL/title 通知
   * 4. Phase 8.7 阶段1：不再启动新 page 的 screencast（原生窗口模式）
   */
  async function switchToPage(newPage: Page) {
    // 停止旧 screencast（Phase 8.7 阶段1：通常不会启用，保留兼容）
    if (screencastActive) {
      screencastActive = false
      try { await activeCdp.send("Page.stopScreencast") } catch {}
    }
    // 分离旧 CDP session（不 detach，因为可能还要切回来）
    // 创建新 CDP session
    try {
      const newCdp = await ctx.newCDPSession(newPage)
      activeCdp = newCdp
      activePage = newPage
      bindCdpListeners(newCdp, newPage)
      // 通知前端 URL 变化
      if (viewer) {
        try { viewer.send(JSON.stringify({ type: "url", url: newPage.url() } as ServerMessage)) } catch {}
        newPage.title().then((title) => {
          try { viewer?.send(JSON.stringify({ type: "title", title } as ServerMessage)) } catch {}
        }).catch(() => {})
      }
      // Phase 8.7 阶段3：恢复 screencast（混合模式，右栏 canvas 显示画面）
      // 使用当前 screencastWidth/Height（可能已被 resize 消息更新，匹配前端 canvas 比例）
      // 优化（2026-08-07 v4）：quality=30 + everyNthFrame=2（与 startScreencast 保持一致）
      screencastActive = true
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await newCdp.send("Page.startScreencast", {
        format: "jpeg",
        quality: 30,
        maxWidth: screencastWidth,
        maxHeight: screencastHeight,
        everyNthFrame: 2,
      } as any)
    } catch (err) {
      console.error("[screencast-session] switchToPage 失败:", err)
      // 切换失败，尝试切回主 page
      await switchToPage(mainPage).catch(() => {})
    }
  }

  // 8. 弹窗处理：screencast 跟随弹窗，不关闭弹窗（保留 OAuth window.opener 回调）
  // 关键改进（2026-07-23）：
  //   - 过滤广告/跟踪弹窗（googlesyndication, doubleclick 等），不跟随
  //   - 等待弹窗导航完成再切换 screencast，避免 about:blank 空白画面
  //   - 不再把桌面弹窗移到屏幕外（会导致用户看不到弹窗，且 setWindowBounds 可能失败）
  //   - 只对 OAuth/登录类弹窗切换 screencast（about:blank → 真实 URL），
  //     其他弹窗（YouTube 广告、分享等）不切换，避免 activePage 指向已关闭的弹窗

  /** 判断弹窗 URL 是否是广告/跟踪中间页（不应跟随 screencast） */
  function isAdPopup(url: string): boolean {
    const adDomains = [
      "googlesyndication.com",
      "doubleclick.net",
      "googleadservices.com",
      "googletagservices.com",
      "google-analytics.com",
      "facebook.com/tr",
      "ads.yahoo.com",
      "adservice.google.com",
    ]
    return adDomains.some((d) => url.includes(d))
  }

  /** 判断弹窗是否是 OAuth/登录类（应该跟随 screencast） */
  function isOAuthPopup(url: string): boolean {
    // 关键修复（2026-07-24）：收紧判断，只匹配明确的 OAuth 登录域名
    //   之前用 "login"/"auth"/"oauth" 等模糊子串匹配，会误判 YouTube 等 SPA 的弹窗
    //   （例如 YouTube 分享/嵌入弹窗 URL 可能恰好包含这些子串）
    //   现在只对明确的 OAuth 提供商域名切换 screencast
    const oauthDomains = [
      "accounts.google.com",
      "login.microsoftonline.com",
      "login.live.com",
      "login.github.com",
      "github.com/login/oauth",
      "api.twitter.com/oauth",
      "twitter.com/i/oauth2",
      "www.facebook.com/login.php",
      "www.facebook.com/v",
      "www.facebook.com/dialog/oauth",
      "api.linkedin.com/uas/oauth",
      "www.linkedin.com/oauth",
      "appleid.apple.com",
    ]
    const lower = url.toLowerCase()
    return oauthDomains.some((d) => lower.includes(d))
  }

  mainPage.on("popup", async (popup) => {
    try {
      // 等待弹窗导航到目标 URL（超时 5s，不阻塞主流程）
      await popup.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {})

      const popupUrl = popup.url()

      // 过滤广告/跟踪弹窗：不跟随 screencast，让它在后台运行
      if (isAdPopup(popupUrl)) {
        console.log(`[screencast-session] 忽略广告弹窗: ${popupUrl}`)
        popup.on("close", () => {})
        return
      }

      // 只对 OAuth/登录类弹窗切换 screencast
      // 其他弹窗（YouTube 广告、分享、embed 等）不切换，避免 activePage 指向已关闭的弹窗
      if (!isOAuthPopup(popupUrl)) {
        console.log(`[screencast-session] 非登录类弹窗，不切换 screencast: ${popupUrl}`)
        popup.on("close", () => {})
        return
      }

      console.log(`[screencast-session] 登录类弹窗，切换 screencast: ${popupUrl}`)
      // 切换 screencast 到弹窗（弹窗已加载，screencast 会显示弹窗内容）
      await switchToPage(popup)
    } catch (err) {
      console.warn("[screencast-session] 弹窗处理失败:", err)
      // 失败不阻塞，screencast 保持在 mainPage
    }

    // 弹窗关闭后切回主 page（OAuth 完成后弹窗自动关闭，mainPage 会刷新登录状态）
    popup.on("close", () => {
      if (activePage === popup) {
        console.log("[screencast-session] 弹窗关闭，切回 mainPage")
        switchToPage(mainPage).catch(() => {})
      }
    })
  })

  // 9. 初始绑定主 page 的 CDP 监听
  bindCdpListeners(activeCdp, activePage)

  // 10. 启动 / 停止 screencast
  //   Phase 8.7 阶段3：恢复 screencast（混合模式，右栏 canvas 显示画面）
  //   优化（2026-08-07 v4）：quality=30 + everyNthFrame=2
  //     v2 用 quality=40 + everyNthFrame=1，实测 19fps × 100KB = 1.9MB/s，
  //     公网链路（用户→反代→app）WS 缓冲累积导致 2-5 秒端到端延迟。
  //     v4 降到 quality=30（帧体积 ~50KB）+ everyNthFrame=2（实际 ~10fps），
  //     总带宽 ~500KB/s（降低 75%），大幅减少 WS 排队延迟。
  //     10fps 对浏览/登录足够，画面略有停顿但点击位置准确（延迟低）。
  async function startScreencast() {
    if (screencastActive) return
    screencastActive = true
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await activeCdp.send("Page.startScreencast", {
        format: "jpeg",
        quality: 30,
        maxWidth: screencastWidth,
        maxHeight: screencastHeight,
        everyNthFrame: 2,
      } as any)
    } catch (err) {
      console.error("[screencast-session] startScreencast 失败:", err)
    }
  }

  async function stopScreencast() {
    if (!screencastActive) return
    screencastActive = false
    try {
      await activeCdp.send("Page.stopScreencast")
    } catch {
      // best-effort
    }
  }

  // resize 节流定时器
  let resizeTimer: ReturnType<typeof setTimeout> | null = null

  // 11. 前端事件 → CDP Input 转发（转发到当前活跃 page 的 CDP session）
  async function handleClientMessage(raw: string) {
    let msg: ClientMessage
    try {
      msg = JSON.parse(raw) as ClientMessage
    } catch {
      return // 忽略无效 JSON
    }

    console.log(`[screencast-session] 收到前端消息: type=${msg.type}`)

    try {
      switch (msg.type) {
        case "mouse": {
          const cdpType =
            msg.action === "down" ? "mousePressed" :
            msg.action === "up" ? "mouseReleased" :
            msg.action === "wheel" ? "mouseWheel" :
            "mouseMoved"
          // 修复（2026-08-06）：
          //   1. mouseReleased 的 buttons 应为 1（表示左键释放中），之前为 0 导致部分页面不触发 click 事件
          //   2. mouseWheel 的 clickCount 应为 0（wheel 不涉及点击计数）
          const buttonsMask = (msg.action === "down" || msg.action === "up") ? 1 : 0
          const clickCount = msg.action === "wheel" ? 0 : (msg.clickCount ?? 1)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await activeCdp.send("Input.dispatchMouseEvent", {
            type: cdpType,
            x: msg.x,
            y: msg.y,
            button: msg.button ?? "left",
            buttons: buttonsMask,
            clickCount,
            deltaX: msg.deltaX ?? 0,
            deltaY: msg.deltaY ?? 0,
          } as any)
          // 修复（2026-08-07）：鼠标按下后用 JS 在点击位置 focus input/textarea
          //   根因：淘宝等网站登录框在 iframe 中，CDP Input.dispatchMouseEvent 能穿透 iframe
          //   点击到 iframe 内元素，但焦点不会自动进入 iframe 内的 input。
          //   后续 key 事件派发到 main frame 的 body，input 收不到字符 → 无法输入账号密码。
          //   修复：mousePressed 后用 document.elementFromPoint + focus 让点击位置的 input 获得焦点。
          //   此 JS 在 main frame 执行，elementFromPoint 会返回 iframe 元素（不是 iframe 内的 input），
          //   需要进一步用 contentDocument 查找 iframe 内的 input。但更简单可靠的方案是：
          //   遍历所有 frame（包括 iframe），在每个 frame 中用 elementFromPoint 查找 input 并 focus。
          if (msg.action === "down") {
            try {
              await activePage.evaluate((coords: { x: number; y: number }) => {
                // 递归查找所有 frame（包括嵌套 iframe）中点击位置的 input/textarea
                function focusInputAtPoint(win: Window & typeof globalThis, x: number, y: number): boolean {
                  try {
                    const doc = win.document
                    // 检查当前文档中点击位置的元素
                    const el = doc.elementFromPoint(x, y)
                    if (el) {
                      // 如果是 input/textarea/select/contenteditable，直接 focus
                      const tag = el.tagName.toLowerCase()
                      if (tag === "input" || tag === "textarea" || tag === "select" ||
                          (el as HTMLElement).isContentEditable) {
                        ;(el as HTMLElement).focus()
                        return true
                      }
                      // 如果是 iframe，递归查找 iframe 内的 input
                      if (tag === "iframe") {
                        const iframe = el as HTMLIFrameElement
                        try {
                          const iframeDoc = iframe.contentDocument
                          const iframeWin = iframe.contentWindow
                          if (iframeDoc && iframeWin) {
                            // 计算点击位置在 iframe 内的相对坐标
                            const rect = iframe.getBoundingClientRect()
                            const relX = x - rect.left
                            const relY = y - rect.top
                            if (relX >= 0 && relY >= 0 && relX <= rect.width && relY <= rect.height) {
                              if (focusInputAtPoint(iframeWin as Window & typeof globalThis, relX, relY)) {
                                return true
                              }
                            }
                          }
                        } catch {} // 跨域 iframe 会抛错，忽略
                      }
                    }
                    // 遍历所有 frames 递归查找（覆盖点击位置不在 iframe 容器上的情况）
                    for (let i = 0; i < win.frames.length; i++) {
                      try {
                        const childFrame = win.frames[i]
                        if (childFrame && focusInputAtPoint(childFrame as Window & typeof globalThis, x, y)) {
                          return true
                        }
                      } catch {}
                    }
                    return false
                  } catch {
                    return false
                  }
                }
                focusInputAtPoint(window, coords.x, coords.y)
              }, { x: msg.x, y: msg.y }).catch(() => {})
            } catch {}
          }
          break
        }
        case "key": {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await activeCdp.send("Input.dispatchKeyEvent", {
            type: msg.action === "down" ? "keyDown" : "keyUp",
            key: msg.key,
            code: msg.code,
            windowsVirtualKeyCode: msg.keyCode,
            modifiers: msg.modifiers ?? 0,
          } as any)
          // 可打印字符：额外发送 char 事件产生文字输入
          // CDP keyDown 不会自动产生字符，必须用 char 事件或 insertText
          // 判断条件：key 是单字符（长度 1）+ keyCode >= 32（排除控制键如 Tab=9, Enter=13, Shift=16 等）
          if (msg.action === "down" && msg.key.length === 1 && msg.keyCode >= 32) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await activeCdp.send("Input.dispatchKeyEvent", {
              type: "char",
              text: msg.key,
              key: msg.key,
              code: msg.code,
              windowsVirtualKeyCode: msg.keyCode,
              modifiers: msg.modifiers ?? 0,
            } as any)
          }
          break
        }
        case "text": {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await activeCdp.send("Input.insertText", { text: msg.text } as any)
          break
        }
        case "focus": {
          break
        }
        case "resize": {
          // 修复（2026-08-06）：忽略前端 resize 消息，screencast 抓帧尺寸始终 = viewport 尺寸（1600x900）
          //   之前把抓帧尺寸设成 canvas CSS 尺寸（如 419x755），导致两个问题：
          //   1. 帧只截取 viewport 的一部分 → 页面显示不完整
          //   2. mapCoordinates 映射到帧坐标（0-419），但 CDP 需要 viewport 坐标（0-1280）→ 鼠标点击位置错误
          //   现在抓帧尺寸 = viewport 尺寸 = 1600x900，前端 contain 缩放显示，坐标自动正确
          break
        }
        case "set_window_bounds": {
          // Phase 8.7 阶段2：前端计算右栏在屏幕上的绝对坐标，后端用 CDP 移动 Chrome 窗口贴附
          // 必须用 browser-level CDP session（Browser.* 命令在 page-level session 上不工作）
          // 必须用固定的 mainPageTargetId（动态查找会找到新建 newtab，导致 windowId 漂移）
          if (!browserCdp) {
            console.warn("[screencast-session] set_window_bounds 失败: browserCdp 不可用")
            break
          }
          if (!mainPageTargetId) {
            console.warn("[screencast-session] set_window_bounds 失败: mainPageTargetId 不可用")
            break
          }
          try {
            console.log(`[screencast-session] set_window_bounds 开始: targetId=${mainPageTargetId}, x=${msg.x}, y=${msg.y}, w=${msg.width}, h=${msg.height}`)
            // 用固定的 targetId 获取 windowId（同一个窗口的 windowId 是稳定的）
            // 加 5s 超时，防止 CDP 命令 hang 住
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const winInfo = await Promise.race([
              (browserCdp as any).send("Browser.getWindowForTarget", { targetId: mainPageTargetId }) as Promise<{ windowId: number; bounds: any }>,
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error("getWindowForTarget 超时")), 5000)),
            ])
            console.log(`[screencast-session] getWindowForTarget 成功: windowId=${winInfo.windowId}`)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await Promise.race([
              (browserCdp as any).send("Browser.setWindowBounds", {
                windowId: winInfo.windowId,
                bounds: {
                  left: Math.round(msg.x),
                  top: Math.round(msg.y),
                  width: Math.round(msg.width),
                  height: Math.round(msg.height),
                  windowState: "normal",
                },
              }),
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error("setWindowBounds 超时")), 5000)),
            ])
            console.log(`[screencast-session] setWindowBounds 成功`)
          } catch (err) {
            console.warn("[screencast-session] setWindowBounds 失败:", err instanceof Error ? err.message : err)
          }
          break
        }
        case "navigate": {
          // 前端 URL 导航栏输入 → 后端 activePage.goto
          console.log(`[screencast-session] navigate 开始: url=${msg.url}, activePage.url=${activePage.url()}`)
          try {
            await activePage.goto(msg.url, { timeout: 30_000, waitUntil: "domcontentloaded" })
            session.currentUrl = activePage.url()
            console.log(`[screencast-session] navigate 成功: finalUrl=${activePage.url()}`)
            // 关键修复（2026-07-24）：navigate 后确保 screencast 活跃
            //   导航过程中页面可能重新加载，导致 screencast 暂停或 CDP session 状态不一致
            //   如果 screencast 不活跃，重新启动
            if (!screencastActive) {
              console.log("[screencast-session] navigate 后 screencast 不活跃，重新启动")
              await startScreencast()
            }
            if (viewer) {
              try {
                viewer.send(JSON.stringify({
                  type: "navigate_result",
                  success: true,
                  url: activePage.url(),
                } as ServerMessage))
              } catch {}
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err)
            console.warn(`[screencast-session] navigate 失败: url=${msg.url}, error=${errMsg}`)
            if (viewer) {
              try {
                viewer.send(JSON.stringify({
                  type: "navigate_result",
                  success: false,
                  error: errMsg,
                } as ServerMessage))
              } catch {}
            }
          }
          break
        }
      }
    } catch (err) {
      console.warn("[screencast-session] Input 事件转发失败:", err)
    }
  }

  /**
   * 导出登录态（内部实现）。必须在 context/browser 销毁之前调用。
   * 2026-09-10：抽出为内部函数，供 close() 与 exportStorageState() 共用，
   *   让 apps/web 可以在会话存续期间周期性 checkpoint（此前只有 close() 会导出）。
   */
  async function exportStorageStateInternal(): Promise<string | undefined> {
    try {
      const state = await ctx.storageState()
      return JSON.stringify(state)
    } catch {
      return undefined
    }
  }

  // 12. 构建 BrowserSession 接口
  const session: BrowserSession & { attachViewer: (viewer: ScreencastViewer) => void; detachViewer: () => void } = {
    sessionId,
    currentUrl: mainPage.url(),
    liveViewerUrl: undefined,
    viewerWsUrl: undefined,

    async goto(url, options) {
      lastResponseMeta = null
      const timeout = options?.timeoutMs ?? 30_000
      const waitUntil = options?.waitUntil ?? "domcontentloaded"
      try {
        await activePage.goto(url, { timeout, waitUntil })
        session.currentUrl = activePage.url()
      } catch (err) {
        // Frame detached / 浏览器崩溃：尝试切回 mainPage 重试一次
        if (String(err).includes("detached") || String(err).includes("Target closed") || String(err).includes("Connection closed")) {
          console.warn("[screencast-session] goto 检测到 page 失效，切回 mainPage 重试")
          try {
            await switchToPage(mainPage)
            await mainPage.goto(url, { timeout, waitUntil })
            session.currentUrl = mainPage.url()
            return
          } catch (retryErr) {
            throw new Error(`浏览器会话已中断，请重新打开动态浏览器。原始错误: ${retryErr}`)
          }
        }
        throw err
      }
    },

    async getContent(): Promise<BrowserPageContent> {
      try {
        const url = activePage.url()
        const title = await activePage.title()
        const html = await activePage.content()
        let screenshot: string | undefined
        try {
          const buf = await activePage.screenshot({ type: "png" })
          screenshot = Buffer.from(buf).toString("base64")
        } catch {
          screenshot = undefined
        }
        return {
          url,
          title,
          html,
          screenshot,
          statusCode: lastResponseMeta?.statusCode ?? 200,
          headers: lastResponseMeta?.headers ?? {},
        }
      } catch (err) {
        // page 失效：返回错误信息而非崩溃
        if (String(err).includes("detached") || String(err).includes("Target closed") || String(err).includes("Connection closed")) {
          console.warn("[screencast-session] getContent 检测到 page 失效")
          return {
            url: "about:blank",
            title: "浏览器会话已中断",
            html: "<html><body><h1>浏览器会话已中断</h1><p>请重新打开动态浏览器</p></body></html>",
            screenshot: undefined,
            statusCode: 500,
            headers: {},
          }
        }
        throw err
      }
    },

    async click(selector) {
      await activePage.click(selector)
    },

    async fill(selector, value) {
      await activePage.fill(selector, value)
    },

    async listInputs(): Promise<BrowserInputDescriptor[]> {
      const items = await activePage.evaluate<BrowserInputDescriptor[]>(() => {
        const nodes = Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
        )
        const result: BrowserInputDescriptor[] = []
        for (const el of nodes) {
          const tag = el.tagName.toLowerCase() as "input" | "textarea"
          if (tag === "input") {
            const t = (el as HTMLInputElement).type.toLowerCase()
            if (["hidden", "submit", "button", "image", "file", "range", "checkbox", "radio"].includes(t)) {
              continue
            }
          }
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue

          const inputEl = tag === "input" ? (el as HTMLInputElement) : null
          const type = inputEl ? inputEl.type.toLowerCase() : "textarea"
          const id = el.id ?? ""
          const name = (el as HTMLInputElement).name ?? ""
          const placeholder = (el as HTMLInputElement).placeholder ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const value = (el as HTMLInputElement).value ?? ""
          let selector: string = tag
          if (id) selector = `#${id}`
          else if (name) selector = `${tag}[name="${name}"]`
          else if (ariaLabel) selector = `${tag}[aria-label="${ariaLabel}"]`
          else if (placeholder) selector = `${tag}[placeholder="${placeholder}"]`
          let label = placeholder || ariaLabel || ""
          if (!label) {
            if (id) {
              const assoc = document.querySelector<HTMLLabelElement>(`label[for="${id}"]`)
              if (assoc && assoc.textContent) label = assoc.textContent.trim()
            }
          }
          if (!label) label = name || id || type
          result.push({
            selector,
            tag,
            type,
            name,
            id,
            placeholder,
            ariaLabel,
            value,
            label: label.slice(0, 120),
          })
        }
        return result
      })
      return items
    },

    async listClickables(): Promise<BrowserClickableDescriptor[]> {
      const items = await activePage.evaluate<BrowserClickableDescriptor[]>(() => {
        const selector = "a, button, input[type=submit], input[type=button], [role=button], [onclick]"
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
        const result: BrowserClickableDescriptor[] = []
        for (const el of nodes) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const style = window.getComputedStyle(el)
          if (style.display === "none" || style.visibility === "hidden") continue
          if ((el as HTMLButtonElement).disabled) continue

          const tagName = el.tagName.toLowerCase()
          let tag: BrowserClickableDescriptor["tag"] = "other"
          if (tagName === "a") tag = "a"
          else if (tagName === "button") tag = "button"
          else if (tagName === "input") tag = "input"

          const id = el.id ?? ""
          const name = (el as HTMLInputElement).name ?? ""
          const ariaLabel = el.getAttribute("aria-label") ?? ""
          const role = el.getAttribute("role") ?? ""
          const href = tagName === "a" ? (el as HTMLAnchorElement).getAttribute("href") ?? "" : ""
          const type = tagName === "input" ? (el as HTMLInputElement).type.toLowerCase() : ""
          let sel: string = tagName
          if (id) sel = `#${id}`
          else if (name) sel = `${tagName}[name="${name}"]`
          else if (ariaLabel) sel = `${tagName}[aria-label="${ariaLabel}"]`
          else if (href && tag === "a") sel = `a[href="${href}"]`
          let label = (el.textContent ?? "").trim()
          if (!label) label = ariaLabel
          if (!label) label = el.getAttribute("title") ?? ""
          if (!label && href) label = href
          if (!label) label = id || name || type || tagName
          result.push({
            selector: sel,
            tag,
            type,
            id,
            name,
            ariaLabel,
            href,
            role,
            label: label.slice(0, 120),
          })
        }
        return result
      })
      return items
    },

    async waitForSelector(selector, options) {
      await activePage.waitForSelector(selector, { timeout: options?.timeoutMs ?? 30_000 })
    },

    async screenshot(options?: ScreenshotOptions): Promise<string> {
      // P0 修复（2026-07-24）：支持 JPEG 压缩，解决多模态 API 图片过大导致 400 错误。
      //   PNG 截图 base64 通常 1-3MB，MiniMax-M3 等 OpenAI 兼容 API 请求体超限返回 400。
      //   JPEG quality=80 压缩后约 100-300KB，满足 API 限制。
      //   注意：playwright 在 type="png" 时传 quality 会报错，需条件处理。
      const shotOpts: { type: "png" | "jpeg"; quality?: number } = {
        type: options?.type ?? "png",
      }
      if (shotOpts.type === "jpeg" && options?.quality !== undefined) {
        shotOpts.quality = options.quality
      }
      const buf = await activePage.screenshot(shotOpts)
      return Buffer.from(buf).toString("base64")
    },

    async close(): Promise<{ storageState?: string }> {
      if (frameStatsTimer) {
        clearInterval(frameStatsTimer)
        frameStatsTimer = null
      }
      await stopScreencast()
      if (viewer) {
        try { viewer.close() } catch {}
        viewer = null
      }
      let storageState: string | undefined
      storageState = await exportStorageStateInternal()
      try { await activeCdp.detach() } catch {}
      if (browserCdp) {
        try { await browserCdp.detach() } catch {}
        browserCdp = null
      }
      if (isConnectMode) {
        // connect_over_cdp 模式：只断开 CDP 连接，不关闭用户的浏览器（保留登录状态）
        try { await connectedBrowser?.close() } catch {}
        // spawn 模式：终止 spawn 启动的浏览器整个进程树
        // 关键修复（2026-07-23）：Node.js childProcess.kill() 在 Windows 上
        // 只杀单个进程不递归杀子进程，导致 Chromium 多进程架构下残留 renderer/GPU 孤儿
        // 累积数百进程，最终 user-data-dir 被占用导致后续 spawn 立即失败
        if (chromeChildProcess) {
          killChromeProcessTree(chromeChildProcess)
          chromeChildProcess = null
        }
        // 清理 lockfile（防止下次 spawn 因单实例冲突失败）
        cleanupChromeLockfiles(userDataDir)
      } else {
        // launch 模式：关闭 context（会关闭整个浏览器），持久化目录保留
        try { await mainPage.close() } catch {}
        try { await ctx.close() } catch {}
      }
      return { storageState }
    },

    // 2026-09-10 新增（Cookie 记忆闭环）：显式导出登录态，供周期性 checkpoint 使用。
    async exportStorageState(): Promise<string | undefined> {
      return exportStorageStateInternal()
    },

    // === Screencast 专属方法 ===

    attachViewer(v: ScreencastViewer) {
      if (viewer) {
        try { viewer.close() } catch {}
        viewer = null
      }
      viewer = v

      viewerMessageHandler = (data: string) => {
        handleClientMessage(data).catch(() => {})
      }
      viewerCloseHandler = () => {
        viewer = null
        viewerMessageHandler = null
        viewerCloseHandler = null
        stopScreencast().catch(() => {})
      }
      v.onMessage(viewerMessageHandler)
      v.onClose(viewerCloseHandler)

      try {
        v.send(JSON.stringify({ type: "ready" } as ServerMessage))
        v.send(JSON.stringify({ type: "url", url: activePage.url() } as ServerMessage))
        activePage.title().then((title) => {
          try {
            v.send(JSON.stringify({ type: "title", title } as ServerMessage))
          } catch {}
        }).catch(() => {})
      } catch {}

      startScreencast().catch((err) => {
        try {
          v.send(JSON.stringify({ type: "error", message: `screencast 启动失败: ${err instanceof Error ? err.message : String(err)}` } as ServerMessage))
        } catch {}
      })
    },

    detachViewer() {
      if (viewer) {
        try { viewer.close() } catch {}
        viewer = null
      }
      stopScreencast().catch(() => {})
    },
  }

  return session
}
