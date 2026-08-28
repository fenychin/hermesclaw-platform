"use client";

import { Suspense, useState, useRef, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { PageTransition } from "@/components/common/PageTransition";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { isAdmin, type WorkspaceRole } from "@/lib/workspace-roles";
// 对话框模型单一数据源：默认模型选项与对话框同口径（产品名 → API 名）
import { SELECTABLE_MODELS } from "@/config/models";
import {
  useModelRouting,
  useUpdateModelRouting,
  type TaskType,
  type LlmProvider,
} from "@/hooks/use-model-routing";
import {
  Cpu,
  Palette,
  CreditCard,
  Mic,
  ImageIcon,
  Settings,
  Globe,
  Plus,
  Trash2,
  Loader2,
  AlertCircle,
  Power,
  PowerOff,
  ChevronDown,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { ConnectorsSettings } from "./_components/connectors-settings";
import { AuditSettings } from "./_components/audit-settings";
import { EmptyState } from "@/components/common/empty-state";
import { Badge } from "@/components/ui/badge";
import { SectionTitle } from "@/components/common/section-title";

function CompanySettings() {
  return (
    <div className="max-w-2xl relative min-h-full pb-20">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground">企业信息</h2>
        <p className="text-sm text-muted-foreground mt-1">管理你的企业基本资料与品牌信息</p>
      </div>

      <div className="space-y-6 bg-card border border-border rounded-2xl p-6">
        {/* 企业名称 */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">企业名称</label>
          <input
            type="text"
            defaultValue="赫尔墨斯外贸科技有限公司"
            className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-ring/40 transition-colors"
            placeholder="请输入企业名称"
          />
        </div>

        {/* Logo 上传 */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">企业 Logo</label>
          <div className="flex gap-4 items-center">
            <div className="size-16 shrink-0 bg-accent border border-border rounded-lg flex items-center justify-center text-xs text-hint">
              Logo
            </div>
            <label className="flex-1 border border-dashed border-border rounded-lg p-4 flex items-center justify-center text-sm text-muted-foreground cursor-pointer hover:bg-accent/50 transition-colors">
              <input type="file" accept="image/*" className="hidden" />
              点击或拖拽上传 Logo
            </label>
          </div>
        </div>

        {/* 行业 */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">行业</label>
          <select
            defaultValue="foreign-trade"
            className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40 transition-colors"
          >
            <option value="foreign-trade">外贸 / 跨境电商</option>
            <option value="manufacturing">制造业</option>
            <option value="tech">科技 / SaaS</option>
            <option value="retail">零售 / 消费品</option>
            <option value="logistics">物流 / 供应链</option>
          </select>
        </div>

        {/* 规模 */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">企业规模</label>
          <select
            defaultValue="20-50"
            className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40 transition-colors"
          >
            <option value="1-10">1-10 人</option>
            <option value="10-20">10-20 人</option>
            <option value="20-50">20-50 人</option>
            <option value="50-200">50-200 人</option>
            <option value="200+">200+ 人</option>
          </select>
        </div>

        {/* 联系邮箱 */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">联系邮箱</label>
          <input
            type="email"
            defaultValue="admin@hermesclaw.com"
            className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-ring/40 transition-colors"
            placeholder="请输入企业联系邮箱"
          />
        </div>
      </div>

      {/* 保存按钮（disabled + 提示） */}
      <div className="sticky bottom-0 bg-background pt-4 pb-4 flex items-center justify-end gap-3 mt-4 select-none">
        <span className="text-xs text-hint flex items-center gap-1.5">
          <span className="inline-block size-1.5 rounded-full bg-warning" />
          保存功能即将上线
        </span>
        <button
          type="button"
          disabled
          className="h-10 px-5 bg-muted text-muted-foreground/40 border border-border rounded-lg font-semibold text-xs cursor-not-allowed transition-all"
        >
          保存更改
        </button>
      </div>
    </div>
  );
}

function BrandSettings() {
  return (
    <div className="max-w-2xl pb-10">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground">品牌设置</h2>
        <p className="text-sm text-muted-foreground mt-1">
          管理品牌视觉与声音资产，统一数字员工的对外表达风格
        </p>
      </div>

      <div className="space-y-4">
        {/* 品牌色 */}
        <div className="bg-card border border-border rounded-2xl p-5">
          <SectionTitle
            title="品牌色"
            subtitle="定义主色、辅助色与场景色彩体系"
            action={
              <Badge variant="outline" className="text-hint text-[10px]">
                规划中
              </Badge>
            }
          />
          <div className="mt-4">
            <EmptyState
              icon={Palette}
              title="品牌色配置"
              description="自定义品牌主色、辅助色，一键生成深色/浅色适配方案。该功能将在后续版本中上线。"
            />
          </div>
        </div>

        {/* 品牌声音 */}
        <div className="bg-card border border-border rounded-2xl p-5">
          <SectionTitle
            title="品牌声音"
            subtitle="设定品牌语调、风格与文案模板"
            action={
              <Badge variant="outline" className="text-hint text-[10px]">
                规划中
              </Badge>
            }
          />
          <div className="mt-4">
            <EmptyState
              icon={Mic}
              title="品牌声音配置"
              description="定义品牌语调风格、专业术语库与多语种文案模板，确保 AI 输出的语气与品牌一致。该功能将在后续版本中上线。"
            />
          </div>
        </div>

        {/* 品牌素材 */}
        <div className="bg-card border border-border rounded-2xl p-5">
          <SectionTitle
            title="品牌素材"
            subtitle="管理品牌 Logo、字体、图像与视频模板"
            action={
              <Badge variant="outline" className="text-hint text-[10px]">
                规划中
              </Badge>
            }
          />
          <div className="mt-4">
            <EmptyState
              icon={ImageIcon}
              title="品牌素材管理"
              description="集中管理品牌 Logo、字体、产品图模板、营销素材与视频封面模板。该功能将在后续版本中上线。"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function BillingSettings() {
  // Mock 用量数据
  const usageItems = [
    { label: "AI 对话次数", used: 1847, limit: 3000, unit: "次/月" },
    { label: "智能体执行任务", used: 432, limit: 800, unit: "次/月" },
    { label: "记忆存储", used: 2.4, limit: 10, unit: "GB" },
    { label: "连接器调用", used: 1280, limit: 5000, unit: "次/月" },
  ];

  return (
    <div className="max-w-2xl pb-10">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground">账单套餐</h2>
        <p className="text-sm text-muted-foreground mt-1">
          查看当前套餐与用量，管理订阅与账单
        </p>
      </div>

      {/* 当前套餐卡片 */}
      <div className="bg-card border border-brand/20 rounded-2xl p-5 mb-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3">
            <div className="size-10 rounded-lg bg-brand/10 flex items-center justify-center">
              <CreditCard className="size-5 text-brand" />
            </div>
            <div>
              <p className="text-foreground text-sm font-semibold">专业版</p>
              <p className="text-muted-foreground text-xs">¥299 / 月 · 3 个席位</p>
            </div>
          </div>
          <Badge className="bg-success/10 text-success text-[10px]">当前套餐</Badge>
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          包含基础 AI 对话、外贸行业技能、5 个智能体席位、50 条/月记忆存储。适合小型外贸团队日常使用。
        </p>
      </div>

      {/* 用量明细 */}
      <div className="bg-card border border-border rounded-2xl p-5 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-foreground text-sm font-semibold">用量明细</h3>
          <span className="text-muted-foreground text-xs">
            结算周期：{(() => {
              const now = new Date();
              const start = new Date(now.getFullYear(), now.getMonth(), 1);
              const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
              const fmt = (d: Date) =>
                `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
              return `${fmt(start)} ~ ${fmt(end)}`;
            })()}
          </span>
        </div>

        {usageItems.map((item) => {
          const pct = Math.min((item.used / item.limit) * 100, 100);
          const isNearLimit = pct >= 80;
          const isOverLimit = pct >= 100;

          return (
            <div key={item.label} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-sm text-foreground">{item.label}</span>
                <span className="text-xs text-muted-foreground">
                  {item.used.toLocaleString("zh-CN")} / {item.limit.toLocaleString("zh-CN")}{" "}
                  {item.unit}
                </span>
              </div>
              <div className="h-2 bg-accent rounded-full overflow-hidden">
                <div
                  className={cn(
                    "h-full rounded-full transition-all",
                    isOverLimit
                      ? "bg-danger"
                      : isNearLimit
                        ? "bg-warning"
                        : "bg-brand",
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* 底部提示 */}
      <div className="mt-5 bg-accent/50 border border-border rounded-lg p-4 flex items-center gap-3">
        <div className="size-9 rounded-lg bg-warning/10 flex items-center justify-center shrink-0">
          <span className="text-warning text-sm">⏳</span>
        </div>
        <div>
          <p className="text-foreground text-sm font-medium">账单系统即将上线</p>
          <p className="text-muted-foreground text-xs mt-0.5">
            套餐升级、发票管理、支付方式等功能正在开发中，届时将通过站内信通知。
          </p>
        </div>
      </div>
    </div>
  );
}

// 可选默认模型清单 —— 与对话框同一数据源（config/models.ts），保证命名口径一致：
//   - value = 上游 API 实际模型名（model-router / llm-provider 使用的名称）
//   - label = 对话框产品名（SELECTABLE_MODELS 的 apiModelId 反查并合并同名 API 的多产品）
// 额外保留 claude-sonnet-4-6：服务端高风险路由（HIGH_CAPABILITY_MODEL）专用，
// 对话框 Claude 系列暂未开放，故不以产品名形式出现。
const MODEL_OPTIONS: { value: string; label: string; provider: string }[] = (() => {
  const map = new Map<string, { value: string; label: string; provider: string }>();
  for (const m of SELECTABLE_MODELS) {
    if (!m.available) continue;
    const existing = map.get(m.apiModelId);
    if (existing) {
      existing.label = `${existing.label} / ${m.version}`;
    } else {
      map.set(m.apiModelId, {
        value: m.apiModelId,
        label: `${m.label} ${m.version}`,
        provider: m.feature,
      });
    }
  }
  map.set("claude-sonnet-4-6", {
    value: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "Anthropic（高能力，高风险任务专用）",
  });
  // MiniMax 优先展示（对话框默认模型），随后按对话框 Provider 顺序
  const ordered = map.get("MiniMax-M3")
    ? [map.get("MiniMax-M3")!, ...Array.from(map.values()).filter((v) => v.value !== "MiniMax-M3")]
    : Array.from(map.values());
  return ordered;
})();

// taskType 列表与中文标签
const TASK_TYPE_ITEMS: { key: TaskType; label: string; hint: string }[] = [
  { key: "chat", label: "对话（chat）", hint: "ORRIX Core 实时对话" },
  { key: "workflow", label: "工作流（workflow）", hint: "DAG 任务编排（默认成本优化）" },
  { key: "analysis", label: "分析（analysis）", hint: "数据 / 询盘分析" },
  { key: "generation", label: "生成（generation）", hint: "文案 / 素材生成" },
];

// Provider 下拉选项（空值 = 跟随默认模型自动推断）
// 2026-08-27 起四家国内 Provider 全部可用，zai/moonshot 一并开放
const PROVIDER_OPTIONS: { value: "" | LlmProvider; label: string }[] = [
  { value: "", label: "自动（跟随默认模型）" },
  { value: "minimax", label: "MiniMax" },
  { value: "anthropic", label: "Anthropic" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "zai", label: "Z.AI" },
  { value: "moonshot", label: "Moonshot" },
];

// P0-4（2026-07-24）：导出 ModelRoutingSettings 供 /settings/models 页面合并渲染
//   原 /settings/system?section=model-routing 已合并至 /settings/models 统一入口
export function ModelRoutingSettings() {
  const { data: session } = useSession();
  const { members } = useWorkspaceData();
  const { settings, isLoading } = useModelRouting();
  const updateMutation = useUpdateModelRouting();

  // 当前用户角色——经 session email 匹配成员列表，仅 ADMIN/OWNER 可改
  const currentRole: WorkspaceRole =
    (members.find((m) => m.email === session?.user?.email)?.role as WorkspaceRole) ?? "VIEWER";
  const canManage = isAdmin(currentRole);

  // 本地表单态（首次服务端配置到达时初始化，后续由用户编辑驱动）
  const [defaultModel, setDefaultModel] = useState("deepseek-v4-flash-vision-exp");
  const [taskProviderMap, setTaskProviderMap] = useState<
    Partial<Record<TaskType, LlmProvider>>
  >({});
  const initialized = useRef(false);

  useEffect(() => {
    if (settings && !initialized.current) {
      initialized.current = true;
      setDefaultModel(settings.defaultModel);
      setTaskProviderMap(settings.taskProviderMap ?? {});
    }
  }, [settings]);

  const handleProviderChange = (task: TaskType, value: string) => {
    setTaskProviderMap((prev) => {
      const next = { ...prev };
      if (value === "") {
        delete next[task];
      } else {
        next[task] = value as LlmProvider;
      }
      return next;
    });
  };

  const handleSave = () => {
    updateMutation.mutate(
      { defaultModel, taskProviderMap },
      {
        onSuccess: () => toast.success("模型路由配置已保存"),
        onError: (err) => toast.error(err instanceof Error ? err.message : "保存失败"),
      },
    );
  };

  return (
    <div className="max-w-2xl pb-10">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground">模型路由</h2>
        <p className="text-sm text-muted-foreground mt-1">
          配置默认模型与各任务类型的 Provider 偏好。高风险任务始终路由至高能力模型。
        </p>
      </div>

      {/* 路由规则说明 —— 与 model-router.ts selectModel() 优先级对齐 */}
      <div className="mb-6 bg-card border border-border rounded-lg p-4 text-xs text-muted-foreground space-y-1.5">
        <p className="flex items-center gap-2">
          <span className="text-danger font-medium">高风险</span>
          → claude-sonnet-4-6（高能力模型，不可在此关闭）
        </p>
        <p className="flex items-center gap-2">
          <span className="text-warning font-medium">工作流</span>
          → GLM 5.3 Flash（成本优化，非高风险时）
        </p>
        <p className="flex items-center gap-2">
          <span className="text-success font-medium">其余</span>
          → 下方默认模型与 Provider 偏好
        </p>
      </div>

      {!canManage && (
        <div className="mb-4 bg-warning/10 border border-warning/30 rounded-lg p-3 text-xs text-warning">
          仅管理员（OWNER / ADMIN）可修改模型路由，当前为只读视图。
        </div>
      )}

      {isLoading ? (
        <div className="text-sm text-muted-foreground py-8">加载配置中…</div>
      ) : (
        <div className="space-y-6">
          {/* 默认模型 */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">默认模型</label>
            <p className="text-xs text-muted-foreground">未命中高风险 / 工作流规则时使用</p>
            <select
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              disabled={!canManage}
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {MODEL_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label} — {m.provider}
                </option>
              ))}
            </select>
          </div>

          {/* 各 taskType Provider 偏好 */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-foreground">任务类型 Provider 偏好</h3>
            {TASK_TYPE_ITEMS.map((item) => (
              <div
                key={item.key}
                className="bg-card border border-border rounded-lg p-4 flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="size-8 rounded-lg bg-accent flex items-center justify-center shrink-0">
                    <Cpu className="size-4 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">{item.label}</p>
                    <p className="text-xs text-muted-foreground truncate">{item.hint}</p>
                  </div>
                </div>
                <select
                  value={taskProviderMap[item.key] ?? ""}
                  onChange={(e) => handleProviderChange(item.key, e.target.value)}
                  disabled={!canManage}
                  className="shrink-0 bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {PROVIDER_OPTIONS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {canManage && (
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={updateMutation.isPending}
                className="bg-primary text-primary-foreground hover:bg-primary/90 px-5 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {updateMutation.isPending ? "保存中…" : "保存更改"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// SEARCH-P2-#101：浏览器画像管理 —— 列表 + 创建 + PATCH（状态切换）+ DELETE
//   API：/api/browser/profiles（GET/POST）+ /api/browser/profiles/[id]（PATCH/DELETE）+ /api/browser/profiles/[id]/session（POST）
interface BrowserProfileItem {
  profileId: string
  name: string
  description: string | null
  targetSites: string[]
  userAgent: string | null
  javaScriptEnabled: boolean
  status: string
  hasCookies: boolean
}

function BrowserProfilesSettings() {
  const [profiles, setProfiles] = useState<BrowserProfileItem[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState("")
  const [newSites, setNewSites] = useState("")
  const [error, setError] = useState<string | null>(null)
  // P0 修复：DELETE/PATCH 状态追踪（per-profile）
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  // P1 修复：高级选项折叠 + 字段消费（description / userAgent / cookieScopes / javaScriptEnabled）
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [newDescription, setNewDescription] = useState("")
  const [newUserAgent, setNewUserAgent] = useState("")
  const [newCookieScopes, setNewCookieScopes] = useState("")
  const [newJsEnabled, setNewJsEnabled] = useState(true)

  const fetchProfiles = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/browser/profiles", {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        setError(json.error ?? "加载失败")
      } else {
        setProfiles((json.data?.profiles ?? []) as BrowserProfileItem[])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    // 初始数据加载：异步获取浏览器画像列表，属于 effect 与外部系统同步的合理场景
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchProfiles()
  }, [])

  const handleCreate = async () => {
    if (!newName.trim()) {
      toast.error("请填写画像名称")
      return
    }
    setCreating(true)
    try {
      const targetSites = newSites
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      // P1 修复：cookieScopes 与 targetSites 解析规则一致（逗号/空格分隔）
      const cookieScopes = newCookieScopes
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const payload: Record<string, unknown> = {
        name: newName.trim(),
        targetSites,
        javaScriptEnabled: newJsEnabled,
      }
      // P1 修复：高级字段仅在用户填写时传入，避免覆盖后端默认值
      if (newDescription.trim()) payload.description = newDescription.trim()
      if (newUserAgent.trim()) payload.userAgent = newUserAgent.trim()
      if (cookieScopes.length > 0) payload.cookieScopes = cookieScopes

      const res = await fetchWithWorkspace("/api/browser/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        toast.error("创建失败", { description: json.error ?? `HTTP ${res.status}` })
      } else {
        toast.success(`已创建浏览器画像: ${newName.trim()}`)
        // 重置所有输入
        setNewName("")
        setNewSites("")
        setNewDescription("")
        setNewUserAgent("")
        setNewCookieScopes("")
        setNewJsEnabled(true)
        setShowAdvanced(false)
        await fetchProfiles()
      }
    } catch (err) {
      toast.error("创建失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setCreating(false)
    }
  }

  // P0 修复：删除 profile（带二次确认）
  const handleDelete = async (profile: BrowserProfileItem) => {
    const confirmed = window.confirm(
      `确定删除浏览器画像「${profile.name}」吗？\n\n` +
        `• 该操作不可撤销，会一并清除已加密的 Cookie 与历史会话记录\n` +
        `• 若有活跃 LiveBrowserSession 或被 SearchTask 引用，删除将被拒绝`,
    )
    if (!confirmed) return

    setDeletingId(profile.profileId)
    try {
      const res = await fetchWithWorkspace(
        `/api/browser/profiles/${encodeURIComponent(profile.profileId)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
        },
      )
      const json = await res.json()
      if (!res.ok || !json.success) {
        toast.error("删除失败", { description: json.error ?? `HTTP ${res.status}` })
      } else {
        toast.success(`已删除浏览器画像: ${profile.name}`)
        await fetchProfiles()
      }
    } catch (err) {
      toast.error("删除失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setDeletingId(null)
    }
  }

  // P0 修复：状态切换 active ↔ disabled（让 dispatch-core 的 status==="active" 校验生效）
  const handleToggleStatus = async (profile: BrowserProfileItem) => {
    const nextStatus = profile.status === "active" ? "disabled" : "active"
    setTogglingId(profile.profileId)
    try {
      const res = await fetchWithWorkspace(
        `/api/browser/profiles/${encodeURIComponent(profile.profileId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ status: nextStatus }),
        },
      )
      const json = await res.json()
      if (!res.ok || !json.success) {
        toast.error("状态切换失败", { description: json.error ?? `HTTP ${res.status}` })
      } else {
        toast.success(`画像「${profile.name}」已${nextStatus === "active" ? "启用" : "停用"}`)
        await fetchProfiles()
      }
    } catch (err) {
      toast.error("状态切换失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setTogglingId(null)
    }
  }

  return (
    <div className="max-w-3xl pb-10">
      <div className="mb-6 flex items-center gap-3">
        <div className="size-9 shrink-0 bg-primary/10 flex items-center justify-center rounded-lg">
          <Globe className="size-5 text-primary" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">浏览器画像</h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            管理用于 L3 实时浏览器接管的 BrowserProfile。当搜索引擎遇到 Cloudflare / captcha 拦截时，可由本地浏览器接管验证。
          </p>
        </div>
      </div>

      {/* 说明：何时需要 */}
      <div className="mb-6 bg-warning/5 border border-warning/20 rounded-lg px-4 py-3 flex items-start gap-2.5 text-xs text-warning">
        <AlertCircle className="size-3.5 mt-0.5 shrink-0" />
        <div className="space-y-1">
          <p>浏览器画像用于 L3 人工接管 —— 当 chat 输入框旁的「实时浏览器」按钮提示需要画像时，需在此创建至少一个 active 画像。</p>
          <p>Cookie 加密、代理池、自动轮换等高级配置可后续扩展；当前已支持基础字段：targetSites / User-Agent / Cookie 作用域 / JS 开关。</p>
        </div>
      </div>

      {/* 创建表单 */}
      <div className="bg-card border border-border rounded-2xl p-5 mb-6 space-y-3">
        <h3 className="text-sm font-semibold text-foreground">创建新画像</h3>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">画像名称 <span className="text-danger">*</span></label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例：default / github-research / perplexity-pro"
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">目标站点（逗号分隔，可选）</label>
            <input
              type="text"
              value={newSites}
              onChange={(e) => setNewSites(e.target.value)}
              placeholder="github.com, www.perplexity.ai"
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
        </div>

        {/* P1 修复：高级选项折叠区（description / userAgent / cookieScopes / javaScriptEnabled） */}
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors pt-1"
          aria-expanded={showAdvanced}
        >
          <ChevronDown className={cn("size-3 transition-transform", showAdvanced && "rotate-180")} />
          {showAdvanced ? "收起高级选项" : "展开高级选项"}
        </button>
        {showAdvanced && (
          <div className="space-y-3 pt-1 border-t border-border/60 mt-1">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">描述（可选）</label>
              <input
                type="text"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="例：用于 GitHub 私有仓库抓取的画像"
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">User-Agent（可选）</label>
                <input
                  type="text"
                  value={newUserAgent}
                  onChange={(e) => setNewUserAgent(e.target.value)}
                  placeholder="留空使用默认 UA"
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">Cookie 作用域（逗号分隔，可选）</label>
                <input
                  type="text"
                  value={newCookieScopes}
                  onChange={(e) => setNewCookieScopes(e.target.value)}
                  placeholder="github.com, .perplexity.ai"
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={newJsEnabled}
                onChange={(e) => setNewJsEnabled(e.target.checked)}
                className="size-3.5 rounded border-border"
              />
              启用 JavaScript（建议开启，多数站点需要 JS 才能渲染）
            </label>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleCreate}
            disabled={creating || !newName.trim()}
            data-testid="browser-profile-create-btn"
            className="flex items-center gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {creating ? "创建中…" : "创建画像"}
          </button>
        </div>
      </div>

      {/* 列表 */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-border flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">
            已创建画像（{profiles.length}）
          </h3>
          <button
            type="button"
            onClick={() => void fetchProfiles()}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            刷新
          </button>
        </div>
        {loading ? (
          <div className="p-8 text-sm text-muted-foreground text-center">加载中…</div>
        ) : error ? (
          <div className="p-5 text-sm text-danger">{error}</div>
        ) : profiles.length === 0 ? (
          <div className="p-8 text-sm text-muted-foreground text-center">
            尚未创建任何画像。请使用上方表单创建。
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {profiles.map((p) => (
              <li key={p.profileId} className="px-5 py-3 flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-medium text-foreground truncate">
                      {p.name}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] px-1.5 py-0.5 rounded border",
                        p.status === "active"
                          ? "bg-success/10 text-success border-success/20"
                          : "bg-muted text-muted-foreground border-border",
                      )}
                    >
                      {p.status}
                    </span>
                    {p.hasCookies && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded border bg-accent text-muted-foreground border-border">
                        含 Cookie
                      </span>
                    )}
                  </div>
                  {p.description && (
                    <p className="text-xs text-muted-foreground mb-1">{p.description}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5 text-[10px] text-muted-foreground">
                    <span className="font-mono">{p.profileId}</span>
                    {p.targetSites.length > 0 && (
                      <>
                        <span>·</span>
                        <span>{p.targetSites.join(", ")}</span>
                      </>
                    )}
                    {p.userAgent && (
                      <>
                        <span>·</span>
                        <span className="truncate max-w-md">{p.userAgent}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-1">
                  {/* P0 修复：状态切换 active ↔ disabled */}
                  <button
                    type="button"
                    onClick={() => void handleToggleStatus(p)}
                    disabled={togglingId === p.profileId}
                    title={p.status === "active" ? "停用画像" : "启用画像"}
                    aria-label={p.status === "active" ? "停用画像" : "启用画像"}
                    data-testid={`browser-profile-toggle-${p.profileId}`}
                    className="p-2 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-wait"
                  >
                    {togglingId === p.profileId ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : p.status === "active" ? (
                      <PowerOff className="size-4" />
                    ) : (
                      <Power className="size-4" />
                    )}
                  </button>
                  {/* P0 修复：删除（带二次确认 + 活跃 session / SearchTask 引用拦截） */}
                  <button
                    type="button"
                    onClick={() => void handleDelete(p)}
                    disabled={deletingId === p.profileId}
                    title="删除画像"
                    aria-label="删除画像"
                    data-testid={`browser-profile-delete-${p.profileId}`}
                    className="p-2 text-muted-foreground hover:text-danger transition-colors disabled:opacity-50 disabled:cursor-wait"
                  >
                    {deletingId === p.profileId ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Trash2 className="size-4" />
                    )}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function SettingsPageContent() {
  const searchParams = useSearchParams();
  const section = searchParams.get("section") || "company";

  const renderContent = () => {
    switch (section) {
      case "connectors":
        return <ConnectorsSettings />;
      // P0-4（2026-07-24）：model-routing 已合并至 /settings/models 独立页面
      case "company":
        return <CompanySettings />;
      case "audit":
        return <AuditSettings />;
      // SEARCH-P2-#101：浏览器画像管理（与 layout.tsx 侧边导航配套）
      case "browser-profiles":
        return <BrowserProfilesSettings />;
      case "brand":
        return <BrandSettings />;
      case "billing":
        return <BillingSettings />;
      default:
        return (
          <div className="flex h-full items-center justify-center py-20">
            <EmptyState
              icon={Settings}
              title="暂未实现"
              description="该模块暂未在基础版中实现"
            />
          </div>
        );
    }
  };

  return (
    <div className="w-full">
      {renderContent()}
    </div>
  );
}

export default function SettingsPage() {
  return (
    <PageTransition>
      <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">加载中…</div>}>
        <SettingsPageContent />
      </Suspense>
    </PageTransition>
  );
}
