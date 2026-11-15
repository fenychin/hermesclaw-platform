"use client"

/**
 * 「我的 IM 绑定」面板（2026-11-11）
 *
 * 背景：飞书/企微个人入口走 OAuth，扫码成功即自动写入 ImUserBinding；
 * WhatsApp 个人号没有 OAuth 身份，必须由用户在 Web 端生成 6 位绑定码，
 * 再用手机给该号发送 `/bind <code>`。此前只有 `/api/im/bindings` 接口、
 * 没有任何 UI，导致 WhatsApp 扫码后入站消息永远停在「未绑定」引导。
 *
 * 本面板补齐：
 * - 生成 / 复用 10 分钟绑定码 + 复制 `/bind` 命令；
 * - 列出当前用户在各渠道的 active / pending 绑定；
 * - 解绑（DELETE /api/im/bindings/:id）；
 * - 绑定后项目上下文的操作说明（/projects、/project、/personal）。
 */
import { useCallback, useEffect, useState } from "react"
import { Check, Copy, Link2, Loader2, MessageSquare, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { fetchWithWorkspace } from "@/lib/api-client"
import { cn } from "@/lib/utils"

interface ImBindingSummary {
  id: string
  channel: string | null
  platformUserId: string | null
  platformName: string | null
  status: string
  workspaceRole: string
  bindCodeExpireAt: string | null
  boundAt: string | null
  createdAt: string
}

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
}

const STATUS_LABELS: Record<string, string> = {
  active: "已绑定",
  pending: "待输入绑定码",
  revoked: "已解绑",
}

async function readJson(res: Response): Promise<{ success?: boolean; data?: unknown; error?: string }> {
  try {
    return (await res.json()) as { success?: boolean; data?: unknown; error?: string }
  } catch {
    return { success: false, error: `HTTP ${res.status}` }
  }
}

export function ImBindingPanel({ canWrite }: { canWrite: boolean }) {
  const [bindings, setBindings] = useState<ImBindingSummary[]>([])
  const [visibleCode, setVisibleCode] = useState<string | null>(null)
  const [visibleCodeExpireAt, setVisibleCodeExpireAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/im/bindings", { method: "GET" })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      const data = json.data as { bindings?: ImBindingSummary[] } | undefined
      setBindings(data?.bindings ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载 IM 绑定失败")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // 初始数据加载：异步拉取绑定列表，属 effect 与外部系统同步的合理场景
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const handleGenerate = async () => {
    if (!canWrite || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/im/bindings", { method: "POST" })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      const data = json.data as {
        bindCode?: string
        binding?: ImBindingSummary
        reused?: boolean
      } | undefined
      if (!data?.bindCode) throw new Error("未拿到绑定码")
      setVisibleCode(data.bindCode)
      setVisibleCodeExpireAt(data.binding?.bindCodeExpireAt ?? null)
      toast.success(data.reused ? "已复用未过期绑定码" : "绑定码已生成，10 分钟内有效")
      await load({ silent: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成绑定码失败")
    } finally {
      setBusy(false)
    }
  }

  const handleRevoke = async (bindingId: string) => {
    if (busy) return
    if (!window.confirm("解绑后该 IM 账号将无法继续向本工作区发送消息，确认解绑？")) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace(`/api/im/bindings/${encodeURIComponent(bindingId)}`, {
        method: "DELETE",
      })
      const json = await readJson(res)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      toast.success("IM 绑定已解绑")
      setVisibleCode(null)
      setVisibleCodeExpireAt(null)
      await load({ silent: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : "解绑失败")
    } finally {
      setBusy(false)
    }
  }

  const copyBindCommand = async (code: string) => {
    const command = `/bind ${code}`
    try {
      await navigator.clipboard.writeText(command)
      toast.success("已复制，请在 WhatsApp / Telegram 会话中发送")
    } catch {
      toast.info(`请手动发送：${command}`)
    }
  }

  const copyDiscordCommand = async (code: string) => {
    const command = `/bind code:${code}`
    try {
      await navigator.clipboard.writeText(command)
      toast.success("已复制，请在 Discord 斜杠命令中发送")
    } catch {
      toast.info(`请手动发送：${command}`)
    }
  }

  const copySlackCommand = async (code: string) => {
    const command = `!bind ${code}`
    try {
      await navigator.clipboard.writeText(command)
      toast.success("已复制，请在 Slack 会话中作为普通消息发送")
    } catch {
      toast.info(`请手动发送：${command}`)
    }
  }

  const activeBindings = bindings.filter((b) => b.status === "active")
  const pendingBindings = bindings.filter((b) => b.status === "pending")
  const whatsappActive = activeBindings.find((b) => b.channel === "whatsapp")

  return (
    <div className="bg-card rounded-lg border border-border p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2 className="size-4 text-brand" />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            我的 IM 绑定
          </h3>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11px] transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          刷新
        </button>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        飞书 / 企微扫码会自动绑定；<strong className="text-foreground">WhatsApp / Telegram / Discord / Slack 没有 OAuth 身份</strong>，
        需在这里生成 6 位绑定码，再到对应渠道发送{" "}
        <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">/bind 123456</code>
        （Discord 用斜杠命令{" "}
        <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">/bind code:123456</code>
        ；Slack 用普通消息{" "}
        <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">!bind 123456</code>
        ）。绑定后对话页会出现「IM &lt;渠道&gt; · 个人助手」；发送{" "}
        <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">/projects</code>{" "}
        查看项目、<code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">/project 1</code>{" "}
        进入项目（Slack 将 <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">/</code> 换成{" "}
        <code className="rounded bg-accent px-1 py-0.5 font-mono text-[10px] text-foreground">!</code>）。
      </p>

      {error && <p className="text-xs text-danger">{error}</p>}

      {visibleCode && (
        <div className="rounded-lg border border-brand/30 bg-brand/5 p-3 space-y-2">
          <p className="text-[11px] text-muted-foreground">
            10 分钟内在对应渠道发送以下命令（同一绑定码只能使用一次）：
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 rounded-md border border-border bg-background px-3 py-2 font-mono text-lg tracking-[0.25em] text-foreground">
              /bind {visibleCode}
            </code>
            <button
              type="button"
              onClick={() => void copyBindCommand(visibleCode)}
              className="inline-flex h-9 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground hover:bg-accent"
            >
              <Copy className="size-3.5" />
              复制
            </button>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground">
              Discord 斜杠命令：/bind code:{visibleCode}
            </code>
            <button
              type="button"
              onClick={() => void copyDiscordCommand(visibleCode)}
              className="inline-flex h-9 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground hover:bg-accent"
            >
              <Copy className="size-3.5" />
              复制
            </button>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground">
              Slack 普通消息：!bind {visibleCode}
            </code>
            <button
              type="button"
              onClick={() => void copySlackCommand(visibleCode)}
              className="inline-flex h-9 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground hover:bg-accent"
            >
              <Copy className="size-3.5" />
              复制
            </button>
          </div>
          {visibleCodeExpireAt && (
            <p className="text-[10px] text-hint">
              过期时间：{new Date(visibleCodeExpireAt).toLocaleString("zh-CN")}
            </p>
          )}
        </div>
      )}

      {activeBindings.length > 0 || pendingBindings.length > 0 ? (
        <div className="space-y-1.5">
          {[...activeBindings, ...pendingBindings].map((binding) => (
            <div
              key={binding.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-accent/20 px-3 py-2"
            >
              <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="text-xs font-medium text-foreground">
                {CHANNEL_LABELS[binding.channel ?? ""] ?? binding.channel ?? "未知渠道"}
              </span>
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-[9px] font-semibold",
                  binding.status === "active"
                    ? "bg-success/10 text-success"
                    : "bg-warning/10 text-warning",
                )}
              >
                {STATUS_LABELS[binding.status] ?? binding.status}
              </span>
              <span className="min-w-0 flex-1 truncate text-[10px] text-hint">
                {binding.platformName || binding.platformUserId || "—"}
              </span>
              {binding.status !== "revoked" && canWrite && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRevoke(binding.id)}
                  className="inline-flex items-center gap-1 text-[10px] text-danger hover:underline disabled:opacity-50"
                >
                  <Trash2 className="size-3" />
                  解绑
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        !loading && (
          <p className="text-[11px] text-hint">
            尚未绑定任何 IM 账号。WhatsApp / Telegram / Discord 接入后，点下方生成绑定码完成绑定。
          </p>
        )
      )}

      {/* 始终允许生成：换号/换设备后旧绑定仍在，不能因 whatsappActive 隐藏入口 */}
      <button
        type="button"
        disabled={!canWrite || busy || loading}
        onClick={() => void handleGenerate()}
        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-brand px-4 text-xs font-semibold text-brand-foreground transition-colors hover:bg-brand/80 disabled:opacity-50"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
        {visibleCode
          ? "重新生成 / 复用绑定码"
          : whatsappActive
            ? "绑定另一个 WhatsApp 账号"
            : "生成 IM 绑定码"}
      </button>

      {!canWrite && (
        <p className="text-[10px] text-hint">当前角色为只读，无法生成或解绑；请联系工作区成员操作。</p>
      )}
    </div>
  )
}
