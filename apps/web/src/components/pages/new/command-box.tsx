"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ModelSelectorInline } from "@/components/workspace/ModelSelectorInline";
import {
  Paperclip,
  Plus,
  Mic,
  ArrowUp,
  Square,
  X,
  AlertCircle,
  Plug,
  Brain,
  Store,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithWorkspace } from "@/lib/api-client";
import { SearchModeDropdown, type SearchModeValue, getActiveSearchMode } from "@/components/pages/new/search-popover";
import { AddMenuDropdown } from "@/components/pages/new/add-menu-popover";
import { detectSearchIntent } from "@/components/pages/new/search-detect";
import { detectAgentMention, applyAgentMention, type AgentMentionState } from "@/components/pages/new/agent-mention";
import { AgentMentionPopover, type AgentMentionPick } from "@/components/pages/new/agent-mention-popover";
// / 技能斜杠命令（镜像 @ 智能体 mention 范式）：输入 / 激活技能库选择浮层
import { detectSkillSlash, applySkillSlash, type SkillSlashState } from "@/components/pages/new/skill-slash";
import { SkillSlashPopover, type SkillSlashPick } from "@/components/pages/new/skill-slash-popover";
// @智能体 简短中英文插入标签（如「Leon 外贸增长黑客」，与 ?agent= 跳转前缀同格式）
import { formatAgentMentionLabel, type AgentShortName } from "@/lib/agent-taxonomy";

/**
 * 新话题核心输入组件（3 步闭环版）
 * —— 简约居中：单一输入 + 底部工具栏（`+` 菜单 / 搜索模式 / 模型 / 语音 / 发送）
 * —— `+` 按钮触发的二级菜单：上传文件或照片 / 连接器（= 智慧大脑连接器列表）
 * —— 自动路由智能体（不再暴露 @ 选择器）；下拉菜单仅保留上传与连接器入口
 * —— 底部面包屑（footerBreadcrumb）用于展示项目上下文：`本地 >> 项目名称 >>`
 */
interface UploadedFile {
  name: string;
  url: string;
  size: string;
  content?: string;
  /** 图片文件的 base64 data URI（vision 直通用，Phase 3） */
  dataUri?: string;
}

/** 发送时可携带的图片（base64 data URI），供后端多模态直通 */
export interface ChatImagePart {
  url: string; // data:image/...;base64,...
}

/** 读取图片尺寸（Phase 3：大图压缩判断用） */
function getImageDimensions(dataUri: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = dataUri;
  });
}

/**
 * 压缩 data URI 图片：等比缩放到 maxSide，输出 JPEG q0.85。
 * 用于 vision 直通前的客户端降采样（Phase 3）。
 */
async function compressImageDataUri(dataUri: string, maxSide: number): Promise<string> {
  const dim = await getImageDimensions(dataUri);
  const ratio = Math.min(1, maxSide / Math.max(dim.w, dim.h));
  if (ratio >= 1) return dataUri;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(dim.w * ratio);
  canvas.height = Math.round(dim.h * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUri;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = dataUri;
  });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  // 白底填充防止透明区域变黑
  return canvas.toDataURL("image/jpeg", 0.85);
}

interface CommandBoxProps {
  value: string;
  onChange: (value: string | ((prev: string) => string)) => void;
  /** 发送回调（Enter 或发送按钮触发，传出最终拼接附件后的 prompt；images 为上传图片 data URI 列表；pluginSkillIds 为挂载插件对应 Skill ID；selectedSkillIds 为挂载的工作空间技能 ID） */
  onSubmit?: (finalPrompt: string, filesContext?: string, selectedConnectorIds?: string[], images?: ChatImagePart[], pluginSkillIds?: string[], selectedSkillIds?: string[]) => void;
  /**
   * 搜索模式激活时发送回调（替代 onSubmit）—— 传出最终 prompt + 搜索模式 + 勾选连接器
   * page-client 据此走「先派发 /api/search/dispatch → 注入结果 → 走对话」流程
   */
  onSearchSubmit?: (
    finalPrompt: string,
    searchMode: SearchModeValue,
    selectedConnectorIds?: string[],
    pluginSkillIds?: string[],
    selectedSkillIds?: string[],
  ) => void;
  /** 停止流式输出回调 */
  onStop?: () => void;
  /** 是否正在流式接收中 */
  isStreaming?: boolean;
  /** 错误信息 */
  error?: string | null;
  /** 外部触发聚焦（值变化时 focus textarea） */
  focusKey?: number;
  /** 动态输入框 Placeholder */
  placeholder?: string;
  /** 头部右侧额外渲染的元素（如模式标签） */
  headerExtra?: React.ReactNode;
  /** 当前选中的模型 ID（受控） */
  selectedModelId?: string;
  /** 模型变更回调 */
  onModelChange?: (modelId: string) => void;
  /** 底部面包屑（如 `本地 >> 项目名称 >>`，渲染于输入框下边沿） */
  footerBreadcrumb?: React.ReactNode;
  /** 点击「+ → 动态浏览器」时回调（由 page-client / project-chat 透传，调 openLiveSession + openViewer） */
  onOpenLiveBrowser?: () => void;
  /** B 阶段双速路由：知识增强开关（L1 显式触发） */
  deepMode?: boolean;
  /** 知识增强变更回调 */
  onDeepModeChange?: (enabled: boolean) => void;
  /**
   * @ 快捷调用智能体：用户在输入框输入 @ 选中某个智能体后回调。
   * 页面层据此设置 activeAgentId，使后续消息结构化路由到该智能体
   * （与 ?agent= 跳转机制一致）。未传时选中仅做 @标签 前缀替换（装饰性）。
   */
  onPickAgent?: (agent: {
    id: string;
    name: string;
    shortName?: AgentShortName;
  }) => void;
}

/**
 * 新话题核心输入组件
 * —— 支持文本输入、附件上传、联网搜索模式、模型选择、流式发送。
 *    智能体路由由后端按意图自动决策（@ 选择器已移除），结果导向优先。
 */
export function CommandBox({
  value,
  onChange,
  onSubmit,
  onSearchSubmit,
  onStop,
  isStreaming = false,
  error = null,
  focusKey,
  placeholder,
  headerExtra,
  selectedModelId,
  onModelChange,
  footerBreadcrumb,
  onOpenLiveBrowser,
  deepMode = false,
  onDeepModeChange,
  onPickAgent,
}: CommandBoxProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);

  const [isFocused, setIsFocused] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  // ── 本轮对话已勾选的连接器（= 注入上下文的连接器） ──
  // 真实使用：未来随 submit 注入到 TaskEnvelope.connectorContext 字段
  // 当前阶段：仅作 UI 状态展示，等待后端契约就绪后再串联
  const [selectedConnectorIds, setSelectedConnectorIds] = useState<string[]>([]);
  // Phase UX-7.2 修复：获取连接器名称映射，用于在 textarea 上方显示已选 chips
  // 之前用户选了连接器后无视觉反馈，不知道是否选中
  const [connectorNameMap, setConnectorNameMap] = useState<Record<string, { name: string; iconEmoji?: string }>>({});
  const handleToggleConnector = useCallback((id: string) => {
    setSelectedConnectorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
    // 事件驱动拉取名称：toggle 时若该 id 名称未知，立即拉取（不在 effect 中 setState）
    setConnectorNameMap((prev) => {
      if (prev[id]) return prev; // 已有名称，跳过
      // 异步拉取，不阻塞 UI
      // 2026-11-12：改 fetchWithWorkspace（同 add-menu-popover 修复）——裸 fetch
      // 不带 x-workspace-id 时服务端回退 findFirst，多工作空间用户解析到别的区，
      // 名称映射永远拉不到 → chips 回退显示原始 id
      fetchWithWorkspace("/api/connectors")
        .then((res) => res.json())
        .then((json) => {
          // 2026-10-31 修复：GET /api/connectors 返回 { success, data: { connectors: [...] } }
          // （data 是对象非数组），旧判断 Array.isArray(json.data) 恒 false → 名称映射
          // 永远拉不到 → chips 回退显示原始 id（conn-real-* / UUID）
          const list: Array<{ id: string; name?: string; iconEmoji?: string }> = Array.isArray(
            json?.data,
          )
            ? json.data
            : Array.isArray(json?.data?.connectors)
              ? json.data.connectors
              : [];
          const found = list.find((c) => c.id === id);
          const name = found?.name;
          const iconEmoji = found?.iconEmoji;
          if (name) {
            setConnectorNameMap((p) => ({
              ...p,
              [id]: { name, iconEmoji },
            }));
          }
        })
        .catch(() => {});
      return prev;
    });
  }, []);

  // ── 本轮对话已挂载的插件（skillId 列表 = + 菜单插件子菜单勾选项） ──
  // 发送时以 pluginSkillIds 传给 /api/chat，后端注入完整 SKILL.md（P1 显式挂载通道）
  const [selectedPluginIds, setSelectedPluginIds] = useState<string[]>([]);
  // skillId → 插件名称/图标/信任分级 映射（chips 回显用，对齐连接器 UX-7.2 模式）
  const [pluginNameMap, setPluginNameMap] = useState<
    Record<string, { name: string; icon?: string; trust?: "trusted" | "community" }>
  >({});
  const handleTogglePlugin = useCallback((skillId: string) => {
    setSelectedPluginIds((prev) =>
      prev.includes(skillId) ? prev.filter((x) => x !== skillId) : [...prev, skillId],
    );
    // 事件驱动拉取名称：toggle 时若该 skillId 名称未知，立即拉取（不在 effect 中 setState）
    setPluginNameMap((prev) => {
      if (prev[skillId]) return prev;
      // 2026-11-03：与 add-menu-popover 同步改 fetchWithWorkspace（裸 fetch 不带
      // x-workspace-id 会在 dev bypass 下解析到空工作空间，插件名回显失败）
      fetchWithWorkspace("/api/plugins/external")
        .then((res) => res.json())
        .then((json) => {
          const list = json?.data?.plugins;
          if (!Array.isArray(list)) return;
          const found = list.find((p: { skillId?: string | null }) => p.skillId === skillId);
          if (found) {
            setPluginNameMap((p) => ({
              ...p,
              [skillId]: {
                name: found.name,
                icon: found.icon,
                trust: found.trust?.trust,
              },
            }));
          }
        })
        .catch(() => {});
      return prev;
    });
  }, []);

  // ── 本轮对话已挂载的工作空间技能（id 列表 = + 菜单技能子菜单勾选项） ──
  // 发送时以 selectedSkillIds 传给 /api/chat，后端注入完整 SKILL.md（独立于插件的技能挂载通道）
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  // id → 技能名称/来源 映射（chips 回显用）
  const [skillNameMap, setSkillNameMap] = useState<Record<string, { name: string; sourceLabel?: string }>>({});
  const handleToggleSkill = useCallback((skillId: string) => {
    setSelectedSkillIds((prev) =>
      prev.includes(skillId) ? prev.filter((x) => x !== skillId) : [...prev, skillId],
    );
    setSkillNameMap((prev) => {
      if (prev[skillId]) return prev;
      fetchWithWorkspace("/api/skills/list")
        .then((res) => res.json())
        .then((json) => {
          const list = json?.data?.skills;
          if (!Array.isArray(list)) return;
          const found = list.find((s: { id?: string }) => s.id === skillId);
          if (found) {
            setSkillNameMap((sm) => ({
              ...sm,
              [skillId]: { name: found.name, sourceLabel: found.sourceLabel },
            }));
          }
        })
        .catch(() => {});
      return prev;
    });
  }, []);

  // ── 联网搜索模式状态（CLAUDE.md §11.7 反模式 6：纯 state 派生） ──
  // 嗅探态（pure derived）：从 value 实时计算 detectSearchIntent(value)
  // 激活态（user intent）：用户点击 Globe 后置 true
  // searchMode：一级 + 精细 + depth 三件套，由 SearchModeStrip 维护
  const searchDetection = useMemo(() => detectSearchIntent(value), [value]);
  const [searchModeEnabled, setSearchModeEnabled] = useState(false);
  const [userSearchMode, setUserSearchMode] = useState<SearchModeValue>({
    primary: "search",
    depth: "standard",
  });

  // URL 嗅探命中 → 自动选「直接抓取 URL + 快速」；关键词命中 → 「搜索 + 标准」；深度研究 → 「深度研究 + 深入」
  // 仅在激活时生效，避免与用户主动配置打架；使用 useMemo 派生，避免在 effect 中 setState
  const searchMode = useMemo<SearchModeValue>(() => {
    if (!searchModeEnabled) return userSearchMode;
    if (searchDetection.kind === "url") {
      return userSearchMode.fine === "direct_url_fetch" && userSearchMode.depth === "quick"
        ? userSearchMode
        : { ...userSearchMode, fine: "direct_url_fetch", depth: "quick" };
    }
    if (searchDetection.kind === "deep_research") {
      return userSearchMode.primary === "deep_research" && userSearchMode.depth === "deep"
        ? userSearchMode
        : { ...userSearchMode, primary: "deep_research", depth: "deep" };
    }
    if (searchDetection.kind === "keyword") {
      return !userSearchMode.fine && userSearchMode.depth === "standard"
        ? userSearchMode
        : { ...userSearchMode, fine: undefined, depth: "standard" };
    }
    return userSearchMode;
  }, [searchModeEnabled, searchDetection.kind, userSearchMode]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── @ 快捷调用智能体（mention 状态机） ──
  // mention：光标处活跃的 @ token（详见 ./agent-mention.ts 触发规则）
  // ref 镜像：键盘选中发生在 document 捕获监听器内，须绕开闭包过期读最新值
  const [mention, setMention] = useState<AgentMentionState | null>(null);
  const mentionRef = useRef<AgentMentionState | null>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  const updateMention = useCallback((next: AgentMentionState | null) => {
    mentionRef.current = next;
    setMention(next);
  }, []);

  // ── / 快捷调用技能（斜杠状态机） ──
  // slashMention：光标处活跃的 / token（详见 ./skill-slash.ts 触发规则）
  // 声明须位于 syncMention 之前：其依赖数组在渲染期即求值 updateSlash
  const [slashMention, setSlashMention] = useState<SkillSlashState | null>(null);
  const slashRef = useRef<SkillSlashState | null>(null);
  const updateSlash = useCallback((next: SkillSlashState | null) => {
    slashRef.current = next;
    setSlashMention(next);
  }, []);

  // 从 DOM 同步 mention 状态（onChange / onSelect / 光标移动后调用，幂等）
  const syncMention = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    updateMention(detectAgentMention(el.value, el.selectionStart ?? el.value.length));
    // / 技能斜杠命令与 @ 智能体共用同一光标同步点（触发字符互斥，不会同时活跃）
    updateSlash(detectSkillSlash(el.value, el.selectionStart ?? el.value.length));
  }, [updateMention, updateSlash]);

  // 选中智能体：@token → `@简短中英文标签 `（与 ?agent= 前缀约定一致），并把智能体交给页面层结构化路由
  const handleMentionPick = useCallback(
    (agent: AgentMentionPick) => {
      const m = mentionRef.current;
      if (!m) return;
      const { value: nextValue, caret } = applyAgentMention(
        valueRef.current,
        m,
        formatAgentMentionLabel(agent),
      );
      onChange(nextValue);
      updateMention(null);
      // 受控值提交后回填光标到替换文本末尾
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(caret, caret);
      });
      onPickAgent?.(agent);
    },
    [onChange, onPickAgent, updateMention],
  );

  // 选中技能：/token → `/技能名 `（服务端 resolveSlashSkills 以此为兜底解析依据），
  // 同时自动挂载技能（chip 反馈 + 随消息 selectedSkillIds 上行走 P1 显式挂载通道）
  const handleSlashPick = useCallback(
    (skill: SkillSlashPick) => {
      const m = slashRef.current;
      if (!m) return;
      const { value: nextValue, caret } = applySkillSlash(valueRef.current, m, skill.name);
      onChange(nextValue);
      updateSlash(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(caret, caret);
      });
      if (!selectedSkillIds.includes(skill.id)) {
        handleToggleSkill(skill.id);
      }
    },
    [onChange, updateSlash, selectedSkillIds, handleToggleSkill],
  );


  // 已上传附件状态 (不展现在 textarea 内部，以 tag 形式在上方独立展现)
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  /** 拖拽悬停高亮（Phase 3：拖拽文件直传） */
  const [isDragOver, setIsDragOver] = useState(false);

  // ---- 自动调整 textarea 高度 ----
  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(40, el.scrollHeight)}px`;
  }, []);

  useEffect(() => {
    autoResize();
  }, [value, autoResize]);

  // ---- 外部触发聚焦 ----
  useEffect(() => {
    if (focusKey !== undefined && focusKey > 0) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [focusKey]);

  // ---- 最终拼接并发送 ----
  const handleSendPrompt = useCallback(() => {
    if (!value.trim() || isStreaming) return;
    const cleanPrompt = value.trim();
    let filesContextForSystem = "";
    let filesContextForUser = "";

    if (uploadedFiles.length > 0) {
      // 用于用户气泡展示：仅显示文件名和大小标记
      filesContextForUser = uploadedFiles.map(file => {
        return `[📎 关联文件: ${file.name} (${file.size})](${file.url})`;
      }).join("\n\n");

      // 用于系统 prompt 注入：包含文件完整内容
      filesContextForSystem = uploadedFiles.map(file => {
        let text = `文件名称: ${file.name}\n文件路径: ${file.url}\n`;
        if (file.content) {
          text += `文件内容:\n\`\`\`\n${file.content}\n\`\`\``;
        }
        return text;
      }).join("\n\n");
    }

    // Phase 3：图片附件以 data URI 收集，随消息多模态直通（上限 4 张）
    const imageParts: ChatImagePart[] = uploadedFiles
      .filter((f) => f.dataUri)
      .slice(0, 4)
      .map((f) => ({ url: f.dataUri! }));

    const userPrompt = filesContextForUser ? `${cleanPrompt}\n\n${filesContextForUser}` : cleanPrompt;

    // 搜索模式激活或用户已选择非默认搜索模式 → 走 onSearchSubmit
    // 否则 → 走 onSubmit（标准对话流）
    // 修复：用户选择"深度研究"等模式后 setSearchModeEnabled(false) 关闭了下拉面板，
    //   但 userSearchMode.primary 仍为 "deep_research"。之前只检查 searchModeEnabled，
    //   导致深度研究不被触发，走了 onSubmit → handleSend → LLM 回答。
    //   现在额外检查 searchMode.primary，确保用户选择的非默认模式能正确触发搜索路径。
    const shouldUseSearchPath = searchModeEnabled || searchMode.primary !== "search";
    if (shouldUseSearchPath) {
      // 2026-11-03：搜索路径同样携带挂载技能勾选（此前深度研究路径完全丢弃技能，
      // 用户挂载技能后深研报告不遵循技能风格）
      onSearchSubmit?.(userPrompt, searchMode, selectedConnectorIds, selectedPluginIds, selectedSkillIds);
    } else {
      // 传递 userPrompt（干净的，只含文件名标签）和 filesContextForSystem（包含正文内容，供 projectContext 收集）
      // pluginSkillIds：+ 菜单勾选的挂载插件（后端注入完整 SKILL.md）
      // selectedSkillIds：+ 菜单勾选的工作空间技能（后端注入完整 SKILL.md）
      onSubmit?.(userPrompt, filesContextForSystem, selectedConnectorIds, imageParts, selectedPluginIds, selectedSkillIds);
    }
    setUploadedFiles([]); // 发送后清空已上传附件
  }, [value, isStreaming, uploadedFiles, onSubmit, onSearchSubmit, searchModeEnabled, searchMode, selectedConnectorIds, selectedPluginIds, selectedSkillIds]);

  // ---- 快捷键 ----
  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Enter 发送（无 Shift 时）
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendPrompt();
    }
  };

  // ---- 文件上传（真实上传到服务端） ----
  // Phase 3：抽取共用函数，供文件选择 / 粘贴 / 拖拽三个入口复用
  const uploadAndAttachFile = useCallback(async (file: File) => {
    const fileName = file.name;
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
    const isImage = file.type.startsWith("image/");

    // 图片先在本地读取 base64 data URI（vision 直通用，不增加服务端往返）。
    // 大图自动降采样压缩（>1.5MB 或最长边 >2048px → JPEG q0.85），
    // 控制请求体体积并降低多模态模型 token 消耗
    let dataUri: string | undefined;
    if (isImage) {
      try {
        let rawDataUri = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => reject(new Error("读取图片失败"));
          reader.readAsDataURL(file);
        });
        const dim = await getImageDimensions(rawDataUri);
        if (file.size > 1.5 * 1024 * 1024 || Math.max(dim.w, dim.h) > 2048) {
          rawDataUri = await compressImageDataUri(rawDataUri, 2048);
        }
        dataUri = rawDataUri;
      } catch {
        dataUri = undefined;
      }
    }

    // 1. 上传文件到服务端（含自动文本提取）
    const toastId = toast.loading(`上传中: ${fileName}…`);
    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/files/upload", {
        method: "POST",
        body: formData,
      });

      const json = await res.json() as {
        success: boolean;
        data?: {
          file: {
            name: string;
            url: string;
            size: number;
            type: string;
            extracted?: { ok: boolean; content?: string; note?: string };
          };
        };
        error?: string;
      };

      if (!res.ok || !json.success) {
        throw new Error(json.error || "上传失败");
      }

      const uploaded = json.data!.file;
      toast.dismiss(toastId);

      const extracted = uploaded.extracted;
      // 以 Tag 形式追加到状态中，不再污染 input textarea
      setUploadedFiles(prev => [...prev, {
        name: fileName,
        url: uploaded.url,
        size: `${sizeMB}MB`,
        content: extracted?.ok && extracted.content ? extracted.content : undefined,
        dataUri,
      }]);
      toast.success(isImage ? `已上传图片并完成识别: ${fileName}` : `已成功上传并关联知识库: ${fileName}`);
    } catch (err) {
      toast.dismiss(toastId);
      toast.error("文件上传失败", {
        description: err instanceof Error ? err.message : "请稍后重试",
      });
      // 降级关联一个空 url
      setUploadedFiles(prev => [...prev, {
        name: fileName,
        url: "#",
        size: `${sizeMB}MB`,
        dataUri,
      }]);
    }
  }, []);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadAndAttachFile(file);
    e.target.value = "";
  };

  // ---- 粘贴图片直传（Phase 3：截图粘贴后自动上传识别） ----
  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void uploadAndAttachFile(new File([file], file.name || `paste-${Date.now()}.png`, { type: item.type }));
        }
        return; // 只处理第一张粘贴图片
      }
    }
  }, [uploadAndAttachFile]);

  // ---- 拖拽图片/文件直传（Phase 3） ----
  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    // 最多取前 4 个文件
    for (const file of Array.from(files).slice(0, 4)) {
      void uploadAndAttachFile(file);
    }
  }, [uploadAndAttachFile]);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
  }, []);

  // ---- 语音录入占位：当前仅提示开发中 ----
  const toggleRecording = () => {
    toast.info("语音输入功能正在开发中，敬请期待…", {
      description: "下一版本将接入专业级 AI 语音大模型，提供精准的高速语音解析。",
    });
  };

  // ---- 聚焦光晕 ----
  const ringClass = isFocused
    ? "ring-1 ring-primary/40 border-primary/40"
    : "border-border hover:border-hint/60";

  const canSend = value.trim().length > 0 && !isStreaming;

  return (
    <motion.div
      ref={containerRef}
      initial={{ y: 16, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      className={cn(
        "bg-card rounded-lg border p-4 transition-all relative",
        ringClass,
        isDragOver && "ring-2 ring-primary/50 border-primary/40",
      )}
    >
      {/* 拖拽覆盖提示 */}
      {isDragOver && (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-background/80 text-sm text-hint pointer-events-none">
          松开以添加文件（图片将自动识别）
        </div>
      )}
      {/* 顶部提示行 */}
      {headerExtra && (
        <div className="flex items-center justify-end mb-2 select-none">
          {headerExtra}
        </div>
      )}

      {/* 输入区附件 */}
      {uploadedFiles.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2 px-1">
          {/* 已上传文件列表 */}
          {uploadedFiles.map((file, idx) => (
            <div key={`file-${idx}`} className="flex items-center gap-1.5 bg-accent/40 text-xs px-2.5 py-1 rounded-lg border border-border/40 text-foreground/80 max-w-xs shrink-0 select-none">
              <Paperclip className="size-3 text-primary shrink-0" />
              <span className="truncate max-w-[120px] font-medium">{file.name}</span>
              <span className="text-[10px] text-muted-foreground shrink-0">({file.size})</span>
              <button
                type="button"
                onClick={() => setUploadedFiles(prev => prev.filter((_, i) => i !== idx))}
                className="text-muted-foreground hover:text-danger transition-colors ml-1 shrink-0"
                title="移除文件"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Phase UX-7.2 修复：已选连接器 chips 反馈
          之前用户选了连接器后 textarea 上方无任何视觉反馈，不知道是否选中 */}
      {selectedConnectorIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2 px-1" data-testid="selected-connectors-chips">
          {selectedConnectorIds.map((id) => {
            const info = connectorNameMap[id];
            return (
              <div
                key={`conn-${id}`}
                className="flex items-center gap-1.5 bg-primary/10 text-xs px-2.5 py-1 rounded-lg border border-primary/30 text-foreground max-w-xs shrink-0 select-none"
              >
                <Plug className="size-3 text-primary shrink-0" />
                <span className="truncate max-w-[120px] font-medium">
                  {info?.iconEmoji ? `${info.iconEmoji} ` : ""}{info?.name ?? id}
                </span>
                <button
                  type="button"
                  onClick={() => handleToggleConnector(id)}
                  className="text-muted-foreground hover:text-danger transition-colors ml-1 shrink-0"
                  title="移除连接器"
                  aria-label={`移除连接器 ${info?.name ?? id}`}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 已挂载插件 chips 回馈（对齐连接器 UX-7.2 模式：勾选后立即可见） */}
      {selectedPluginIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2 px-1" data-testid="selected-plugins-chips">
          {selectedPluginIds.map((skillId) => {
            const info = pluginNameMap[skillId];
            return (
              <div
                key={`plugin-${skillId}`}
                className="flex items-center gap-1.5 bg-brand/10 text-xs px-2.5 py-1 rounded-lg border border-brand/30 text-foreground max-w-xs shrink-0 select-none"
              >
                <Store className="size-3 text-brand shrink-0" />
                <span className="truncate max-w-[120px] font-medium">
                  {info?.icon ? `${info.icon} ` : ""}{info?.name ?? "插件"}
                </span>
                {info?.trust === "community" && (
                  <span className="text-[9px] text-muted-foreground bg-muted/50 border border-border/60 rounded-full px-1 py-px shrink-0">
                    未验证
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => handleTogglePlugin(skillId)}
                  className="text-muted-foreground hover:text-danger transition-colors ml-1 shrink-0"
                  title="取消挂载插件"
                  aria-label={`取消挂载插件 ${info?.name ?? skillId}`}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 已挂载技能 chips 回馈（对齐插件/连接器 UX） */}
      {selectedSkillIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2 px-1" data-testid="selected-skills-chips">
          {selectedSkillIds.map((skillId) => {
            const info = skillNameMap[skillId];
            return (
              <div
                key={`skill-${skillId}`}
                className="flex items-center gap-1.5 bg-brand/10 text-xs px-2.5 py-1 rounded-lg border border-brand/25 text-foreground max-w-xs shrink-0 select-none"
              >
                <Sparkles className="size-3 text-brand shrink-0" />
                <span className="truncate max-w-[120px] font-medium">
                  {info?.name ?? "技能"}
                </span>
                {info?.sourceLabel && (
                  <span className="text-[9px] text-brand bg-brand/10 border border-brand/20 rounded-full px-1 py-px shrink-0">
                    {info.sourceLabel}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => handleToggleSkill(skillId)}
                  className="text-muted-foreground hover:text-danger transition-colors ml-1 shrink-0"
                  title="取消挂载技能"
                  aria-label={`取消挂载技能 ${info?.name ?? skillId}`}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          // DOM 值/光标已更新，立即同步 @ mention 状态（含粘贴 @ 触发场景）
          syncMention();
        }}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        // onSelect 在光标移动（点击/方向键）时同样触发：光标离开 @ token 即关闭浮层
        onSelect={syncMention}
        placeholder={placeholder || "输入需求、粘贴询盘或截图，或描述你想完成的工作…（输入 / 调用技能，@ 调用智能体，点 + 附加文件或连接器）"}
        rows={1}
        readOnly={isStreaming}
        className={cn(
          "w-full min-h-[40px] resize-none bg-transparent",
          "text-foreground placeholder:text-hint text-sm",
          "outline-none border-none",
          "leading-relaxed",
          isStreaming && "opacity-60 cursor-not-allowed",
        )}
      />

      {/* @ 快捷调用智能体：向上展开的选择浮层（输入 @ 触发，Esc / 光标离开 token 关闭） */}
      <AnimatePresence>
        {mention && (
          <AgentMentionPopover
            anchorRef={textareaRef}
            query={mention.query}
            onSelect={handleMentionPick}
            onClose={() => updateMention(null)}
          />
        )}
      </AnimatePresence>

      {/* / 快捷调用技能库：向上展开的选择浮层（输入 / 触发，选中即挂载 + 插入斜杠命令） */}
      <AnimatePresence>
        {slashMention && (
          <SkillSlashPopover
            anchorRef={textareaRef}
            query={slashMention.query}
            mountedIds={selectedSkillIds}
            onSelect={handleSlashPick}
            onClose={() => updateSlash(null)}
          />
        )}
      </AnimatePresence>

      {/* 底部工具栏 */}
      <div className="flex items-center justify-between mt-2">
        {/* 左侧：+ 下拉菜单（上传 / 连接器）+ 联网搜索 */}
        <div className="flex items-center gap-1">
          {/* + 触发的二级下拉菜单
              - 一级：上传文件或照片 / 连接器（hover 展开子菜单 = 智慧大脑连接器列表）
              - 详见 ./add-menu-popover.tsx */}
          <div className="relative">
            <button
              ref={addBtnRef}
              type="button"
              onClick={() => setAddMenuOpen((v) => !v)}
              data-testid="add-menu-btn"
              aria-label="附件与连接器"
              aria-expanded={addMenuOpen}
              className={cn(
                "size-7 flex items-center justify-center rounded-full transition-colors",
                "text-hint hover:text-foreground hover:bg-accent",
                addMenuOpen && "bg-accent text-foreground",
              )}
              title="附件与连接器"
            >
              <Plus className="size-4" />
            </button>
            <AnimatePresence>
              {addMenuOpen && (
                <AddMenuDropdown
                  anchorRef={addBtnRef}
                  onPickFile={() => fileInputRef.current?.click()}
                  onClose={() => setAddMenuOpen(false)}
                  selectedConnectorIds={selectedConnectorIds}
                  onToggleConnector={handleToggleConnector}
                  selectedPluginIds={selectedPluginIds}
                  onTogglePlugin={handleTogglePlugin}
                  selectedSkillIds={selectedSkillIds}
                  onToggleSkill={handleToggleSkill}
                  onOpenLiveBrowser={() => {
                    onOpenLiveBrowser?.();
                  }}
                />
              )}
            </AnimatePresence>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            onChange={handleFileChange}
            accept="image/png,image/jpeg,image/webp,image/bmp,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.md,.json"
            className="hidden"
            aria-hidden="true"
          />

          {/* 联网搜索 —— 单层下拉菜单
              - 嗅探态（detectSearchIntent 命中）→ Globe 文字 + 浅底
              - 激活态（用户点击）→ 持续高亮
              - 菜单展开 4 个一级 mode，点击即选中并关闭 */}
          <div className="relative">
            <button
              ref={searchBtnRef}
              type="button"
              onClick={() => {
                setSearchModeEnabled((v) => !v);
              }}
              data-testid="search-globe-btn"
              aria-label="联网搜索模式"
              aria-pressed={searchModeEnabled}
              className={cn(
                "h-7 px-2 inline-flex items-center gap-1 rounded-lg text-[12px] transition-colors",
                "text-hint hover:text-foreground hover:bg-accent",
                (searchDetection.kind !== "none" || searchModeEnabled) &&
                  "text-primary bg-primary/10 ring-1 ring-primary/30",
              )}
              title={
                searchModeEnabled
                  ? "关闭联网搜索模式"
                  : searchDetection.kind !== "none"
                    ? "检测到 URL / 搜索意图，点此启用联网搜索"
                    : "联网搜索"
              }
            >
              {(() => {
                const m = getActiveSearchMode(searchMode.primary);
                const Icon = m.icon;
                return (
                  // 修复 v2：最小化触发图标，移除 ChevronDown 与 label，
                  // 仅保留 Icon + tooltip。SearchModeDropdown 保持不动（用户点击后瞬时下拉选择）。
                  <Icon className="size-3.5" />
                );
              })()}
            </button>

            {/* SearchModeDropdown：position: fixed 锚定到 Globe 按钮正下方 */}
            <AnimatePresence>
              {searchModeEnabled && (
                <SearchModeDropdown
                  value={searchMode}
                  onChange={(next) => {
                    setUserSearchMode(next);
                    setSearchModeEnabled(false);
                  }}
                  onClose={() => setSearchModeEnabled(false)}
                  anchorRef={searchBtnRef}
                />
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* 右侧：模型选择器（语音左侧，参考图 1）+ 语音输入 + 发送 / 停止按钮 */}
        <div className="flex items-center gap-2">
          {/* B 阶段双速路由：知识增强开关（L1 显式触发） */}
          {onDeepModeChange && (
            <button
              type="button"
              onClick={() => onDeepModeChange(!deepMode)}
              disabled={isStreaming}
              className={cn(
                "inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors shrink-0",
                deepMode
                  ? "bg-primary/10 text-primary border border-primary/30"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent",
              )}
              title={deepMode ? "知识增强已开启：知识库 + 证据增强" : "开启知识增强"}
            >
              <Brain className="size-3.5" />
              <span className="hidden sm:inline">知识增强</span>
            </button>
          )}

          {/* 模型选择器（参考图 1 布局：置于语音图标左侧） */}
          {selectedModelId !== undefined && onModelChange && (
            <ModelSelectorInline
              value={selectedModelId}
              onChange={onModelChange}
              disabled={isStreaming}
            />
          )}

          {/* 语音输入按钮 */}
          <button
            type="button"
            onClick={toggleRecording}
            className={cn(
              "size-8 flex items-center justify-center rounded-full transition-colors shrink-0",
              "text-hint hover:text-foreground hover:bg-accent",
            )}
            title="语音输入"
            aria-label="语音输入"
          >
            <Mic className="size-4" />
          </button>

          {isStreaming ? (
            <Button
              size="icon"
              className="size-8 rounded-full bg-danger hover:bg-danger/80 text-primary-foreground"
              onClick={onStop}
              title="停止生成"
            >
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              size="icon"
              className="size-8 rounded-full bg-primary hover:bg-primary/80 text-primary-foreground"
              disabled={!canSend}
              onClick={handleSendPrompt}
              title="发送"
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </div>

      {/* 底部面包屑 —— 输入框下边沿项目上下文引导（如 `本地 >> 项目名称 >>`） */}
      {footerBreadcrumb && (
        <div className="mt-3 -mx-4 -mb-4 px-4 py-2.5 border-t border-border/60 rounded-b-2xl bg-accent/10 select-none">
          {footerBreadcrumb}
        </div>
      )}

      {/* 错误提示条 */}
      <AnimatePresence>
        {error && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className="mt-3 flex items-center gap-2 bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 text-danger text-xs"
          >
            <AlertCircle className="size-3.5 shrink-0" />
            <span>{error}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
