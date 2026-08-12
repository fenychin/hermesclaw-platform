/**
 * Browser Stealth — Content Script (document_start)
 *
 * 在页面 JS 执行前注入，抹除自动化浏览器指纹。
 * 目标站点：X.com / YouTube / Reddit / TikTok 等反自动化严格的平台。
 *
 * 检测向量覆盖（按被利用频率排序）：
 *   1. navigator.webdriver — Chromium --remote-debugging-port 会置 true
 *   2. window.chrome.runtime — 自动化浏览器常缺失
 *   3. CDP 端口探测 — 页面 fetch/WebSocket 向 localhost:9222-9229 探测
 *   4. navigator.plugins — 自动化浏览器为空或仅内置
 *   5. Permissions API — notification/camera 状态异常
 *   6. navigator.hardwareConcurrency — 容器内可能为 1 或异常值
 *   7. WebGL vendor/renderer — VMware/VirtualBox 等虚拟机指纹
 */

(function () {
  "use strict"

  // 防止重复注入
  const KEY = "__hermesclaw_stealth_injected__"
  if (window[KEY]) return
  Object.defineProperty(window, KEY, { value: true, writable: false, configurable: true })

  // ══════════════════════════════════════════════════════════════
  // 1. navigator.webdriver — 最常见检测点
  //    即使 --disable-blink-features=AutomationControlled，
  //    某些 Chromium 版本在 --remote-debugging-port 下仍会暴露
  // ══════════════════════════════════════════════════════════════
  try {
    Object.defineProperty(navigator, "webdriver", {
      get: () => false,
      configurable: true,
    })
  } catch (_) {
    // 某些页面可能已锁定，忽略
  }

  // ══════════════════════════════════════════════════════════════
  // 2. window.chrome.runtime — 真实 Chrome 必有此对象
  // ══════════════════════════════════════════════════════════════
  try {
    if (!window.chrome) {
      window.chrome = {}
    }
    if (!window.chrome.runtime) {
      window.chrome.runtime = {
        connect: () => ({ onMessage: { addListener: () => {} }, postMessage: () => {}, disconnect: () => {} }),
        sendMessage: () => {},
        onMessage: { addListener: () => {} },
        id: undefined,
        getManifest: () => ({}),
        getURL: (p: string) => p,
        PlatformOs: "mac",
        onConnect: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
      }
    }
    // 补 app 属性（某些检测期望）
    if (!window.chrome.app) {
      window.chrome.app = { isInstalled: false, InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" }, RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" } }
    }
    if (!window.chrome.csi) {
      window.chrome.csi = () => ({})
    }
    if (!window.chrome.loadTimes) {
      window.chrome.loadTimes = () => ({ requestTime: Date.now() / 1000, startLoadTime: Date.now() / 1000, commitLoadTime: Date.now() / 1000, finishDocumentLoadTime: Date.now() / 1000, finishLoadTime: Date.now() / 1000, firstPaintTime: Date.now() / 1000, firstPaintAfterLoadTime: Date.now() / 1000, navigationType: "Other", wasFetchedViaSpdy: false, wasNpnNegotiated: false, npnNegotiatedProtocol: "unknown", connectionInfo: "http/1.1" })
    }
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 3. navigator.plugins — 真实浏览器有 PDF Viewer 等内置插件
  //    自动化浏览器 navigator.plugins 常为空或仅 1 个
  // ══════════════════════════════════════════════════════════════
  try {
    const fakePlugins = [
      { name: "Chrome PDF Plugin", filename: "internal-pdf-viewer", description: "Portable Document Format", length: 1 },
      { name: "Chrome PDF Viewer", filename: "mhjfbmdgcfjbbpaeojofohoefgiehjai", description: "", length: 1 },
      { name: "Native Client", filename: "internal-nacl-plugin", description: "", length: 2 },
    ]
    Object.defineProperty(navigator, "plugins", {
      get: () => {
        const arr = fakePlugins.map((p) => {
          const mimeType = { type: p.filename === "internal-pdf-viewer" ? "application/pdf" : "application/x-nacl", suffixes: p.filename === "internal-pdf-viewer" ? "pdf" : "" }
          const plugin: any = {
            name: p.name,
            filename: p.filename,
            description: p.description,
            length: p.length,
            item: (i: number) => plugin[i],
            namedItem: (n: string) => (n === mimeType.type ? mimeType : null),
          }
          plugin[0] = mimeType
          plugin[1] = mimeType
          return plugin
        })
        Object.defineProperty(arr, "item", { value: (i: number) => arr[i] })
        Object.defineProperty(arr, "namedItem", { value: (n: string) => arr.find((p) => p.name === n) || null })
        Object.defineProperty(arr, "refresh", { value: () => {} })
        return arr
      },
      configurable: true,
      enumerable: true,
    })
    // 同步修复 mimeTypes
    Object.defineProperty(navigator, "mimeTypes", {
      get: () => {
        const arr: any[] = [
          { type: "application/pdf", suffixes: "pdf", description: "Portable Document Format", enabledPlugin: (navigator.plugins as any)[0] },
          { type: "application/x-nacl", suffixes: "", description: "Native Client Executable", enabledPlugin: (navigator.plugins as any)[2] },
        ]
        Object.defineProperty(arr, "item", { value: (i: number) => arr[i] })
        Object.defineProperty(arr, "namedItem", { value: (n: string) => arr.find((m) => m.type === n) || null })
        return arr
      },
      configurable: true,
    })
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 4. navigator.languages — 真实浏览器通常有多个
  // ══════════════════════════════════════════════════════════════
  try {
    Object.defineProperty(navigator, "languages", {
      get: () => ["zh-CN", "zh", "en-US", "en"],
      configurable: true,
    })
    Object.defineProperty(navigator, "language", {
      get: () => "zh-CN",
      configurable: true,
    })
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 5. Permissions API — 自动化浏览器 notification 为 "denied"
  //    真实浏览器默认为 "prompt"
  // ══════════════════════════════════════════════════════════════
  try {
    const origQuery = window.navigator.permissions?.query
    if (origQuery) {
      const patchedQuery = function (desc: PermissionDescriptor) {
        if (desc.name === "notifications" || desc.name === "camera" || desc.name === "microphone") {
          return Promise.resolve({
            state: "prompt",
            onchange: null,
          } as PermissionStatus)
        }
        return origQuery.call(window.navigator.permissions, desc)
      }
      Object.defineProperty(window.navigator.permissions, "query", {
        value: patchedQuery,
        writable: true,
        configurable: true,
      })
    }
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 6. navigator.hardwareConcurrency — 容器常见 1 核，真实电脑 ≥4
  // ══════════════════════════════════════════════════════════════
  try {
    const real = navigator.hardwareConcurrency
    if (real < 4) {
      Object.defineProperty(navigator, "hardwareConcurrency", {
        get: () => 8,
        configurable: true,
      })
    }
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 7. deviceMemory — 部分网站检测此值
  // ══════════════════════════════════════════════════════════════
  try {
    Object.defineProperty(navigator, "deviceMemory", {
      get: () => 8,
      configurable: true,
    })
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 8. 阻断 CDP 端口探测
  //    X.com 等会向 http://127.0.0.1:922[2-9]/json/version 发 fetch
  //    检测 Chromium remote-debugging-port 是否在运行
  // ══════════════════════════════════════════════════════════════
  try {
    const CDP_PORTS = [9222, 9223, 9224, 9225, 9226, 9227, 9228, 9229, 9230, 8315, 8333]
    const isCdpProbe = (url: string): boolean => {
      if (!url) return false
      for (const port of CDP_PORTS) {
        if (
          url.includes(`127.0.0.1:${port}`) ||
          url.includes(`localhost:${port}`) ||
          url.includes(`0.0.0.0:${port}`)
        ) {
          return url.includes("/json") || url.includes("/version") || url.includes("/devtools")
        }
      }
      return false
    }

    // 拦截 fetch
    const origFetch = window.fetch
    window.fetch = function (input: any, init?: any) {
      const url = typeof input === "string" ? input : input?.url || ""
      if (isCdpProbe(url)) {
        return Promise.resolve(new Response("{}", { status: 404, statusText: "Not Found", headers: { "Content-Type": "application/json" } }))
      }
      return origFetch.call(window, input, init)
    }

    // 拦截 XMLHttpRequest
    const OrigXHR = window.XMLHttpRequest
    window.XMLHttpRequest = class extends OrigXHR {
      private _url = ""
      open(method: string, url: string | URL, ...args: any[]) {
        this._url = url.toString()
        return super.open(method, url, ...args)
      }
      send(...args: any[]) {
        if (isCdpProbe(this._url)) {
          // 静默丢弃 CDP 探测请求
          Object.defineProperty(this, "readyState", { get: () => 4 })
          Object.defineProperty(this, "status", { get: () => 404 })
          Object.defineProperty(this, "responseText", { get: () => "{}" })
          setTimeout(() => { try { (this as any).onreadystatechange?.call(this) } catch (_) {} }, 0)
          return
        }
        return super.send(...args)
      }
    } as any

    // 拦截 WebSocket 连接到 CDP 端口
    const OrigWebSocket = window.WebSocket
    window.WebSocket = class extends OrigWebSocket {
      constructor(url: string | URL, ...args: any[]) {
        if (isCdpProbe(url.toString())) {
          throw new Error("WebSocket connection refused")
        }
        super(url, ...args)
      }
    } as any
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 9. WebGL fingerprint — 虚拟机/容器常见 "VMware" / "Mesa"
  // ══════════════════════════════════════════════════════════════
  try {
    const getParamOrg = WebGLRenderingContext.prototype.getParameter
    if (getParamOrg) {
      WebGLRenderingContext.prototype.getParameter = function (pname: number) {
        // UNMASKED_VENDOR_WEBGL
        if (pname === 37445) return "Google Inc. (Intel)"
        // UNMASKED_RENDERER_WEBGL
        if (pname === 37446) return "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)"
        return getParamOrg.call(this, pname)
      }
      // WebGL2
      const gl2proto = (window as any).WebGL2RenderingContext?.prototype
      if (gl2proto?.getParameter) {
        const getParamOrg2 = gl2proto.getParameter
        gl2proto.getParameter = function (pname: number) {
          if (pname === 37445) return "Google Inc. (Intel)"
          if (pname === 37446) return "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)"
          return getParamOrg2.call(this, pname)
        }
      }
    }
  } catch (_) {}

  // ══════════════════════════════════════════════════════════════
  // 10. Canvas fingerprint — 轻微噪声
  // ══════════════════════════════════════════════════════════════
  try {
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL
    HTMLCanvasElement.prototype.toDataURL = function (...args: any[]) {
      // 仅在 canvas 尺寸较小（疑似指纹采集）时添加噪声
      const ctx = this.getContext("2d")
      if (ctx && this.width < 300 && this.height < 200) {
        const imageData = ctx.getImageData(0, 0, this.width, this.height)
        if (imageData && imageData.data.length > 0) {
          // 微调第一个像素的 alpha 通道（不影响视觉，但改变 hash）
          const idx = (Math.floor(Math.random() * 3) * this.width + Math.floor(Math.random() * this.height / 10)) * 4 + 3
          if (idx < imageData.data.length) {
            imageData.data[idx] = imageData.data[idx] ^ 0x01
          }
          ctx.putImageData(imageData, 0, 0)
        }
      }
      return origToDataURL.apply(this, args)
    }
  } catch (_) {}

  console.debug("[Stealth] Anti-detection initialized")
})()
