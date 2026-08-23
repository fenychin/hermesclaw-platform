"use client"

/**
 * Screencast Browser Panel —— 混合模式（Phase 8.7 阶段3）
 *
 * 核心思路：
 *   - 右栏 canvas 渲染 Chrome 画面（CDP Page.startScreencast 抓帧）→ 真正嵌入右栏
 *   - AI 通过 CDP 操作浏览器（navigate/screenshot/extract_text/click）→ 无延迟
 *   - 用户需要登录时点"人工介入" → 桌面 Chrome 窗口移到右栏位置可见 → 用户在桌面 Chrome 登录
 *   - 登录完成后点"交还 AI" → 回到 canvas 模式
 *
 * 两种模式：
 *   AI 模式（默认）：canvas 显示画面，鼠标键盘转发到 Chrome，Chrome 窗口在后台
 *   人工介入模式：发送 set_window_bounds 让 Chrome 窗口可见，用户在桌面 Chrome 操作
 *
 * WS 通信：
 *   后端 → 前端：frame（JPEG base64）/ url / title / ready / navigate_result / error
 *   前端 → 后端：mouse / key / text / navigate / set_window_bounds / focus / resize
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel"
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store"

type ConnectionState = "idle" | "connecting" | "connected" | "disconnected" | "error"

/** 后端 → 前端消息 */
type ServerMessage =
  | { type: "frame"; data: string; width: number; height: number; sessionId: string }
  | { type: "url"; url: string }
  | { type: "title"; title: string }
  | { type: "ready" }
  | { type: "navigate_result"; success: boolean; url?: string; error?: string }
  | { type: "error"; message: string }

/** 前端 → 后端消息 */
type ClientMessage =
  | { type: "mouse"; action: "move" | "down" | "up" | "wheel"; x: number; y: number; button?: "left" | "right" | "middle"; deltaX?: number; deltaY?: number; clickCount?: number }
  | { type: "key"; action: "down" | "up"; key: string; code: string; keyCode: number; modifiers?: number }
  | { type: "text"; text: string }
  | { type: "focus" }
  | { type: "resize"; width: number; height: number }
  | { type: "navigate"; url: string }
  | { type: "set_window_bounds"; x: number; y: number; width: number; height: number }

interface ScreencastBrowserPanelProps {
  className?: string
}

export function ScreencastBrowserPanel({ className }: ScreencastBrowserPanelProps) {
  const { viewerUrl, sessionId, aiControlling, closeViewer } = useLiveBrowserPanel()
  const controlMode = useLiveBrowserSessionStore((s) => s.controlMode)
  const setControlMode = useLiveBrowserSessionStore((s) => s.setControlMode)
  const urlHistory = useLiveBrowserSessionStore((s) => s.urlHistory)
  const urlHistoryCursor = useLiveBrowserSessionStore((s) => s.urlHistoryCursor)
  const pushUrlHistory = useLiveBrowserSessionStore((s) => s.pushUrlHistory)
  const goBackUrl = useLiveBrowserSessionStore((s) => s.goBackUrl)
  const goForwardUrl = useLiveBrowserSessionStore((s) => s.goForwardUrl)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WebSocket | null>(null)
  // 帧实际尺寸（来自后端 screencastFrame.metadata.deviceWidth/Height）
  const frameSizeRef = useRef<{ width: number; height: number }>({ width: 1600, height: 900 })
  // 帧在 canvas 中的实际绘制区域（contain 等比缩放后的目标矩形 + letterbox 偏移）
  const destRectRef = useRef<{ x: number; y: number; width: number; height: number }>({ x: 0, y: 0, width: 0, height: 0 })
  const reconnectAttemptRef = useRef(0)
  // 连接 ID 防竞态
  const connectIdRef = useRef(0)
  // 消息队列：WS 未 open 时缓存消息
  const pendingMessagesRef = useRef<ClientMessage[]>([])

  // 性能优化：帧渲染队列 + requestAnimationFrame
  const pendingFrameRef = useRef<{ data: string; width: number; height: number } | null>(null)
  const rafIdRef = useRef<number | null>(null)
  // 最后一帧缓存（容器 resize 时重绘用）
  const lastFrameRef = useRef<{ data: string; width: number; height: number } | null>(null)
  // 渲染令牌：防止过期帧的异步 bitmap 解码覆盖新帧
  const renderTokenRef = useRef(0)

  // 鼠标 move 节流
  // 修复（2026-08-06）：只在鼠标按下时发送 move（拖拽），不发 hover → 大幅减少消息量
  const lastMouseMoveRef = useRef(0)
  const mouseButtonRef = useRef(false) // 当前是否有鼠标按钮按下

  // 上次发送的窗口坐标（人工介入模式用）
  const lastBoundsRef = useRef<{ x: number; y: number; width: number; height: number }>({ x: 0, y: 0, width: 0, height: 0 })

  const [state, setState] = useState<ConnectionState>("idle")
  const [errorMsg, setErrorMsg] = useState<string>("")
  const [currentUrl, setCurrentUrl] = useState<string>("")
  const [currentTitle, setCurrentTitle] = useState<string>("")
  const [urlInput, setUrlInput] = useState("")
  const [navigating, setNavigating] = useState(false)

  // 修饰键掩码计算
  const getModifiers = useCallback((e: KeyboardEvent | MouseEvent): number => {
    let mods = 0
    if (e.altKey) mods |= 1
    if (e.ctrlKey) mods |= 2
    if (e.metaKey) mods |= 4
    if (e.shiftKey) mods |= 8
    return mods
  }, [])

  // 发送消息给后端（WS 未 open 时缓存到队列）
  const sendMessage = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(msg))
        if (msg.type === "navigate" || msg.type === "key") {
          console.log("[screencast-panel] sendMessage 成功:", msg.type, "url" in msg ? msg.url : "")
        }
      } catch (err) {
        console.error("[screencast-panel] sendMessage 异常:", err)
      }
    } else {
      console.warn("[screencast-panel] sendMessage 缓存（WS 未 OPEN）:", msg.type, "readyState:", ws?.readyState)
      pendingMessagesRef.current.push(msg)
    }
  }, [])

  // 坐标映射：canvas DOM 坐标 → 帧实际坐标
  const mapCoordinates = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    const frame = frameSizeRef.current
    const dest = destRectRef.current
    if (dest.width <= 0 || dest.height <= 0) {
      return { x: 0, y: 0 }
    }
    const scaleX = frame.width / dest.width
    const scaleY = frame.height / dest.height
    return {
      x: Math.round((clientX - rect.left - dest.x) * scaleX),
      y: Math.round((clientY - rect.top - dest.y) * scaleY),
    }
  }, [])

  // 计算 contain 等比缩放后的目标矩形（基于 canvas 内部坐标 = CSS 坐标）
  const recomputeDestRect = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const cw = Math.round(canvas.clientWidth)
    const ch = Math.round(canvas.clientHeight)
    const fw = frameSizeRef.current.width
    const fh = frameSizeRef.current.height
    if (cw <= 0 || ch <= 0 || fw <= 0 || fh <= 0) return
    const scale = Math.min(cw / fw, ch / fh)
    const dw = Math.round(fw * scale)
    const dh = Math.round(fh * scale)
    const dx = Math.round((cw - dw) / 2)
    const dy = Math.round((ch - dh) / 2)
    destRectRef.current = { x: dx, y: dy, width: dw, height: dh }
  }, [])

  // 统一绘制函数：原子清屏+绘制（消除频闪）
  // 根因：fillRect(黑) 同步执行后，createImageBitmap 异步解码期间浏览器会绘制黑屏 → 频闪
  // 修复：将 fillRect 移入 createImageBitmap.then 回调，与 drawImage 在同一微任务内原子执行
  const drawFrame = useCallback((frame: { data: string; width: number; height: number }) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    // canvas 内部分辨率 = CSS 尺寸（取整，避免浮点数导致每帧重设 canvas.width → 清空画布 → 闪烁）
    const cw = Math.round(canvas.clientWidth)
    const ch = Math.round(canvas.clientHeight)
    if (cw <= 0 || ch <= 0) return
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw
      canvas.height = ch
    }

    // 令牌防过期帧：新帧到达时令牌+1，旧帧解码完成后令牌不匹配则丢弃
    const myToken = ++renderTokenRef.current
    const bytes = Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0))
    const blob = new Blob([bytes], { type: "image/jpeg" })
    createImageBitmap(blob).then((bitmap) => {
      if (renderTokenRef.current !== myToken) {
        bitmap.close?.()
        return
      }
      // 修复（2026-08-06）：用位图真实尺寸计算 contain 矩形，而非后端上报的 frame.width/height。
      //   根因：resize 后 Chrome viewport 与 screencast 抓帧尺寸同步的瞬时窗口内，
      //   后端元数据可能仍是旧值（如 1600x900），导致画布用错误比例缩放 → 画面变形/尺寸不对。
      //   位图解码尺寸即实际抓帧像素，用它计算保证画面始终以真实宽高比 contain 显示、填满 canvas。
      //   同时 frameSizeRef 一并更新，保证 mapCoordinates 的坐标映射与绘制区域一致。
      const fw = bitmap.width
      const fh = bitmap.height
      frameSizeRef.current = { width: fw, height: fh }
      const scale = Math.min(cw / fw, ch / fh)
      const dw = Math.round(fw * scale)
      const dh = Math.round(fh * scale)
      const dx = Math.round((cw - dw) / 2)
      const dy = Math.round((ch - dh) / 2)
      destRectRef.current = { x: dx, y: dy, width: dw, height: dh }
      // 原子清屏+绘制（同一微任务内，浏览器不会中间绘制黑屏）
  ctx.fillStyle = "#000" // Canvas API: pure black for video letterboxing, not a UI style color
      ctx.fillRect(0, 0, cw, ch)
      ctx.drawImage(bitmap, dx, dy, dw, dh)
      bitmap.close?.()
    }).catch(() => {})
  }, [])

  // rAF 调度的帧渲染：从队列取出最新帧，交给 drawFrame
  const renderFrame = useCallback(() => {
    rafIdRef.current = null
    const pending = pendingFrameRef.current
    if (!pending) return
    pendingFrameRef.current = null
    lastFrameRef.current = pending // 缓存最后一帧，供 resize 重绘
    drawFrame(pending)
  }, [drawFrame])

  // 人工介入模式：计算右栏容器在屏幕上的绝对坐标，发送给后端移动 Chrome 窗口
  const sendWindowBounds = useCallback(() => {
    // 仅在人工介入模式下发送（AI 模式下 Chrome 窗口在后台，无需移动）
    if (controlMode !== "human") return
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const x = Math.round(window.screenX + rect.left)
    const y = Math.round(window.screenY + rect.top)
    const width = Math.round(rect.width)
    const height = Math.round(rect.height)

    const last = lastBoundsRef.current
    if (Math.abs(last.x - x) < 2 && Math.abs(last.y - y) < 2 &&
        Math.abs(last.width - width) < 2 && Math.abs(last.height - height) < 2) {
      return
    }
    lastBoundsRef.current = { x, y, width, height }
    sendMessage({ type: "set_window_bounds", x, y, width, height })
  }, [controlMode, sendMessage])

  // WebSocket 连接
  const connect = useCallback(() => {
    if (!viewerUrl) {
      setErrorMsg("未获取到 viewer WebSocket URL")
      setState("error")
      return
    }

    const myConnectId = ++connectIdRef.current

    if (wsRef.current) {
      try {
        const oldWs = wsRef.current
        oldWs.onopen = null
        oldWs.onmessage = null
        oldWs.onerror = null
        oldWs.onclose = null
        oldWs.close()
      } catch {}
      wsRef.current = null
    }

    setState("connecting")
    setErrorMsg("")

    try {
      // 修复（2026-08-05）：支持相对路径 viewerUrl
      //   后端返回 /api/browser/screencast/ws?sessionId=xxx
      //   前端根据当前页面协议自动构造 ws:// 或 wss:// 绝对 URL
      let wsUrl = viewerUrl
      if (wsUrl.startsWith("/")) {
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
        wsUrl = `${proto}//${window.location.host}${wsUrl}`
      }
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        if (connectIdRef.current !== myConnectId) {
          try { ws.close() } catch {}
          return
        }
        setState("connected")
        reconnectAttemptRef.current = 0
        // 发送队列中缓存的消息
        const pending = pendingMessagesRef.current.splice(0)
        for (const msg of pending) {
          try { ws.send(JSON.stringify(msg)) } catch {}
        }
        // 连接成功后发送 canvas 尺寸，让后端调整 screencast 抓帧尺寸匹配右栏比例
        // 注意：后端保持 viewport 固定 1280x720（桌面布局），仅 screencast 抓帧尺寸跟随 canvas
        const canvas = canvasRef.current
        if (canvas) {
          const cw = Math.round(canvas.clientWidth)
          const ch = Math.round(canvas.clientHeight)
          if (cw > 0 && ch > 0) {
            try { ws.send(JSON.stringify({ type: "resize", width: cw, height: ch })) } catch {}
          }
        }
        // 人工介入模式下，连接成功后发送窗口坐标
        if (controlMode === "human") {
          setTimeout(() => {
            if (connectIdRef.current === myConnectId) sendWindowBounds()
          }, 100)
        }
      }

      ws.onmessage = (event) => {
        if (connectIdRef.current !== myConnectId) return
        try {
          const msg = JSON.parse(event.data as string) as ServerMessage
          switch (msg.type) {
            case "frame":
              // 帧数据：放入队列，用 requestAnimationFrame 渲染
              pendingFrameRef.current = { data: msg.data, width: msg.width, height: msg.height }
              if (rafIdRef.current === null) {
                rafIdRef.current = requestAnimationFrame(renderFrame)
              }
              break
            case "url":
              setCurrentUrl(msg.url)
              setUrlInput(msg.url)
              break
            case "title":
              setCurrentTitle(msg.title)
              break
            case "ready":
              setState("connected")
              if (controlMode === "human") {
                setTimeout(() => {
                  if (connectIdRef.current === myConnectId) sendWindowBounds()
                }, 100)
              }
              break
            case "navigate_result":
              setNavigating(false)
              if (msg.success && msg.url) {
                pushUrlHistory(msg.url)
                setUrlInput(msg.url)
              } else if (msg.error) {
                setErrorMsg(msg.error)
              }
              break
            case "error":
              setErrorMsg(msg.message)
              break
          }
        } catch {
          // 忽略无效 JSON
        }
      }

      ws.onerror = () => {
        // 修复（2026-08-06）：onerror 不立即 setState("error")，交给 onclose 处理重连
        //   之前 onerror 立即显示错误界面 → 看起来像"闪退"
        //   onerror 后通常会紧跟 onclose，在 onclose 中统一处理重连逻辑
        if (connectIdRef.current !== myConnectId) return
        console.warn("[screencast-panel] WS onerror（等待 onclose 重连）")
      }

      ws.onclose = () => {
        if (connectIdRef.current !== myConnectId) return
        // 修复（2026-08-06）：重连期间保持 "connected" 状态，不显示断开界面（避免闪烁）
        //   只有重连彻底失败（3 次后）才显示断开
        if (reconnectAttemptRef.current < 5) {
          reconnectAttemptRef.current++
          console.log(`[screencast-panel] WS onclose, 重连第 ${reconnectAttemptRef.current} 次`)
          setTimeout(() => {
            if (connectIdRef.current === myConnectId) {
              connect()
            }
          }, 1000 * Math.min(reconnectAttemptRef.current, 3))
        } else {
          setState("disconnected")
          setErrorMsg("连接已断开（重连失败）")
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
      setState("error")
    }
  }, [viewerUrl, pushUrlHistory, sendWindowBounds, controlMode, renderFrame])

  // 建立连接
  useEffect(() => {
    if (!viewerUrl) return
    connect()
    return () => {
      if (wsRef.current) {
        try { wsRef.current.close() } catch {}
        wsRef.current = null
      }
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
    }
  }, [viewerUrl, connect])

  // 监听窗口移动/缩放/滚动（仅人工介入模式需要同步 Chrome 窗口位置）
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const throttledSync = () => {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        sendWindowBounds()
      }, 100)
    }
    window.addEventListener("resize", throttledSync)
    window.addEventListener("scroll", throttledSync, true)
    const container = containerRef.current
    let resizeObserver: ResizeObserver | null = null
    if (container && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(throttledSync)
      resizeObserver.observe(container)
    }
    return () => {
      window.removeEventListener("resize", throttledSync)
      window.removeEventListener("scroll", throttledSync, true)
      if (timer) clearTimeout(timer)
      if (resizeObserver) resizeObserver.disconnect()
    }
  }, [sendWindowBounds])

  // 控制模式切换时，发送/取消窗口坐标
  useEffect(() => {
    if (controlMode === "human") {
      // 切换到人工介入：发送窗口坐标，让 Chrome 窗口可见
      sendWindowBounds()
    } else {
      // 切换回 AI 模式：重置 lastBounds，下次切换时会重新发送
      lastBoundsRef.current = { x: 0, y: 0, width: 0, height: 0 }
    }
  }, [controlMode, sendWindowBounds])

  // canvas resize 时：1) 重算 destRect + 重绘最后一帧  2) 发送 resize 消息让后端调整 Chrome viewport
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let resizeMsgTimer: ReturnType<typeof setTimeout> | null = null
    const ro = new ResizeObserver(() => {
      recomputeDestRect()
      const last = lastFrameRef.current
      if (last) {
        drawFrame(last)
      }
      // 节流 300ms 发送 resize 消息（后端也有 300ms 节流，双重保险）
      if (resizeMsgTimer) clearTimeout(resizeMsgTimer)
      resizeMsgTimer = setTimeout(() => {
        const cw = Math.round(canvas.clientWidth)
        const ch = Math.round(canvas.clientHeight)
        if (cw > 0 && ch > 0) {
          sendMessage({ type: "resize", width: cw, height: ch })
        }
      }, 300)
    })
    ro.observe(canvas)
    return () => {
      ro.disconnect()
      if (resizeMsgTimer) clearTimeout(resizeMsgTimer)
    }
  }, [recomputeDestRect, drawFrame, sendMessage])

  // URL 导航
  const handleUrlSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault()
    console.log("[screencast-panel] handleUrlSubmit 触发, urlInput:", JSON.stringify(urlInput))
    if (!urlInput.trim()) {
      console.warn("[screencast-panel] urlInput 为空，navigate 已跳过")
      return
    }
    let targetUrl = urlInput.trim()
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = `https://${targetUrl}`
    }
    setNavigating(true)
    console.log("[screencast-panel] 发送 navigate 消息:", targetUrl)
    sendMessage({ type: "navigate", url: targetUrl })
  }, [urlInput, sendMessage])

  const handleBack = useCallback(() => {
    const url = goBackUrl()
    if (url) {
      setUrlInput(url)
      setNavigating(true)
      sendMessage({ type: "navigate", url })
    }
  }, [goBackUrl, sendMessage])

  const handleForward = useCallback(() => {
    const url = goForwardUrl()
    if (url) {
      setUrlInput(url)
      setNavigating(true)
      sendMessage({ type: "navigate", url })
    }
  }, [goForwardUrl, sendMessage])

  const handleToggleControlMode = useCallback(() => {
    if (controlMode === "ai") {
      setControlMode("human")
    } else {
      setControlMode("ai")
    }
  }, [controlMode, setControlMode])

  // 关闭面板：先调 stop API 终止后端 Chrome 进程，再清前端 store
  // 与 LiveBrowserPanel.handleClose 保持一致（best-effort：网络错误不阻塞面板关闭）
  const handleClose = useCallback(async () => {
    // 先关闭 WS 连接，避免重连
    if (wsRef.current) {
      try { wsRef.current.close() } catch {}
      wsRef.current = null
    }
    if (sessionId) {
      try {
        await fetch(
          `/api/browser/sessions/${encodeURIComponent(sessionId)}`,
          { method: "DELETE", credentials: "include" },
        )
      } catch {
        // best-effort：网络错误不阻塞面板关闭
      }
    }
    closeViewer()
  }, [sessionId, closeViewer])

  // === 鼠标事件转发 ===
  // 修复（2026-08-06）：headless Chrome 需要先 mouseMoved 再 mousePressed 才能正确点击。
  //   之前只发 mousePressed，Chrome 不知道鼠标位置 → 点击无效。
  //   修复：mousePressed 前先发 mouseMoved；mouseReleased 的 buttons 修正为 1（表示左键释放中）。
  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    canvasRef.current?.focus()
    if (e.button === 2 || e.button === 1) return // 右键/中键不转发
    const { x, y } = mapCoordinates(e.clientX, e.clientY)
    mouseButtonRef.current = true
    // 先发送 mouseMoved，让 Chrome 知道鼠标位置（headless 模式必需）
    sendMessage({ type: "mouse", action: "move", x, y })
    // 再发送 mousePressed
    sendMessage({ type: "mouse", action: "down", x, y, button: "left", clickCount: 1 })
  }, [mapCoordinates, sendMessage])

  const handleMouseUp = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 2 || e.button === 1) return
    const { x, y } = mapCoordinates(e.clientX, e.clientY)
    mouseButtonRef.current = false
    sendMessage({ type: "mouse", action: "up", x, y, button: "left", clickCount: 1 })
  }, [mapCoordinates, sendMessage])

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    // 修复（2026-08-06）：只在鼠标按下时发送 move（拖拽），不发 hover
    //   之前每次 mousemove 都发送 → 消息泛滥（30+ msg/s）→ WS 排队 → 延迟
    //   现在只有拖拽时才发送（点击/选择文本），hover 不发（不影响功能）
    if (!mouseButtonRef.current) return
    const now = Date.now()
    if (now - lastMouseMoveRef.current < 50) return // 20fps 节流
    lastMouseMoveRef.current = now
    const { x, y } = mapCoordinates(e.clientX, e.clientY)
    sendMessage({ type: "mouse", action: "move", x, y })
  }, [mapCoordinates, sendMessage])

  const handleWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    const { x, y } = mapCoordinates(e.clientX, e.clientY)
    // 修复（2026-08-06）：React WheelEvent deltaMode 0=像素, 1=行, 2=页
    //   CDP mouseWheel 需要像素值，行模式乘以 40（约一行高度），页模式乘以 800
    //   之前直接传 deltaY，如果是行模式值很小（±3），滚动不明显
    const deltaMultiplier = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1
    sendMessage({
      type: "mouse",
      action: "wheel",
      x, y,
      deltaX: Math.round(e.deltaX * deltaMultiplier),
      deltaY: Math.round(e.deltaY * deltaMultiplier),
    })
  }, [mapCoordinates, sendMessage])

  // === 键盘事件转发 ===
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLCanvasElement>) => {
    // 不阻止默认行为（让 F5/Ctrl+R 等正常工作）
    // 但阻止 Tab 切换焦点（让 Tab 转发到浏览器）
    if (e.key === "Tab") e.preventDefault()
    sendMessage({
      type: "key",
      action: "down",
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers: getModifiers(e.nativeEvent),
    })
    // 修复（2026-08-06）：不再对每个可打印字符额外发送 text（Input.insertText）。
    //   根因：后端 key 分支已对可打印字符补发 CDP char 事件产生文字；
    //   此处再发 text → 每个字符被输入两次 → 页面上出现重复字母。
    //   text 类型仅保留给未来的输入法/粘贴专用路径，普通键盘输入走 key 分支即可。
  }, [getModifiers, sendMessage])

  const handleKeyUp = useCallback((e: React.KeyboardEvent<HTMLCanvasElement>) => {
    sendMessage({
      type: "key",
      action: "up",
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers: getModifiers(e.nativeEvent),
    })
  }, [getModifiers, sendMessage])

  const stateColor =
    state === "connected" ? "bg-emerald-500" :
    state === "connecting" ? "bg-amber-500" :
    state === "error" ? "bg-red-500" :
    state === "disconnected" ? "bg-gray-500" :
    "bg-gray-400"

  return (
    <div
      data-testid="screencast-browser-panel"
      ref={containerRef}
      className={`flex h-full flex-col bg-neutral-900 text-neutral-300 ${className ?? ""}`}
    >
      {/* 顶部状态栏 + URL 导航栏 */}
      <div className="flex items-center gap-1 border-b border-neutral-700 bg-neutral-800 px-2 py-1.5 shrink-0">
        <span className={`h-2 w-2 rounded-full shrink-0 ${stateColor} ${state === "connecting" ? "animate-pulse" : ""}`} />
        <button
          type="button"
          onClick={handleBack}
          disabled={urlHistoryCursor <= 0}
          aria-label="后退"
          className="size-6 rounded flex items-center justify-center text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
        >
          <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={urlHistoryCursor >= urlHistory.length - 1}
          aria-label="前进"
          className="size-6 rounded flex items-center justify-center text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
        >
          <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 18l6-6-6-6"/></svg>
        </button>
        <button
          type="button"
          onClick={() => { if (currentUrl) { setNavigating(true); sendMessage({ type: "navigate", url: currentUrl }) } }}
          aria-label="刷新"
          className="size-6 rounded flex items-center justify-center text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200 transition-colors shrink-0"
        >
          {navigating ? (
            <svg className="size-3.5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
          ) : (
            <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          )}
        </button>
        <form onSubmit={handleUrlSubmit} className="flex-1 min-w-0">
          <input
            type="text"
            value={urlInput}
            onChange={(e) => {
              console.log("[screencast-panel] input onChange:", JSON.stringify(e.target.value))
              setUrlInput(e.target.value)
            }}
            onFocus={(e) => console.log("[screencast-panel] input onFocus, 当前值:", JSON.stringify(e.target.value))}
            onClick={() => console.log("[screencast-panel] input onClick")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                console.log("[screencast-panel] input onKeyDown: Enter 键被按下")
              }
            }}
            placeholder="输入 URL 导航..."
            className="w-full h-6 px-2 text-xs rounded border border-neutral-600 bg-neutral-900 text-neutral-200 placeholder-neutral-600 focus:outline-none focus:ring-1 focus:ring-neutral-500 focus:border-neutral-500"
          />
        </form>
        <button
          type="button"
          onClick={handleToggleControlMode}
          className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] transition-colors shrink-0 ${
            controlMode === "ai"
              ? "text-amber-400 hover:bg-amber-500/10"
              : "text-emerald-400 hover:bg-emerald-500/10"
          }`}
        >
          {controlMode === "ai" ? "手动操作" : "交还 AI"}
        </button>
        <button
          type="button"
          onClick={handleClose}
          aria-label="关闭面板"
          className="size-6 rounded flex items-center justify-center text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200 transition-colors shrink-0"
        >
          <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>

      {/* 主区域：canvas 渲染 Chrome 画面 */}
      <div
        className={`relative flex-1 overflow-hidden bg-neutral-950 ${
          aiControlling && controlMode === "ai"
            ? "ring-2 ring-emerald-500/60 animate-pulse"
            : controlMode === "human"
              ? "ring-1 ring-amber-500/40"
              : ""
        }`}
      >
        {state === "error" || state === "disconnected" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center px-6">
            <p className="text-xs text-neutral-400">
              {state === "error" ? `连接错误: ${errorMsg}` : "连接已断开"}
            </p>
            <button
              onClick={connect}
              className="rounded bg-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-600 transition-colors"
            >
              重新连接
            </button>
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              tabIndex={0}
              onMouseDown={handleMouseDown}
              onMouseUp={handleMouseUp}
              onMouseMove={handleMouseMove}
              onWheel={handleWheel}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              onContextMenu={(e) => e.preventDefault()}
              className="absolute inset-0 h-full w-full cursor-default outline-none"
              style={{ imageRendering: "auto" }}
            />
            {/* 控制状态标签 */}
            {aiControlling && controlMode === "ai" && (
              <div className="pointer-events-none absolute left-2 top-2 rounded bg-neutral-800/90 px-2 py-1 text-[10px] text-emerald-400 border border-emerald-500/30">
                AI 控制中
              </div>
            )}
            {controlMode === "human" && (
              <div className="pointer-events-none absolute left-2 top-2 rounded bg-amber-500/20 px-2 py-1 text-[10px] text-amber-400 border border-amber-500/30">
                手动操作模式（直接在画面上点击/输入）
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
