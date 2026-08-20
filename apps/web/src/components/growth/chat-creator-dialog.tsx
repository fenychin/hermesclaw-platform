"use client";

/**
 * 对话模式聚合创作对话框（对话即交付 · 类别/Agent 感知）
 *
 * v3（P1 三 Agent live）：
 * - promo-video：内联区必填「商品链接」（无授权声明要求，自有商品），textarea 输入促销补充
 * - digital-human：输入框上方数字人形象 chips（预设库，配置即路由）
 * - image-gen：底边栏「张数」档替代「时长」（imageCountTiers），免授权直发
 * - viral-replica：授权声明 + 参考链接（原逻辑）+ 深度模式入口
 *
 * v2 架构：工作台总入口，视频/图像两类别；模型下拉按类别过滤；
 * 「+ 参考内容」方形虚线框：静态倾斜 15°，悬停归正。
 */
import { useState, useRef, useCallback } from "react";
import { cn } from "@/lib/utils";
import {
  Plus, Wand2, Sparkles, Zap, Check, Send, Link2, Film, Image as ImageIcon, Mic,
  FileCheck, X, Layers, Clock,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  modelsForCategory,
  type FactoryConstInfo,
  type FactoryAgentMeta,
  type FactoryCategory,
} from "@/lib/growth/factory-const-info";
import type { FactoryProfiles } from "@/hooks/use-content-factory";

export interface FactoryTask {
  referenceUrl: string;
  videoUpload: string;
  referenceImage: string;
  voiceSample: string;
  licenseNote: string;
  hasVoice: boolean;
}

/** 数字人形象预设（客户端轻量副本：与 avatar-service AVATAR_PRESETS 同源，API 可刷新） */
export interface AvatarChip {
  id: string;
  name: string;
  style: string;
  pace: string;
  scenes: string[];
}

export interface ChatCreatorDialogProps {
  intent: string;
  setIntent: (v: string) => void;
  factory: FactoryTask;
  setFactory: (v: FactoryTask | ((prev: FactoryTask) => FactoryTask)) => void;
  cfgInfo: FactoryConstInfo;
  /** 当前创作类别：决定模型清单与底边栏配置项 */
  category: FactoryCategory;
  /** 当前 Agent（决定 placeholder 与提交行为） */
  agent: FactoryAgentMeta;
  model: string;
  setModel: (v: string) => void;
  imageModel: string;
  setImageModel: (v: string) => void;
  duration: number;
  setDuration: (v: number) => void;
  /** 图像生成候选张数（image-gen） */
  imageCount: number;
  setImageCount: (v: number) => void;
  resolution: string;
  setResolution: (v: string) => void;
  aspectRatio: string;
  setAspectRatio: (v: string) => void;
  style: string;
  setStyle: (v: string) => void;
  locale: string;
  setLocale: (v: string) => void;
  /** 提交创作意图；override 用于内联确认区（授权/商品链接）显式传值，
   *  避免 setTimeout 闭包捕获 setFactory 之前的旧 state（陈旧闭包缺陷修复） */
  submitIntent: (override?: { referenceUrl?: string; licenseNote?: string }) => void;
  busy: boolean;
  profiles: FactoryProfiles | null;
  /** 数字人形象（digital-human）：预设库与当前选择 */
  avatars?: AvatarChip[];
  avatarId?: string;
  setAvatarId?: (v: string) => void;
  /** 爆款复刻深度模式入口（3 步向导 + 批量生产）；仅 live 视频 Agent 显示 */
  onOpenWizard?: () => void;
}

const MODEL_ICON: Record<string, React.ReactNode> = {
  "Seedance 2.5": <Sparkles className="size-4 text-cyan-400" />,
  "Seedance 2.0": <Sparkles className="size-4 text-cyan-400" />,
  "MinMax H3": <Zap className="size-4 text-emerald-400" />,
  "Kling V3": <Zap className="size-4 text-amber-400" />,
  "Veo 3.1": <Layers className="size-4 text-blue-400" />,
  "GPT Image 2": <ImageIcon className="size-4 text-emerald-400" />,
  "Nano Banana 2": <ImageIcon className="size-4 text-amber-400" />,
  "Seedream-5.0-pro": <ImageIcon className="size-4 text-purple-400" />,
};

const REFERENCE_MODES = [
  { value: "all", label: "全能参考", desc: "参考内容影响脚本、分镜与配音" },
  { value: "first-last", label: "首尾帧", desc: "仅约束视频首帧与尾帧构图" },
];

export function ChatCreatorDialog({
  intent, setIntent, factory, setFactory,
  cfgInfo, category, agent,
  model, setModel, imageModel, setImageModel,
  duration, setDuration, imageCount, setImageCount,
  resolution, setResolution, aspectRatio, setAspectRatio,
  style, setStyle, locale, setLocale,
  submitIntent, busy, profiles, onOpenWizard,
  avatars, avatarId, setAvatarId,
}: ChatCreatorDialogProps) {
  const [referenceMode, setReferenceMode] = useState("all");
  const [attachments, setAttachments] = useState<{ video?: File; image?: File; voice?: File }>({});
  const [authOpen, setAuthOpen] = useState(false);
  const [licenseDraft, setLicenseDraft] = useState("");
  const [referenceUrlDraft, setReferenceUrlDraft] = useState("");
  /** planned Agent 提交提示（内联，不弹窗） */
  const [plannedNotice, setPlannedNotice] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const isVideo = category === "video";
  /** Agent 分支标记（v3） */
  const isPromo = agent.id === "promo-video";
  const isAvatar = agent.id === "digital-human";
  const isImageGen = agent.id === "image-gen";
  const modelList = modelsForCategory(cfgInfo, category);
  const defaults = isVideo ? cfgInfo.defaults.model : cfgInfo.defaults.imageModel;
  const currentModel = isVideo ? model : imageModel;
  const setCurrentModel = isVideo ? setModel : setImageModel;

  const effModel = modelList.some((o) => o.value === currentModel) ? currentModel : defaults;
  const effDuration = cfgInfo.durationTiers.some((o) => o.value === duration) ? duration : cfgInfo.defaults.duration;
  const effImageCount = cfgInfo.imageCountTiers.some((o) => o.value === imageCount) ? imageCount : cfgInfo.defaults.imageCount;
  const effResolution = cfgInfo.resolutions.some((o) => o.value === resolution) ? resolution : cfgInfo.defaults.resolution;
  const effAspectRatio = cfgInfo.aspectRatios.some((o) => o.value === aspectRatio) ? aspectRatio : cfgInfo.defaults.aspectRatio;
  const effStyle = cfgInfo.styles.some((o) => o.value === style) ? style : cfgInfo.defaults.style;
  const effLocale = cfgInfo.locales.some((o) => o.value === locale) ? locale : cfgInfo.defaults.locale;

  const modelOption = modelList.find((o) => o.value === effModel)!;
  const durationOption = cfgInfo.durationTiers.find((t) => t.value === effDuration)!;
  const imageCountOption = cfgInfo.imageCountTiers.find((t) => t.value === effImageCount)!;
  const resolutionOption = cfgInfo.resolutions.find((o) => o.value === effResolution)!;
  const aspectOption = cfgInfo.aspectRatios.find((o) => o.value === effAspectRatio)!;

  const enhancePrompt = useCallback(() => {
    if (!intent.trim()) return;
    const suffix = "\n\n【优化方向】：强钩子开场 + 数据冲击 + 清晰 CTA，目标时长内完成种草闭环。";
    if (!intent.includes("【优化方向】")) setIntent(intent.trim() + suffix);
  }, [intent, setIntent]);

  const handleFile = (key: "video" | "image" | "voice", file: File) => {
    setAttachments((prev) => ({ ...prev, [key]: file }));
    setFactory((prev) => ({
      ...prev,
      [key === "video" ? "videoUpload" : key === "image" ? "referenceImage" : "voiceSample"]: file.name,
      hasVoice: key === "voice" ? true : prev.hasVoice,
    }));
  };

  const onFilePicked = (file?: File) => {
    if (!file) return;
    if (file.type.startsWith("video/")) handleFile("video", file);
    else if (file.type.startsWith("image/")) handleFile("image", file);
    else if (file.type.startsWith("audio/")) handleFile("voice", file);
  };

  const clearFile = (key: "video" | "image" | "voice") => {
    setAttachments((prev) => ({ ...prev, [key]: undefined }));
    setFactory((prev) => ({
      ...prev,
      [key === "video" ? "videoUpload" : key === "image" ? "referenceImage" : "voiceSample"]: "",
      hasVoice: key === "voice" ? false : prev.hasVoice,
    }));
  };

  /** 内联区确认提交：viral/digital-human 需授权声明；promo 仅需商品链接。
   *  修复：确认值通过 override 显式传给 submitIntent——setFactory 是异步 setState，
   *  setTimeout 回调持有旧渲染帧闭包，读不到刚写入的 referenceUrl/licenseNote。 */
  const confirmAndSubmit = () => {
    if (isPromo) {
      const url = referenceUrlDraft.trim();
      if (!url) return;
      setFactory((prev) => ({ ...prev, referenceUrl: url, licenseNote: "自有商品推广" }));
      setAuthOpen(false);
      setTimeout(() => submitIntent({ referenceUrl: url, licenseNote: "自有商品推广" }), 0);
      return;
    }
    const note = licenseDraft.trim();
    if (!note) return;
    const url = referenceUrlDraft.trim();
    setFactory((prev) => ({
      ...prev,
      licenseNote: note,
      referenceUrl: url,
    }));
    setAuthOpen(false);
    setTimeout(() => submitIntent({ referenceUrl: url, licenseNote: note }), 0);
  };

  const startFlow = () => {
    if (!intent.trim() || busy) return;
    // planned Agent：内联提示即将上线（对话即交付，不弹窗；v3 全 live 后仅兜底）
    if (agent.status !== "live") {
      setPlannedNotice(true);
      return;
    }
    // image-gen：原创生成免授权，直发
    if (isImageGen) {
      submitIntent();
      return;
    }
    // promo-video：必填商品链接（内联区确认，非弹窗）
    if (isPromo) {
      setReferenceUrlDraft(factory.referenceUrl);
      setAuthOpen(true);
      return;
    }
    // viral-replica / digital-human：授权声明确认
    if (factory.licenseNote.trim()) {
      submitIntent();
    } else {
      setLicenseDraft(factory.licenseNote);
      setReferenceUrlDraft(factory.referenceUrl);
      setAuthOpen(true);
    }
  };

  const disabled = !intent.trim() || busy;

  return (
    <div className="w-full rounded-2xl bg-card/90 p-1.5 shadow-sm backdrop-blur-sm">
      <div className="relative rounded-xl bg-background/80 px-5 pb-3.5 pt-4">
        {/* 输入区：左 + 参考内容 / 中 输入 / 右 AI 优化 */}
        <div className="flex items-start gap-3.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="点击本地上传视频 / 参考图 / 声音样本"
            className="flex size-14 shrink-0 rotate-[15deg] flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-border/70 bg-card/80 text-[10px] text-muted-foreground transition-transform duration-300 ease-out hover:rotate-0 hover:border-brand/50 hover:text-foreground"
          >
            <Plus className="size-4" />
            参考内容
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,image/*,audio/*"
            className="hidden"
            onChange={(e) => { onFilePicked(e.target.files?.[0]); e.target.value = ""; }}
          />

          <div className="min-w-0 flex-1">
            <textarea
              value={intent}
              onChange={(e) => { setIntent(e.target.value); setPlannedNotice(false); }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!disabled) startFlow(); } }}
              rows={3}
              placeholder={agent.placeholder}
              className="w-full resize-none bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground/70"
            />

            {/* planned Agent 内联提示（对话即交付） */}
            {plannedNotice && (
              <div className="mt-1 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400">
                <Clock className="size-3.5 shrink-0" />
                「{agent.name}」即将上线，当前能力：{agent.capabilities.join(" · ")}。可先用「爆款复刻」开始创作。
                <button type="button" onClick={() => setPlannedNotice(false)} className="ml-auto hover:text-foreground"><X className="size-3.5" /></button>
              </div>
            )}

            {/* 已选素材摘要 */}
            {(attachments.video || attachments.image || attachments.voice || factory.referenceUrl) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {factory.referenceUrl && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Link2 className="size-3" /> 参考链接
                  </span>
                )}
                {attachments.video && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Film className="size-3" /> {attachments.video.name}
                    <button type="button" onClick={() => clearFile("video")} className="ml-0.5 hover:text-foreground"><X className="size-3" /></button>
                  </span>
                )}
                {attachments.image && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                    <ImageIcon className="size-3" /> {attachments.image.name}
                    <button type="button" onClick={() => clearFile("image")} className="ml-0.5 hover:text-foreground"><X className="size-3" /></button>
                  </span>
                )}
                {attachments.voice && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Mic className="size-3" /> {attachments.voice.name}
                    <button type="button" onClick={() => clearFile("voice")} className="ml-0.5 hover:text-foreground"><X className="size-3" /></button>
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={enhancePrompt}
            disabled={!intent.trim() || busy}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <Wand2 className="size-3.5" />
            AI 优化提示词
          </button>
        </div>

        {/* 数字人形象选择（digital-human 专属：预设库 chips，配置即路由） */}
        {isAvatar && avatars && avatars.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">形象</span>
            {avatars.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setAvatarId?.(a.id)}
                title={`${a.style}（${a.scenes.join(" / ")}）`}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                  avatarId === a.id
                    ? "border-foreground bg-secondary font-medium text-foreground"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {a.name}
                <span className="ml-1 text-[10px] text-muted-foreground">
                  {a.pace === "brisk" ? "快节奏" : a.pace === "calm" ? "沉稳" : "标准"}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* 内联确认区（对话即交付：不弹窗；按 Agent 定制） */}
        {authOpen && (
          isPromo ? (
            /* 促销视频：商品链接必填（自有商品，无授权声明要求） */
            <div className="mt-3 rounded-xl border border-border/60 bg-card p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                <Link2 className="size-3.5 text-brand" />
                确认商品链接（仅解析自有/授权推广的商品页）
              </div>
              <Input
                placeholder="粘贴电商商品页链接（https://…，支持 Amazon / Shopify / TikTok Shop 等）"
                value={referenceUrlDraft}
                onChange={(e) => setReferenceUrlDraft(e.target.value)}
                className="h-8 text-sm"
              />
              <div className="mt-2 flex items-center justify-between">
                <span className="text-[11px] text-muted-foreground">卖点将自动提取为脚本证据，textarea 可补充促销要点</span>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAuthOpen(false)}>取消</Button>
                  <Button size="sm" disabled={!referenceUrlDraft.trim()} onClick={confirmAndSubmit}>
                    <Send className="mr-1 size-3.5" /> 确认并生成
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            /* 爆款复刻 / 数字人：授权声明确认 */
            <div className="mt-3 rounded-xl border border-border/60 bg-card p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                <FileCheck className="size-3.5 text-brand" />
                {isAvatar ? "生成前请确认授权声明（数字人形象与口播内容原创）" : "生成前请确认授权声明（反拆仅复用结构节奏，台词与画面原创）"}
              </div>
              <textarea
                value={licenseDraft}
                onChange={(e) => setLicenseDraft(e.target.value)}
                rows={2}
                placeholder={isAvatar ? "例如：口播文案为我方原创，数字人形象为平台内置授权形象，用于自有账号发布。" : "例如：内部创作使用，已获参考内容权利人授权，二次创作不侵犯原作品版权。"}
                className="w-full resize-none rounded-md border border-border/60 bg-background px-3 py-2 text-xs outline-none placeholder:text-muted-foreground focus:border-brand/50"
              />
              <div className="mt-2">
                <label className="flex items-center gap-1 text-[11px] text-muted-foreground"><Link2 className="size-3" /> 参考链接（可选）</label>
                <Input
                  placeholder="粘贴爆款视频链接"
                  value={referenceUrlDraft}
                  onChange={(e) => setReferenceUrlDraft(e.target.value)}
                  className="mt-1 h-8 text-sm"
                />
              </div>
              <div className="mt-2 flex items-center justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setAuthOpen(false)}>取消</Button>
                <Button size="sm" disabled={!licenseDraft.trim()} onClick={confirmAndSubmit}>
                  <Send className="mr-1 size-3.5" /> 确认并生成
                </Button>
              </div>
            </div>
          )
        )}
      </div>

      {/* 底边栏 */}
      <div className="mt-1 flex items-center gap-2 rounded-xl bg-card/60 px-2 py-2">
        {/* 模型选择（按类别过滤） */}
        <DropdownMenu>
          <DropdownMenuTrigger>
            <div className="flex cursor-default items-center gap-2 rounded-xl border border-border/60 bg-background px-3 py-2 text-xs transition-colors hover:bg-accent">
              {MODEL_ICON[effModel] ?? <Sparkles className="size-4 text-cyan-400" />}
              <span className="hidden font-medium sm:inline">{modelOption.label}</span>
              <span className="text-muted-foreground sm:hidden">{modelOption.label.split(" ")[0]}</span>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {modelList.map((m) => (
              <DropdownMenuItem key={m.value} onClick={() => setCurrentModel(m.value)}>
                <div className="flex w-full items-center gap-2.5">
                  {MODEL_ICON[m.value] ?? <Sparkles className="size-4 text-cyan-400" />}
                  <div className="flex-1">
                    <div className="flex items-center justify-between text-sm">
                      <span>{m.label}</span>
                      {effModel === m.value && <Check className="size-3.5 text-brand" />}
                    </div>
                    <div className="text-[11px] text-muted-foreground">{m.desc}</div>
                  </div>
                </div>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 参考模式（仅视频类别） */}
        {isVideo && (
          <DropdownMenu>
            <DropdownMenuTrigger>
              <div className="flex cursor-default items-center gap-2 rounded-xl border border-border/60 bg-background px-3 py-2 text-xs transition-colors hover:bg-accent">
                <span className="font-medium">{REFERENCE_MODES.find((r) => r.value === referenceMode)?.label}</span>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              {REFERENCE_MODES.map((r) => (
                <DropdownMenuItem key={r.value} onClick={() => setReferenceMode(r.value)}>
                  <div className="flex w-full flex-col">
                    <div className="flex items-center justify-between text-sm">
                      <span>{r.label}</span>
                      {referenceMode === r.value && <Check className="size-3.5 text-brand" />}
                    </div>
                    <div className="text-[11px] text-muted-foreground">{r.desc}</div>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* 聚合设置：视频 = 清晰度|时长|比例；图像 = 清晰度|张数|比例 */}
        <DropdownMenu>
          <DropdownMenuTrigger>
            <div className="flex cursor-default items-center gap-2 rounded-xl border border-border/60 bg-background px-3 py-2 text-xs transition-colors hover:bg-accent">
              <span className="text-muted-foreground">{resolutionOption.label}</span>
              {isVideo ? (
                <>
                  <span className="text-border">|</span>
                  <span className="font-medium">{durationOption.label}</span>
                </>
              ) : (
                <>
                  <span className="text-border">|</span>
                  <span className="font-medium">{imageCountOption.label}</span>
                </>
              )}
              <span className="text-border">|</span>
              <span className="text-muted-foreground">{aspectOption.label}</span>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <div className="p-2">
              <div className="mb-2 text-[11px] font-medium text-muted-foreground">清晰度</div>
              <div className="grid grid-cols-3 gap-1">
                {cfgInfo.resolutions.map((r) => (
                  <button key={r.value} type="button" onClick={() => setResolution(r.value)}
                    className={cn("rounded-md border px-2 py-1 text-xs transition-colors",
                      effResolution === r.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                    {r.label}
                  </button>
                ))}
              </div>
              {isVideo ? (
                <>
                  <div className="mb-2 mt-3 text-[11px] font-medium text-muted-foreground">时长</div>
                  <div className="grid grid-cols-2 gap-1">
                    {cfgInfo.durationTiers.map((t) => (
                      <button key={t.value} type="button" onClick={() => setDuration(t.value)}
                        className={cn("rounded-md border px-2 py-1 text-xs transition-colors",
                          effDuration === t.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="mb-2 mt-3 text-[11px] font-medium text-muted-foreground">候选张数</div>
                  <div className="grid grid-cols-4 gap-1">
                    {cfgInfo.imageCountTiers.map((t) => (
                      <button key={t.value} type="button" onClick={() => setImageCount(t.value)}
                        title={t.desc}
                        className={cn("rounded-md border px-1.5 py-1 text-xs transition-colors",
                          effImageCount === t.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                        {t.value}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="mb-2 mt-3 text-[11px] font-medium text-muted-foreground">比例</div>
              <div className="grid grid-cols-3 gap-1">
                {cfgInfo.aspectRatios.map((r) => (
                  <button key={r.value} type="button" onClick={() => setAspectRatio(r.value)}
                    className={cn("rounded-md border px-2 py-1 text-xs transition-colors",
                      effAspectRatio === r.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                    {r.label}
                  </button>
                ))}
              </div>
              {isVideo && (
                <>
                  <div className="mb-2 mt-3 text-[11px] font-medium text-muted-foreground">风格</div>
                  <div className="grid grid-cols-2 gap-1">
                    {cfgInfo.styles.map((s) => (
                      <button key={s.value} type="button" onClick={() => setStyle(s.value)}
                        className={cn("rounded-md border px-2 py-1 text-xs transition-colors",
                          effStyle === s.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <div className="mb-2 mt-3 text-[11px] font-medium text-muted-foreground">语言</div>
                  <div className="grid grid-cols-2 gap-1">
                    {cfgInfo.locales.map((l) => (
                      <button key={l.value} type="button" onClick={() => setLocale(l.value)}
                        className={cn("rounded-md border px-2 py-1 text-xs transition-colors",
                          effLocale === l.value ? "border-brand bg-brand/10 text-brand" : "border-border bg-card hover:bg-accent")}>
                        {l.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 深度模式入口（仅爆款复刻 live） */}
        {onOpenWizard && (
          <button
            type="button"
            onClick={onOpenWizard}
            title="3 步向导 + 批量生产"
            className="hidden items-center gap-1 rounded-xl border border-border/60 bg-background px-2.5 py-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:flex"
          >
            <Layers className="size-3.5" />
            深度模式
          </button>
        )}

        {/* 立即生成：圆形发送按钮 */}
        <button
          type="button"
          onClick={startFlow}
          disabled={disabled}
          className={cn(
            "ml-auto flex size-9 items-center justify-center rounded-full border transition-all",
            disabled
              ? "cursor-not-allowed border-border bg-muted text-muted-foreground"
              : "border-border bg-primary text-primary-foreground hover:bg-foreground hover:text-background",
          )}
        >
          <Send className="size-4" />
        </button>
      </div>
    </div>
  );
}
