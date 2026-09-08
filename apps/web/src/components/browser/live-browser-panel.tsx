"use client";

/**
 * LiveBrowserPanel —— 【新对话】右栏独立浏览器面板
 *
 * 三域边界（CLAUDE.md §2.2）：纯 UI 组件 + 通过 zustand store 与后端解耦。
 *
 * 行为：
 * - 条件渲染（isOpen=true 才显示）；由 page-client.tsx 在左栏平级挂载
 * - 内容区：<img src={viewerUrl}> 每 1s 轮询一帧 JPEG/PNG（Phase 1 后端代理）
 * - 头部：标题"实时浏览器" + 当前 sessionId 短码 + 关闭按钮
 * - 底部：操作按钮组（"刷新" / "停止接管"）
 * - 状态徽标：cookiesInjected 时显示"已用你的账户登录"
 * - 错误降级：错误时显示重试/关闭按钮
 *
 * 借鉴 BrowserClaw `browser-tabs/{tabId}/preview` 的 JPEG 流协议
 * （apps/web 已通过 /api/browser/proxy/preview 同源代理暴露）。
 *
 * 设计要点（CLAUDE.md §11.7 反模式 1）：
 * - 不在面板组件内创建 SSE/WS 连接；每 1s 轮询 <img> 即可（Phase 1 简化）
 * - visibility API 暂停轮询（用户切到其他 tab 时停止请求）
 * - 卸载时 abort in-flight fetch + 清理 interval
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  X, RefreshCw, Square, Globe, AlertCircle, Loader2,
  ArrowLeft, ArrowRight, Hand, Bot, ScanSearch,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";

/**
 * 帧轮询间隔（ms）。
 *
 * 频闪修复（2026-08-04 v2）：
 *   之前 1000ms 太快，导致每秒一次"组件重渲染 + img src 变化 + 图片重新解码"循环，
 *   视觉上表现为持续闪烁。
 *   现拉长到 2000ms：在"画面实时性"与"视觉稳定性"之间取平衡。
 *   配合下方 setInterval 直接调用 prefetchFrame（不再走 setFrame → useEffect 链路），
 *   彻底消除每秒一次的组件级重渲染。
 */
const POLL_INTERVAL_MS = 2000
/** 心跳间隔（ms）；与后端 heartbeat 路由配合 */
const HEARTBEAT_INTERVAL_MS = 30_000;

/** Phase 5.8：扫描到的输入框描述符（与后端 BrowserInputInfo 对齐） */
interface DiscoveredInput {
  selector: string
  tag: "input" | "textarea"
  type: string
  name: string
  id: string
  placeholder: string
  ariaLabel: string
  value: string
  label: string
}

/** Phase 5.8：扫描到的可点击元素描述符（与后端 BrowserClickableInfo 对齐） */
interface DiscoveredClickable {
  selector: string
  tag: "a" | "button" | "input" | "other"
  type: string
  id: string
  name: string
  ariaLabel: string
  href: string
  role: string
  label: string
}

interface PreviewFrame {
  /** 时间戳（用于 <img> 缓存破坏） */
  ts: number;
  /**
   * 加载状态：
   * - "loading"：仅用于**首次加载**（viewerUrl 刚出现时）显示 spinner
   * - "ready"：首帧加载完成，进入稳态轮询
   * - "error"：连续错误达阈值，显示错误降级
   *
   * 频闪修复（2026-08-03）：
   * 轮询期间**不再**切换 status 为 "loading"——
   * 之前每秒 `setFrame({ts, status:"loading"})` 触发右上角"加载中"指示器
   * visible↔hidden 切换，造成每秒一次的视觉频闪。
   * 现在稳态轮询只更新 ts（让 img src 静默变化），不触发 status 切换。
   */
  status: "loading" | "ready" | "error";
}

export function LiveBrowserPanel({ className }: { className?: string }) {
  const {
    isOpen,
    viewerUrl,
    sessionId,
    profileId,
    cookiesInjected,
    errorMessage,
    closeViewer,
    setError,
  } = useLiveBrowserPanel();

  // Phase 5.8：订阅 LLM 工具调用状态 + 控制权模式 + URL 历史
  const aiControlling = useLiveBrowserSessionStore((s) => s.aiControlling);
  const lastToolCall = useLiveBrowserSessionStore((s) => s.lastToolCall);
  const controlMode = useLiveBrowserSessionStore((s) => s.controlMode);
  const setControlMode = useLiveBrowserSessionStore((s) => s.setControlMode);
  const urlHistory = useLiveBrowserSessionStore((s) => s.urlHistory);
  const urlHistoryCursor = useLiveBrowserSessionStore((s) => s.urlHistoryCursor);
  const pushUrlHistory = useLiveBrowserSessionStore((s) => s.pushUrlHistory);
  const goBackUrl = useLiveBrowserSessionStore((s) => s.goBackUrl);
  const goForwardUrl = useLiveBrowserSessionStore((s) => s.goForwardUrl);

  // URL 输入框状态
  const [urlInput, setUrlInput] = useState("");
  const [navigating, setNavigating] = useState(false);

  // Phase 5.8：手动输入表单状态（selector + value）
  const [showInputForm, setShowInputForm] = useState(false);
  const [inputSelector, setInputSelector] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [inputSubmitting, setInputSubmitting] = useState(false);
  // Phase 5.8：扫描输入框状态
  const [discoveredInputs, setDiscoveredInputs] = useState<DiscoveredInput[]>([]);
  const [scanningInputs, setScanningInputs] = useState(false);
  // Phase 5.8：扫描可点击元素状态
  const [discoveredClickables, setDiscoveredClickables] = useState<DiscoveredClickable[]>([]);
  const [scanningClickables, setScanningClickables] = useState(false);
  const [clickableSelector, setClickableSelector] = useState("");
  const [clicking, setClicking] = useState(false);

  const [frame, setFrame] = useState<PreviewFrame>({ ts: Date.now(), status: "loading" });
  const imgRef = useRef<HTMLImageElement | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [stopping, setStopping] = useState(false);
  // Phase 5：错误降级 —— session 过期时显示 "请重新打开"
  const [sessionExpired, setSessionExpired] = useState(false);
  // 截图连续错误计数（频闪修复）：单次错误不立即切换 UI 状态，避免 onError 循环闪烁
  const consecutiveErrorCountRef = useRef(0);
  // 首帧已加载标记：首次 onLoad 后置 true，之后轮询不再切换 status（频闪修复核心）
  const firstFrameLoadedRef = useRef(false);

  // ============================================================
  // 双缓冲图片加载（2026-08-03 频闪彻底修复）
  // ============================================================
  // 真正的频闪根源：<img src> 每秒变化 → 浏览器每秒发新请求 →
  // 旧请求被 ERR_ABORTED → 图片空白 → 新图加载 → 又被下一个 abort → 频闪
  //
  // 修复方案：用后台 Image() 预加载，加载完成后才更新 <img src>
  // - <img> 的 src 只在后台 Image onLoad 后才更新（旧图一直显示，无空白）
  // - 后台 Image 被 abort 不影响当前显示的图片
  // - 保留 loading 指示器但只在首帧未加载时显示
  const [displaySrc, setDisplaySrc] = useState<string>("");
  const prefetchImgRef = useRef<HTMLImageElement | null>(null);
  const currentLoadIdRef = useRef(0); // 用于取消过期的预加载

  /**
   * 预加载下一帧图片
   * - 创建后台 Image() 对象加载新 src
   * - onLoad 成功后才更新 displaySrc（<img> 实际显示的 src）
   * - onError 不更新 displaySrc，保持旧图显示（避免空白）
   * - 通过 currentLoadIdRef 取消过期请求（避免乱序）
   */
  const prefetchFrame = useCallback((url: string) => {
    const loadId = ++currentLoadIdRef.current;

    // 复用已有的 Image 对象（避免重复创建）
    if (!prefetchImgRef.current) {
      prefetchImgRef.current = new Image();
      prefetchImgRef.current.decoding = "async";
    }

    const img = prefetchImgRef.current;

    img.onload = () => {
      // 检查是否是最新请求（避免乱序覆盖）
      if (loadId !== currentLoadIdRef.current) return;

      // 更新显示的 src（此时图片已在浏览器缓存，<img> 立即显示）
      setDisplaySrc(url);
      consecutiveErrorCountRef.current = 0;

      // 频闪修复（2026-08-04 v2）：
      // 稳态轮询时不再 setFrame —— setFrame 会触发 useEffect 再次 prefetchFrame，形成循环闪烁。
      // 只有状态需要切换时才 setFrame：
      //   - 首次加载（firstFrameLoadedRef 从 false 变 true）
      //   - 从 error/loading 恢复到 ready
      // 稳态（已是 ready）时返回相同引用，React bail out 不重渲染。
      // 用 setFrame 的 updater 函数读取当前 status（避免闭包陷阱：prefetchFrame 依赖数组为空）。
      // 注：只改 status 不改 ts，避免触发 useEffect(line 321) 监听 frame.ts 形成循环。
      const wasFirstFrame = !firstFrameLoadedRef.current;
      firstFrameLoadedRef.current = true;
      if (wasFirstFrame) {
        setFrame((f) => ({ ...f, status: "ready" }));
      } else {
        setFrame((f) => f.status !== "ready" ? { ...f, status: "ready" } : f);
      }
    };

    img.onerror = () => {
      if (loadId !== currentLoadIdRef.current) return;
      consecutiveErrorCountRef.current += 1;
      // 连续 3 次预加载失败才显示错误状态
      if (consecutiveErrorCountRef.current >= 3) {
        setFrame((f) => ({ ...f, status: "error" }));
      }
      // 修复（2026-08-04）：连续 5 次失败 → session 可能已过期（registry 被清空/容器重启）
      // 触发 sessionExpired 状态，引导用户重新创建 session，而不是无限闪烁重试
      // 典型场景：部署后容器重启，globalThis.__browserSessionRegistry 丢失，
      // 旧 sessionId 的 preview 持续 404，前端无限闪烁
      // 注：只设置 sessionExpired，现有 useEffect 检测到 sessionExpired 会自动停止 polling/heartbeat
      if (consecutiveErrorCountRef.current >= 5) {
        setSessionExpired(true);
        setError("实时浏览器会话已失效（可能因服务器重启），请重新打开");
      }
      // 不更新 displaySrc，保持旧图显示（避免空白）
    };

    // 触发后台加载（不影响当前显示的 <img>）
    img.src = url;
  }, []);

  // 轮询：当 isOpen && viewerUrl 时，每 POLL_INTERVAL_MS 预加载一帧
  // Phase 5.5 修复：dev 模式下**只 fetch 一次**——避免 SVG placeholder 反复卸载/挂载导致"闪屏"
  // 生产模式（真实 Chromium）每 2s 轮询才能捕捉到页面变化
  // Phase 5.6：LIVE_BROWSER_REAL=true 时 dev 模式也走真实轮询（用于本地真实环境测试）
  //
  // 频闪彻底修复（2026-08-04 v2）：
  // - 之前：setInterval → setFrame({ts}) → useEffect 监听 frame.ts → prefetchFrame
  //   每秒 setFrame 触发整个组件重渲染，是闪烁的根因。
  // - 现在：setInterval 直接调用 prefetchFrame，用 ref 维护 ts，不触发 React state 更新。
  //   只有 prefetchFrame.onLoad 成功后才更新 displaySrc（仅 <img> 重渲染，非整个组件）。
  // - viewerUrl 用 ref 同步，避免闭包陷阱。
  const viewerUrlRef = useRef<string>("");
  useEffect(() => {
    viewerUrlRef.current = viewerUrl ?? "";
  }, [viewerUrl]);

  const startPolling = useCallback(() => {
    if (intervalRef.current) return;
    if (process.env.NODE_ENV === "development" && process.env.LIVE_BROWSER_REAL !== "true") {
      // dev 模式（bypass）：仅触发一次预加载
      setFrame({ ts: Date.now(), status: "loading" });
      return;
    }
    intervalRef.current = setInterval(() => {
      // visibility 暂停（用户切到其他 tab 时不再请求）
      if (document.visibilityState !== "visible") return;
      const url = viewerUrlRef.current;
      if (!url) return;
      // 直接预加载新帧，不触发组件级 setFrame
      const ts = Date.now();
      const fullUrl = `${url}${url.includes("?") ? "&" : "?"}t=${ts}`;
      prefetchFrame(fullUrl);
    }, POLL_INTERVAL_MS);
  }, [prefetchFrame]);

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [])

  // Phase 5：心跳续期（每 30s 一次，visibility=hidden 时暂停）
  const startHeartbeat = useCallback(() => {
    if (heartbeatRef.current) return
    heartbeatRef.current = setInterval(() => {
      if (document.visibilityState !== "visible" || !sessionId) return
      fetch(`/api/browser/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      })
        .then(async (res) => {
          if (res.status === 410 || res.status === 404) {
            // session 已 expired / stopped —— 触发错误降级
            setSessionExpired(true)
            setError("实时浏览器会话已过期，请重新打开")
            stopHeartbeat()
          } else if (!res.ok) {
            // 其他错误不阻塞主流程，仅记日志
            // （避免心跳瞬时失败关闭整个面板）
            console.warn("[LiveBrowserPanel] heartbeat 非 OK:", res.status)
          }
        })
        .catch(() => {
          // 网络异常忽略：下一轮心跳会重试
        })
    }, HEARTBEAT_INTERVAL_MS)
  }, [sessionId, setError])

  const stopHeartbeat = useCallback(() => {
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current)
      heartbeatRef.current = null
    }
  }, []);

  useEffect(() => {
    // 修复（2026-08-04）：sessionExpired 时停止 polling/heartbeat（避免无限重试闪烁）
    if (sessionExpired) {
      stopPolling()
      stopHeartbeat()
      return
    }
    if (isOpen && viewerUrl) {
      // 频闪修复：每次打开面板 / 新 session（viewerUrl 变化）时重置首帧标记
      // 让首次加载显示 loading spinner，首帧 onLoad 后进入稳态轮询
      firstFrameLoadedRef.current = false
      consecutiveErrorCountRef.current = 0
      setDisplaySrc("") // 重置显示图片
      setFrame({ ts: Date.now(), status: "loading" })
      startPolling()
      startHeartbeat()
    } else {
      stopPolling()
      stopHeartbeat()
    }
    return () => {
      stopPolling()
      stopHeartbeat()
    }
  }, [isOpen, viewerUrl, sessionExpired, startPolling, stopPolling, startHeartbeat, stopHeartbeat])

  // 双缓冲：当 frame.ts 或 viewerUrl 变化时，预加载新帧
  // 预加载成功后才更新 displaySrc，避免 <img src> 直接变化导致浏览器 abort 旧请求
  useEffect(() => {
    if (!isOpen || !viewerUrl) return;
    const url = `${viewerUrl}${viewerUrl.includes("?") ? "&" : "?"}t=${frame.ts}`;
    prefetchFrame(url);
  }, [isOpen, viewerUrl, frame.ts, prefetchFrame]);

  const handleRefresh = useCallback(() => {
    // 频闪修复：用户主动刷新时临时显示 loading 反馈
    // 重置 firstFrameLoadedRef 让 loading 指示器显示，onLoad 后自动恢复
    firstFrameLoadedRef.current = false
    consecutiveErrorCountRef.current = 0
    setDisplaySrc("") // 清空显示，触发 loading 状态
    setFrame({ ts: Date.now(), status: "loading" })
  }, [])

  const handleStop = useCallback(async () => {
    if (!sessionId) {
      closeViewer()
      return
    }
    setStopping(true)
    stopHeartbeat()
    try {
      // Phase 5：使用 DELETE /api/browser/sessions/[sessionId]（不需要 profileId）
      const res = await fetch(
        `/api/browser/sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE", credentials: "include" },
      )
      // 不论成功失败都关闭面板（避免悬挂）
      closeViewer()
      if (res.ok) {
        toast.success("实时浏览器已关闭")
      } else if (res.status === 409) {
        toast.info("实时浏览器已停止（重复停止）")
      } else {
        toast.warning("实时浏览器已从面板移除", {
          description: "后端 stop API 返回非 200，可能存在孤儿 session",
        })
      }
    } catch (err) {
      closeViewer()
      toast.error("停止实时浏览器失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setStopping(false)
    }
  }, [sessionId, closeViewer, stopHeartbeat])

  const handleRetry = useCallback(() => {
    if (sessionExpired) {
      // Phase 5：session 已过期 → 让用户重新走 "动态浏览器" 入口
      setSessionExpired(false)
      closeViewer()
      // toast 引导用户重新打开
      toast.info("会话已过期，请重新打开动态浏览器", {
        description: "点击【+ → 动态浏览器】重新建立实时浏览器会话",
      })
      return
    }
    setError(null)
    // 频闪修复：重试时重置首帧标记，显示 loading
    firstFrameLoadedRef.current = false
    consecutiveErrorCountRef.current = 0
    setDisplaySrc("") // 清空显示，触发 loading 状态
    setFrame({ ts: Date.now(), status: "loading" })
  }, [sessionExpired, closeViewer, setError])

  // 关闭按钮：关闭面板 + 后端 session（防止 Chrome 进程泄漏）
  // 关键修复（2026-07-23）：之前仅 closeViewer() 不调 DELETE，导致：
  //   1) 后端 Chrome 进程持续运行（spawn 模式下 taskkill /T /F 才能清理整个进程树）
  //   2) user-data-dir 被占用 → 下次 spawn 启动的 Chrome 立即退出 → CDP 不就绪 → 500
  //   3) dev server 长跑累积数十个孤儿 Chrome 进程，耗尽系统资源
  // 现在改为 best-effort 调 DELETE，无论成功失败都关闭面板（避免悬挂）
  const handleClose = useCallback(async () => {
    if (sessionId) {
      stopHeartbeat()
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
  }, [sessionId, closeViewer, stopHeartbeat])

  // Phase 5.8：URL 导航栏 —— 回车提交 URL，调用 navigate 工具
  const handleUrlSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    if (!urlInput.trim() || !sessionId) return
    let targetUrl = urlInput.trim()
    // 自动补全协议
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = `https://${targetUrl}`
    }
    setNavigating(true)
    try {
      const res = await fetch(`/api/agent/browser-tools/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId, url: targetUrl }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error("导航失败", { description: err.error || `HTTP ${res.status}` })
      } else {
        pushUrlHistory(targetUrl)
        setUrlInput(targetUrl)
        // 频闪修复：导航后重置首帧标记，显示 loading（用户主动操作，期望反馈）
        firstFrameLoadedRef.current = false
        setFrame({ ts: Date.now(), status: "loading" })
      }
    } catch (err) {
      toast.error("导航失败", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setNavigating(false)
    }
  }, [urlInput, sessionId, pushUrlHistory])

  // 后退/前进
  const handleBack = useCallback(() => {
    const url = goBackUrl()
    if (url) {
      setUrlInput(url)
      // 频闪修复：用户主动操作，显示 loading 反馈
      firstFrameLoadedRef.current = false
      setFrame({ ts: Date.now(), status: "loading" })
    }
  }, [goBackUrl])

  const handleForward = useCallback(() => {
    const url = goForwardUrl()
    if (url) {
      setUrlInput(url)
      // 频闪修复：用户主动操作，显示 loading 反馈
      firstFrameLoadedRef.current = false
      setFrame({ ts: Date.now(), status: "loading" })
    }
  }, [goForwardUrl])

  // Phase 5.8：人工介入 / 交还 AI
  const handleToggleControlMode = useCallback(() => {
    if (controlMode === "ai") {
      setControlMode("human")
      toast.info("已切换为人工介入模式", {
        description: "LLM 工具调用已暂停，您可以通过 URL 栏手动导航",
      })
    } else {
      setControlMode("ai")
      toast.success("已交还 AI 控制", {
        description: "LLM 工具调用闭环已恢复",
      })
    }
  }, [controlMode, setControlMode])

  // Phase 5.8：手动输入表单提交 —— 调用 input_text 工具
  const handleInputTextSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inputSelector.trim() || !inputValue || !sessionId) return
    setInputSubmitting(true)
    try {
      const res = await fetch(`/api/agent/browser-tools/input_text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId, selector: inputSelector.trim(), value: inputValue }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error("输入失败", { description: err.error || `HTTP ${res.status}` })
      } else {
        toast.success("已输入")
        // 频闪修复：输入后重置首帧标记，显示 loading（用户主动操作，期望反馈）
        firstFrameLoadedRef.current = false
        setFrame({ ts: Date.now(), status: "loading" })
        // 清空 value 但保留 selector（方便连续输入不同值到同一框）
        setInputValue("")
      }
    } catch (err) {
      toast.error("输入失败", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setInputSubmitting(false)
    }
  }, [inputSelector, inputValue, sessionId])

  // Phase 5.8：扫描当前页面所有可见输入框 —— 调用 list_inputs 工具
  const handleScanInputs = useCallback(async () => {
    if (!sessionId) return
    setScanningInputs(true)
    try {
      const res = await fetch(`/api/agent/browser-tools/list_inputs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error("扫描失败", { description: err.error || `HTTP ${res.status}` })
        return
      }
      const json = await res.json()
      const inputs: DiscoveredInput[] = json?.data?.inputs ?? []
      setDiscoveredInputs(inputs)
      if (inputs.length === 0) {
        toast.info("当前页面未发现可见的输入框", {
          description: "可能是 SPA 动态渲染，等页面加载完再扫描；或目标在 iframe 内（暂不支持）",
        })
      } else {
        toast.success(`扫描到 ${inputs.length} 个输入框`, {
          description: "请在下方下拉选择目标输入框",
        })
        // 默认选中第一个
        if (!inputSelector && inputs[0]) {
          setInputSelector(inputs[0].selector)
        }
      }
    } catch (err) {
      toast.error("扫描失败", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setScanningInputs(false)
    }
  }, [sessionId, inputSelector])

  // Phase 5.8：扫描当前页面所有可见可点击元素 —— 调用 list_clickables 工具
  const handleScanClickables = useCallback(async () => {
    if (!sessionId) return
    setScanningClickables(true)
    try {
      const res = await fetch(`/api/agent/browser-tools/list_clickables`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error("扫描失败", { description: err.error || `HTTP ${res.status}` })
        return
      }
      const json = await res.json()
      const clickables: DiscoveredClickable[] = json?.data?.clickables ?? []
      setDiscoveredClickables(clickables)
      if (clickables.length === 0) {
        toast.info("当前页面未发现可见可点击元素", {
          description: "可能是 SPA 动态渲染，等页面加载完再扫描；或目标在 iframe 内（暂不支持）",
        })
      } else {
        toast.success(`扫描到 ${clickables.length} 个可点击元素`, {
          description: "请在下方下拉选择目标并点击",
        })
        // 默认选中第一个
        if (!clickableSelector && clickables[0]) {
          setClickableSelector(clickables[0].selector)
        }
      }
    } catch (err) {
      toast.error("扫描失败", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setScanningClickables(false)
    }
  }, [sessionId, clickableSelector])

  // Phase 5.8：点击选中的可点击元素 —— 调用 click 工具
  const handleClickElement = useCallback(async () => {
    if (!clickableSelector.trim() || !sessionId) return
    setClicking(true)
    try {
      const res = await fetch(`/api/agent/browser-tools/click`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId, selector: clickableSelector.trim() }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error("点击失败", { description: err.error || `HTTP ${res.status}` })
      } else {
        toast.success("已点击")
        // 频闪修复：点击后重置首帧标记，显示 loading（用户主动操作，期望反馈）
        firstFrameLoadedRef.current = false
        setFrame({ ts: Date.now(), status: "loading" })
      }
    } catch (err) {
      toast.error("点击失败", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setClicking(false)
    }
  }, [clickableSelector, sessionId])

  if (!isOpen) return null

  // Phase 5.8：边框样式
  // - aiControlling=true → primary 蓝色呼吸边框（animate-pulse）
  // - controlMode="human" → 橙色实线边框（人工模式提示）
  // - 默认 → 普通边框
  const borderClass = aiControlling
    ? "border-2 border-primary shadow-[0_0_12px_rgba(59,130,246,0.5)] animate-pulse"
    : controlMode === "human"
      ? "border-2 border-warning shadow-[0_0_8px_rgba(245,158,11,0.4)]"
      : "border-l border-border"

  return (
    <aside
      data-testid="live-browser-panel"
      aria-label="实时浏览器面板"
      className={cn(
        "h-full bg-background flex flex-col min-h-0 min-w-0",
        borderClass,
        className,
      )}
    >
      {/* 头部 */}
      <header className="flex items-center justify-between px-3 py-2 border-b border-border/60 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="size-4 text-primary shrink-0" />
          <span className="text-sm font-medium truncate">实时浏览器</span>
          {cookiesInjected && (
            <span
              data-testid="live-browser-cookies-badge"
              className="text-[10px] px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/30 shrink-0"
            >
              已用你的账户登录
            </span>
          )}
          {sessionId && (
            <span className="text-[10px] text-muted-foreground font-mono shrink-0">
              {sessionId.slice(0, 12)}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="关闭面板"
          className="size-7 rounded-md flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <X className="size-4" />
        </button>
      </header>

      {/* Phase 5.8：AI 控制状态提示条（呼吸边框开启时显示当前工具名） */}
      {aiControlling && lastToolCall && (
        <div className="flex items-center gap-1.5 px-3 py-1 bg-primary/10 border-b border-primary/20 text-xs text-primary shrink-0">
          <Bot className="size-3 animate-pulse" />
          {lastToolCall.name === "run_task" ? (
            <span className="min-w-0">
              AI 正在自主执行任务（多步连续操作，无需逐步确认）：
              <span className="font-medium truncate inline-block align-bottom max-w-[360px] ml-1">
                {String(lastToolCall.args?.task ?? "").slice(0, 60)}
              </span>
            </span>
          ) : (
            <span>AI 正在操作：{lastToolCall.name}</span>
          )}
        </div>
      )}

      {/* Phase 5.8：人工模式提示条 */}
      {controlMode === "human" && (
        <div className="flex items-center gap-1.5 px-3 py-1 bg-warning/10 border-b border-warning/20 text-xs text-warning shrink-0">
          <Hand className="size-3" />
          <span>人工介入模式 — LLM 工具调用已暂停</span>
        </div>
      )}

      {/* Phase 5.8：URL 导航栏 —— 后退/前进/刷新 + URL 输入框 */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-border/60 shrink-0 bg-muted/20">
        <button
          type="button"
          onClick={handleBack}
          disabled={urlHistoryCursor <= 0}
          aria-label="后退"
          className="size-6 rounded flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={urlHistoryCursor >= urlHistory.length - 1}
          aria-label="前进"
          className="size-6 rounded flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <ArrowRight className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={handleRefresh}
          aria-label="刷新画面"
          className="size-6 rounded flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          {navigating ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
        </button>
        <form onSubmit={handleUrlSubmit} className="flex-1 min-w-0">
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="输入 URL 并回车导航..."
            className="w-full h-6 px-2 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
          />
        </form>
        {/* Phase 5.8：手动输入折叠按钮（在 URL 栏右侧） */}
        <button
          type="button"
          onClick={() => setShowInputForm((v) => !v)}
          aria-label="手动输入"
          title="手动输入文本到页面输入框"
          className={cn(
            "size-6 rounded flex items-center justify-center transition-colors shrink-0",
            showInputForm
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <Hand className="size-3.5" />
        </button>
      </div>

      {/* Phase 5.8：手动输入表单（折叠式，点击手柄按钮展开） */}
      {showInputForm && (
        <div className="border-b border-border/60 shrink-0 bg-muted/10">
          {/* 第一行：扫描按钮 + selector 下拉/输入 */}
          <div className="flex items-center gap-1.5 px-2 py-1.5">
            <button
              type="button"
              onClick={handleScanInputs}
              disabled={scanningInputs || !sessionId}
              aria-label="扫描输入框"
              title="扫描当前页面所有可见输入框"
              className="h-6 px-2 text-xs rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 flex items-center gap-1"
            >
              {scanningInputs ? <Loader2 className="size-3 animate-spin" /> : <ScanSearch className="size-3" />}
              扫描
            </button>
            {discoveredInputs.length > 0 ? (
              <select
                value={inputSelector}
                onChange={(e) => setInputSelector(e.target.value)}
                className="flex-1 min-w-0 h-6 px-1 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
                title="选择目标输入框"
              >
                <option value="">— 选择输入框 —</option>
                {discoveredInputs.map((inp, idx) => (
                  <option key={`${inp.selector}-${idx}`} value={inp.selector}>
                    {inp.label} [{inp.tag}/{inp.type}] → {inp.selector}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={inputSelector}
                onChange={(e) => setInputSelector(e.target.value)}
                placeholder="CSS selector（点扫描自动发现，或手动输入）"
                className="flex-1 min-w-0 h-6 px-2 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
              />
            )}
          </div>
          {/* 第二行：value 输入 + 提交按钮 */}
          <form onSubmit={handleInputTextSubmit} className="flex items-center gap-1.5 px-2 pb-1.5">
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder="要输入的文本"
              className="flex-1 min-w-0 h-6 px-2 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
            />
            <button
              type="submit"
              disabled={inputSubmitting || !inputSelector.trim() || !inputValue}
              aria-label="提交输入"
              className="h-6 px-2 text-xs rounded bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {inputSubmitting ? <Loader2 className="size-3.5 animate-spin" /> : "输入"}
            </button>
          </form>
          {discoveredInputs.length > 0 && (
            <div className="px-2 pb-1.5 text-[10px] text-muted-foreground">
              共 {discoveredInputs.length} 个输入框；切换选择或手动修改 selector 后点&quot;输入&quot;
            </div>
          )}
        </div>
      )}

      {/* Phase 5.8：点击元素表单（折叠式，与输入表单平级；扫描按钮/链接 + 下拉选择 + 点击） */}
      {showInputForm && (
        <div className="border-b border-border/60 shrink-0 bg-muted/10">
          <div className="flex items-center gap-1.5 px-2 py-1.5">
            <button
              type="button"
              onClick={handleScanClickables}
              disabled={scanningClickables || !sessionId}
              aria-label="扫描按钮/链接"
              title="扫描当前页面所有可见按钮/链接"
              className="h-6 px-2 text-xs rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 flex items-center gap-1"
            >
              {scanningClickables ? <Loader2 className="size-3 animate-spin" /> : <ScanSearch className="size-3" />}
              扫描按钮
            </button>
            {discoveredClickables.length > 0 ? (
              <select
                value={clickableSelector}
                onChange={(e) => setClickableSelector(e.target.value)}
                className="flex-1 min-w-0 h-6 px-1 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
                title="选择目标按钮/链接"
              >
                <option value="">— 选择按钮/链接 —</option>
                {discoveredClickables.map((c, idx) => (
                  <option key={`${c.selector}-${idx}`} value={c.selector}>
                    {c.label} [{c.tag}{c.type ? `/${c.type}` : ""}] → {c.selector}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={clickableSelector}
                onChange={(e) => setClickableSelector(e.target.value)}
                placeholder="CSS selector（点扫描自动发现，或手动输入）"
                className="flex-1 min-w-0 h-6 px-2 text-xs rounded border border-border/60 bg-background focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/40"
              />
            )}
            <button
              type="button"
              onClick={handleClickElement}
              disabled={clicking || !clickableSelector.trim()}
              aria-label="点击元素"
              className="h-6 px-2 text-xs rounded bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {clicking ? <Loader2 className="size-3.5 animate-spin" /> : "点击"}
            </button>
          </div>
          {discoveredClickables.length > 0 && (
            <div className="px-2 pb-1.5 text-[10px] text-muted-foreground">
              共 {discoveredClickables.length} 个可点击元素；切换选择后点&quot;点击&quot;
            </div>
          )}
        </div>
      )}

      {/* 内容区：viewer 帧轮询 + 错误降级 */}
      <div className="flex-1 min-h-0 relative bg-muted/30">
        {sessionExpired ? (
          // Phase 5：session 已过期专用 UI（区别于普通 error）
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertCircle className="size-8 text-warning" />
            <p className="text-sm text-foreground/80">实时浏览器会话已过期</p>
            <p className="text-xs text-muted-foreground">
              点击下方按钮关闭后，请通过【+ → 动态浏览器】重新打开
            </p>
            <button
              type="button"
              onClick={handleRetry}
              className="text-xs px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              关闭面板
            </button>
          </div>
        ) : errorMessage ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertCircle className="size-8 text-warning" />
            <p className="text-sm text-foreground/80">{errorMessage}</p>
            <button
              type="button"
              onClick={handleRetry}
              className="text-xs px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              重试
            </button>
          </div>
        ) : viewerUrl ? (
          <>
            { }
            {/*
              频闪修复（2026-08-03）：
              - 去掉 key={frame.ts}：之前每次 frame.ts 变化都强制 React 卸载/挂载 <img>，
                导致旧图被清空→显示空白→新图加载完成的循环闪烁（每秒一次）。
              - 去掉 loading 状态的 opacity 切换：opacity 在 70↔100 之间切换也会导致视觉闪烁。
              - 让浏览器自然替换 src：旧图保留显示，新图在后台加载完成后平滑替换。
              - 加载中指示器单独放在右上角，不干扰主画面。
              - onError 仅记录错误计数，达到连续 3 次失败才显示错误状态，避免单次失败循环闪烁。
            */}
            <img
              ref={imgRef}
              src={displaySrc}
              alt="实时浏览器当前画面"
              data-testid="live-browser-frame"
              // 双缓冲修复：<img> 只显示 displaySrc，不直接响应 frame.ts 变化
              // 预加载由后台 Image() 完成，加载成功后才更新 displaySrc
              // 因此 <img> 的 onLoad/onError 不会再触发（displaySrc 已是缓存命中）
              decoding="async"
              loading="eager"
              draggable={false}
              className="absolute inset-0 w-full h-full object-contain bg-background select-none"
            />
            {/* 频闪修复：loading 状态只在首帧未加载时显示，稳态轮询不显示 */}
            {frame.status === "loading" && !firstFrameLoadedRef.current && (
              <div className="absolute top-2 right-2 flex items-center gap-1 text-[10px] text-muted-foreground bg-background/80 px-2 py-1 rounded pointer-events-none">
                <Loader2 className="size-3 animate-spin" />
                加载中
              </div>
            )}
            {frame.status === "error" && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground bg-background/60 pointer-events-none">
                截图获取失败，正在重试…
              </div>
            )}
          </>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            未配置 viewer URL
          </div>
        )}
      </div>

      {/* 底部操作栏 */}
      <footer className="flex items-center justify-between px-3 py-2 border-t border-border/60 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleRefresh}
            aria-label="刷新画面"
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground px-2 py-1.5 rounded-md hover:bg-accent transition-colors"
          >
            <RefreshCw className="size-3.5" />
            刷新
          </button>
          {/* Phase 5.8：人工介入 / 交还 AI 按钮 */}
          <button
            type="button"
            onClick={handleToggleControlMode}
            aria-label={controlMode === "ai" ? "人工介入" : "交还 AI"}
            className={cn(
              "flex items-center gap-1.5 text-xs px-2 py-1.5 rounded-md transition-colors",
              controlMode === "ai"
                ? "text-warning hover:bg-warning/10"
                : "text-primary hover:bg-primary/10",
            )}
          >
            {controlMode === "ai" ? (
              <>
                <Hand className="size-3.5" />
                人工介入
              </>
            ) : (
              <>
                <Bot className="size-3.5" />
                交还 AI
              </>
            )}
          </button>
        </div>
        <button
          type="button"
          onClick={handleStop}
          disabled={stopping}
          aria-label="停止接管"
          className="flex items-center gap-1.5 text-xs text-destructive hover:text-destructive/80 px-2 py-1.5 rounded-md hover:bg-destructive/10 transition-colors disabled:opacity-60"
        >
          {stopping ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Square className="size-3.5" />
          )}
          停止接管
        </button>
      </footer>
    </aside>
  )
}