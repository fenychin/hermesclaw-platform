/**
 * SimpleCreateDialog — 自动化创建弹窗（v3.00.25）
 *
 * 严格对照 Figure 2 重构：
 *   - 标题：模板图标 + 名称输入（单行）
 *   - 触发器：频率 chips + 时间选择
 *   - 指令：多行文本区（口语化 AI 提示）
 *   - 连接器 / 技能：与智慧大脑打通的选择器（/api/brain/connectors、/api/brain/skills），
 *     挂载项随指令写入 description，执行时进入 cron 任务 LLM 上下文
 *   - 通知：已连接渠道的多选 chips（点未连接的 chip 自动唤起 NotificationAuthDialog）；
 *     邮件渠道免连接直选（后端自动回退 workspace OWNER 邮箱）
 *   - 底部：取消 / 保存
 *
 * 设计原则（UI 简化要求 + 自动化「新准快」定位）：
 *   - 几乎所有配置都"选"出来：频率、通知都是 chips/单选
 *   - v3.00.25 移除「快速 / 深度」速度切换：自动化任务以新准快为目标，
 *     统一走快速执行链（research-service → 多引擎检索 → LLM 合成），不留深度定制入口
 *   - 唯一需要键盘输入：名称（默认带模板标题）和指令（默认带模板 instructionPrompt）
 *   - 文本提示偏口语：按钮文案"存好"而不是"创建"
 */
"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Plus,
  Sparkles,
  Sun,
  Crosshair,
  Megaphone,
  TrendingUp,
  Newspaper,
  ShieldCheck,
  Bug,
  FileCheck,
  GitCommitHorizontal,
  Bot,
  Timer,
  Bell,
  Check,
  Loader2,
  AlertCircle,
  ExternalLink,
  Mail,
  MessageSquare,
  Webhook,
  Globe,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  NotificationAuthDialog,
  type NotificationChannelType,
} from "./notification-auth-dialog";

const ICON_MAP: Record<string, LucideIcon> = {
  Sun,
  Crosshair,
  Megaphone,
  TrendingUp,
  Newspaper,
  ShieldCheck,
  Bug,
  FileCheck,
  GitCommitHorizontal,
  Bot,
  Sparkles,
  Timer,
};

const FREQUENCY_OPTIONS = [
  { value: "daily", label: "每天", cron: (h: number, m: number) => `${m} ${h} * * *` },
  { value: "weekdays", label: "工作日", cron: (h: number, m: number) => `${m} ${h} * * 1-5` },
  { value: "weekly", label: "每周", cron: (h: number, m: number) => `${m} ${h} * * 1` },
  { value: "monthly", label: "每月", cron: (h: number, m: number) => `${m} ${h} 1 * *` },
] as const;

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => i);
const MINUTE_OPTIONS = [0, 15, 30, 45];

/**
 * 剥离历史保存时追加的挂载标注行（【挂载连接器】/【挂载技能】），
 * 编辑时还原纯指令文本，避免反复编辑导致标注行重复累积（与后端 user-cron-runner 同款语义）。
 */
function stripMountLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*【挂载(连接器|技能)】/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface ChannelChip {
  type: NotificationChannelType;
  name: string;
  icon: LucideIcon;
  connected: boolean;
  /**
   * 是否需要先连接才能勾选。
   * 邮件免连接直选：执行面分发自动回退 workspace OWNER 邮箱，
   * 无需用户先走一遍授权流程（简化多余 IM/邮件配置）。
   */
  requiresAuth: boolean;
}

/** 智慧大脑连接器 / 技能选择器条目（v3.44.11-dev 打通 /brain 库存） */
interface PickerItem {
  id: string;
  name: string;
  description?: string | null;
}

export interface SimpleCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  template: {
    id: string;
    title: string;
    description: string;
    icon: string;
    defaultCron: string;
    instructionPrompt: string;
    brandKeywordsPlaceholder: string | null;
    notifyChannelsDefault: NotificationChannelType[];
  } | null;
  /** 编辑模式：传入已有 schedule */
  editScheduleId?: string | null;
  initialValues?: {
    name: string;
    cron: string;
    description: string;
    notifyChannels?: NotificationChannelType[];
  };
  onSuccess?: () => void;
}

export function SimpleCreateDialog({
  open,
  onOpenChange,
  template,
  editScheduleId,
  initialValues,
  onSuccess,
}: SimpleCreateDialogProps) {
  const isEditMode = !!editScheduleId;
  const Icon = template ? ICON_MAP[template.icon] ?? Sparkles : Sparkles;

  // 表单状态（指令即存储约定中的 description，无独立描述字段）
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [brandKeywords, setBrandKeywords] = useState("");
  const [frequency, setFrequency] = useState<typeof FREQUENCY_OPTIONS[number]["value"]>("daily");
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [notifyChannels, setNotifyChannels] = useState<NotificationChannelType[]>([]);
  // 智慧大脑挂载（连接器 / 技能）
  const [pickerOpen, setPickerOpen] = useState<"connector" | "skill" | null>(null);
  const [attachedConnectors, setAttachedConnectors] = useState<PickerItem[]>([]);
  const [attachedSkills, setAttachedSkills] = useState<PickerItem[]>([]);

  // UI 状态
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authChannel, setAuthChannel] = useState<NotificationChannelType | null>(null);

  // 拉取当前通知渠道连接状态
  const { data: channelData, refetch: refetchChannels } = useQuery<{
    channels: {
      type: NotificationChannelType;
      status: string;
      displayName?: string;
      email?: string;
      webhookUrl?: string;
      channelTarget?: string;
      externalId?: string;
    }[];
  }>({
    queryKey: ["notification-channels", "list"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/notification-channels");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return { channels: body.data?.channels ?? [] };
    },
    enabled: open,
  });

  // 智慧大脑连接器库（/brain/connectors 同源管道）
  const { data: brainConnectors } = useQuery<PickerItem[]>({
    queryKey: ["brain-connectors", "schedule-picker"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/brain/connectors");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const list = (body.data?.connectors ?? []) as {
        id: string;
        name: string;
        description?: string | null;
      }[];
      return list.map((c) => ({ id: c.id, name: c.name, description: c.description ?? null }));
    },
    enabled: open,
    staleTime: 60_000,
  });

  // 智慧大脑技能库（/brain/skills 同源管道）
  const { data: brainSkills } = useQuery<PickerItem[]>({
    queryKey: ["brain-skills", "schedule-picker"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/brain/skills?pageSize=100");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const list = (body.data?.skills ?? []) as {
        id: string;
        name: string;
        description?: string | null;
      }[];
      return list.map((s) => ({ id: s.id, name: s.name, description: s.description ?? null }));
    },
    enabled: open,
    staleTime: 60_000,
  });

  // 初始化表单（弹窗 open / template / initialValues 变化时重置表单字段）
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return;
    setPickerOpen(null);
    setAttachedConnectors([]);
    setAttachedSkills([]);
    if (initialValues) {
      // 编辑模式：已保存的指令回填进指令框（存储约定：description 即指令文本），
      // 剥离历史挂载标注行，避免反复编辑导致标注行重复累积
      const savedInstruction = stripMountLines(initialValues.description);
      setName(initialValues.name);
      setInstruction(savedInstruction);
      // 解析 cron → frequency + hour + minute
      const parts = initialValues.cron.trim().split(/\s+/);
      if (parts.length >= 2) {
        const m = parseInt(parts[0], 10);
        const h = parseInt(parts[1], 10);
        if (!isNaN(m)) setMinute(m);
        if (!isNaN(h)) setHour(h);
        if (parts[4] === "1-5") setFrequency("weekdays");
        else if (parts[4] === "1") setFrequency("weekly");
        else if (parts[2] !== "*") setFrequency("monthly");
        else setFrequency("daily");
      }
      if (initialValues.notifyChannels) {
        setNotifyChannels(initialValues.notifyChannels);
      }
    } else if (template) {
      // 新建模式：默认值
      setName(template.title);
      setInstruction(template.instructionPrompt);
      setBrandKeywords("");
      // 解析模板 defaultCron
      const parts = template.defaultCron.trim().split(/\s+/);
      if (parts.length >= 2) {
        const m = parseInt(parts[0], 10);
        const h = parseInt(parts[1], 10);
        if (!isNaN(m)) setMinute(m);
        if (!isNaN(h)) setHour(h);
        if (parts[4] === "1-5") setFrequency("weekdays");
        else if (parts[4] === "1") setFrequency("weekly");
        else if (parts[2] !== "*") setFrequency("monthly");
        else setFrequency("daily");
      }
      // 默认通知渠道 = 模板默认 + 仅保留已连接的
      setNotifyChannels(template.notifyChannelsDefault);
    }
    setError(null);
  }, [open, template, initialValues]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // 当 channel 连接状态变化时，自动剔除已断开的渠道（邮件免连接直选，不参与剔除）
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!channelData) return;
    const connectedSet = new Set(
      channelData.channels.filter((c) => c.status === "connected").map((c) => c.type),
    );
    setNotifyChannels((prev) => prev.filter((t) => t === "email" || connectedSet.has(t)));
  }, [channelData]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // 渠道 chip 列表（邮件免连接直选，IM/Webhook 需先连接）
  const channelChips: ChannelChip[] = useMemo(() => {
    const all: ChannelChip[] = [
      { type: "email", name: "邮件", icon: Mail, connected: false, requiresAuth: false },
      { type: "webhook", name: "Webhook", icon: Webhook, connected: false, requiresAuth: true },
      { type: "feishu", name: "飞书", icon: MessageSquare, connected: false, requiresAuth: true },
      { type: "wecom", name: "微信", icon: MessageSquare, connected: false, requiresAuth: true },
      { type: "openclaw", name: "海外 IM", icon: Globe, connected: false, requiresAuth: true },
    ];
    const map = new Map(channelData?.channels?.map((c) => [c.type, c.status]) ?? []);
    for (const chip of all) {
      chip.connected = map.get(chip.type) === "connected";
    }
    return all;
  }, [channelData]);

  const cron = useMemo(() => {
    const opt = FREQUENCY_OPTIONS.find((o) => o.value === frequency)!;
    return opt.cron(hour, minute);
  }, [frequency, hour, minute]);

  const handleSave = async () => {
    if (!name.trim()) {
      setError("给这个任务起个名字");
      return;
    }
    if (!instruction.trim()) {
      setError("简单说说你想让 AI 做什么");
      return;
    }
    if (template?.brandKeywordsPlaceholder && !brandKeywords.trim()) {
      setError("填一下关键词");
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        cronExpression: cron,
        confirm: true,
      };
      if (template) {
        body.templateId = template.id;
      }
      if (brandKeywords.trim()) {
        body.brandKeywords = brandKeywords.trim();
      }
      // v3.00.25：通知通道始终回传（含空数组 = 用户显式不要任何通知）。
      // 旧逻辑空数组不回传，后端兜底默认 ["email"]，与 UI 展示的「全不选」脱节。
      body.notifyChannels = notifyChannels;
      // 把指令 prompt 存到 description（让 user-cron-runner 拿到完整指令）
      // 挂载的智慧大脑连接器 / 技能以标注行追加，执行时随任务描述一起进入 LLM 上下文
      const mountLines: string[] = [];
      if (attachedConnectors.length > 0) {
        mountLines.push(`【挂载连接器】${attachedConnectors.map((c) => c.name).join("、")}`);
      }
      if (attachedSkills.length > 0) {
        mountLines.push(`【挂载技能】${attachedSkills.map((s) => s.name).join("、")}`);
      }
      body.description =
        mountLines.length > 0
          ? `${instruction.trim()}\n\n${mountLines.join("\n")}`
          : instruction.trim();

      let res: Response;
      if (isEditMode) {
        res = await fetchWithWorkspace(`/api/schedules/${editScheduleId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } else {
        res = await fetchWithWorkspace("/api/schedules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      }
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message ?? `HTTP ${res.status}`);
      }
      onSuccess?.();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          className="grid-cols-1 sm:max-w-md max-h-[90vh] overflow-y-auto"
        >
          <DialogHeader>
            <div className="flex items-center justify-between">
              <DialogTitle className="flex items-center gap-2">
                <span className="inline-flex items-center justify-center size-7 rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-4" />
                </span>
                {isEditMode ? "改一改" : "新建自动化"}
              </DialogTitle>
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="text-muted-foreground hover:text-foreground transition-colors p-1 -mr-1"
                aria-label="关闭"
              >
                <X className="size-4" />
              </button>
            </div>
            <DialogDescription className="sr-only">创建或编辑定时任务</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* 任务名称（单行） */}
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center size-9 rounded-md bg-muted/40 shrink-0">
                <Icon className="size-4 text-muted-foreground" />
              </span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="给这个任务起个名字"
                className="flex-1"
              />
            </div>

            {/* 触发器 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
                  触发器
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-card p-1.5">
                <div className="inline-flex shrink-0 items-center text-xs text-muted-foreground">
                  <Timer className="size-3" />
                </div>
                {FREQUENCY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setFrequency(opt.value)}
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-xs transition-colors",
                      frequency === opt.value
                        ? "bg-primary text-primary-foreground"
                        : "hover:bg-accent/40 text-muted-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
                <span className="shrink-0 text-xs text-muted-foreground">于</span>
                <select
                  value={hour}
                  onChange={(e) => setHour(parseInt(e.target.value, 10))}
                  className="h-7 w-[3.6rem] shrink-0 rounded-md border border-border bg-background px-1 text-xs"
                  aria-label="小时"
                >
                  {HOUR_OPTIONS.map((h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, "0")} 时
                    </option>
                  ))}
                </select>
                <select
                  value={minute}
                  onChange={(e) => setMinute(parseInt(e.target.value, 10))}
                  className="h-7 w-[3.2rem] shrink-0 rounded-md border border-border bg-background px-1 text-xs"
                  aria-label="分钟"
                >
                  {MINUTE_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {String(m).padStart(2, "0")} 分
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[10px] text-muted-foreground">
                将会按 <code className="font-mono bg-muted/30 px-1 py-0.5 rounded">{cron}</code> 触发
              </p>
            </div>

            {/* 指令：统一 LLM 对话卡片（输入区 + 连接器/技能/模型工具条） */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
                指令（让 AI 做什么）
              </label>
              <div className="rounded-lg border border-border bg-background focus-within:ring-1 focus-within:ring-primary/50">
                <textarea
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="简单说说你想让 AI 做什么…"
                  rows={5}
                  className="w-full bg-transparent px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none resize-none"
                />
                <div className="flex items-center gap-2 flex-wrap border-t border-border bg-card/50 px-2 py-1.5 rounded-b-lg">
                  {/* 连接器选择器（打通 /brain/connectors 库存） */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() =>
                        setPickerOpen((prev) => (prev === "connector" ? null : "connector"))
                      }
                      className={cn(
                        "inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed text-xs transition-colors",
                        attachedConnectors.length > 0
                          ? "border-primary/50 text-primary"
                          : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
                      )}
                    >
                      <Plus className="size-3" />
                      连接器 {attachedConnectors.length}
                    </button>
                    {pickerOpen === "connector" && (
                      <AttachPickerPanel
                        items={brainConnectors ?? []}
                        selected={attachedConnectors}
                        loading={brainConnectors === undefined}
                        emptyText="暂无可用连接器"
                        manageHref="/brain/connectors"
                        manageLabel="去智慧大脑管理连接器"
                        onToggle={(item) =>
                          setAttachedConnectors((prev) =>
                            prev.some((x) => x.id === item.id)
                              ? prev.filter((x) => x.id !== item.id)
                              : [...prev, item],
                          )
                        }
                        onClose={() => setPickerOpen(null)}
                      />
                    )}
                  </div>
                  {/* 技能选择器（打通 /brain/skills 库存） */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setPickerOpen((prev) => (prev === "skill" ? null : "skill"))}
                      className={cn(
                        "inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed text-xs transition-colors",
                        attachedSkills.length > 0
                          ? "border-primary/50 text-primary"
                          : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
                      )}
                    >
                      <Plus className="size-3" />
                      技能 {attachedSkills.length}
                    </button>
                    {pickerOpen === "skill" && (
                      <AttachPickerPanel
                        items={brainSkills ?? []}
                        selected={attachedSkills}
                        loading={brainSkills === undefined}
                        emptyText="暂无可用技能"
                        manageHref="/brain/skills"
                        manageLabel="去智慧大脑管理技能"
                        onToggle={(item) =>
                          setAttachedSkills((prev) =>
                            prev.some((x) => x.id === item.id)
                              ? prev.filter((x) => x.id !== item.id)
                              : [...prev, item],
                          )
                        }
                        onClose={() => setPickerOpen(null)}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 品牌关键词（仅模板需要时） */}
            {template?.brandKeywordsPlaceholder && (
              <div className="space-y-1.5">
                <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
                  关键词
                </label>
                <Input
                  value={brandKeywords}
                  onChange={(e) => setBrandKeywords(e.target.value)}
                  placeholder={template.brandKeywordsPlaceholder}
                />
              </div>
            )}

            {/* 通知 */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <Bell className="size-3" /> 通知（结果发到哪）
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {channelChips.map((chip) => {
                  const checked = notifyChannels.includes(chip.type);
                  const ChipIcon = chip.icon;
                  // 邮件免连接直选（后端回退 OWNER 邮箱）；其余渠道未连接时点击唤起授权
                  const selectable = !chip.requiresAuth || chip.connected;
                  return (
                    <button
                      key={chip.type}
                      type="button"
                      onClick={() => {
                        if (!selectable) {
                          setAuthChannel(chip.type);
                          return;
                        }
                        if (checked) {
                          setNotifyChannels((prev) => prev.filter((t) => t !== chip.type));
                        } else {
                          setNotifyChannels((prev) => [...prev, chip.type]);
                        }
                      }}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs transition-colors",
                        checked && selectable && "border-primary bg-primary/5 text-primary",
                        !checked && selectable && "border-border text-muted-foreground hover:bg-accent/40",
                        !selectable && "border-dashed border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
                      )}
                      title={
                        !selectable
                          ? "点击连接后即可通知"
                          : chip.type === "email" && !chip.connected
                            ? "默认发到 workspace 管理员邮箱，也可连接指定邮箱"
                            : checked
                              ? "已选，再点一下取消"
                              : "点一下加进去"
                      }
                    >
                      {checked && selectable && <Check className="size-3" />}
                      <ChipIcon className="size-3" />
                      {chip.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
                <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
                <p className="text-xs text-danger">{error}</p>
              </div>
            )}
          </div>

          <div className="-mx-5 -mb-5 mt-2 flex items-center justify-end gap-2 rounded-b-lg border-t border-border p-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleSave}
              disabled={isSaving}
            >
              {isSaving ? (
                <>
                  <Loader2 className="size-3 animate-spin" />
                  存好中…
                </>
              ) : (
                <>{isEditMode ? "存好" : "存好"}</>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* IM / email 授权弹窗（点击未连接 chip 时唤起） */}
      <NotificationAuthDialog
        open={authChannel !== null}
        channel={authChannel}
        currentStatus={
          authChannel
            ? (channelData?.channels?.find((c) => c.type === authChannel)?.status as
                | "disconnected"
                | "pending"
                | "connected"
                | undefined)
            : undefined
        }
        currentBinding={channelData?.channels?.find((c) => c.type === authChannel) ?? null}
        onOpenChange={(o) => !o && setAuthChannel(null)}
        onConnected={() => {
          refetchChannels();
          // 授权成功后自动选上该渠道
          if (authChannel) {
            setNotifyChannels((prev) =>
              prev.includes(authChannel) ? prev : [...prev, authChannel],
            );
          }
          setAuthChannel(null);
        }}
      />
    </>
  );
}

/**
 * AttachPickerPanel — 连接器 / 技能挂载选择浮层
 *
 * 数据源与智慧大脑同源（/api/brain/connectors、/api/brain/skills），
 * 底部提供跳转 /brain 管理页入口，实现「自动化弹窗 ↔ 智慧大脑」打通。
 */
function AttachPickerPanel({
  items,
  selected,
  loading,
  emptyText,
  manageHref,
  manageLabel,
  onToggle,
  onClose,
}: {
  items: PickerItem[];
  selected: PickerItem[];
  loading: boolean;
  emptyText: string;
  manageHref: string;
  manageLabel: string;
  onToggle: (item: PickerItem) => void;
  onClose: () => void;
}) {
  const selectedIds = new Set(selected.map((s) => s.id));
  return (
    <>
      {/* 点击外部关闭 */}
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className="absolute bottom-full left-0 z-50 mb-1.5 w-64 rounded-lg border border-border bg-popover shadow-lg">
        <div className="max-h-48 overflow-y-auto p-1">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              正在从智慧大脑读取…
            </div>
          ) : items.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">{emptyText}</p>
          ) : (
            items.map((item) => {
              const checked = selectedIds.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onToggle(item)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
                    checked ? "bg-primary/10" : "hover:bg-accent/40",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded border",
                      checked ? "border-primary bg-primary text-primary-foreground" : "border-border",
                    )}
                  >
                    {checked && <Check className="size-2.5" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs text-foreground">{item.name}</span>
                    {item.description && (
                      <span className="block truncate text-[10px] text-muted-foreground">
                        {item.description}
                      </span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <Link
          href={manageHref}
          onClick={onClose}
          className="flex items-center gap-1 border-t border-border px-2 py-1.5 text-[11px] text-muted-foreground hover:text-primary transition-colors"
        >
          <ExternalLink className="size-3" />
          {manageLabel}
        </Link>
      </div>
    </>
  );
}
