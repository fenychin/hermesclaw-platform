/**
 * WhatsApp 个人号扫码接入面板（/settings/im-channels → WhatsApp）
 *
 * 交互契约（2026-11-10 接入审查后重做）：
 * - 打开即向 `/api/im/channels/whatsapp/login` 申请二维码（无需用户填任何字段）
 * - 二维码来自网关 `web.login.start` 的 PNG data URL，不是自绘/伪造
 * - 扫码期间长轮询 `/login/wait`：二维码轮换自动换图，连通即显示已连接
 * - 已连接态提供「重新扫码」（force，会断开当前设备）与「断开连接」（confirm）
 *
 * 失败态区分两类，避免用户误以为是操作问题：
 * - 运行时未就绪（HTTP 503 / runtime_missing）：展示管理员需要完成的升级动作
 * - 其他（网关超时/权限/协议）：展示后端原始中文提示 + 重试按钮
 */
"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AlertCircle, Check, Loader2, RefreshCw, Send, Smartphone, Unlink } from "lucide-react"
import { fetchWithWorkspace } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

type Phase = "loading" | "qr" | "connected" | "error"

interface WhatsAppLinkState {
  accountId: string
  linked: boolean
  connected: boolean
  running: boolean
  phone: string | null
  name: string | null
}

interface LoginStartData {
  qrDataUrl: string | null
  message: string
  alreadyLinked: boolean
  connected: boolean
}

interface LoginWaitData {
  connected: boolean
  qrDataUrl: string | null
  message: string
  link?: WhatsAppLinkState
}

/** 单次长轮询等待上限（与后端 WHATSAPP_QR_POLL_WAIT_MS 对齐） */
const WAIT_TIMEOUT_MS = 20_000

type QrErrorReason =
  | "gateway_disabled"
  | "gateway_unreachable"
  | "runtime_missing"
  | "permission_denied"
  | "gateway_error"

async function readJson(res: Response): Promise<{
  success?: boolean
  data?: unknown
  error?: string
  reason?: QrErrorReason
}> {
  try {
    return (await res.json()) as {
      success?: boolean
      data?: unknown
      error?: string
      reason?: QrErrorReason
    }
  } catch {
    return { success: false, error: `HTTP ${res.status}` }
  }
}

/** 保留结构化 reason，供错误态展示可执行的运维指引 */
type QrHttpError = Error & { reason?: QrErrorReason }

function toQrHttpError(json: { error?: string; reason?: QrErrorReason }, status: number): QrHttpError {
  const err = new Error(json.error ?? `HTTP ${status}`) as QrHttpError
  err.reason = json.reason
  return err
}

export function WhatsAppQrPanel({
  onConnected,
  onClose,
  canForceLogout = false,
}: {
  onConnected?: () => void
  onClose?: () => void
  /** ADMIN/OWNER：允许跨工作区强制解绑（账号被旧工作区占用时的恢复路径） */
  canForceLogout?: boolean
}) {
  const [phase, setPhase] = useState<Phase>("loading")
  const [qr, setQr] = useState<string | null>(null)
  const [message, setMessage] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [errorReason, setErrorReason] = useState<QrErrorReason | null>(null)
  /** 二维码自然过期（非部署故障）：提示语与「重新生成」按钮区别于运行时未就绪 */
  const [expired, setExpired] = useState(false)
  const [link, setLink] = useState<WhatsAppLinkState | null>(null)
  const [polling, setPolling] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 出站链路自检（2026-11-12 用户投诉：扫码成功≠消息可用） */
  const [testBusy, setTestBusy] = useState(false)
  const [testResult, setTestResult] = useState<string | null>(null)

  const qrRef = useRef<string | null>(null)
  const disposedRef = useRef(false)

  const applyQr = useCallback((next: string | null) => {
    qrRef.current = next
    setQr(next)
  }, [])

  /** 发起（或强制重新发起）扫码 */
  const start = useCallback(
    async (force: boolean) => {
      setBusy(true)
      setError(null)
      setErrorReason(null)
      setExpired(false)
      setPhase("loading")
      setMessage("")
      applyQr(null)
      try {
        const res = await fetchWithWorkspace("/api/im/channels/whatsapp/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        })
        const json = await readJson(res)
        if (disposedRef.current) return
        if (!res.ok || !json.success) {
          throw toQrHttpError(json, res.status)
        }
        const data = json.data as LoginStartData
        setMessage(data.message ?? "")
        if (data.connected || data.alreadyLinked) {
          // 网关已连接：对账本工作区账号行（升级前手工绑定 / 旧数据缺失场景）
          try {
            const sres = await fetchWithWorkspace("/api/im/channels/whatsapp/status", {
              method: "POST",
            })
            const sjson = await readJson(sres)
            if (!sres.ok || !sjson.success) {
              throw new Error(sjson.error ?? `HTTP ${sres.status}`)
            }
            const sdata = sjson.data as { link?: WhatsAppLinkState }
            setLink(sdata.link ?? null)
          } catch (reconcileErr) {
            if (disposedRef.current) return
            setError(reconcileErr instanceof Error ? reconcileErr.message : "状态对账失败")
            setPhase("error")
            setPolling(false)
            return
          }
          setPhase("connected")
          setPolling(false)
          onConnected?.()
          return
        }
        applyQr(data.qrDataUrl)
        setPhase("qr")
        setPolling(true)
      } catch (err) {
        if (disposedRef.current) return
        setError(err instanceof Error ? err.message : "发起扫码失败")
        setErrorReason((err as QrHttpError)?.reason ?? null)
        setPhase("error")
        setPolling(false)
      } finally {
        if (!disposedRef.current) setBusy(false)
      }
    },
    [applyQr, onConnected],
  )

  // 首次挂载：无 force 直接申请二维码；已绑定则网关返回 alreadyLinked
  /* eslint-disable react-hooks/set-state-in-effect -- 挂载即申请二维码属"与外部系统同步"场景（同 im-channels 页既有范式） */
  useEffect(() => {
    disposedRef.current = false
    void start(false)
    return () => {
      disposedRef.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /* eslint-enable react-hooks/set-state-in-effect */

  // 扫码期间长轮询：一次只挂一个请求，返回后立刻续下一轮
  useEffect(() => {
    if (!polling) return
    let cancelled = false
    void (async () => {
      while (!cancelled && !disposedRef.current) {
        try {
          const res = await fetchWithWorkspace("/api/im/channels/whatsapp/login/wait", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              currentQrDataUrl: qrRef.current ?? undefined,
              timeoutMs: WAIT_TIMEOUT_MS,
            }),
          })
          const json = await readJson(res)
          if (cancelled || disposedRef.current) return
          if (!res.ok || !json.success) {
            throw toQrHttpError(json, res.status)
          }
          const data = json.data as LoginWaitData
          if (data.connected) {
            setPhase("connected")
            setMessage(data.message || "WhatsApp 已连接")
            setLink(data.link ?? null)
            setPolling(false)
            onConnected?.()
            return
          }
          if (data.qrDataUrl && data.qrDataUrl !== qrRef.current) {
            applyQr(data.qrDataUrl)
            setMessage(data.message || "二维码已刷新，请扫描最新二维码")
          } else if (/No active WhatsApp login|expired/i.test(data.message ?? "")) {
            // 网关侧登录会话已结束/二维码过期：这是正常超时，不是部署故障。
            // 单独标记 expired，错误态展示「重新生成二维码」而不是运行时排查指引。
            setExpired(true)
            setError(data.message || "二维码已过期，请重新生成")
            setErrorReason(null)
            setPhase("error")
            setPolling(false)
            return
          } else {
            // 长轮询超时且二维码未变：轻微延迟，避免网关立即返回时形成忙轮询
            await new Promise((resolve) => setTimeout(resolve, 1000))
          }
        } catch (err) {
          if (cancelled || disposedRef.current) return
          setError(err instanceof Error ? err.message : "等待扫码失败")
          setErrorReason((err as QrHttpError)?.reason ?? null)
          setPhase("error")
          setPolling(false)
          return
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [polling, applyQr, onConnected])

  const handleRelink = async () => {
    if (
      !window.confirm(
        "重新扫码会先解除当前 WhatsApp 绑定，手机端「已链接的设备」会被移除，期间无法收发消息。确认继续？",
      )
    ) {
      return
    }
    await start(true)
  }

  const handleLogout = async () => {
    if (
      !window.confirm(
        "断开连接会清除网关侧 WhatsApp 凭据，手机端「已链接的设备」同步移除；再次接入必须重新扫码。确认断开？",
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/im/channels/whatsapp/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 管理员走 force：单部署全局账号可能被旧工作区行占用，普通解绑会留下外部行
        body: JSON.stringify({ confirm: true, force: canForceLogout }),
      })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      toast.success("WhatsApp 已断开连接")
      onConnected?.()
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : "断开失败"
      setError(msg)
      toast.error(msg)
    } finally {
      if (!disposedRef.current) setBusy(false)
    }
  }

  /** 账号被其他工作区占用：管理员强制清理全局绑定后立即重新出码 */
  const handleForceLogout = async () => {
    if (
      !window.confirm(
        "强制断开将清除当前部署唯一的 WhatsApp 绑定（含其他工作区的账号行），手机端「已链接的设备」同步移除。确认继续？",
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/im/channels/whatsapp/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true, force: true }),
      })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      toast.success("已强制断开旧绑定，正在生成新二维码…")
      onConnected?.()
      await start(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "强制断开失败"
      setError(msg)
      toast.error(msg)
    } finally {
      if (!disposedRef.current) setBusy(false)
    }
  }

  /** 发送测试消息：验证 Hermes → 网关 WS → WhatsApp 的真实出站链路 */
  const handleSendTest = async () => {
    setTestBusy(true)
    setTestResult(null)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/im/channels/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      const data = json.data as { to?: string }
      setTestResult(`测试消息已发送${data.to ? `到 ${data.to}` : ""}，请查看手机 WhatsApp`)
      toast.success("测试消息已发送")
    } catch (err) {
      const msg = err instanceof Error ? err.message : "测试消息发送失败"
      setError(msg)
      toast.error(msg)
    } finally {
      if (!disposedRef.current) setTestBusy(false)
    }
  }

  // ── 已连接 ──────────────────────────────────────────────────────────
  if (phase === "connected") {
    const phone = link?.phone
    return (
      <div className="space-y-4">
        <div className="flex flex-col items-center gap-3 py-2">
          <div className="flex size-14 items-center justify-center rounded-full bg-success/10 text-success">
            <Check className="size-7" />
          </div>
          <div className="text-center">
            <p className="text-sm font-medium text-foreground">
              WhatsApp 已连接{phone ? `（${phone}）` : ""}
            </p>
            <p className="mt-1 text-[11px] text-hint leading-relaxed">
              扫码只代表网关侧 WhatsApp 会话在线。请发送一条测试消息，确认 Hermes
              出站链路也已打通；手机端可在「已链接的设备」中看到本设备。
            </p>
          </div>
        </div>
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
            <AlertCircle className="size-3.5 shrink-0 text-danger mt-0.5" />
            <p className="text-xs text-danger">{error}</p>
          </div>
        )}
        {testResult && (
          <div className="flex items-start gap-2 rounded-lg border border-success/25 bg-success/5 p-2.5">
            <Check className="size-3.5 shrink-0 text-success mt-0.5" />
            <p className="text-xs text-success">{testResult}</p>
          </div>
        )}
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-[10px] leading-relaxed text-muted-foreground">
          还差最后一步：在本页下方「我的 IM 绑定」生成 6 位绑定码，然后用这个 WhatsApp
          给本号发送 <span className="font-mono text-foreground">/bind 123456</span>
          。未绑定时你收到的只会是绑定引导，消息不会进入个人助手或项目空间。
        </div>
        <div className="flex flex-col gap-2">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90"
            >
              完成
            </button>
          )}
          <button
            type="button"
            disabled={testBusy}
            onClick={() => void handleSendTest()}
            className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-border px-4 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
          >
            {testBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            发送测试消息
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRelink()}
            className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-border px-4 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" />重新扫码（会断开当前设备）
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="inline-flex h-9 items-center justify-center gap-1 rounded-lg px-4 text-xs font-medium text-danger hover:bg-danger/5 disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Unlink className="size-3.5" />}
            断开连接
          </button>
        </div>
      </div>
    )
  }

  // ── 失败 ────────────────────────────────────────────────────────────
  if (phase === "error") {
    // 优先用后端结构化 reason；旧后端只有字符串时按关键字兜底
    const runtimeMissing =
      errorReason === "runtime_missing" ||
      (!errorReason &&
        /2026\.11\.2|运行组件|plugins install|web login provider/i.test(error ?? ""))
    const gatewayDisabled =
      errorReason === "gateway_disabled" ||
      (!errorReason && /OPENCLAW_GATEWAY_TOKEN/.test(error ?? ""))
    const gatewayUnreachable = errorReason === "gateway_unreachable"
    const permissionDenied =
      errorReason === "permission_denied" ||
      (!errorReason && /operator\.admin|missing scope/i.test(error ?? ""))
    // 账号被其他工作区占用：当前工作区没有账号行，普通「断开连接」按钮不会出现
    const workspaceConflict = /其他工作区/.test(error ?? "")
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
          <AlertCircle className="size-4 shrink-0 text-danger mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs font-medium text-danger">
              {expired ? "二维码已过期" : "扫码接入未就绪"}
            </p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
              {expired
                ? "二维码约 20 秒有效，未在有效期内完成扫描。点下方按钮重新生成后，用手机 WhatsApp 尽快扫描。"
                : error ?? "未知错误"}
            </p>
          </div>
        </div>
        {!expired && workspaceConflict && (
          <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">账号被其他工作区占用</p>
            <p>
              当前部署只有一个 WhatsApp 个人号，它仍绑定在旧工作区。本页没有该账号行，
              所以不会出现普通「断开连接」按钮。
            </p>
            {canForceLogout ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleForceLogout()}
                className="inline-flex h-9 w-full items-center justify-center gap-1 rounded-lg bg-danger px-4 text-xs font-medium text-destructive-foreground hover:bg-danger/90 disabled:opacity-50"
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Unlink className="size-3.5" />}
                强制断开旧绑定并重新扫码
              </button>
            ) : (
              <p className="text-warning">
                请联系 Workspace ADMIN / OWNER 在本页执行「强制断开」后重新扫码。
              </p>
            )}
          </div>
        )}
        {!expired && gatewayDisabled && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">管理员启用步骤（Web 与网关需同一令牌）</p>
            <ol className="mt-1.5 list-decimal space-y-1 pl-4">
              <li>
                生成令牌：<span className="font-mono text-foreground">openssl rand -hex 32</span>
              </li>
              <li>
                在部署环境设置 <span className="font-mono text-foreground">OPENCLAW_GATEWAY_TOKEN</span>
                （蓝绿部署需同时写入 active / standby 两个 env 文件，否则 promote 后扫码再次失效）
              </li>
              <li>
                确认未设置{" "}
                <span className="font-mono text-foreground">START_OPENCLAW_GATEWAY=false</span>{" "}
                与{" "}
                <span className="font-mono text-foreground">OPENCLAW_WS_CLIENT_ENABLED=false</span>，
                然后重建容器（网关与 Web 同容器启动）
              </li>
              <li>等待网关 WS 就绪（18789）后点下方「重试」</li>
            </ol>
          </div>
        )}
        {!expired && gatewayUnreachable && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            管理员需检查：网关进程是否已启动，以及{" "}
            <span className="font-mono text-foreground">OPENCLAW_GATEWAY_URL</span>{" "}
            是否指向它（容器内默认{" "}
            <span className="font-mono text-foreground">ws://127.0.0.1:18789</span>
            ）；防火墙需放行容器内回环地址。
          </div>
        )}
        {!expired && permissionDenied && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            管理员需检查 WS 客户端 scopes：扫码 RPC 要求{" "}
            <span className="font-mono text-foreground">operator.admin</span>
            （由{" "}
            <span className="font-mono text-foreground">OPENCLAW_WS_SCOPES</span>{" "}
            控制，仅服务端持有）。
          </div>
        )}
        {!expired && runtimeMissing && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            管理员需完成：① 网关升级到 OpenClaw <span className="font-mono">2026.11.2</span>
            （运行时要求 Node ≥ 24.16）；② 安装官方插件{" "}
            <span className="font-mono">@openclaw/whatsapp</span>；③ 重启网关后重新打开本弹窗。
          </div>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void start(false)}
          className="inline-flex h-9 w-full items-center justify-center gap-1 rounded-lg border border-border px-4 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {expired ? "重新生成二维码" : "重试"}
        </button>
      </div>
    )
  }

  // ── 加载 / 二维码 ────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3">
        <Smartphone className="size-4 shrink-0 text-muted-foreground mt-0.5" />
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          打开手机 WhatsApp → <span className="text-foreground">设置</span> →{" "}
          <span className="text-foreground">已链接的设备</span> →{" "}
          <span className="text-foreground">链接设备</span>，扫描下方二维码即可完成接入。
          无需填写 Token、回调地址或会话名。
        </p>
      </div>

      <div className="flex min-h-[232px] items-center justify-center rounded-lg border border-border bg-card p-4">
        {qr ? (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr}
              alt="WhatsApp 登录二维码"
              className="size-52 rounded-md bg-white p-2"
            />
            <p className="text-[10px] text-hint">
              二维码约 20 秒自动刷新；刷新后请扫描最新一张
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-muted-foreground">
            <Loader2 className="size-6 animate-spin" />
            <p className="text-[11px]">{message || "正在生成二维码…"}</p>
          </div>
        )}
      </div>

      {message && qr && (
        <p className={cn("text-center text-[10px] text-hint")}>{message}</p>
      )}
    </div>
  )
}
