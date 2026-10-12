/**
 * /settings/runtime —— Runtime 实例状态页面
 *
 * M8 任务 2：展示所有活跃 Runtime 实例，包括：
 * - leaseMode / workspaceId / 状态（healthy/degraded/blocked/draining/dead）
 * - 资源使用情况（CPU/内存/队列/FD）
 * - 高风险操作入口（如手动 terminate），点击触发审批流程而非直接执行
 * - 区分 Hermes 与 OpenClaw 实例展示方式
 *
 * 关键设计：
 * - 健康状态用 lastHeartbeatAt 距今时间推导（与 PoolManager 逻辑一致）
 * - 每个实例含 AuditTracePanel 入口
 * - 「手动终止」按钮触发审批模态，而非直接调 API
 * - 高风险按钮默认禁用 + "需要审批" 提示（M7 治理联动）
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState } from "react"
import { useUser } from "@/hooks/use-user"
import { useRuntimeInstancesSSE } from "@/hooks/use-runtime-instances-sse"
import { AuditTracePanel } from "@/components/m8/AuditTracePanel"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import {
  Box,
  RefreshCw,
  Cpu,
  MemoryStick,
  Terminal as TerminalIcon,
  Activity,
  Power,
  StopCircle,
  ExternalLink,
  ShieldAlert,
  Loader2,
  Boxes,
  Plus,
  Unplug,
  Plug,
  Wifi,
  WifiOff,
  ChevronDown,
  Info,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { DOMAIN_LABEL, CAPABILITY_LABEL } from "@/lib/branding"
import { toast } from "sonner"
import { fetchWithWorkspace } from "@/lib/api-client"

const HEALTH_META: Record<
  "healthy" | "degraded" | "unavailable" | "unknown",
  { label: string; color: string; icon: LucideIcon; description: string }
> = {
  healthy: {
    label: "健康",
    color: "bg-success/15 text-success border-success/30",
    icon: Activity,
    description: "心跳稳定 + 资源指标正常",
  },
  degraded: {
    label: "降级",
    color: "bg-warning/15 text-warning border-warning/30",
    icon: ShieldAlert,
    description: "心跳延迟或资源接近告警阈值",
  },
  unavailable: {
    label: "不可用",
    color: "bg-danger/15 text-danger border-danger/30",
    icon: StopCircle,
    description: "心跳丢失或进程已终止",
  },
  unknown: {
    label: "未知",
    color: "bg-muted text-muted-foreground border-border",
    icon: Boxes,
    description: "暂未上报心跳",
  },
}

export default function RuntimePage() {
  // 2026-09-08 蓝端修复：workspaceId 改从 useUser Zustand store 读取（AppShell 服务端注入后同步）。
  // 此前 useWorkspaceData().workspace.id 恒为空字符串（该 hook 从不返回真实 id），
  // 导致 useRuntimeInstancesSSE 因 workspaceId 为空直接 return：
  // SSE 永不建立 → snapshot 永不到达 → isLoading 恒 true → 骨架屏无限转圈 + "连接中"卡死。
  const workspaceId = useUser((s) => s.workspaceId)

  // M11 升级：改用 SSE 订阅（§L.3.3 真实推送 + §L.3.5 状态解耦）
  const { instances, isLoading, error, connectionStatus, refresh } =
    useRuntimeInstancesSSE(workspaceId)
  const [domainFilter, setDomainFilter] = useState<"all" | "hermes" | "openclaw">("all")
  const [terminatingId, setTerminatingId] = useState<string | null>(null)
  const [creatingLease, setCreatingLease] = useState(false)
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null)

  // P3-L1 修复：自研 Dialog 替代浏览器原生 confirm()（原生 confirm 在部分浏览器可被禁用且无法定制 UI）
  // —— 两个独立 Dialog 状态：disconnect / terminate
  // —— confirmDialog.disconnect.target 存储待操作的 instance；open=true 时弹窗
  // —— 用户确认后调用真正的异步 handler（执行期间 loading 态在 Dialog 内体现）
  const [disconnectDialog, setDisconnectDialog] = useState<{
    open: boolean
    target: (typeof instances)[number] | null
  }>({ open: false, target: null })
  const [terminateDialog, setTerminateDialog] = useState<{
    open: boolean
    target: (typeof instances)[number] | null
  }>({ open: false, target: null })

  // §L.3.1：新建连接（创建租约）入口
  // P0-H2 对齐（2026-07-30）：统一走 fetchWithWorkspace（自动注入 x-workspace-id header）
  const handleCreateLease = async () => {
    setCreatingLease(true)
    try {
      const res = await fetchWithWorkspace("/api/runtime/leases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capabilityKey: "default-hermes",
          leaseMode: "sticky",
          ttlSec: 3600,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        // 把 Zod 详细错误展开给用户/测试，便于排错
        const detail = body.detail?.fieldErrors
          ? JSON.stringify(body.detail.fieldErrors)
          : ""
        throw new Error(`${body.error ?? `创建租约失败 (${res.status})`}${detail ? ` — ${detail}` : ""}`)
      }
      toast.success(`已创建租约 ${body.data.leaseId.slice(0, 24)}…`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建租约失败")
    } finally {
      setCreatingLease(false)
    }
  }

  // §L.3.2：断开入口（L3 级 Dialog 二次确认，不走审批）
  // P3-L1 修复：confirm() → 自研 Dialog，提升可用性 + 一致 UI
  const handleDisconnect = (instance: (typeof instances)[number]) => {
    // §L.3.2 防御：leaseId 为空时拒绝（避免 invalid path）
    if (!instance.leaseId) {
      toast.error("该实例缺少 leaseId，无法断开")
      return
    }
    // 打开 Dialog 等待用户确认（不再使用 confirm()）
    setDisconnectDialog({ open: true, target: instance })
  }

  // 真正执行断开（由 Dialog 确认按钮触发）
  const confirmDisconnect = async () => {
    const instance = disconnectDialog.target
    if (!instance?.leaseId) return
    setDisconnectingId(instance.runtimeId)
    try {
      const res = await fetchWithWorkspace(
        `/api/runtime/leases/${encodeURIComponent(instance.leaseId)}/disconnect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "manual disconnect from /settings/runtime" }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `断开失败 (${res.status})`)
      }
      toast.success(`已断开租约 ${instance.leaseId.slice(0, 24)}…`)
      setDisconnectDialog({ open: false, target: null })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "断开失败")
    } finally {
      setDisconnectingId(null)
    }
  }

  // 关键约束：高风险操作不直接执行，必须走审批
  // 这里是页面层的"触发审批"——调用真实 API 但意识到会进入 pending 状态
  // P0-H2 修复（2026-07-30）：body 不再传 workspaceId/requestedBy，
  //   后端 withRBAC 从 ctx 取（经 RBAC + 成员关系校验），避免越权与身份伪造
  // P3-L1 修复：confirm() → 自研 Dialog，提升可用性 + 一致 UI
  const handleManualTerminate = (instance: (typeof instances)[number]) => {
    setTerminateDialog({ open: true, target: instance })
  }

  // 真正执行审批发起（由 Dialog 确认按钮触发）
  const confirmManualTerminate = async () => {
    const instance = terminateDialog.target
    if (!instance) return
    setTerminatingId(instance.runtimeId)
    try {
      const res = await fetchWithWorkspace(
        `/api/runtime/instances/${encodeURIComponent(instance.runtimeId)}/terminate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "manual terminate from /settings/runtime" }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `审批发起失败 (${res.status})`)
      }
      // 关键：成功响应是 "pending"，不是 "terminated"
      toast.success(
        `审批请求已创建。runtime ${instance.runtimeId} 进入审批状态，待审批通过后才会真正终止。`,
        { duration: 6000 },
      )
      refresh()
      setTerminateDialog({ open: false, target: null })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "审批请求失败")
    } finally {
      setTerminatingId(null)
    }
  }

  const filtered = instances.filter((i) =>
    domainFilter === "all" ? true : i.executionDomain === domainFilter,
  )

  const stats = {
    total: instances.length,
    hermes: instances.filter((i) => i.executionDomain === "hermes").length,
    openclaw: instances.filter((i) => i.executionDomain === "openclaw").length,
    healthy: instances.filter((i) => i.runtimeHealthStatus === "healthy").length,
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Runtime 实例状态"
          description="活跃 Runtime 实例（含进程实例与网关代理）"
        />
        {/* 2026-09-08 蓝端修复：沙盒连通性面板 — 一键验证 Hermes 记忆桥接与网关 MCP/Skills 接入 */}
        <SandboxConnectivityPanel />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <div className="flex items-center gap-2 self-start md:self-auto">
          {/* §L.3.3：连接状态 pill（与 EventStream 状态机解耦 — §L.3.5） */}
          <ConnectionPill status={connectionStatus} onRetry={refresh} />
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="create-lease-btn"
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            新建连接
          </button>
          <button
            onClick={refresh}
            disabled={isLoading}
            className="flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
          </button>
        </div>
      </div>

      {/* 统计 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { key: "total", label: "实例总数", color: "text-foreground" },
          { key: "hermes", label: `${DOMAIN_LABEL.hermes} 侧`, color: "text-brand-blue" },
          { key: "openclaw", label: `${DOMAIN_LABEL.openclaw} 侧`, color: "text-brand" },
          { key: "healthy", label: "健康实例", color: "text-success" },
        ].map((s) => (
          <div
            key={s.key}
            className="bg-card border border-border rounded-lg p-3 text-center"
          >
            <div className={cn("text-2xl font-bold", s.color)}>
              {stats[s.key as keyof typeof stats]}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{s.label}</div>
          </div>
        ))}
      </div>

      {/* 空态引导：实例数为 0 时显眼提示激活入口 */}
      {!isLoading && !error && stats.total === 0 && (
        <div className="border border-primary/30 bg-primary/5 rounded-lg p-4 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <Plus className="size-4 text-primary" />
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">尚未创建任何 Runtime 实例</div>
              <p className="text-xs text-muted-foreground mt-0.5">
                点击「新建连接」创建首个租约，系统将自动启动心跳上报与实时 SSE 推送。
              </p>
            </div>
          </div>
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="empty-guide-create-lease-btn"
            className="flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 shrink-0"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            立即新建连接
          </button>
        </div>
      )}

      {/* 域筛选 */}
      <div className="flex items-center gap-2 border-b border-border/60 pb-3">
        {([
          { v: "all", l: "全部" },
          { v: "hermes", l: `${DOMAIN_LABEL.hermes} 侧` },
          { v: "openclaw", l: `${DOMAIN_LABEL.openclaw} 侧` },
        ] as const).map((t) => (
          <button
            key={t.v}
            onClick={() => setDomainFilter(t.v)}
            className={cn(
              "px-3 py-1 rounded-lg text-xs font-medium transition-all border",
              domainFilter === t.v
                ? "bg-primary text-primary-foreground border-primary "
                : "border-border text-muted-foreground hover:bg-accent/40",
            )}
          >
            {t.l} (
            {t.v === "all"
              ? instances.length
              : instances.filter((i) => i.executionDomain === t.v).length}
            )
          </button>
        ))}
      </div>

      {/* 内容 */}
      {error && (
        <div className="border border-danger/30 bg-danger/5 rounded-lg p-4 text-sm text-danger">
          加载失败：{error}
          <button onClick={refresh} className="ml-3 underline">
            重试
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-44 bg-accent/30 rounded-lg animate-pulse border border-border/40"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <TerminalIcon className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无活跃 Runtime 实例</h3>
          <p className="text-xs text-muted-foreground mt-1">
            所有 capability 均未创建活跃租约
          </p>
          {/* §L.3.1：空态内联"新建连接"按钮 — 满足"3 步决策闭环"中的"出" */}
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="empty-create-lease-btn"
            className="mt-4 inline-flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            立即新建连接
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((instance) => {
            const health = HEALTH_META[instance.runtimeHealthStatus ?? "unknown"]
            const Icon = health.icon
            const isOpenclaw = instance.executionDomain === "openclaw"
            return (
              <div
                key={instance.leaseId}
                data-testid={`runtime-card-${instance.runtimeId}`}
                className={cn(
                  "bg-card border border-border rounded-lg p-4 space-y-3",
                  "hover:border-primary/30 hover: transition-all",
                )}
              >
                {/* 顶部 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono font-bold text-sm truncate">{instance.runtimeId}</div>
                    <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                      lease: {instance.leaseId ? instance.leaseId.slice(0, 16) : "—"}...
                    </div>
                  </div>
                  <div
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0",
                      isOpenclaw
                        ? "bg-brand/15 text-brand border-brand/30"
                        : "bg-brand-blue/15 text-brand-blue border-brand-blue/30",
                    )}
                  >
                    {instance.executionDomain ? (DOMAIN_LABEL[instance.executionDomain] ?? instance.executionDomain) : "—"}
                  </div>
                </div>

                {/* 健康徽章 + leaseMode */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold",
                      health.color,
                    )}
                  >
                    <Icon className="size-3" />
                    {health.label}
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/40 text-muted-foreground font-mono">
                    {instance.leaseMode}
                  </span>
                  {instance.capabilityKey && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono">
                      {CAPABILITY_LABEL[instance.capabilityKey] ?? instance.capabilityKey}
                    </span>
                  )}
                </div>

                {/* 健康描述 */}
                <div className="text-[11px] text-muted-foreground">
                  {health.description}
                  {typeof instance.openIncidentCount === "number" && instance.openIncidentCount > 0 && (
                    <span className="ml-2 text-danger font-medium">
                      ⚠️ {instance.openIncidentCount} 个未解决事件
                    </span>
                  )}
                </div>

                {/* 资源使用（如果可用） */}
                {(instance.cpuPct !== null && instance.cpuPct !== undefined || instance.memoryMb !== null && instance.memoryMb !== undefined) && (
                  <div className="grid grid-cols-4 gap-2 text-[11px] bg-accent/20 rounded-lg p-2">
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <Cpu className="size-2.5" />CPU
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.cpuPct !== null && instance.cpuPct !== undefined ? `${instance.cpuPct.toFixed(0)}%` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <MemoryStick className="size-2.5" />MEM
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.memoryMb !== null && instance.memoryMb !== undefined ? `${instance.memoryMb}MB` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">队列</div>
                      <div className="font-mono text-foreground">
                        {instance.queueDepth ?? "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">FD</div>
                      <div className="font-mono text-foreground">
                        {instance.fdCount ?? "—"}
                      </div>
                    </div>
                  </div>
                )}

                {/* 元数据 */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-muted-foreground">最近心跳:</span>
                    <span className="ml-1 font-mono text-foreground">
                      {instance.lastHeartbeatAt
                        ? new Date(instance.lastHeartbeatAt).toLocaleString()
                        : "—"}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">租约到期:</span>
                    <span className="ml-1 font-mono text-foreground">
                      {instance.expiresAt
                        ? new Date(instance.expiresAt).toLocaleString()
                        : "—"}
                    </span>
                  </div>
                </div>

                {/* 操作区：§L.3.2 断开（L3 直走） + 高危终止（需审批） */}
                <div className="border-t border-border/40 pt-2 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    {/* §L.3.2：断开入口（L3 confirm 二次确认） */}
                    <button
                      type="button"
                      disabled={disconnectingId === instance.runtimeId}
                      onClick={() => handleDisconnect(instance)}
                      data-testid={`disconnect-btn-${instance.runtimeId}`}
                      className={cn(
                        "flex items-center gap-1 text-[11px] px-3 py-1 rounded-lg transition-colors",
                        "border border-warning/30 text-warning hover:bg-warning/10",
                        "disabled:opacity-50",
                      )}
                      title="断开租约（L3 级，confirm 二次确认后直走 reclaimLease）"
                    >
                      {disconnectingId === instance.runtimeId ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Unplug className="size-3" />
                      )}
                      断开
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-muted-foreground">高风险操作</span>
                    <button
                      type="button"
                      disabled={terminatingId === instance.runtimeId}
                      onClick={() => handleManualTerminate(instance)}
                      data-testid={`terminate-btn-${instance.runtimeId}`}
                      className={cn(
                        "flex items-center gap-1 text-[11px] px-3 py-1 rounded-lg transition-colors",
                        "border border-danger/30 text-danger hover:bg-danger/10",
                        "disabled:opacity-50",
                      )}
                    >
                      {terminatingId === instance.runtimeId ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Power className="size-3" />
                      )}
                      手动终止
                      <span className="text-[9px] opacity-70">(需审批)</span>
                    </button>
                  </div>
                </div>

                {/* 审计追溯（任务 5） */}
                <AuditTracePanel
                  targetId={instance.runtimeId}
                  workspaceId={instance.workspaceId}
                />
              </div>
            )
          })}
        </div>
      )}

      {/* 治理联动 + 数据源说明（默认折叠为一行，点击展开 — 减少首屏视觉噪音） */}
      <RuntimeDetailsSection />

      {/* P3-L1：断开确认 Dialog（替代 confirm()） */}
      <Dialog
        open={disconnectDialog.open}
        onOpenChange={(open) => !open && setDisconnectDialog({ open: false, target: null })}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Unplug className="size-4 text-warning" />
              确认断开 Runtime 租约
            </DialogTitle>
            <DialogDescription>
              此操作将直接收回租约（不再保留实例），不会进入审批流程。
              <br />
              <br />
              <span className="font-mono text-xs">
                runtimeId: {disconnectDialog.target?.runtimeId}
                <br />
                leaseId: {disconnectDialog.target?.leaseId?.slice(0, 24)}…
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDisconnectDialog({ open: false, target: null })}
              disabled={disconnectingId !== null}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={confirmDisconnect}
              disabled={disconnectingId !== null}
            >
              {disconnectingId !== null ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Unplug className="size-3.5" />
              )}
              确认断开
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* P3-L1：手动终止确认 Dialog（替代 confirm()） */}
      <Dialog
        open={terminateDialog.open}
        onOpenChange={(open) => !open && setTerminateDialog({ open: false, target: null })}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="size-4 text-danger" />
              确认手动终止 Runtime 实例
            </DialogTitle>
            <DialogDescription>
              <span className="text-danger font-medium">⚠️ 这是一个高风险操作。</span>
              点击确认后将进入审批流程，不会直接执行。审批通过后才会真正终止实例。
              <br />
              <br />
              <span className="font-mono text-xs">
                runtimeId: {terminateDialog.target?.runtimeId}
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setTerminateDialog({ open: false, target: null })}
              disabled={terminatingId !== null}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={confirmManualTerminate}
              disabled={terminatingId !== null}
            >
              {terminatingId !== null ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Power className="size-3.5" />
              )}
              发起审批
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </PageTransition>
  )
}

// ============================================================
// 子组件：沙盒连通性面板（2026-09-08 蓝端修复 — 独立版本沙盒修复能力验证）
// —— 一键复查 Hermes 记忆桥接 + 网关 MCP/Skills 真实接入状态（/api/runtime/sandbox-status）
// ============================================================

interface SandboxStatus {
  hermes: {
    ok: boolean
    latencyMs: number
    version: string
    error: string | null
    memoryRead: { ok: boolean; error: string | null }
  }
  openclaw: {
    ok: boolean
    latencyMs: number
    gatewayLatencyMs: number
    cliLatencyMs: number | null
    cliCached: boolean
    error: string | null
    mcpServers: Array<{ name: string; transport?: string }> | null
    skills: Array<{ name: string; bundled: boolean; disabled: boolean }> | null
  }
  checkedAt: string
}

function SandboxConnectivityPanel() {
  const [status, setStatus] = useState<SandboxStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/runtime/sandbox-status")
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.success) {
        throw new Error(body.error ?? `探测失败 (${res.status})`)
      }
      setStatus(body.data as SandboxStatus)
    } catch (err) {
      setError(err instanceof Error ? err.message : "沙盒状态探测失败")
    } finally {
      setLoading(false)
    }
  }

  // 首次挂载自动探测一次
  useEffect(() => {
    void refresh()
  }, [])

  const allOk = status ? status.hermes.ok && status.openclaw.ok : null

  return (
    <div
      data-testid="sandbox-connectivity-panel"
      className="border border-border rounded-lg bg-card p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Plug className="size-4 text-primary" />
          <span className="text-sm font-semibold">沙盒连通性</span>
          <span className="text-[11px] text-muted-foreground">
            {DOMAIN_LABEL.hermes} 记忆桥接 + 网关 MCP / 技能库
          </span>
        </div>
        <div className="flex items-center gap-2">
          {allOk !== null && (
            <div
              className={cn(
                "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold",
                allOk
                  ? "bg-success/15 text-success border-success/30"
                  : "bg-warning/15 text-warning border-warning/30",
              )}
            >
              <Activity className="size-3" />
              {allOk ? "双侧可达" : "存在不可达项"}
            </div>
          )}
          <button
            onClick={refresh}
            disabled={loading}
            data-testid="sandbox-connectivity-refresh"
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            重新探测
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs text-danger border border-danger/30 bg-danger/5 rounded-lg px-3 py-2">
          探测失败：{error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Hermes 侧 */}
        <div className="border border-border/60 rounded-lg p-3 space-y-2 bg-brand-blue/5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Box className="size-3.5 text-brand-blue" />
              {DOMAIN_LABEL.hermes} 记忆桥接
            </div>
            <StatusMiniPill ok={status?.hermes.ok ?? null} loading={loading && !status} />
          </div>
          {status ? (
            <>
              <ProbeRow label="延迟" value={`${status.hermes.latencyMs}ms`} />
              <ProbeRow label="契约版本" value={`v${status.hermes.version}`} />
              <ProbeRow
                label="记忆读链路"
                value={
                  status.hermes.memoryRead.ok
                    ? "已打通"
                    : `异常：${status.hermes.memoryRead.error ?? "unknown"}`
                }
                ok={status.hermes.memoryRead.ok}
              />
              {status.hermes.error && (
                <div className="text-[10px] text-warning">{status.hermes.error}</div>
              )}
            </>
          ) : (
            <div className="h-14 bg-accent/30 rounded animate-pulse" />
          )}
        </div>

        {/* 网关侧 */}
        <div className="border border-border/60 rounded-lg p-3 space-y-2 bg-brand/5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <TerminalIcon className="size-3.5 text-brand" />
              {DOMAIN_LABEL.openclaw} 网关
            </div>
            <StatusMiniPill ok={status?.openclaw.ok ?? null} loading={loading && !status} />
          </div>
          {status ? (
            <>
              <ProbeRow
                label="网关延迟"
                value={`${status.openclaw.gatewayLatencyMs}ms`}
              />
              <ProbeRow
                label="CLI 探测耗时"
                value={
                  status.openclaw.cliLatencyMs !== null
                    ? `${status.openclaw.cliLatencyMs}ms${status.openclaw.cliCached ? "（缓存命中）" : ""}`
                    : "未执行"
                }
              />
              <ProbeRow
                label="MCP 服务器"
                value={
                  status.openclaw.mcpServers
                    ? `${status.openclaw.mcpServers.length} 个${
                        status.openclaw.mcpServers.length > 0
                          ? `：${status.openclaw.mcpServers.slice(0, 4).map((s) => s.name).join("、")}${status.openclaw.mcpServers.length > 4 ? "…" : ""}`
                          : "（未配置）"
                      }`
                    : `读取失败：${status.openclaw.error ?? "unknown"}`
                }
                ok={!!status.openclaw.mcpServers}
              />
              <ProbeRow
                label="技能库"
                value={
                  status.openclaw.skills
                    ? `${status.openclaw.skills.length} 个已接入（内置 ${status.openclaw.skills.filter((s) => s.bundled).length} · 用户可同步 ${status.openclaw.skills.filter((s) => !s.bundled && !s.disabled).length}）`
                    : "读取失败"
                }
                ok={!!status.openclaw.skills}
              />
              {status.openclaw.mcpServers && status.openclaw.mcpServers.length === 0 && (
                <a
                  href="/brain/mcp"
                  className="text-[10px] text-brand hover:underline inline-flex items-center gap-1"
                >
                  MCP 服务器尚未配置：前往「智慧大脑 → MCP 服务器」添加 →
                </a>
              )}
              {status.openclaw.skills && status.openclaw.skills.length > 0 && (
                <a
                  href="/brain/skills"
                  className="text-[10px] text-brand hover:underline inline-flex items-center gap-1"
                >
                  技能库入口：「智慧大脑 → 技能库」，右上角「同步」可将 {status.openclaw.skills.length} 个技能导入工作空间 →
                </a>
              )}
              {status.openclaw.error && !status.openclaw.mcpServers && (
                <div className="text-[10px] text-warning">{status.openclaw.error}</div>
              )}
            </>
          ) : (
            <div className="h-14 bg-accent/30 rounded animate-pulse" />
          )}
        </div>
      </div>

      {status && (
        <div className="text-[10px] text-muted-foreground">
          上次探测：{new Date(status.checkedAt).toLocaleString()}
        </div>
      )}
    </div>
  )
}

/** 单项状态小徽章。 */
function StatusMiniPill({ ok, loading }: { ok: boolean | null; loading: boolean }) {
  if (loading) {
    return <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
  }
  if (ok === null) {
    return (
      <span className="text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border">
        待探测
      </span>
    )
  }
  return (
    <span
      className={cn(
        "flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border font-bold",
        ok
          ? "bg-success/15 text-success border-success/30"
          : "bg-danger/15 text-danger border-danger/30",
      )}
    >
      {ok ? <Wifi className="size-3" /> : <WifiOff className="size-3" />}
      {ok ? "可达" : "不可达"}
    </span>
  )
}

/** 单行探测指标。 */
function ProbeRow({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 text-[11px]">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span
        className={cn(
          "font-mono text-right",
          ok === undefined ? "text-foreground" : ok ? "text-success" : "text-danger",
        )}
      >
        {value}
      </span>
    </div>
  )
}

// ============================================================
// 子组件：连接状态 pill（§L.3.3 — 与 EventStream 状态机解耦）
// ============================================================

function ConnectionPill({
  status,
  onRetry,
}: {
  status: "connecting" | "connected" | "reconnecting" | "disconnected"
  onRetry: () => void
}) {
  const META: Record<typeof status, { label: string; color: string; icon: LucideIcon; showRetry: boolean }> = {
    connecting: { label: "连接中", color: "bg-info/15 text-info border-info/30", icon: Loader2, showRetry: false },
    connected: { label: "实时", color: "bg-success/15 text-success border-success/30", icon: Wifi, showRetry: false },
    reconnecting: { label: "重连中", color: "bg-warning/15 text-warning border-warning/30", icon: RefreshCw, showRetry: false },
    disconnected: { label: "已断开", color: "bg-danger/15 text-danger border-danger/30", icon: WifiOff, showRetry: true },
  }
  const m = META[status]
  const Icon = m.icon
  return (
    <div
      data-testid="runtime-connection-pill"
      className={cn(
        "flex items-center gap-1 text-[10px] px-2 py-1 rounded-full border font-bold",
        m.color,
      )}
    >
      <Icon className={cn("size-3", status === "connecting" && "animate-spin", status === "reconnecting" && "animate-spin")} />
      {m.label}
      {m.showRetry && (
        <button
          onClick={onRetry}
          className="ml-1 underline underline-offset-2 hover:no-underline"
          data-testid="runtime-connection-retry"
        >
          重试连接
        </button>
      )}
    </div>
  )
}

// ============================================================
// 子组件：治理联动 + 数据源详情（默认折叠，点击展开）
// —— 减少首屏视觉噪音，同时保留 M7 红线宣教 + 开发者上下文
// ============================================================

function RuntimeDetailsSection() {
  const [open, setOpen] = useState(false)
  return (
    <div className="border border-border/40 rounded-lg bg-card/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="runtime-details-toggle"
        className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-muted-foreground hover:bg-accent/30 transition-colors"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          <Info className="size-3.5" />
          治理联动 & 数据源说明
        </span>
        <ChevronDown
          className={cn("size-3.5 transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <div className="px-4 pb-4 pt-1 space-y-3 text-[11px] text-muted-foreground border-t border-border/30">
          {/* M7 治理联动 */}
          <div className="flex items-start gap-2 pt-2">
            <ShieldAlert className="size-3.5 text-info shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-foreground">高风险操作治理联动（M7 红线）</div>
              <p>
                「手动终止」按钮不会直接终止 runtime，而是触发 Runtime 审批流程。
                操作会进入 pending 状态，待管理员批准后方可执行。批准通过后，
                状态变为 executing → executed/failed，与 AgentLog 和 AuditLog 联动记录。
              </p>
              <p>
                「断开」按钮属于 <b>L3 级二次确认</b>（confirm 后直走 reclaimLease + emit runtime.lease.reclaimed + 写 AuditLog），
                不进入审批队列。
              </p>
            </div>
          </div>
          {/* 数据源 */}
          <div className="flex items-start gap-2 pt-2 border-t border-border/20">
            <Info className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-foreground">数据源</div>
              <p>
                RuntimeLease + RuntimeHeartbeat + RuntimeInstance 三张 DB 表，<b>实时通过 SSE 推送</b>（/api/runtime/instances/events），
                30s 兜底轮询保证序列缺口可恢复。
              </p>
              <p>
                当前 M11 阶段：mock heartbeat emitter 每 5s 写 RuntimeHeartbeat（CPU/MEM/queue 为模拟分布：healthy 90% / degraded 8% / blocked 2%），
                生产环境应替换为 ProcessProvisioner 真实进程 metrics。
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}