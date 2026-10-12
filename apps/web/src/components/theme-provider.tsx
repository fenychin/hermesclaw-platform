"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

export type Theme = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

/** 主题持久化 key（与根布局防闪白脚本、偏好设置页同步） */
const STORAGE_KEY = "theme";
const MEDIA = "(prefers-color-scheme: dark)";

/** 从 localStorage 读取存储的主题（服务端/SSR 安全；未存储或未知值回退到默认深色） */
function readStoredTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "dark" || stored === "light" || stored === "system"
    ? stored
    : "dark";
}

/** 计算实际解析后的主题 */
function getResolvedTheme(theme: Theme): ResolvedTheme {
  const systemDark = window.matchMedia(MEDIA).matches;
  return theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
}

/** 将主题应用为 <html> 上的 dark class，并返回解析结果 */
function applyTheme(theme: Theme): ResolvedTheme {
  const resolved = getResolvedTheme(theme);
  document.documentElement.classList.toggle("dark", resolved === "dark");
  return resolved;
}

/** 将解析主题同步到 <meta name="theme-color">：读取 body 应用主题后的计算背景色（源自 --background 设计令牌），避免硬编码 */
function syncMetaThemeColor(): void {
  if (typeof document === "undefined") return;
  const rgb = getComputedStyle(document.body).backgroundColor;
  // 未着色/透明时跳过更新，保留 layout.tsx viewport 注入的静态 prefers-color-scheme 默认值
  if (!rgb || rgb === "rgba(0, 0, 0, 0)" || rgb === "transparent") return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", rgb);
}

/**
 * 全局主题 Provider（客户端）。
 * —— 初始 theme 从 localStorage 惰性读取，与根布局首屏防闪白脚本一致，避免闪烁
 * —— system 模式仅在 theme===system 时订阅操作系统偏好变化并实时切换
 * —— setTheme 立即写 localStorage + 应用 class，实现"保存即生效"
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => {
    if (typeof window === "undefined") return "dark";
    // 直接按存储值计算解析主题，并同步到 <html> class：
    // 注入脚本加上的 dark 会被 React 水合覆盖，这里在初始化阶段重新应用一次
    return applyTheme(theme);
  });

  // 初次挂载 / theme 变化时，兜底把解析主题应用到 <html> class
  // （注入脚本加上的 dark 会被 React 水合覆盖 class，这里重新应用一次；
  //    纯 DOM 同步即可，resolvedTheme 状态已由 useState 初始化 / setTheme 回调维护）
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // system 模式下监听系统主题变化（重订阅而非依赖 ref）
  useEffect(() => {
    if (theme !== "system") return;
    const mq = window.matchMedia(MEDIA);
    const handler = () => setResolvedTheme(applyTheme("system"));
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  // 解析主题变化后同步浏览器工具栏色（浅色下覆盖静态 prefers-color-scheme media 默认值）
  useEffect(() => {
    syncMetaThemeColor();
  }, [resolvedTheme]);

  const setTheme = useCallback((next: Theme) => {
    localStorage.setItem(STORAGE_KEY, next);
    setThemeState(next);
    setResolvedTheme(applyTheme(next));
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}
