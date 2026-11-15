"use client"

/**
 * SkillsCatalog —— Hermes 可调度 Skill 目录 + 手动绑定到 Agent
 *
 * 4问检查：
 * - 当前输入：搜索框（四域分区替代原 category/source 双筛选）
 * - AI 决策：每个 skill 的 automationLevel badge
 * - 执行证据：已绑定 Agent 列表（P1-3 修复：从 SkillBinding 表批量读取），点击跳转 Agent 详情
 * - 人工控制点：绑定按钮，L4 skill 显示"需审批"警告
 *
 * 分类口径（2026-10-30 技能库分类对齐智能体板块）：
 *   技能是提供给智能体使用的，分区必须与 /brain/agents 一致 ——
 *   {营销、销售、客服、运营} 四域 + 行业增强（按功能类别子组）+ 我的自建。
 *   归组逻辑单一事实源：lib/skill-taxonomy（关键词复用 agent-taxonomy）。
 *
 * 三域归属：Hermes 控制域（§8.2 /brain 独立管道）
 */
import { useState, useMemo, useEffect, useCallback, useRef } from "react"
import Link from "next/link"
import type { LucideIcon } from "lucide-react"
import {
  Search,
  Puzzle,
  Loader2,
  AlertCircle,
  Shield,
  CheckCircle2,
  Link2,
  Unlink,
  Hash,
  Users,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Megaphone,
  TrendingUp,
  Headphones,
  Settings2,
  Sparkles,
  Wrench,
} from "lucide-react"
import { EmptyState } from "@/components/common/empty-state"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SkillDetailPanel } from "@/components/brain/skills/SkillDetailPanel"
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectList,
  SelectItem,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { useSkillStore } from "@/stores/skill-store"
import {
  AGENT_DOMAIN_KEYS,
  AGENT_DOMAIN_META,
  type AgentDomainKey,
} from "@/lib/agent-taxonomy"
import { groupSkills, skillFunctionalCategory, type SkillGroupKey } from "@/lib/skill-taxonomy"
import type { Skill } from "@/types"

// ==============================
// 常量
// ==============================

/** 四域分区头图标（与智能体编排页同族映射）；文案元数据共用 AGENT_DOMAIN_META */
const DOMAIN_SECTION_ICONS: Record<AgentDomainKey, { icon: LucideIcon; iconClass: string }> = {
  marketing: { icon: Megaphone, iconClass: "bg-primary/10 text-primary" },
  sales: { icon: TrendingUp, iconClass: "bg-brand/10 text-brand" },
  support: { icon: Headphones, iconClass: "bg-success/10 text-success" },
  ops: { icon: Settings2, iconClass: "bg-warning/10 text-warning" },
}

const SECTION_META: Record<
  Exclude<SkillGroupKey, AgentDomainKey>,
  { title: string; description: string; icon: LucideIcon; iconClass: string }
> = {
  enhanced: {
    title: "行业增强 · 提效辅助",
    description: "无法精准归入四域的技能按功能类别陈列 —— 情报、流程、工具类提效辅助",
    icon: Sparkles,
    iconClass: "bg-info/10 text-info",
  },
  custom: {
    title: "我的自建",
    description: "用户创建的自定义技能",
    icon: Wrench,
    iconClass: "bg-muted text-muted-foreground",
  },
}

const AUTOMATION_LEVEL_META: Record<
  string,
  { label: string; color: string; bg: string }
> = {
  L1: { label: "L1 全自动", color: "text-success", bg: "bg-success/10 border-success/30" },
  L2: { label: "L2 建议", color: "text-info", bg: "bg-info/10 border-info/30" },
  L3: { label: "L3 需确认", color: "text-warning", bg: "bg-warning/10 border-warning/30" },
  L4: { label: "L4 禁止自动", color: "text-destructive", bg: "bg-destructive/10 border-destructive/30" },
}

// ==============================
// 类型
// ==============================

interface AgentOption {
  id: string
  name: string
}

interface BindResult {
  bindingId: string
  auditTraceId: string
  approvalCheckpointId: string | null
  approvalStatus: "none" | "pending_approval"
}

// ==============================
// 子组件：SkillCard
// ==============================

interface SkillCardProps {
  skill: Skill
  agents: AgentOption[]
  boundAgentIds: Set<string>
  onBind: (skillId: string, agentId: string) => Promise<BindResult | null>
  onUnbind: (skillId: string, agentId: string) => Promise<boolean>
  /** 点击技能名打开详情弹窗 */
  onOpenDetail: (skill: Skill) => void
}

function SkillCard({ skill, agents, boundAgentIds, onBind, onUnbind, onOpenDetail }: SkillCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [selectedAgentId, setSelectedAgentId] = useState<string>("")
  const [binding, setBinding] = useState(false)
  const [unbinding, setUnbinding] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<BindResult | null>(null)

  const levelMeta = AUTOMATION_LEVEL_META[skill.automationLevel] ?? AUTOMATION_LEVEL_META.L2
  const isL4 = skill.automationLevel === "L4"
  // P1-3 修复（2026-07-19）：boundCount 改用 SkillBinding 真源，弃用 skill.usedByAgents JSON 字段
  const boundAgentIdList = Array.from(boundAgentIds)
  const boundCount = boundAgentIdList.length

  async function handleBind() {
    if (!selectedAgentId) {
      toast.error("请先选择 Agent")
      return
    }
    setBinding(true)
    setLastResult(null)
    try {
      const result = await onBind(skill.id, selectedAgentId)
      if (result) {
        setLastResult(result)
        if (result.approvalStatus === "pending_approval") {
          toast.warning("L4 Skill 绑定需审批", {
            description: `审批 ID: ${result.approvalCheckpointId?.slice(0, 16)}...`,
          })
        } else {
          toast.success("绑定成功", {
            description: `traceId: ${result.auditTraceId.slice(0, 8)}...`,
          })
        }
      }
    } catch (err) {
      toast.error("绑定失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setBinding(false)
    }
  }

  async function handleUnbind(agentId: string) {
    setUnbinding(agentId)
    try {
      const ok = await onUnbind(skill.id, agentId)
      if (ok) {
        toast.success("已解绑")
      }
    } catch (err) {
      toast.error("解绑失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setUnbinding(null)
    }
  }

  return (
    <div
      className={cn(
        "rounded-lg border bg-card p-4 transition-all",
        isL4 ? "border-destructive/30" : "border-border",
      )}
    >
      {/* 头部 */}
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <button
              type="button"
              onClick={() => onOpenDetail(skill)}
              className="text-sm font-semibold truncate hover:text-brand transition-colors text-left"
              title="查看详情与使用说明"
            >
              {skill.name}
            </button>
            <Badge variant="outline" className="text-[10px] font-mono">
              {skill.version}
            </Badge>
            <Badge
              variant="outline"
              className={cn("text-[10px] font-medium", levelMeta.bg, levelMeta.color)}
            >
              {levelMeta.label}
            </Badge>
            {isL4 && (
              <Badge
                variant="outline"
                className="text-[9px] border-destructive/40 text-destructive bg-destructive/5"
              >
                <Shield className="size-2.5 mr-0.5" />
                需审批
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
            {skill.description}
          </p>
        </div>
      </div>

      {/* 元数据行 */}
      <div className="flex items-center gap-3 mt-2 text-[10px] text-hint">
        <span className="inline-flex items-center gap-1">
          <Hash className="size-2.5" />
          {skillFunctionalCategory(skill.category) || "技能"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Users className="size-2.5" />
          {boundCount} 个 Agent
        </span>
        {skill.stats && (
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="size-2.5" />
            {skill.stats.callCount} 次调用
          </span>
        )}
      </div>

      {/* 展开按钮 */}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-1 mt-2 text-[10px] text-brand hover:underline"
      >
        {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        {expanded ? "收起绑定" : "绑定管理"}
      </button>

      {/* 展开内容 */}
      {expanded && (
        <div className="mt-3 space-y-3">
          {/* 已绑定 Agent 列表（P1-3 修复：从 SkillBinding 表读取，弃用 skill.usedByAgents JSON） */}
          {boundCount > 0 && (
            <div>
              <p className="text-[10px] text-hint mb-1.5 uppercase tracking-wider">已绑定 Agent</p>
              <div className="space-y-1">
                {boundAgentIdList.map((agentId) => {
                  const agent = agents.find((a) => a.id === agentId)
                  const isBound = boundAgentIds.has(agentId)
                  return (
                    <div
                      key={agentId}
                      className="flex items-center gap-2 text-xs p-1.5 rounded bg-accent/20"
                    >
                      <Link
                        href={`/brain/agents/${agentId}`}
                        className="text-brand hover:underline truncate flex-1"
                      >
                        {agent?.name ?? agentId}
                      </Link>
                      {isBound && (
                        <button
                          type="button"
                          onClick={() => handleUnbind(agentId)}
                          disabled={unbinding === agentId}
                          className="text-[10px] text-destructive hover:underline disabled:opacity-50 inline-flex items-center gap-0.5"
                        >
                          {unbinding === agentId ? (
                            <Loader2 className="size-2.5 animate-spin" />
                          ) : (
                            <Unlink className="size-2.5" />
                          )}
                          解绑
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* 绑定操作区 */}
          <div className="pt-2 border-t border-border">
            <p className="text-[10px] text-hint mb-1.5 uppercase tracking-wider">绑定到 Agent</p>
            <div className="flex items-center gap-2">
              <Select value={selectedAgentId} onValueChange={(v) => setSelectedAgentId(v as string)}>
                <SelectTrigger className="flex-1 h-8 text-xs">
                  {/* 2026-11-01 修复：Base UI Value 默认渲染原始 value（agentId），回显为
                      default:agent-xxx 而非名称；children 函数按 id 映射回 Agent 名称 */}
                  <SelectValue placeholder="选择 Agent">
                    {(v: string | null) => {
                      if (!v) return "选择 Agent"
                      return agents.find((a) => a.id === v)?.name ?? v
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {agents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        {agent.name}
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
              <Button
                size="sm"
                onClick={handleBind}
                disabled={binding || !selectedAgentId}
                className="h-8"
              >
                {binding ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Link2 className="size-3" />
                )}
                绑定
              </Button>
            </div>
            {isL4 && (
              <p className="text-[10px] text-destructive mt-1.5 flex items-center gap-1">
                <AlertCircle className="size-2.5" />
                此 Skill 为 L4 自动化等级，绑定将触发人工审批
              </p>
            )}
          </div>

          {/* 提交后审计信息 */}
          {lastResult && (
            <div className="flex items-start gap-2 rounded-md bg-success/5 border border-success/20 p-2">
              <CheckCircle2 className="size-3 text-success shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <p className="text-[10px] text-success font-medium">
                  {lastResult.approvalStatus === "pending_approval"
                    ? "审批检查点已创建"
                    : "绑定成功，审计已记录"}
                </p>
                <p className="text-[9px] text-muted-foreground font-mono truncate">
                  traceId: {lastResult.auditTraceId}
                </p>
                {lastResult.approvalCheckpointId && (
                  <p className="text-[9px] text-warning font-mono truncate">
                    approval: {lastResult.approvalCheckpointId}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ==============================
// 分区渲染子组件（模块顶层定义，避免每次渲染重建组件类型导致卡片状态重置）
// ==============================

/** 分区头（图标 + 标题 + 说明 + 数量），与智能体编排页分区结构同族 */
function SectionHeader({
  icon: Icon,
  iconClass,
  title,
  description,
  count,
}: {
  icon: LucideIcon
  iconClass: string
  title: string
  description: string
  count: number
}) {
  return (
    <div className="flex items-center gap-3">
      <div className={cn("flex items-center justify-center size-9 rounded-lg shrink-0", iconClass)}>
        <Icon className="size-4.5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          <Badge variant="outline" className="text-[10px] text-muted-foreground">
            {count} 项
          </Badge>
        </div>
        <p className="text-[11px] text-muted-foreground truncate">{description}</p>
      </div>
    </div>
  )
}

// ==============================
// 主组件
// ==============================

export function SkillsCatalog() {
  const { skills, loadSkills, loading, error } = useSkillStore()
  const [agents, setAgents] = useState<AgentOption[]>([])
  const [search, setSearch] = useState("")
  const [bindingsMap, setBindingsMap] = useState<Record<string, Set<string>>>({})
  // 2026-11-01 分类导航（对齐插件市场 tab 范式）：个人 = 用户自己上传/安装的技能；
  // 公开 = 系统预置（BUILTIN）+ 行业包装载的工作空间共享技能。默认公开。
  const [sourceScope, setSourceScope] = useState<"public" | "personal">("public")

  // 详情弹窗当前选中的技能（点击技能名触发）
  const [detailSkill, setDetailSkill] = useState<Skill | null>(null)

  // P1-3 修复：用 ref 跟踪 skills，让 loadAgentsAndBindings 在 skills 加载完后重新触发
  const skillsRef = useRef(skills)
  useEffect(() => {
    skillsRef.current = skills
  }, [skills])

  useEffect(() => {
    loadSkills()
  }, [loadSkills])

  // 加载 Agent 列表 + 各 skill 的绑定（P1-3 修复：用批量接口消除 N+1）
  const loadAgentsAndBindings = useCallback(async () => {
    try {
      const agentsRes = await fetch("/api/agents?pageSize=100")
      if (!agentsRes.ok) return
      const agentsJson = await agentsRes.json()
      const list: AgentOption[] = (agentsJson.data?.agents ?? agentsJson.agents ?? []).map(
        (a: { id: string; name: string }) => ({ id: a.id, name: a.name }),
      )
      setAgents(list)

      // 用 skills store 中的当前 skills 调批量接口（一次拉所有 skill 的绑定）
      // 2026-11-01：改走 GET 只读通道 —— 绑定计数是纯读操作，旧 POST 通道被
      // proxy 写操作认证门禁拦截（guest 会话 401），导致页面绑定计数静默显示 0
      const skillIds = skillsRef.current.map((s) => s.id)
      if (skillIds.length === 0) {
        // skills 未就绪，等下次 skills 变化时 effect 会重新触发
        return
      }
      const batchRes = await fetch(
        `/api/skills/batch-bindings?ids=${encodeURIComponent(skillIds.join(","))}`,
      )
      if (!batchRes.ok) return
      const batchJson = await batchRes.json()
      const bindingsBySkill: Record<string, Array<{ agentId: string; agentName: string; approvalStatus: string }>> =
        batchJson.data?.bindingsBySkill ?? batchJson.bindingsBySkill ?? {}

      // 反推为按 agent 聚合的 Set<skillId>（保持 bindingsMap 数据结构兼容）
      const map: Record<string, Set<string>> = {}
      for (const agent of list) {
        map[agent.id] = new Set()
      }
      for (const [skillId, agentList] of Object.entries(bindingsBySkill)) {
        for (const { agentId } of agentList) {
          if (!map[agentId]) map[agentId] = new Set()
          map[agentId].add(skillId)
        }
      }
      setBindingsMap(map)
    } catch (err) {
      console.error("加载 Agent 列表失败:", err)
    }
  }, [])

  // 初次加载 + skills 变化时重新拉绑定（避免 skills 未就绪时跑空批量请求）
  useEffect(() => {
    if (skills.length > 0) {
      loadAgentsAndBindings()
    }
  }, [loadAgentsAndBindings, skills.length])

  // 所有已绑定 agentId 的集合（按 skill 聚合）
  const boundAgentIdsBySkill = useMemo(() => {
    const map: Record<string, Set<string>> = {}
    for (const [agentId, skillSet] of Object.entries(bindingsMap)) {
      for (const skillId of skillSet) {
        if (!map[skillId]) map[skillId] = new Set()
        map[skillId].add(agentId)
      }
    }
    return map
  }, [bindingsMap])

  // 搜索过滤（四域分区口径下仅保留搜索，不再堆叠 category/source 双筛选）
  const filteredSkills = useMemo(() => {
    if (!search.trim()) return skills
    const q = search.toLowerCase()
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q),
    )
  }, [skills, search])

  /**
   * 个人分类判定：用户自己上传/安装的技能（四条用户安装链路的落库信号）：
   *  1. source=CUSTOM —— 对话沉淀 / 自建技能（createSkillRecord 默认来源）
   *  2. category `clawhub:*` —— ClawHub 插件市场一键安装
   *  3. category `external:*` —— 精选外部插件 / GitHub 链接安装（external-plugin-adapter 真源约定）
   *  4. source=EXTERNAL 且 category `custom:*` —— 「创建技能」zip 上传
   *     （install/route 未传 category，落 createSkillRecord 默认值 `custom:通用`）
   * 公开 = 其余：BUILTIN 预置 + 行业包 manifest/seed 装载的 EXTERNAL（显式分类）。
   */
  const isPersonallyInstalled = useCallback(
    (s: Skill) =>
      s.source === "CUSTOM" || /^(clawhub:|external:|custom:)/.test(s.category),
    [],
  )

  // 分类导航过滤：公开（系统/行业包共享）与 个人（用户上传/安装）两域
  const scopedSkills = useMemo(() => {
    if (sourceScope === "personal") {
      return filteredSkills.filter(isPersonallyInstalled)
    }
    return filteredSkills.filter((s) => !isPersonallyInstalled(s))
  }, [filteredSkills, sourceScope, isPersonallyInstalled])

  // 各分类计数（切换 tab 前可见，导航右上角角标）
  const scopeCounts = useMemo(() => {
    let personal = 0
    for (const s of filteredSkills) {
      if (isPersonallyInstalled(s)) personal += 1
    }
    return { public: filteredSkills.length - personal, personal }
  }, [filteredSkills, isPersonallyInstalled])

  // 四域 + 行业增强（功能子组）+ 我的自建 分组（单一事实源：skill-taxonomy）
  const groups = useMemo(() => groupSkills(scopedSkills), [scopedSkills])

  // 绑定 handler
  async function handleBind(
    skillId: string,
    agentId: string,
  ): Promise<BindResult | null> {
    const res = await fetch(`/api/agents/${agentId}/skill-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skillId }),
    })
    if (!res.ok) {
      const json = await res.json().catch(() => ({}))
      throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
    }
    const json = await res.json()
    const result = json.data as BindResult

    // 更新本地绑定状态
    setBindingsMap((prev) => {
      const next = { ...prev }
      if (!next[agentId]) next[agentId] = new Set()
      next[agentId] = new Set(next[agentId])
      next[agentId].add(skillId)
      return next
    })

    // P1-3 修复：不再依赖 loadSkills() 同步 usedByAgents JSON 字段
    //   绑定状态已通过 bindingsMap 本地状态更新，UI 会即时反映
    return result
  }

  // 解绑 handler
  async function handleUnbind(skillId: string, agentId: string): Promise<boolean> {
    // 查找 bindingId
    const res = await fetch(`/api/agents/${agentId}/skill-bindings`)
    if (!res.ok) throw new Error(`查询绑定失败: HTTP ${res.status}`)
    const json = await res.json()
    const binding = (json.data ?? []).find(
      (b: { skillId: string; id: string }) => b.skillId === skillId,
    )
    if (!binding) throw new Error("未找到对应的绑定记录")

    const delRes = await fetch(
      `/api/agents/${agentId}/skill-bindings?bindingId=${binding.id}`,
      { method: "DELETE" },
    )
    if (!delRes.ok) {
      const delJson = await delRes.json().catch(() => ({}))
      throw new Error(delJson?.error?.message ?? delJson?.error ?? `HTTP ${delRes.status}`)
    }

    // 更新本地绑定状态
    setBindingsMap((prev) => {
      const next = { ...prev }
      if (next[agentId]) {
        next[agentId] = new Set(next[agentId])
        next[agentId].delete(skillId)
      }
      return next
    })

    // P1-3 修复：不再依赖 loadSkills() 同步 usedByAgents JSON 字段
    return true
  }

  // ==============================
  // 渲染
  // ==============================

  if (loading && skills.length === 0) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonCard key={i} variant="card" />
        ))}
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
        <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
        <div>
          <p className="text-sm text-destructive font-medium">加载失败</p>
          <p className="text-xs text-muted-foreground mt-1">{error}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => loadSkills()}
          >
            <RefreshCw className="size-3" />
            重试
          </Button>
        </div>
      </div>
    )
  }

  /** 卡片网格（复用模块顶层 SkillCard，状态由卡片自持） */
  const renderGrid = (items: Array<Skill & { group: SkillGroupKey }>) =>
    items.length === 0 ? null : (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {items.map((skill) => (
          <SkillCard
            key={skill.id}
            skill={skill}
            agents={agents}
            boundAgentIds={boundAgentIdsBySkill[skill.id] ?? new Set()}
            onBind={handleBind}
            onUnbind={handleUnbind}
            onOpenDetail={setDetailSkill}
          />
        ))}
      </div>
    )

  const total = groups.visible.length

  return (
    <div className="space-y-6">
      {/* 工具栏 */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* 分类导航（对齐插件市场 tab 范式）：公开 / 个人 两域，pill 高亮当前分类 */}
        <div role="tablist" aria-label="技能分类" className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={sourceScope === "public"}
            data-testid="skill-scope-public"
            onClick={() => setSourceScope("public")}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs transition-colors",
              sourceScope === "public"
                ? "bg-accent text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            公开
            <span className="ml-1 text-[10px] text-muted-foreground">{scopeCounts.public}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceScope === "personal"}
            data-testid="skill-scope-personal"
            onClick={() => setSourceScope("personal")}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs transition-colors",
              sourceScope === "personal"
                ? "bg-accent text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            个人
            <span className="ml-1 text-[10px] text-muted-foreground">{scopeCounts.personal}</span>
          </button>
        </div>

        {/* 搜索框 */}
        <div className="relative w-64">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="搜索技能名称、描述、功能类别…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-accent/50 border border-border rounded-md pl-9 pr-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-brand/50 transition-colors"
          />
        </div>

        <span className="text-hint text-[11px] ml-auto">
          共 {total} 项 ·{" "}
          {sourceScope === "personal"
            ? "我的自建 + 外部安装"
            : "工作空间共享 · 与智能体板块同口径四域分区"}
        </span>
      </div>

      {total === 0 ? (
        <EmptyState
          icon={Puzzle}
          title={search.trim() ? "无匹配结果" : sourceScope === "personal" ? "暂无个人技能" : "暂无技能"}
          description={
            search.trim()
              ? "换个关键词试试"
              : sourceScope === "personal"
                ? "通过「创建技能」上传 zip 安装、ClawHub 插件市场安装或对话沉淀的技能将在此展示；可切换「公开」查看系统与行业包共享技能"
                : "请先创建或安装技能"
          }
        />
      ) : (
        <div className="space-y-8">
          {/* 四大岗位域：与智能体编排页同序同口径，技能绑定即用。
              2026-11-05（ADMIN 指令）：个人 tab 移除空四域占位 —— 四域与公开 tab
              重复（0 项占位噪音），个人 tab 只呈现「我的自建 + 外部安装」；
              有岗位标签的个人技能仍按域显示（防技能丢显），公开 tab 占位引导保留。 */}
          {AGENT_DOMAIN_KEYS.map((key) => {
            const items = groups.domains[key]
            if (sourceScope === "personal" && items.length === 0) return null
            const meta = AGENT_DOMAIN_META[key]
            const { icon: Icon, iconClass } = DOMAIN_SECTION_ICONS[key]
            return (
              <section key={key} className="space-y-3">
                <SectionHeader
                  icon={Icon}
                  iconClass={iconClass}
                  title={`${meta.title}技能`}
                  description={meta.slogan}
                  count={items.length}
                />
                {items.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground/70 pl-12">
                    暂无技能 —— 安装行业包后，包内技能将按岗位自动编入此域
                  </p>
                ) : (
                  renderGrid(items)
                )}
              </section>
            )
          })}

          {/* 行业增强 · 提效辅助：按功能类别子组陈列 */}
          {groups.enhanced.length > 0 && (
            <section className="space-y-3">
              <SectionHeader
                icon={SECTION_META.enhanced.icon}
                iconClass={SECTION_META.enhanced.iconClass}
                title={SECTION_META.enhanced.title}
                description={SECTION_META.enhanced.description}
                count={groups.enhanced.reduce((acc, g) => acc + g.skills.length, 0)}
              />
              <div className="space-y-4 pl-0">
                {groups.enhanced.map((bucket) => (
                  <div key={bucket.functionalCategory} className="space-y-2">
                    <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                      {bucket.functionalCategory}
                      <span className="ml-1.5 text-muted-foreground/60 normal-case">
                        {bucket.skills.length} 项
                      </span>
                    </p>
                    {renderGrid(bucket.skills)}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 我的自建 */}
          {groups.custom.length > 0 && (
            <section className="space-y-3">
              <SectionHeader
                icon={SECTION_META.custom.icon}
                iconClass={SECTION_META.custom.iconClass}
                title={SECTION_META.custom.title}
                description={SECTION_META.custom.description}
                count={groups.custom.length}
              />
              {renderGrid(groups.custom)}
            </section>
          )}
        </div>
      )}

      {/* 技能详情弹窗：点击技能名打开（上=基本介绍，下=SKILL.md 文档） */}
      {detailSkill && (
        <div
          className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-sm p-4 md:p-8 animate-fade-in"
          onClick={() => setDetailSkill(null)}
        >
          <div className="mx-auto w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
            <div className="relative bg-card border border-border rounded-lg shadow-lg overflow-hidden">
              <SkillDetailPanel
                skill={detailSkill}
                onClose={() => setDetailSkill(null)}
                onSkillUpdated={() => loadSkills()}
                onSkillDeleted={() => {
                  setDetailSkill(null)
                  loadSkills()
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
