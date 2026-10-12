/**
 * M11.2 #6.2：Device/Node 配对配置页面（§L.9 P0.5）
 *
 * 业务流程：
 * - 管理员点"生成配对码"→ 系统生成 6 位码 + 设备 runtimeId（10 分钟有效）
 * - 设备端（移动端/桌面端 App）输入配对码 → 配对完成
 * - 列表展示当前 workspace 内已配对设备 + 状态
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：设备列表强制 workspaceId 隔离
 * - §6.2 审计必备：device.pair.initiated 写入 AuditLog
 * - §3.4 幂等：同 deviceName 重复请求返回原 pairCode
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState, useCallback } from "react"
import { Smartphone, Monitor, Tablet, Cpu, Plus, Copy, AlertCircle, RefreshCw, Loader2, X, type LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { toast } from "sonner"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { useWorkspaceData } from "@/hooks/use-workspace"

interface DeviceItem {
  runtimeId: string
  workspaceId: string
  deviceName: string
  status: string
  lastHeartbeatAt: string | null
  startedAt: string
}

interface PairResponse {
  runtimeId: string
  pairCode: string
  expiresAt: string
  deviceName: string
  deviceType: "mobile" | "desktop" | "tablet" | "embedded"
  capabilities: string[]
  nextStep: string
}

const DEVICE_ICON: Record<PairResponse["deviceType"], LucideIcon> = {
  mobile: Smartphone,
  desktop: Monitor,
  tablet: Tablet,
  embedded: Cpu,
}

const DEVICE_LABEL: Record<PairResponse["deviceType"], string> = {
  mobile: "移动端",
  desktop: "桌面端",
  tablet: "平板",
  embedded: "嵌入式",
}

export default function DevicesPage() {
  const [devices, setDevices] = useState<DeviceItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  const [lastPair, setLastPair] = useState<PairResponse | null>(null)
  const [newDevice, setNewDevice] = useState<{ name: string; type: PairResponse["deviceType"] }>({
    name: "",
    type: "desktop",
  })
  const [revokingId, setRevokingId] = useState<string | null>(null)

  // P2-1A 修复：移除硬编码 workspaceId = "default"，改用 useWorkspaceData hook
  const { workspace } = useWorkspaceData()
  const workspaceId = workspace?.id ?? ""

  const fetchDevices = useCallback(async () => {
    if (!workspaceId) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace(`/api/devices?workspaceId=${workspaceId}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json()
      setDevices(body.data?.devices ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    void fetchDevices()
  }, [fetchDevices])

  /** 生成配对码 */
  const handleCreatePair = async () => {
    if (!newDevice.name.trim()) {
      toast.error("设备名称必填")
      return
    }
    setPairing(true)
    try {
      const res = await fetchWithWorkspace("/api/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          deviceName: newDevice.name,
          deviceType: newDevice.type,
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      setLastPair(body.data)
      setNewDevice({ name: "", type: "desktop" })
      toast.success("配对码已生成（10 分钟内有效）")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成失败")
    } finally {
      setPairing(false)
    }
  }

  /** 撤销（删除）设备 */
  const handleRevoke = async (device: DeviceItem) => {
    if (!confirm(`确认撤销设备？\n\n${device.deviceName}\n${device.runtimeId}`)) return
    setRevokingId(device.runtimeId)
    try {
      // 简化：通过 PATCH /api/devices/[id] 撤销（M12 待办）
      toast.info("撤销功能待 M12 实现，当前可联系管理员手动清理")
    } catch {
      // 静默
    } finally {
      setRevokingId(null)
    }
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Device / Node 配对"
          description="移动端/桌面端节点接入企业 workspace。生成 6 位配对码（10 分钟有效）。"
        />
        <div className="flex items-center justify-between">
          <div />
          <button
            onClick={() => void fetchDevices()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 配对码生成 */}
      <div className="border border-border/50 rounded-lg bg-card p-5 space-y-3">
        <div className="text-sm font-semibold">生成新配对码</div>
        <div className="flex items-end gap-2 flex-wrap">
          <div className="flex-1 min-w-[200px]">
            <label className="text-[10px] text-muted-foreground uppercase tracking-wider">设备名称</label>
            <input
              value={newDevice.name}
              onChange={(e) => setNewDevice({ ...newDevice, name: e.target.value })}
              className="w-full mt-1 px-3 py-1.5 text-sm bg-background border border-border rounded-lg"
              placeholder="例：iPhone-15-Frank"
            />
          </div>
          <div>
            <label className="text-[10px] text-muted-foreground uppercase tracking-wider">设备类型</label>
            <select
              value={newDevice.type}
              onChange={(e) => setNewDevice({ ...newDevice, type: e.target.value as PairResponse["deviceType"] })}
              className="mt-1 px-3 py-1.5 text-sm bg-background border border-border rounded-lg"
            >
              <option value="desktop">桌面端</option>
              <option value="mobile">移动端</option>
              <option value="tablet">平板</option>
              <option value="embedded">嵌入式</option>
            </select>
          </div>
          <button
            onClick={() => void handleCreatePair()}
            disabled={pairing}
            data-testid="device-create-pair-btn"
            className="flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {pairing ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            生成配对码
          </button>
        </div>

        {/* 配对码显示 */}
        {lastPair && (
          <div
            data-testid="device-pair-result"
            className="mt-3 border border-success/30 bg-success/5 rounded-lg p-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">配对码（10 分钟内有效）</div>
                <div className="mt-1 font-mono text-3xl font-bold tracking-widest text-success">
                  {lastPair.pairCode}
                </div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  runtimeId: <code>{lastPair.runtimeId}</code>
                </div>
                <div className="text-[10px] text-muted-foreground">
                  过期时间: {new Date(lastPair.expiresAt).toLocaleString("zh-CN")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(lastPair.pairCode)
                    toast.success("已复制配对码")
                  }}
                  className="text-xs px-2 py-1 rounded border border-border hover:bg-accent/40 flex items-center gap-1"
                >
                  <Copy className="size-3" /> 复制
                </button>
                <button
                  onClick={() => setLastPair(null)}
                  className="p-1 rounded hover:bg-accent/40"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>
            <div className="text-[10px] text-muted-foreground mt-3 border-t border-border/20 pt-2">
              <b>下一步：</b>在设备端 App 中输入配对码 <code className="bg-muted/30 px-1 rounded">{lastPair.pairCode}</code>，调
              <code className="bg-muted/30 px-1 rounded">POST /api/devices/{lastPair.runtimeId}/confirm</code> 完成配对。
            </div>
          </div>
        )}
      </div>

      {/* 设备列表 */}
      {error ? (
        <div className="border border-danger/20 bg-danger/5 rounded-lg p-4 text-xs text-danger flex items-start gap-2">
          <AlertCircle className="size-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">加载失败</div>
            <div className="mt-1 text-muted-foreground">{error}</div>
          </div>
        </div>
      ) : devices.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <Monitor className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无已配对设备</h3>
          <p className="text-xs text-muted-foreground mt-1">点上方&quot;生成配对码&quot;开始</p>
        </div>
      ) : (
        <div className="space-y-2">
          {devices.map((d) => {
            const Icon = Monitor // MVP 简化，统一显示桌面端图标
            return (
              <div
                key={d.runtimeId}
                data-testid={`device-card-${d.runtimeId}`}
                className="border border-border/50 rounded-lg bg-card p-4 flex items-center gap-3"
              >
                <Icon className="size-5 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold">{d.deviceName}</div>
                  <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                    {d.runtimeId}
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    状态: <span className={cn(
                      d.status === "healthy" && "text-success",
                      d.status === "degraded" && "text-warning",
                      d.status === "dead" && "text-danger",
                    )}>{d.status}</span>
                    {" · "}
                    上次心跳: {d.lastHeartbeatAt ? new Date(d.lastHeartbeatAt).toLocaleString("zh-CN") : "无"}
                  </div>
                </div>
                <button
                  onClick={() => void handleRevoke(d)}
                  disabled={revokingId === d.runtimeId}
                  className="text-[11px] px-2 py-1 rounded border border-danger/30 text-danger hover:bg-danger/10"
                >
                  撤销
                </button>
              </div>
            )
          })}
        </div>
      )}

      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        §L.9 P0.5 简化：当前复用 RuntimeInstance 模型，runtimeId 含 <code>device-</code> 前缀视为设备。
        M12 待办：新增专用 DevicePair 模型 + 配对确认端点 + 撤销 API。
        治理对齐：§6.1 RBAC + §6.2 审计必备 + §3.4 幂等。
      </div>
      </div>
    </PageTransition>
  )
}
