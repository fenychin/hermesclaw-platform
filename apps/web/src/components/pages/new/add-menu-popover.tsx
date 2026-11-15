"use client";

/**
 * AddMenuDropdown —— 输入框底部 `+` 触发的二级下拉菜单
 *
 * UX 形态（参考截图 #2 / #1）：
 * - 触发器：command-box 工具栏内的 `+` 圆形按钮
 * - 一级菜单（position: fixed 锚定到 + 按钮正下方）：
 *     · 上传文件或照片  → 触发 onPickFile 回调
 *     · 动态浏览器      → 触发 onOpenLiveBrowser 回调（独立浏览器入口）
 *     · 连接器          → hover 展开二级子菜单（右侧）
 *     · 插件            → hover 展开二级子菜单（右侧，已安装外部插件多选挂载）
 * - 二级子菜单（连接器多选 → 注入本轮对话上下文）：
 *     · 顶部搜索框：实时按 name 过滤
 *     · 列表：仅显示 status === "connected" 的可勾选连接器（=【智慧大脑】已激活）
 *     · 复选框：多选，勾选状态由 command-box 持有的 selectedConnectorIds 控制
 *     · 列表区 max-h-48（≈ 6 行），超出滚动
 *     · 底部固定：从云端添加文件 / 管理连接器
 *     · hover 子菜单外区域保留 200ms 关闭缓冲，避免误触
 * - 二级子菜单（插件多选 → 挂载已安装插件能力到本轮对话）：
 *     · 数据源 /api/plugins/external（仅 installed=true 且有 skillId 的项）
 *     · 勾选项为 skillId，随消息以 pluginSkillIds 发送，后端注入完整 SKILL.md
 *     · 空态引导（P3）：未安装任何插件时显示「去插件市场安装」跳转 /plugins
 *
 * 设计要点（CLAUDE.md §11.7 / AGENTS.md §8.1）：
 * - position: fixed + 锚点 ref，绕过父级 overflow-hidden 裁切
 * - 静态配置在模块顶层定义，避免每次渲染重建引用
 * - 勾选状态在 command-box 父级持有，本组件纯受控（避免内部状态被卸载丢失）
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Paperclip,
  Plug,
  ChevronRight,
  Loader2,
  Settings as SettingsIcon,
  Search as SearchIcon,
  Check,
  CloudUpload,
  Globe,
  Store,
  Plus,
  AlertTriangle,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { fetchWithWorkspace } from "@/lib/api-client";
import type { Connector } from "@/types/connector";
import { useSmartPosition } from "@/hooks/use-smart-position";
import { useSubmenuPosition } from "@/hooks/use-submenu-position";

// 一级菜单预估高度：5 项 × ~30px + padding ≈ 170px
// 留余量避免实际渲染时反向闪烁
const ESTIMATED_MENU_HEIGHT = 170;

// ============================================================================
// 契约类型
// ============================================================================

/** 已安装外部插件项（/api/plugins/external 返回的 installed=true 子集） */
interface InstalledPluginItem {
  id: string;
  name: string;
  description: string;
  icon: string;
  installed: boolean;
  skillId: string | null;
  /** 信任分级：精选=trusted（人工已验证）/ 社区=community（未经验证） */
  trust?: { trust: "trusted" | "community"; curated: boolean; label: string; hint: string };
}

/** 社区插件是否：未经验证，需强化提示 */
function isCommunity(p: { trust?: InstalledPluginItem["trust"] }): boolean {
  return p.trust?.trust === "community";
}

/** 连接器状态中文标签（菜单置灰行展示，与大脑页状态对齐） */
function connectorStatusLabel(status: string): string {
  switch (status) {
    case "connected":
      return "已连接";
    case "connecting":
      return "连接中";
    case "error":
      return "错误";
    default:
      return "未激活";
  }
}

/** 浏览器画像（子菜单展示用，仅 active 项参与列表渲染） */
interface BrowserProfileSubmenuItem {
  profileId: string;
  name: string;
  status: string;
}

/** 工作空间技能项（/api/skills/list 返回的 active Skill，BUILTIN/EXTERNAL/CUSTOM） */
interface SkillListItem {
  id: string;
  name: string;
  description: string;
  source: string;
  sourceLabel: string;
  version?: string;
  category?: string;
  automationLevel?: number | null;
  isValid: boolean;
  icon: string;
}

interface AddMenuDropdownProps {
  /** 锚定目标 ref（必填）：+ 按钮的 ref，下拉用 position: fixed 精准对齐 */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** 点击"上传文件或照片"时回调（由 command-box 触发隐藏 input.click） */
  onPickFile: () => void;
  /** 关闭回调（点击外部 / ESC） */
  onClose: () => void;
  /** 当前对话已勾选的连接器 ID 列表（受控） */
  selectedConnectorIds: string[];
  /** 切换某个连接器勾选状态（受控回调，command-box 持有真实 state） */
  onToggleConnector: (id: string) => void;
  /** 当前对话已挂载的插件 Skill ID 列表（受控，勾选项 = /api/plugins/external 的 skillId） */
  selectedPluginIds: string[];
  /** 切换某个插件挂载状态（受控回调，command-box 持有真实 state） */
  onTogglePlugin: (skillId: string) => void;
  /** 当前对话已挂载的工作空间技能 ID 列表（受控，勾选项 = /api/skills/list 的 id） */
  selectedSkillIds: string[];
  /** 切换某个技能挂载状态（受控回调，command-box 持有真实 state） */
  onToggleSkill: (skillId: string) => void;
  /** 点击"动态浏览器"时回调（由 command-box 透传，调 openLiveSession + openViewer） */
  onOpenLiveBrowser: () => void;
}

// ============================================================================
// 内部子组件：复选框（受控）
// ============================================================================

function CheckMark({ checked }: { checked: boolean }) {
  if (checked) {
    return (
      <span
        aria-hidden
        className="size-3.5 rounded-[3px] bg-primary flex items-center justify-center shrink-0 ring-1 ring-primary"
      >
        <Check className="size-2.5 text-primary-foreground" strokeWidth={4} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="size-3.5 rounded-[3px] border border-foreground/30 bg-background shrink-0"
    />
  );
}

// ============================================================================
// 主组件
// ============================================================================

export function AddMenuDropdown({
  anchorRef,
  onPickFile,
  onClose,
  selectedConnectorIds,
  onToggleConnector,
  selectedPluginIds,
  onTogglePlugin,
  selectedSkillIds,
  onToggleSkill,
  onOpenLiveBrowser,
}: AddMenuDropdownProps) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const connectorsItemRef = useRef<HTMLButtonElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── 插件子菜单 refs（复用连接器子菜单交互模式） ──
  const pluginsItemRef = useRef<HTMLButtonElement | null>(null);
  const pluginSubmenuRef = useRef<HTMLDivElement | null>(null);
  const pluginSearchInputRef = useRef<HTMLInputElement | null>(null);
  const pluginCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── 技能子菜单 refs（数据源 /api/skills/list，全部 active 技能） ──
  const skillsItemRef = useRef<HTMLButtonElement | null>(null);
  const skillSubmenuRef = useRef<HTMLDivElement | null>(null);
  const skillSearchInputRef = useRef<HTMLInputElement | null>(null);
  const skillCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── 浏览器子菜单 refs（复用连接器/插件子菜单交互模式） ──
  const browserItemRef = useRef<HTMLButtonElement | null>(null);
  const browserSubmenuRef = useRef<HTMLDivElement | null>(null);
  const browserCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 修复 v3.44.04-dev：使用 useSmartPosition 智能方向调整
  const { position, menuRef, isFlipped } = useSmartPosition({
    anchorRef,
    estimatedHeight: ESTIMATED_MENU_HEIGHT,
  });
  
  // 子菜单 hover/active 状态
  const [submenuOpen, setSubmenuOpen] = useState(false);
  // 子菜单内搜索框 query
  const [searchQuery, setSearchQuery] = useState("");

  // 连接器数据
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [connectorsLoading, setConnectorsLoading] = useState(false);
  const [connectorsError, setConnectorsError] = useState<string | null>(null);

  // ── 插件子菜单状态（数据源 /api/plugins/external，仅已安装项） ──
  const [pluginSubmenuOpen, setPluginSubmenuOpen] = useState(false);
  const [pluginSearchQuery, setPluginSearchQuery] = useState("");
  const [plugins, setPlugins] = useState<InstalledPluginItem[] | null>(null);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [pluginsError, setPluginsError] = useState<string | null>(null);

  // ── 技能子菜单状态（数据源 /api/skills/list，工作空间全部 active 技能） ──
  const [skillSubmenuOpen, setSkillSubmenuOpen] = useState(false);
  const [skillSearchQuery, setSkillSearchQuery] = useState("");
  const [skills, setSkills] = useState<SkillListItem[] | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);

  // ── 浏览器子菜单状态（数据源 /api/browser/profiles，展示 active 画像 + 创建入口） ──
  const [browserSubmenuOpen, setBrowserSubmenuOpen] = useState(false);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfileSubmenuItem[] | null>(null);
  const [browserProfilesLoading, setBrowserProfilesLoading] = useState(false);
  const [browserProfilesError, setBrowserProfilesError] = useState<string | null>(null);

  // ---- 连接器搜索过滤（2026-11-12：不再硬过滤 status） ----
  // 此前只显示 status === "connected"：种子连接器默认 available，首启后大脑页
  // 显示 13 张卡而菜单恒为空态，用户感知为「两个列表不是同一份数据」。现改为
  // 与大脑页同一宇宙——全量展示，未连接的置灰并标注状态，勾选仍仅限 connected。
  const visibleConnectors = useMemo(() => {
    if (!connectors) return [];
    const q = searchQuery.trim().toLowerCase();
    return connectors.filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [connectors, searchQuery]);

  // ---- 插件子菜单：展示全部「已安装」插件 + 搜索过滤 ----
  // 2026-11-12：官方办公应用（MCP）skillId=null（不落 Skill 表），此前被
  // `p.installed && p.skillId` 硬过滤掉，装好的官方插件在菜单里永远不可见。
  // 现保留展示，渲染层对无 skillId 的条目显示「对话自动可用」（MCP 工具随
  // 对话链路自动装配，无需 SKILL.md 挂载）。
  const visiblePlugins = useMemo(() => {
    if (!plugins) return [];
    const q = pluginSearchQuery.trim().toLowerCase();
    return plugins
      .filter((p) => p.installed)
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
  }, [plugins, pluginSearchQuery]);

  // ---- 技能子菜单：展示全部 active 技能 + 搜索过滤 ----
  const visibleSkills = useMemo(() => {
    if (!skills) return [];
    const q = skillSearchQuery.trim().toLowerCase();
    return skills.filter(
      (s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
    );
  }, [skills, skillSearchQuery]);

  // ---- 插件子菜单展开时自动聚焦搜索框 ----
  useEffect(() => {
    if (!pluginSubmenuOpen) return;
    const raf = requestAnimationFrame(() => {
      pluginSearchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [pluginSubmenuOpen]);

  // ---- 技能子菜单展开时自动聚焦搜索框 ----
  useEffect(() => {
    if (!skillSubmenuOpen) return;
    const raf = requestAnimationFrame(() => {
      skillSearchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [skillSubmenuOpen]);

  // 插件子菜单方向（useSubmenuPosition：视口底部时向上翻转，避免被对话框/窗口遮挡）
  const pluginPlacement = useSubmenuPosition({
    anchorRef: pluginsItemRef,
    submenuRef: pluginSubmenuRef,
    open: pluginSubmenuOpen,
    estimatedHeight: 320,
  });

  // ---- 技能子菜单方向（useSubmenuPosition：视口底部时向上翻转） ----
  const skillPlacement = useSubmenuPosition({
    anchorRef: skillsItemRef,
    submenuRef: skillSubmenuRef,
    open: skillSubmenuOpen,
    estimatedHeight: 360,
  });

  // 浏览器子菜单方向（useSubmenuPosition：视口底部时向上翻转，避免被对话框/窗口遮挡）
  const browserPlacement = useSubmenuPosition({
    anchorRef: browserItemRef,
    submenuRef: browserSubmenuRef,
    open: browserSubmenuOpen,
    estimatedHeight: 240,
  });

  // ---- 拉取外部插件列表（插件子菜单首次展开时触发） ----
  useEffect(() => {
    if (!pluginSubmenuOpen) return;
    if (plugins !== null) return; // 已加载则跳过（重新打开菜单时组件重挂载自然刷新）
    let cancelled = false;
    // 2026-11-03 PPT 插件挂载修复：与技能列表一致改用 fetchWithWorkspace。
    // 此前裸 fetch 不带 x-workspace-id，dev bypass 会话在服务端回退解析到
    // 「DB 首个 workspace」（可能是空的诊断工作空间），插件列表恒为空态，
    // 导致无法在对话框挂载 PPT 插件。
    fetchWithWorkspace("/api/plugins/external")
      .then((res) => res.json().then((j) => ({ ok: res.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok || j?.success === false) {
          throw new Error(j?.error?.message || j?.error || "加载插件失败");
        }
        const list = (j?.data?.plugins ?? []) as InstalledPluginItem[];
        setPlugins(list);
        setPluginsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setPluginsError(err instanceof Error ? err.message : "加载插件失败");
        setPluginsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pluginSubmenuOpen, plugins]);

  // ---- 拉取工作空间技能列表（技能子菜单首次展开时触发） ----
  useEffect(() => {
    if (!skillSubmenuOpen) return;
    if (skills !== null) return; // 已加载则跳过（重新打开菜单时组件重挂载自然刷新）
    let cancelled = false;
    fetchWithWorkspace("/api/skills/list")
      .then((res) => res.json().then((j) => ({ ok: res.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok || j?.success === false) {
          throw new Error(j?.error?.message || j?.error || "加载技能失败");
        }
        const list = (j?.data?.skills ?? []) as SkillListItem[];
        setSkills(list);
        setSkillsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setSkillsError(err instanceof Error ? err.message : "加载技能失败");
        setSkillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [skillSubmenuOpen, skills]);

  // ---- 拉取浏览器画像列表（浏览器子菜单首次展开时触发） ----
  useEffect(() => {
    if (!browserSubmenuOpen) return;
    if (browserProfiles !== null) return; // 已加载则跳过
    let cancelled = false;
    fetchWithWorkspace("/api/browser/profiles")
      .then((res) => res.json().then((j) => ({ ok: res.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok || j?.success === false) {
          throw new Error(j?.error?.message || j?.error || "加载浏览器画像失败");
        }
        const list = (j?.data?.profiles ?? []) as BrowserProfileSubmenuItem[];
        setBrowserProfiles(list);
        setBrowserProfilesLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setBrowserProfilesError(err instanceof Error ? err.message : "加载浏览器画像失败");
        setBrowserProfilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [browserSubmenuOpen, browserProfiles]);

  // ---- 子菜单展开时自动聚焦搜索框（连续多选场景的肌肉记忆） ----
  useEffect(() => {
    if (!submenuOpen) return;
    // requestAnimationFrame 避免与 framer-motion 布局动画抢焦点
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [submenuOpen]);

  // 连接器子菜单方向（useSubmenuPosition：视口底部时向上翻转，避免被对话框/窗口遮挡）
  const connectorPlacement = useSubmenuPosition({
    anchorRef: connectorsItemRef,
    submenuRef,
    open: submenuOpen,
    estimatedHeight: 320,
  });

  // ---- 拉取连接器列表（子菜单首次展开时触发，避免冷启动时无谓请求） ----
  // 2026-11-12 修复：改用 fetchWithWorkspace。此前裸 fetch 不带 x-workspace-id，
  // 服务端回退 findFirst 按 userId 找「最近一条成员记录」——多工作空间用户会
  // 解析到与当前 UI 工作空间不同的区，导致菜单连接器列表与【智慧大脑 → 连接器】
  // 对不上（同 2026-11-03 插件菜单同款 bug，当时只修了插件漏了连接器）。
  useEffect(() => {
    if (!submenuOpen) return;
    if (connectors !== null) return; // 已加载则跳过
    let cancelled = false;
    fetchWithWorkspace("/api/connectors")
      .then((res) => res.json().then((j) => ({ ok: res.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok || j?.success === false) {
          throw new Error(j?.error?.message || j?.error || "加载连接器失败");
        }
        const list = (j?.data?.connectors ?? []) as Connector[];
        setConnectors(list);
        setConnectorsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setConnectorsError(err instanceof Error ? err.message : "加载连接器失败");
        setConnectorsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [submenuOpen, connectors]);

  // ---- 外部点击 / ESC 关闭 ----
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current && menuRef.current.contains(target)) return;
      if (submenuRef.current && submenuRef.current.contains(target)) return;
      if (pluginSubmenuRef.current && pluginSubmenuRef.current.contains(target)) return;
      if (browserSubmenuRef.current && browserSubmenuRef.current.contains(target)) return;
      if (skillSubmenuRef.current && skillSubmenuRef.current.contains(target)) return;
      if (anchorRef.current && anchorRef.current.contains(target)) return;
      onClose();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [onClose, anchorRef]);

  // ---- 子菜单 hover 缓冲（200ms 延迟关闭，避免鼠标跨子菜单时闪烁） ----
  const openSubmenu = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setSubmenuOpen(true);
    if (connectors === null) {
      setConnectorsLoading(true);
      setConnectorsError(null);
    }
  };
  const scheduleCloseSubmenu = () => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      setSubmenuOpen(false);
      closeTimerRef.current = null;
    }, 200);
  };
  const cancelCloseSubmenu = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  // ---- 插件子菜单 hover 缓冲（同连接器：200ms 延迟关闭） ----
  const openPluginSubmenu = () => {
    if (pluginCloseTimerRef.current) {
      clearTimeout(pluginCloseTimerRef.current);
      pluginCloseTimerRef.current = null;
    }
    setPluginSubmenuOpen(true);
    if (plugins === null) {
      setPluginsLoading(true);
      setPluginsError(null);
    }
  };
  const scheduleClosePluginSubmenu = () => {
    if (pluginCloseTimerRef.current) clearTimeout(pluginCloseTimerRef.current);
    pluginCloseTimerRef.current = setTimeout(() => {
      setPluginSubmenuOpen(false);
      pluginCloseTimerRef.current = null;
    }, 200);
  };
  const cancelClosePluginSubmenu = () => {
    if (pluginCloseTimerRef.current) {
      clearTimeout(pluginCloseTimerRef.current);
      pluginCloseTimerRef.current = null;
    }
  };
  useEffect(() => {
    return () => {
      if (pluginCloseTimerRef.current) clearTimeout(pluginCloseTimerRef.current);
    };
  }, []);

  // ---- 技能子菜单 hover 缓冲（同插件/连接器：80ms 延迟关闭） ----
  const openSkillSubmenu = () => {
    if (skillCloseTimerRef.current) {
      clearTimeout(skillCloseTimerRef.current);
      skillCloseTimerRef.current = null;
    }
    setSkillSubmenuOpen(true);
    if (skills === null) {
      setSkillsLoading(true);
      setSkillsError(null);
    }
  };
  const scheduleCloseSkillSubmenu = () => {
    if (skillCloseTimerRef.current) clearTimeout(skillCloseTimerRef.current);
    skillCloseTimerRef.current = setTimeout(() => {
      setSkillSubmenuOpen(false);
      skillCloseTimerRef.current = null;
    }, 200);
  };
  const cancelCloseSkillSubmenu = () => {
    if (skillCloseTimerRef.current) {
      clearTimeout(skillCloseTimerRef.current);
      skillCloseTimerRef.current = null;
    }
  };
  useEffect(() => {
    return () => {
      if (skillCloseTimerRef.current) clearTimeout(skillCloseTimerRef.current);
    };
  }, []);

  // ---- 浏览器子菜单 hover 缓冲（同连接器：200ms 延迟关闭） ----
  const openBrowserSubmenu = () => {
    if (browserCloseTimerRef.current) {
      clearTimeout(browserCloseTimerRef.current);
      browserCloseTimerRef.current = null;
    }
    setBrowserSubmenuOpen(true);
    if (browserProfiles === null) {
      setBrowserProfilesLoading(true);
      setBrowserProfilesError(null);
    }
  };
  const scheduleCloseBrowserSubmenu = () => {
    if (browserCloseTimerRef.current) clearTimeout(browserCloseTimerRef.current);
    browserCloseTimerRef.current = setTimeout(() => {
      setBrowserSubmenuOpen(false);
      browserCloseTimerRef.current = null;
    }, 200);
  };
  const cancelCloseBrowserSubmenu = () => {
    if (browserCloseTimerRef.current) {
      clearTimeout(browserCloseTimerRef.current);
      browserCloseTimerRef.current = null;
    }
  };
  useEffect(() => {
    return () => {
      if (browserCloseTimerRef.current) clearTimeout(browserCloseTimerRef.current);
    };
  }, []);

  // ---- 当前 active 画像名（作为"动态浏览器"项右侧提示，无则留空） ----
  const activeProfileName = useMemo(() => {
    if (!browserProfiles) return "";
    const active = browserProfiles.find((p) => p.status === "active");
    return active?.name ?? "";
  }, [browserProfiles]);

  // ---- 操作 ----
  const handlePickFile = () => {
    onPickFile();
    onClose();
  };
  const handleOpenLiveBrowser = () => {
    onOpenLiveBrowser();
    onClose();
  };
  // 创建配置文件 → 跳转浏览器画像设置页（新用户使用动态浏览器的关键入口）
  const handleCreateBrowserProfile = () => {
    onClose();
    router.push("/settings/system?section=browser-profiles");
  };
  const handleManageConnectors = () => {
    onClose();
    router.push("/brain/connectors");
  };
  const handleAddFromCloud = () => {
    onClose();
    toast.info("从云端添加连接器正在开发中…", {
      description: "未来版本将支持 OneDrive / Google Drive / 飞书云空间等三方存储直连。",
    });
  };
  // 勾选切换：不关闭菜单，便于连续多选
  const handleToggleConnectorItem = (id: string) => {
    onToggleConnector(id);
  };
  // 插件挂载切换：不关闭菜单，便于连续多选
  const handleTogglePluginItem = (skillId: string) => {
    onTogglePlugin(skillId);
  };
  // 技能挂载切换：不关闭菜单，便于连续多选
  const handleToggleSkillItem = (skillId: string) => {
    onToggleSkill(skillId);
  };
  // P3 空态引导 / 管理入口：跳转插件市场
  const handleGoPluginsMarket = () => {
    onClose();
    router.push("/plugins");
  };

  return (
    <>
      {/* 一级菜单 */}
      <motion.div
        ref={menuRef}
        initial={{ opacity: 0, y: isFlipped ? 4 : -4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: isFlipped ? 4 : -4 }}
        transition={{ duration: 0.12 }}
        style={{
          position: "fixed",
          top: position?.top ?? -9999,
          left: position?.left ?? -9999,
          visibility: position ? "visible" : "hidden",
        }}
        className={cn(
          "z-50",
          "min-w-50 rounded-lg border border-border shadow-lg",
          "bg-popover text-popover-foreground p-1",
        )}
        role="menu"
        aria-label="附件与连接器"
      >
        {/* 1. 上传文件或照片 */}
        <button
          type="button"
          onClick={handlePickFile}
          className={cn(
            "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
            "text-foreground/80 hover:bg-accent hover:text-foreground",
          )}
          role="menuitem"
          data-testid="add-menu-upload"
        >
          <Paperclip className="size-3.5 text-foreground/60 shrink-0" />
          <span className="flex-1 text-left">上传文件或照片</span>
        </button>

        {/* 2. 动态浏览器（hover 展开子菜单：active 画像 + 创建配置文件；点击仍直接打开实时浏览器） */}
        <button
          ref={browserItemRef}
          type="button"
          onMouseEnter={openBrowserSubmenu}
          onMouseLeave={scheduleCloseBrowserSubmenu}
          onClick={handleOpenLiveBrowser}
          className={cn(
            "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
            "text-foreground/80 hover:bg-accent hover:text-foreground",
            browserSubmenuOpen && "bg-accent text-foreground",
          )}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={browserSubmenuOpen}
          data-testid="add-menu-dynamic-browser"
        >
          <Globe className="size-3.5 text-foreground/60 shrink-0" />
          <span className="flex-1 text-left">动态浏览器</span>
          {activeProfileName && (
            <span className="text-[11px] text-muted-foreground truncate max-w-28 shrink-0">
              {activeProfileName}
            </span>
          )}
          <ChevronRight className="size-3.5 text-foreground/40 shrink-0" />
        </button>

        {/* 3. 连接器（hover 展开子菜单） */}
        <button
          ref={connectorsItemRef}
          type="button"
          onMouseEnter={openSubmenu}
          onMouseLeave={scheduleCloseSubmenu}
          onClick={() => {
            const willOpen = !submenuOpen;
            setSubmenuOpen(willOpen);
            if (willOpen && connectors === null) {
              setConnectorsLoading(true);
              setConnectorsError(null);
            }
          }}
          className={cn(
            "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
            "text-foreground/80 hover:bg-accent hover:text-foreground",
            submenuOpen && "bg-accent text-foreground",
          )}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={submenuOpen}
          data-testid="add-menu-connectors"
        >
          <Plug className="size-3.5 text-foreground/60 shrink-0" />
          <span className="flex-1 text-left">连接器</span>
          <ChevronRight className="size-3.5 text-foreground/40 shrink-0" />
        </button>

        {/* 4. 插件（hover 展开子菜单：已安装插件多选挂载） */}
        <button
          ref={pluginsItemRef}
          type="button"
          onMouseEnter={openPluginSubmenu}
          onMouseLeave={scheduleClosePluginSubmenu}
          onClick={() => setPluginSubmenuOpen((v) => !v)}
          className={cn(
            "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
            "text-foreground/80 hover:bg-accent hover:text-foreground",
            pluginSubmenuOpen && "bg-accent text-foreground",
          )}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={pluginSubmenuOpen}
          data-testid="add-menu-plugins"
        >
          <Store className="size-3.5 text-foreground/60 shrink-0" />
          <span className="flex-1 text-left">插件</span>
          {selectedPluginIds.length > 0 && (
            <span className="text-[10px] font-mono text-primary bg-primary/10 rounded-full px-1.5 py-0.5 shrink-0">
              {selectedPluginIds.length}
            </span>
          )}
          <ChevronRight className="size-3.5 text-foreground/40 shrink-0" />
        </button>

        {/* 5. 技能（hover 展开子菜单：工作空间全部 active 技能多选挂载） */}
        <button
          ref={skillsItemRef}
          type="button"
          onMouseEnter={openSkillSubmenu}
          onMouseLeave={scheduleCloseSkillSubmenu}
          onClick={() => setSkillSubmenuOpen((v) => !v)}
          className={cn(
            "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
            "text-foreground/80 hover:bg-accent hover:text-foreground",
            skillSubmenuOpen && "bg-accent text-foreground",
          )}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={skillSubmenuOpen}
          data-testid="add-menu-skills"
        >
          <Sparkles className="size-3.5 text-foreground/60 shrink-0" />
          <span className="flex-1 text-left">技能</span>
          {selectedSkillIds.length > 0 && (
            <span className="text-[10px] font-mono text-primary bg-primary/10 rounded-full px-1.5 py-0.5 shrink-0">
              {selectedSkillIds.length}
            </span>
          )}
          <ChevronRight className="size-3.5 text-foreground/40 shrink-0" />
        </button>
      </motion.div>

      {/* 二级子菜单：连接器多选（注入本轮对话上下文） */}
      <AnimatePresenceHelper open={submenuOpen}>
        <motion.div
          ref={submenuRef}
          initial={{ opacity: 0, y: connectorPlacement?.isFlipped ? 8 : -8, x: 0 }}
          animate={{ opacity: 1, y: 0, x: 0 }}
          exit={{ opacity: 0, y: connectorPlacement?.isFlipped ? 8 : -8, x: 0 }}
          transition={{ duration: 0.12 }}
          onMouseEnter={cancelCloseSubmenu}
          onMouseLeave={scheduleCloseSubmenu}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: connectorPlacement?.top ?? -9999,
            left: connectorPlacement?.left ?? -9999,
            visibility: connectorPlacement ? "visible" : "hidden",
          }}
          className={cn(
            "z-50",
            "min-w-64 rounded-lg border border-border shadow-lg",
            "bg-popover text-popover-foreground p-1",
          )}
          role="menu"
          aria-label="连接器列表"
          data-testid="add-menu-connectors-submenu"
        >
          {/* 顶部搜索框（实时按 name 过滤） */}
          <div className="px-1 pb-1.5">
            <div className="relative">
              <SearchIcon className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索连接器"
                aria-label="搜索连接器"
                className={cn(
                  "w-full h-7 pl-7 pr-2 text-[12px]",
                  "bg-accent/30 border border-border/60 rounded-md",
                  "outline-none focus:border-primary/50 focus:bg-background",
                  "placeholder:text-muted-foreground/70",
                  "transition-colors",
                )}
                data-testid="add-menu-connector-search"
                // 阻止 mousedown 冒泡，避免被"点击外部关闭"误关
                onMouseDown={(e) => e.stopPropagation()}
                // 阻止 keydown 冒泡到 document（避免 ESC 误关）
                onKeyDown={(e) => e.stopPropagation()}
              />
            </div>
          </div>

          {/* 加载 / 错误 / 空态 */}
          {connectorsLoading && (
            <div className="flex items-center gap-2 px-2.5 py-3 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载连接器…</span>
            </div>
          )}

          {connectorsError && (
            <div className="px-2.5 py-2 text-[12px] text-destructive">
              {connectorsError}
            </div>
          )}

          {connectors && connectors.length === 0 && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
              暂未配置连接器，请前往
              <button
                type="button"
                onClick={handleManageConnectors}
                className="text-primary hover:underline ml-0.5"
              >
                管理连接器
              </button>
            </div>
          )}

          {/* 取消状态硬过滤后，此分支只可能因搜索词未命中触发 */}
          {connectors && connectors.length > 0 && visibleConnectors.length === 0 && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
              {`未找到与 "${searchQuery}" 匹配的连接器`}
            </div>
          )}

          {/* 连接器列表（全量状态：connected 可勾选，其余置灰展示状态标签） */}
          {visibleConnectors.length > 0 && (
            <div className="max-h-48 overflow-y-auto" data-testid="add-menu-connector-list">
              {visibleConnectors.map((c) => {
                const connected = c.status === "connected";
                const checked = connected && selectedConnectorIds.includes(c.id);
                return connected ? (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleToggleConnectorItem(c.id)}
                    className={cn(
                      "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                      "text-foreground/80 hover:bg-accent hover:text-foreground",
                      checked && "bg-accent/60 text-foreground",
                    )}
                    role="menuitemcheckbox"
                    aria-checked={checked}
                    data-testid={`add-menu-connector-${c.id}`}
                  >
                    <span className="text-[15px] shrink-0 leading-none">{c.iconEmoji || "🔌"}</span>
                    <span className="flex-1 truncate">{c.name}</span>
                    <CheckMark checked={checked} />
                  </button>
                ) : (
                  <button
                    key={c.id}
                    type="button"
                    onClick={handleManageConnectors}
                    title={`该连接器${connectorStatusLabel(c.status)}——点击前往智慧大脑完成激活`}
                    className={cn(
                      "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] text-left",
                      "text-muted-foreground/60 hover:bg-accent/40",
                    )}
                    role="menuitem"
                    aria-disabled
                    data-testid={`add-menu-connector-${c.id}`}
                  >
                    <span className="text-[15px] shrink-0 leading-none opacity-50">
                      {c.iconEmoji || "🔌"}
                    </span>
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="inline-flex items-center shrink-0 rounded-full bg-muted/40 border border-border/40 px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">
                      {connectorStatusLabel(c.status)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 底部固定区：从云端添加 + 管理连接器 */}
          <div className="mt-1 pt-1 border-t border-border/60">
            <button
              type="button"
              onClick={handleAddFromCloud}
              className={cn(
                "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[12px] transition-colors",
                "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              role="menuitem"
              data-testid="add-menu-add-from-cloud"
            >
              <CloudUpload className="size-3.5 shrink-0" />
              <span className="flex-1 text-left">从云端添加文件</span>
              <ChevronRight className="size-3 shrink-0" />
            </button>
            <button
              type="button"
              onClick={handleManageConnectors}
              className={cn(
                "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[12px] transition-colors",
                "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              role="menuitem"
              data-testid="add-menu-manage-connectors"
            >
              <SettingsIcon className="size-3.5 shrink-0" />
              <span className="flex-1 text-left">管理连接器</span>
              <ChevronRight className="size-3 shrink-0" />
            </button>
          </div>
        </motion.div>
      </AnimatePresenceHelper>

      {/* 二级子菜单：插件多选（挂载已安装插件能力到本轮对话） */}
      <AnimatePresenceHelper open={pluginSubmenuOpen}>
        <motion.div
          ref={pluginSubmenuRef}
          initial={{ opacity: 0, y: pluginPlacement?.isFlipped ? 8 : -8, x: 0 }}
          animate={{ opacity: 1, y: 0, x: 0 }}
          exit={{ opacity: 0, y: pluginPlacement?.isFlipped ? 8 : -8, x: 0 }}
          transition={{ duration: 0.12 }}
          onMouseEnter={cancelClosePluginSubmenu}
          onMouseLeave={scheduleClosePluginSubmenu}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: pluginPlacement?.top ?? -9999,
            left: pluginPlacement?.left ?? -9999,
            visibility: pluginPlacement ? "visible" : "hidden",
          }}
          className={cn(
            "z-50",
            "min-w-64 rounded-lg border border-border shadow-lg",
            "bg-popover text-popover-foreground p-1",
          )}
          role="menu"
          aria-label="已安装插件列表"
          data-testid="add-menu-plugins-submenu"
        >
          {/* 顶部搜索框 */}
          <div className="px-1 pb-1.5">
            <div className="relative">
              <SearchIcon className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                ref={pluginSearchInputRef}
                type="text"
                value={pluginSearchQuery}
                onChange={(e) => setPluginSearchQuery(e.target.value)}
                placeholder="搜索插件"
                aria-label="搜索插件"
                className={cn(
                  "w-full h-7 pl-7 pr-2 text-[12px]",
                  "bg-accent/30 border border-border/60 rounded-md",
                  "outline-none focus:border-primary/50 focus:bg-background",
                  "placeholder:text-muted-foreground/70",
                  "transition-colors",
                )}
                data-testid="add-menu-plugin-search"
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </div>
          </div>

          {/* 加载 / 错误 / 空态（P3：空态引导去插件市场） */}
          {pluginsLoading && (
            <div className="flex items-center gap-2 px-2.5 py-3 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载已安装插件…</span>
            </div>
          )}

          {pluginsError && (
            <div className="px-2.5 py-2 text-[12px] text-destructive">
              {pluginsError}
            </div>
          )}

          {plugins && plugins.every((p) => !p.installed) && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground" data-testid="add-menu-plugins-empty">
              还没有已安装的插件
              <button
                type="button"
                onClick={handleGoPluginsMarket}
                className="text-primary hover:underline ml-1"
              >
                去插件市场安装 →
              </button>
            </div>
          )}

          {plugins && plugins.some((p) => p.installed) && visiblePlugins.length === 0 && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
              {pluginSearchQuery
                ? `未找到与 "${pluginSearchQuery}" 匹配的已安装插件`
                : "暂无可挂载的插件"}
            </div>
          )}

          {/* 已安装插件列表（勾选 = 挂载到本轮对话；按信任分级归类展示） */}
          {visiblePlugins.length > 0 && (
            <div className="max-h-52 overflow-y-auto" data-testid="add-menu-plugin-list">
              {(() => {
                const trusted = visiblePlugins.filter((p) => !isCommunity(p));
                const community = visiblePlugins.filter(isCommunity);
                const renderRow = (p: InstalledPluginItem) => {
                  const checked = !!p.skillId && selectedPluginIds.includes(p.skillId);
                  const cm = isCommunity(p);
                  // 官方 MCP 插件（skillId=null）：工具随对话自动装配，无需挂载勾选
                  const autoAvailable = !p.skillId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        if (autoAvailable) {
                          toast.info(`${p.name} 的工具在对话中自动可用`, {
                            description: "官方 MCP 插件无需勾选挂载，直接对话即可调用其工具。",
                          });
                          return;
                        }
                        handleTogglePluginItem(p.skillId!);
                      }}
                      className={cn(
                        "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                        "text-foreground/80 hover:bg-accent hover:text-foreground",
                        checked && "bg-accent/60 text-foreground",
                      )}
                      role={autoAvailable ? "menuitem" : "menuitemcheckbox"}
                      aria-checked={autoAvailable ? undefined : checked}
                      title={p.trust?.hint ? `${p.description}\n${p.trust.hint}` : p.description}
                      data-testid={`add-menu-plugin-${p.id}`}
                    >
                      <span className="text-[15px] shrink-0 leading-none">{p.icon || "🧩"}</span>
                      <span className="flex-1 truncate">{p.name}</span>
                      {autoAvailable ? (
                        <span className="inline-flex items-center shrink-0 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[9px] font-semibold text-success">
                          对话自动可用
                        </span>
                      ) : cm ? (
                        <span className="inline-flex items-center shrink-0 rounded-full bg-muted/50 border border-border/40 px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">
                          未验证
                        </span>
                      ) : (
                        <span className="inline-flex items-center shrink-0 rounded-full bg-info/10 border border-info/20 px-1.5 py-0.5 text-[9px] font-semibold text-info">
                          已验证
                        </span>
                      )}
                      {!autoAvailable && <CheckMark checked={checked} />}
                    </button>
                  );
                };
                return (
                  <>
                    {community.length > 0 && (
                      <div className="px-1 pt-0.5 pb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">
                        <AlertTriangle className="size-2.5 text-muted-foreground" />
                        社区插件 · 未经验证
                        <span className="text-hint ml-auto">{community.length}</span>
                      </div>
                    )}
                    {community.map(renderRow)}
                    {trusted.length > 0 && (
                      <div className="px-1 pt-1.5 pb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">
                        已验证插件
                        <span className="text-hint ml-auto">{trusted.length}</span>
                      </div>
                    )}
                    {trusted.map(renderRow)}
                  </>
                );
              })()}
            </div>
          )}

          {/* 底部固定区：插件市场管理入口 */}
          <div className="mt-1 pt-1 border-t border-border/60">
            <button
              type="button"
              onClick={handleGoPluginsMarket}
              className={cn(
                "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[12px] transition-colors",
                "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              role="menuitem"
              data-testid="add-menu-manage-plugins"
            >
              <Store className="size-3.5 shrink-0" />
              <span className="flex-1 text-left">插件市场（安装 / 卸载）</span>
              <ChevronRight className="size-3 shrink-0" />
            </button>
          </div>
        </motion.div>
      </AnimatePresenceHelper>

      {/* 二级子菜单：浏览器画像（active 画像快捷打开 + 创建配置文件入口） */}
      <AnimatePresenceHelper open={browserSubmenuOpen}>
        <motion.div
          ref={browserSubmenuRef}
          initial={{ opacity: 0, y: browserPlacement?.isFlipped ? 8 : -8, x: 0 }}
          animate={{ opacity: 1, y: 0, x: 0 }}
          exit={{ opacity: 0, y: browserPlacement?.isFlipped ? 8 : -8, x: 0 }}
          transition={{ duration: 0.12 }}
          onMouseEnter={cancelCloseBrowserSubmenu}
          onMouseLeave={scheduleCloseBrowserSubmenu}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: browserPlacement?.top ?? -9999,
            left: browserPlacement?.left ?? -9999,
            visibility: browserPlacement ? "visible" : "hidden",
          }}
          className={cn(
            "z-50",
            "min-w-56 rounded-lg border border-border shadow-lg",
            "bg-popover text-popover-foreground p-1",
          )}
          role="menu"
          aria-label="浏览器画像列表"
          data-testid="add-menu-browser-submenu"
        >
          {/* 画像列表（仅 status === "active"） */}
          {browserProfilesLoading && (
            <div className="flex items-center gap-2 px-2.5 py-2 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载画像…</span>
            </div>
          )}

          {browserProfilesError && (
            <div className="px-2.5 py-2 text-[12px] text-destructive">{browserProfilesError}</div>
          )}

          {browserProfiles &&
            browserProfiles.filter((p) => p.status === "active").length === 0 && (
              <div className="px-2.5 py-2 text-[12px] text-muted-foreground">
                暂无 active 画像，请先创建
              </div>
            )}

          {browserProfiles &&
            browserProfiles.filter((p) => p.status === "active").length > 0 && (
              <div className="max-h-40 overflow-y-auto" data-testid="add-menu-browser-profile-list">
                {browserProfiles
                  .filter((p) => p.status === "active")
                  .map((p) => (
                    <button
                      key={p.profileId}
                      type="button"
                      onClick={handleOpenLiveBrowser}
                      className={cn(
                        "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                        "text-foreground/80 hover:bg-accent hover:text-foreground",
                      )}
                      role="menuitem"
                      data-testid={`add-menu-browser-profile-${p.profileId}`}
                    >
                      <Globe className="size-3.5 text-foreground/60 shrink-0" />
                      <span className="flex-1 truncate">{p.name}</span>
                      <Check className="size-3.5 text-primary shrink-0" />
                    </button>
                  ))}
              </div>
            )}

          {/* 创建配置文件 → 跳转浏览器画像设置页 */}
          <div className="mt-1 pt-1 border-t border-border/60">
            <button
              type="button"
              onClick={handleCreateBrowserProfile}
              className={cn(
                "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
                "text-foreground/80 hover:bg-accent hover:text-foreground",
              )}
              role="menuitem"
              data-testid="add-menu-create-browser-profile"
            >
              <Plus className="size-3.5 text-foreground/60 shrink-0" />
              <span className="flex-1 text-left">创建配置文件</span>
            </button>
          </div>
        </motion.div>
      </AnimatePresenceHelper>

      {/* 二级子菜单：技能多选（挂载工作空间 active 技能能力到本轮对话） */}
      <AnimatePresenceHelper open={skillSubmenuOpen}>
        <motion.div
          ref={skillSubmenuRef}
          initial={{ opacity: 0, y: skillPlacement?.isFlipped ? 8 : -8, x: 0 }}
          animate={{ opacity: 1, y: 0, x: 0 }}
          exit={{ opacity: 0, y: skillPlacement?.isFlipped ? 8 : -8, x: 0 }}
          transition={{ duration: 0.12 }}
          onMouseEnter={cancelCloseSkillSubmenu}
          onMouseLeave={scheduleCloseSkillSubmenu}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: skillPlacement?.top ?? -9999,
            left: skillPlacement?.left ?? -9999,
            visibility: skillPlacement ? "visible" : "hidden",
          }}
          className={cn(
            "z-50",
            "min-w-60 rounded-lg border border-border shadow-lg",
            "bg-popover text-popover-foreground p-1",
          )}
          role="menu"
          aria-label="技能列表"
          data-testid="add-menu-skill-submenu"
        >
          {/* 顶部搜索框 */}
          <div className="px-1 pb-1.5">
            <div className="relative">
              <SearchIcon className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                ref={skillSearchInputRef}
                type="text"
                value={skillSearchQuery}
                onChange={(e) => setSkillSearchQuery(e.target.value)}
                placeholder="搜索技能"
                aria-label="搜索技能"
                className={cn(
                  "w-full h-7 pl-7 pr-2 text-[12px]",
                  "bg-accent/30 border border-border/60 rounded-md",
                  "outline-none focus:border-primary/50 focus:bg-background",
                  "placeholder:text-muted-foreground/70",
                  "transition-colors",
                )}
                data-testid="add-menu-skill-search"
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </div>
          </div>

          {/* 加载 / 错误 / 空态 */}
          {skillsLoading && (
            <div className="flex items-center gap-2 px-2.5 py-3 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载技能…</span>
            </div>
          )}

          {skillsError && (
            <div className="px-2.5 py-2 text-[12px] text-destructive">{skillsError}</div>
          )}

          {skills && skills.length === 0 && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
              当前工作空间还没有可挂载的技能
            </div>
          )}

          {skills && skills.length > 0 && visibleSkills.length === 0 && (
            <div className="px-2.5 py-3 text-[12px] text-muted-foreground">
              {skillSearchQuery
                ? `未找到与 "${skillSearchQuery}" 匹配的技能`
                : "暂无可挂载的技能"}
            </div>
          )}

          {/* 技能列表（按来源徽标分组展示，勾选 = 挂载到本轮对话） */}
          {visibleSkills.length > 0 && (
            <div className="max-h-52 overflow-y-auto" data-testid="add-menu-skill-list">
              {visibleSkills.map((s) => {
                const checked = selectedSkillIds.includes(s.id);
                const srcBadge =
                  s.sourceLabel === "内置"
                    ? "bg-info/10 border-info/20 text-info"
                    : s.sourceLabel === "外部"
                      ? "bg-success/10 border-success/20 text-success"
                      : "bg-info/10 border-info/20 text-info";
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleToggleSkillItem(s.id)}
                    className={cn(
                      "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors text-left",
                      "text-foreground/80 hover:bg-accent hover:text-foreground",
                      checked && "bg-accent/60 text-foreground",
                    )}
                    role="menuitemcheckbox"
                    aria-checked={checked}
                    title={s.description || s.name}
                    data-testid={`add-menu-skill-${s.id}`}
                  >
                    <CheckMark checked={checked} />
                    <span className="flex-1 truncate">{s.name}</span>
                    <span className={cn("inline-flex items-center shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold", srcBadge)}>
                      {s.sourceLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </motion.div>
      </AnimatePresenceHelper>
    </>
  );
}

// ============================================================================
// 本地 AnimatePresence 包装（避免每个使用方 import framer-motion）
// ============================================================================
function AnimatePresenceHelper({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  return <AnimatePresence>{open ? children : null}</AnimatePresence>;
}
