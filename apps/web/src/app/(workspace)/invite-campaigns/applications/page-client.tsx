"use client"

/**
 * 内测申请审批页面
 *
 * 三域归属：Hermes / Governance（管理员视图）
 *
 * 路径：/invite-campaigns/applications
 *
 * 功能：
 *   - 列出 WaitlistEntry（默认 PENDING）
 *   - 支持按状态过滤：PENDING / APPROVED / REJECTED / ALL
 *   - 单条审批：通过 → 自动签发邀约 + 邮件；拒绝 → 仅记录原因
 *   - 展示申请详情：email、公司、用途、申请时间、审批结果
 */

import { useState } from "react"
import Link from "next/link"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Loader2, Check, X, Mail, Clock, Building2, FileText, Copy, KeyRound, Link2, UserPlus } from "lucide-react"
import { toast } from "sonner"
import { fetchWithWorkspace } from "@/lib/api-client"

type WaitlistStatus = "PENDING" | "APPROVED" | "REJECTED"

interface WaitlistEntry {
  id: string
  email: string
  company: string | null
  useCase: string | null
  status: WaitlistStatus
  source: string
  appliedAt: string
  reviewedAt: string | null
  reviewerId: string | null
  rejectReason: string | null
  approvedCampaignId: string | null
}

const STATUS_TABS: { value: WaitlistStatus | "ALL"; label: string }[] = [
  { value: "PENDING", label: "待审批" },
  { value: "APPROVED", label: "已通过" },
  { value: "REJECTED", label: "已拒绝" },
  { value: "ALL", label: "全部" },
]

function StatusBadge({ status }: { status: WaitlistStatus }) {
  const variant: "secondary" | "default" | "destructive" =
    status === "PENDING" ? "secondary" :
    status === "APPROVED" ? "default" :
    "destructive"
  return <Badge variant={variant}>{status}</Badge>
}

function formatDate(iso: string | null): string {
  if (!iso) return "-"
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  })
}

interface ApproveResult {
  success: boolean
  message?: string
  campaignId?: string
  // M-01 修复：API 不再返回 defaultPassword，改用 hasDefaultPassword 标志
  hasDefaultPassword?: boolean
  idempotent?: boolean
}

export default function WaitlistApplicationsClient() {
  const [activeTab, setActiveTab] = useState<WaitlistStatus | "ALL">("PENDING")
  const [rejectDialog, setRejectDialog] = useState<{ entryId: string; email: string } | null>(null)
  const [rejectReason, setRejectReason] = useState("")
  const [approveResult, setApproveResult] = useState<ApproveResult | null>(null)
  const [approveEmail, setApproveEmail] = useState<string>("")
  const queryClient = useQueryClient()

  // 新增申请对话框状态
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ email: "", company: "", useCase: "" })
  const [createSubmitting, setCreateSubmitting] = useState(false)

  // 拉取申请列表
  const { data, isLoading } = useQuery<{ success: boolean; entries: WaitlistEntry[] }>({
    queryKey: ["waitlist-entries", activeTab],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/governance/waitlist?status=${activeTab}`)
      if (!res.ok) throw new Error("加载申请列表失败")
      return res.json()
    },
  })

  // 通过审批
  const approveMutation = useMutation({
    mutationFn: async ({ entryId, email }: { entryId: string; email: string }) => {
      const res = await fetchWithWorkspace(
        `/api/governance/waitlist/${entryId}/approve`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) },
      )
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.message || `审批失败 (${res.status})`)
      }
      return { json: json as ApproveResult, email }
    },
    onSuccess: (data) => {
      // 弹出对话框展示初始密码，管理员通过 IM/短信告知用户
      setApproveResult(data.json)
      setApproveEmail(data.email)
      toast.success("审批通过", {
        description: data.json.idempotent ? "该申请此前已通过" : "已创建账号，请告知用户初始密码",
      })
      queryClient.invalidateQueries({ queryKey: ["waitlist-entries"] })
    },
    onError: (err: Error) => {
      toast.error("审批失败", { description: err.message })
    },
  })

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`${label}已复制到剪贴板`)
    } catch {
      toast.error("复制失败，请手动选择文本复制")
    }
  }

  // 拒绝审批
  const rejectMutation = useMutation({
    mutationFn: async ({ entryId, reason }: { entryId: string; reason: string }) => {
      const res = await fetchWithWorkspace(
        `/api/governance/waitlist/${entryId}/reject`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reason || undefined }),
        },
      )
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.message || `拒绝失败 (${res.status})`)
      }
      return json
    },
    onSuccess: () => {
      toast.success("已拒绝申请")
      setRejectDialog(null)
      setRejectReason("")
      queryClient.invalidateQueries({ queryKey: ["waitlist-entries"] })
    },
    onError: (err: Error) => {
      toast.error("拒绝失败", { description: err.message })
    },
  })

  const entries = data?.entries ?? []

  // 提交新申请（管理员手动录入用户的邮箱或手机号）
  async function handleCreateSubmit() {
    const email = createForm.email.trim()
    if (!email) {
      toast.error("请输入邮箱或手机号")
      return
    }
    // 简单前端校验：邮箱或中国大陆手机号
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    const isPhone = /^1[3-9]\d{9}$/.test(email)
    if (!isEmail && !isPhone) {
      toast.error("请输入有效的邮箱或手机号")
      return
    }
    setCreateSubmitting(true)
    try {
      const res = await fetchWithWorkspace("/api/governance/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          company: createForm.company.trim() || undefined,
          useCase: createForm.useCase.trim() || undefined,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.message || `创建失败 (${res.status})`)
      }
      toast.success(json.idempotent ? "该账号已有待审批申请" : "已创建待审批申请", {
        description: email,
      })
      // 重置表单 + 关闭对话框 + 刷新列表（切到 PENDING 标签）
      setCreateForm({ email: "", company: "", useCase: "" })
      setCreateDialogOpen(false)
      setActiveTab("PENDING")
      queryClient.invalidateQueries({ queryKey: ["waitlist-entries"] })
    } catch (e) {
      toast.error("创建申请失败", { description: (e as Error).message })
    } finally {
      setCreateSubmitting(false)
    }
  }

  return (
    <div className="space-y-6 p-6">
      {/* 顶部 */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">内测申请审批</h1>
          <p className="text-sm text-muted-foreground mt-1">
            管理受控邀约测试活动 — 录入用户邮箱/手机号，审批通过后自动创建账号
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setCreateDialogOpen(true)}>
            <UserPlus className="size-4 mr-1" />
            新增申请
          </Button>
          <Link
            href="/invite-campaigns"
            className={buttonVariants({ variant: "outline" })}
          >
            返回邀约管理
          </Link>
        </div>
      </div>

      {/* 状态切换 */}
      <div className="flex items-center gap-2 border-b">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            onClick={() => setActiveTab(tab.value)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
              activeTab === tab.value
                ? "border-brand text-brand"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 列表 */}
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : entries.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            暂无{activeTab === "ALL" ? "" : STATUS_TABS.find(t => t.value === activeTab)?.label}申请
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => (
            <Card key={entry.id}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0 space-y-2">
                    {/* 邮箱 + 状态 */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <Mail className="size-4 text-muted-foreground" />
                      <span className="font-medium text-foreground truncate">{entry.email}</span>
                      <StatusBadge status={entry.status} />
                      <span className="text-xs text-muted-foreground">来源: {entry.source}</span>
                    </div>

                    {/* 详情 */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-muted-foreground">
                      {entry.company && (
                        <div className="flex items-center gap-1.5">
                          <Building2 className="size-3" />
                          <span className="truncate">{entry.company}</span>
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <Clock className="size-3" />
                        <span>申请于 {formatDate(entry.appliedAt)}</span>
                      </div>
                    </div>

                    {entry.useCase && (
                      <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <FileText className="size-3 mt-0.5" />
                        <span className="line-clamp-3">{entry.useCase}</span>
                      </div>
                    )}

                    {/* 审批结果 */}
                    {entry.status === "APPROVED" && entry.approvedCampaignId && (
                      <div className="text-xs text-success">
                        ✓ 已通过，关联活动：<Link href={`/invite-campaigns/${entry.approvedCampaignId}`} className="underline">{entry.approvedCampaignId.slice(0, 12)}...</Link>
                        {entry.reviewedAt && ` · ${formatDate(entry.reviewedAt)}`}
                      </div>
                    )}
                    {entry.status === "REJECTED" && (
                      <div className="text-xs text-destructive">
                        ✗ 已拒绝{entry.rejectReason ? `：${entry.rejectReason}` : ""}
                        {entry.reviewedAt && ` · ${formatDate(entry.reviewedAt)}`}
                      </div>
                    )}
                  </div>

                  {/* 操作按钮 — 仅 PENDING 显示 */}
                  {entry.status === "PENDING" && (
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        onClick={() => approveMutation.mutate({ entryId: entry.id, email: entry.email })}
                        disabled={approveMutation.isPending}
                      >
                        {approveMutation.isPending && approveMutation.variables?.entryId === entry.id ? (
                          <Loader2 className="mr-1 size-3 animate-spin" />
                        ) : (
                          <Check className="mr-1 size-3" />
                        )}
                        通过
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRejectDialog({ entryId: entry.id, email: entry.email })
                          setRejectReason("")
                        }}
                      >
                        <X className="mr-1 size-3" />
                        拒绝
                      </Button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* 拒绝理由对话框 */}
      <Dialog open={!!rejectDialog} onOpenChange={(open) => !open && setRejectDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>拒绝申请</DialogTitle>
            <DialogDescription>
              拒绝 <span className="font-semibold">{rejectDialog?.email}</span> 的内测申请。拒绝后将不会签发邀约。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="reject-reason">拒绝理由（可选）</Label>
            <Textarea
              id="reject-reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="如：邮箱非企业邮箱、用途不明确等"
              rows={3}
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectDialog(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (rejectDialog) {
                  rejectMutation.mutate({ entryId: rejectDialog.entryId, reason: rejectReason })
                }
              }}
              disabled={rejectMutation.isPending}
            >
              {rejectMutation.isPending ? (
                <Loader2 className="mr-1 size-3 animate-spin" />
              ) : (
                <X className="mr-1 size-3" />
              )}
              确认拒绝
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 审批通过结果对话框 —— 统一初始密码方案：展示邮箱 + 初始密码，管理员告知用户 */}
      <Dialog open={!!approveResult} onOpenChange={(open) => !open && setApproveResult(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Check className="size-5 text-success" />
              审批通过 — 账号已创建
            </DialogTitle>
            <DialogDescription>
              已为 <span className="font-semibold">{approveEmail}</span> 创建账号。
              {" "}
              {approveResult?.idempotent
                ? "该申请此前已通过，以下为账号信息。"
                : "请通过 IM/短信/口头告知用户下列登录信息。"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* 邮箱 */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Mail className="size-3" /> 登录邮箱（账号）
              </Label>
              <div className="flex items-center gap-2">
                <Input readOnly value={approveEmail} className="font-mono text-sm" />
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => copyToClipboard(approveEmail, "邮箱")}
                  title="复制邮箱"
                >
                  <Copy className="size-3" />
                </Button>
              </div>
            </div>

            {/* 统一初始密码 */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground flex items-center gap-1.5">
                <KeyRound className="size-3" /> 统一初始密码
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={approveResult?.hasDefaultPassword ? "已通过环境变量配置" : "未配置初始密码，请联系系统管理员"}
                  className={`font-mono text-base font-bold tracking-widest ${
                    approveResult?.hasDefaultPassword
                      ? "bg-success/10 border-success/20 text-success"
                      : "bg-warning/10 border-warning/20"
                  }`}
                />
              </div>
              <p className="text-xs text-warning">
                {approveResult?.hasDefaultPassword
                  ? "初始密码由系统管理员通过 INVITE_DEFAULT_PASSWORD 环境变量配置，请使用您已知的密码告知用户。所有邀约用户共用此初始密码，用户首次登录后系统会强制要求修改密码。"
                  : "服务端未配置 INVITE_DEFAULT_PASSWORD 环境变量，无法创建账号。请联系系统管理员配置。"}
              </p>
            </div>

            {/* 登录链接（备用，用户也可直接访问 /login） */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Link2 className="size-3" /> 登录入口
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value="/login"
                  className="font-mono text-xs"
                />
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => copyToClipboard("/login", "登录路径")}
                  title="复制登录路径"
                >
                  <Copy className="size-3" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                用户访问网站 /login 路径，输入邮箱 + 初始密码登录后，系统会强制跳转修改密码。
              </p>
            </div>

            {/* 一键复制通知文案 */}
            <div className="rounded-md bg-muted/50 p-3 text-xs">
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                onClick={() => {
                  if (!approveResult?.hasDefaultPassword) {
                    toast.error("未配置初始密码，无法复制通知文案")
                    return
                  }
                  // M-01 修复：密码不再通过 API 返回，管理员需手动替换 [初始密码] 占位符
                  const text = [
                    `ORRIX 内测邀请`,
                    `登录账号：${approveEmail}`,
                    `初始密码：[请填写您配置的初始密码]`,
                    `登录地址：网站 /login 路径`,
                    ``,
                    `请尽快登录，系统会要求您立即修改初始密码。`,
                  ].join("\n")
                  copyToClipboard(text, "通知文案（请手动替换密码占位符）")
                }}
              >
                <Copy className="mr-1.5 size-3" />
                一键复制通知文案（需手动替换密码）
              </Button>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button onClick={() => setApproveResult(null)} className="w-full">
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 新增申请对话框 —— 管理员手动录入用户的邮箱或手机号 */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="size-5" />
              新增内测申请
            </DialogTitle>
            <DialogDescription>
              录入用户的邮箱或手机号，提交后进入待审批列表。审批通过后系统将自动创建账号。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* 账号（邮箱或手机号） */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                用户账号 *（邮箱或手机号）
              </Label>
              <Input
                value={createForm.email}
                onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })}
                placeholder="邮箱（user@example.com）或手机号（13800138000）"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleCreateSubmit()
                  }
                }}
              />
              <p className="text-xs text-muted-foreground">
                手机号格式：中国大陆 11 位号码（1[3-9] 开头）
              </p>
            </div>

            {/* 公司名称（可选） */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                公司名称（可选）
              </Label>
              <Input
                value={createForm.company}
                onChange={(e) => setCreateForm({ ...createForm, company: e.target.value })}
                placeholder="如：杭州 XX 贸易有限公司"
              />
            </div>

            {/* 使用场景（可选） */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                使用场景（可选）
              </Label>
              <Textarea
                value={createForm.useCase}
                onChange={(e) => setCreateForm({ ...createForm, useCase: e.target.value })}
                placeholder="如：通用业务需求分诊、行业知识图谱"
                rows={3}
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              variant="outline"
              onClick={() => setCreateDialogOpen(false)}
              disabled={createSubmitting}
            >
              取消
            </Button>
            <Button
              onClick={handleCreateSubmit}
              disabled={createSubmitting || !createForm.email.trim()}
            >
              {createSubmitting ? (
                <>
                  <Loader2 className="mr-1.5 size-3 animate-spin" />
                  提交中
                </>
              ) : (
                "提交申请"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
