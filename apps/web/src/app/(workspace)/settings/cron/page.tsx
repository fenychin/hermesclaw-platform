/**
 * M11.2 #12.2：Cron 任务用户级配置页面（§L.9 P0.4）
 *
 * 业务流程：
 * - 用户配置定时任务（cron 5 段表达式 + 名称 + capabilityKey）
 * - 启用/暂停切换
 * - 删除任务
 * - M12 待办：迁移到 Prisma ScheduledTask 模型（当前为内存存储）
 *
 * 治理对齐（AGENTS.md）：
 * - §2.1 Hermes 拥有 Agent Policy 最终解释权
 * - §3.5 维护清理约定：所有 Cron 维护脚本执行结果必须写入 AuditLog
 * - §4.2 默认禁止高危自动修改
 *
 * 前端认知路径（3 步决策闭环）：
 * - "说" → 用户打开设置
 * - "出" → 任务列表 + 启用/暂停开关
 * - "用" → 新建/编辑/启用/删除
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState, useCallback } from "react"
import { Clock, Plus, Trash2, ToggleLeft, ToggleRight, AlertCircle, RefreshCw, Loader2, Save } from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

interface ScheduledTask {
  id: string
  workspaceId: string
  name: string
  cronExpression: string
  payload: Record<string, unknown>
  capabilityKey?: string
  enabled: boolean
  createdAt: string
  createdBy: string
  updatedAt?: string
}

const PRESETS = [
  { label: "每分钟", expr: "* * * * *" },
  { label: "每小时", expr: "0 * * * *" },
  { label: "每天 0 点", expr: "0 0 * * *" },
  { label: "每周一 9 点", expr: "0 9 * * 1" },
]

export default function CronPage() {
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Partial<ScheduledTask> | null>(null)
  const [saving, setSaving] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const workspaceId = "default"

  const fetchTasks = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/hermes/cron?workspaceId=${workspaceId}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json()
      setTasks(body.data?.tasks ?? [])
    } catch (err: any) {
      setError(err.message ?? "加载失败")
    } finally {
      setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    void fetchTasks()
  }, [fetchTasks])

  /** 创建任务 */
  const handleSave = async () => {
    if (!editing) return
    if (!editing.name || !editing.cronExpression) {
      toast.error("名称和 cron 表达式必填")
      return
    }
    setSaving(true)
    try {
      const isEdit = !!editing.id
      const url = isEdit
        ? `/api/hermes/cron/${editing.id}`
        : "/api/hermes/cron"
      const method = isEdit ? "PATCH" : "POST"
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          name: editing.name,
          cronExpression: editing.cronExpression,
          payload: editing.payload ?? {},
          capabilityKey: editing.capabilityKey,
          enabled: editing.enabled ?? true,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      toast.success(isEdit ? "已更新" : "已创建")
      setEditing(null)
      void fetchTasks()
    } catch (err: any) {
      toast.error(err.message ?? "保存失败")
    } finally {
      setSaving(false)
    }
  }

  /** 启用/暂停 */
  const handleToggle = async (task: ScheduledTask) => {
    setTogglingId(task.id)
    try {
      const res = await fetch(`/api/hermes/cron/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, enabled: !task.enabled }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      void fetchTasks()
    } catch (err: any) {
      toast.error(err.message ?? "切换失败")
    } finally {
      setTogglingId(null)
    }
  }

  /** 删除 */
  const handleDelete = async (task: ScheduledTask) => {
    if (!confirm(`确认删除任务？\n\n${task.name}\n${task.cronExpression}`)) return
    setDeletingId(task.id)
    try {
      const res = await fetch(
        `/api/hermes/cron?workspaceId=${workspaceId}&id=${task.id}`,
        { method: "DELETE" },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      toast.success("已删除")
      void fetchTasks()
    } catch (err: any) {
      toast.error(err.message ?? "删除失败")
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="space-y-6 p-6 max-w-5xl mx-auto">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Clock className="size-5 text-primary" />
            Cron 定时任务
          </h1>
          <p className="text-xs text-muted-foreground mt-1">
            用户级定时任务（5 段 cron 表达式）。当前为内存存储，进程重启后清空。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void fetchTasks()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> 刷新
          </button>
          <button
            onClick={() => setEditing({ name: "", cronExpression: "0 0 * * *", enabled: true, payload: {} })}
            data-testid="cron-new-btn"
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            <Plus className="size-3.5" /> 新建任务
          </button>
        </div>
      </div>

      {/* 编辑面板 */}
      {editing && (
        <div className="border border-primary/30 bg-primary/5 rounded-2xl p-4 space-y-3" data-testid="cron-edit-panel">
          <div className="text-sm font-semibold">{editing.id ? "编辑任务" : "新建任务"}</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">名称</label>
              <input
                value={editing.name ?? ""}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                className="w-full mt-1 px-3 py-1.5 text-sm bg-background border border-border rounded-lg"
                placeholder="例：每日报表生成"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">cron 表达式（5 段）</label>
              <input
                value={editing.cronExpression ?? ""}
                onChange={(e) => setEditing({ ...editing, cronExpression: e.target.value })}
                className="w-full mt-1 px-3 py-1.5 text-sm bg-background border border-border rounded-lg font-mono"
                placeholder="0 0 * * *"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">关联 capability（可选）</label>
              <input
                value={editing.capabilityKey ?? ""}
                onChange={(e) => setEditing({ ...editing, capabilityKey: e.target.value })}
                className="w-full mt-1 px-3 py-1.5 text-sm bg-background border border-border rounded-lg"
                placeholder="例：default-hermes"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">预设</label>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <button
                    key={p.expr}
                    onClick={() => setEditing({ ...editing, cronExpression: p.expr })}
                    className="text-[10px] px-2 py-1 rounded bg-card/50 hover:bg-accent/40 border border-border"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-2">
            <button
              onClick={() => void handleSave()}
              disabled={saving}
              data-testid="cron-save-btn"
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              保存
            </button>
            <button
              onClick={() => setEditing(null)}
              className="text-xs px-3 py-1.5 rounded-lg border border-border hover:bg-accent/40"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 列表 */}
      {error ? (
        <div className="border border-danger/20 bg-danger/5 rounded-xl p-4 text-xs text-danger flex items-start gap-2">
          <AlertCircle className="size-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">加载失败</div>
            <div className="mt-1 text-muted-foreground">{error}</div>
          </div>
        </div>
      ) : tasks.length === 0 ? (
        <div className="border border-dashed border-border rounded-2xl p-12 text-center bg-card/10">
          <Clock className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无 Cron 任务</h3>
          <p className="text-xs text-muted-foreground mt-1">点右上角"新建任务"开始</p>
        </div>
      ) : (
        <div className="space-y-2">
          {tasks.map((t) => (
            <div
              key={t.id}
              data-testid={`cron-task-${t.id}`}
              className={cn(
                "border border-border/50 rounded-xl bg-card/30 p-4 flex items-start gap-3",
                !t.enabled && "opacity-60",
              )}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{t.name}</span>
                  <code className="text-[10px] bg-muted/30 px-1.5 py-0.5 rounded font-mono">
                    {t.cronExpression}
                  </code>
                  {t.capabilityKey && (
                    <span className="text-[10px] text-muted-foreground">
                      → {t.capabilityKey}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  {t.id} · 创建于 {new Date(t.createdAt).toLocaleString("zh-CN")}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void handleToggle(t)}
                  disabled={togglingId === t.id}
                  data-testid={`cron-toggle-${t.id}`}
                  className="p-1.5 hover:bg-accent/40 rounded transition-colors disabled:opacity-50"
                  title={t.enabled ? "暂停" : "启用"}
                >
                  {t.enabled ? (
                    <ToggleRight className="size-4 text-success" />
                  ) : (
                    <ToggleLeft className="size-4 text-muted-foreground" />
                  )}
                </button>
                <button
                  onClick={() => setEditing(t)}
                  className="text-[11px] px-2 py-1 rounded hover:bg-accent/40 border border-border"
                >
                  编辑
                </button>
                <button
                  onClick={() => void handleDelete(t)}
                  disabled={deletingId === t.id}
                  data-testid={`cron-delete-${t.id}`}
                  className="p-1.5 hover:bg-danger/10 text-danger rounded transition-colors disabled:opacity-50"
                >
                  {deletingId === t.id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：<code className="px-1 bg-card/40 rounded">/api/hermes/cron</code>（内存 Map 存储，进程重启即清空）。
        M12 待办：迁移到 Prisma ScheduledTask 模型。
        治理对齐：§3.5 维护清理约定。
      </div>
    </div>
  )
}
