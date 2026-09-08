"use client";

/**
 * VncBrowserPanel —— noVNC 完整可交互浏览器面板
 *
 * Phase 5.8：完整浏览器功能方案。
 *
 * 与 LiveBrowserPanel（img 轮询）的区别：
 * - 通过 noVNC RFB 协议连接 websockify，实时显示容器内 Chromium 画面
 * - 用户可直接在浏览器面板中点击、输入、拖拽（完整交互）
 * - 支持 YouTube/抖音/淘宝/小红书等需要人工验证的网站
 * - AI 工具调用通过 CDP 后台控制（navigate/click/fill 等）
 *
 * 连接流程：
 *   1. 从 useLiveBrowserPanel 获取 vncWsUrl
 *   2. 用 RFB 类连接 WebSocket
 *   3. 渲染到 <div> 容器（RFB.attachTo）
 *   4. 处理连接状态（connecting/connected/disconnected/error）
 *
 * 降级机制：
 *   - 连接失败 3 次 → 回退到 LiveBrowserPanel（img 轮询）
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  X, Globe, AlertCircle, Loader2, Hand, Bot,
  RefreshCw, ScanSearch,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useLiveBrowserPanel } from "@/hooks/use-live-browser-panel";
import { useLiveBrowserSessionStore } from "@/hooks/use-live-browser-session-store";

// noVNC RFB 动态导入（避免 SSR 问题）
// noVNC 1.7+ 用属性赋值（scaleViewport = true）而非 setter 方法（set_scaleViewport）
type RFBInstance = {
  disconnect: () => void;
  sendCredentials: (creds: { password: string }) => void;
  sendKey: (keysym: number, code: number, down?: boolean) => void;
  focus: () => void;
  blur: () => void;
  get_capabilities: () => { power?: boolean };
  scaleViewport: boolean;
  resizeSession: boolean;
  showDotCursor: boolean;
  touchKeyboard: boolean;
  // noVNC 1.7+ 质量参数（影响视频流畅性的关键）
  // qualityLevel: 0-9，0=最低质量（最高压缩），9=最高质量（最低压缩）
  // compressionLevel: 0-9，0=无压缩，9=最高压缩
  // 公网环境下，低质量 + 高压缩 = 更流畅的视频体验
  qualityLevel: number;
  compressionLevel: number;
};

type RFBConstructor = new (target: HTMLElement, url: string, options: {
  shared?: boolean;
  credentials?: { password: string };
  repeaterID?: string;
  wsProtocols?: string[];
}) => RFBInstance;

let RFB: RFBConstructor | null = null;

/** 动态加载 noVNC RFB 模块（仅在客户端） */
async function loadRFB(): Promise<RFBConstructor> {
  if (RFB) return RFB;
  // @novnc/novnc 的 package.json exports 字段只暴露主入口（core/rfb.js），
  // 必须用裸包名导入，不能用子路径 @novnc/novnc/core/rfb
  const mod = await import("@novnc/novnc");
  RFB = mod.default as unknown as RFBConstructor;
  return RFB;
}

type ConnectionState = "idle" | "connecting" | "connected" | "disconnected" | "error";

export function VncBrowserPanel({ className }: { className?: string }) {
  const {
    isOpen,
    viewerUrl,
    sessionId,
    profileId,
    cookiesInjected,
    errorMessage,
    closeViewer,
    setError,
  } = useLiveBrowserPanel();

  // AI 工具调用状态（呼吸边框）
  const aiControlling = useLiveBrowserSessionStore((s) => s.aiControlling);
  const lastToolCall = useLiveBrowserSessionStore((s) => s.lastToolCall);
  const controlMode = useLiveBrowserSessionStore((s) => s.controlMode);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFBInstance | null>(null);
  const [connState, setConnState] = useState<ConnectionState>("idle");
  const [retryCount, setRetryCount] = useState(0);
  const [requirePassword, setRequirePassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const maxRetries = 3;

  /** 连接 noVNC */
  const connect = useCallback(async () => {
    if (!viewerUrl || !containerRef.current) return;

    setConnState("connecting");
    setRequirePassword(false);

    try {
      const RFBClass = await loadRFB();

      // 断开旧连接
      if (rfbRef.current) {
        try { rfbRef.current.disconnect(); } catch {}
        rfbRef.current = null;
      }

      // 安全（企业级）：VNC 密码 + 连接 token 通过已认证 API 获取
      // - password: VNC Auth 密码（第四层认证）
      // - token: 短时效签名 token（第三层认证，server.js 在 WS upgrade 时验证）
      const credRes = await fetch("/api/browser/vnc/credentials");
      if (!credRes.ok) {
        throw new Error(`获取 VNC 凭证失败: ${credRes.status}`);
      }
      const credData = await credRes.json();
      const vncPassword = credData?.data?.password || "";
      const vncToken = credData?.data?.token || "";

      // 将 token 附加到 WS URL 的 query 参数
      // server.js 在 WS upgrade 时验证此 token（HMAC-SHA256 签名，60 秒有效）
      const tokenizedUrl = vncToken
        ? `${viewerUrl}${viewerUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(vncToken)}`
        : viewerUrl;

      const rfb = new RFBClass(containerRef.current, tokenizedUrl, {
        shared: true,
        credentials: { password: vncPassword },
      });

      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.showDotCursor = true;
      // 质量参数优化（2026-09-08 基于容器内实测二次调优：全屏动画 hextile 4.1Mbps、
      // raw 全帧 5.8MB 超 11Mbps 公网管道、动画期间 2 核 CPU 打满且 87% 墙钟时间被限流）：
      // qualityLevel=4：降低 JPEG 质量，显著减少字节量与编码开销（900p 下视觉损失可接受）
      // compressionLevel=8：提高 zlib 压缩比，用少量编码 CPU 换取更少公网传输字节
      rfb.qualityLevel = 4;
      rfb.compressionLevel = 8;

      rfbRef.current = rfb;

      // 监听连接事件（noVNC 用自定义事件名）
      // 由于 TS 类型不完整，用 any 处理事件监听
      const rfbAny = rfb as unknown as {
        addEventListener: (event: string, handler: (e: { detail: unknown }) => void) => void;
      };

      rfbAny.addEventListener("connect", () => {
        setConnState("connected");
        setRetryCount(0);
        // 连接成功后立即聚焦 canvas，确保键盘事件能被接收
        // noVNC 的键盘事件监听在 canvas 上，canvas 没有焦点时按键不会触发
        try { rfb.focus(); } catch {}
        toast.success("VNC 浏览器已连接", {
          description: "可在此面板中直接操作浏览器（登录、验证码等）",
        });
      });

      rfbAny.addEventListener("disconnect", (e) => {
        const detail = e.detail as { clean?: string };
        if (detail?.clean === "auth") {
          setRequirePassword(true);
          setConnState("error");
        } else {
          setConnState("disconnected");
        }
      });

      rfbAny.addEventListener("securityfailure", (e) => {
        const detail = e.detail as { reason?: string };
        setRequirePassword(true);
        setConnState("error");
        toast.error("VNC 认证失败", {
          description: detail?.reason ?? "请输入正确的 VNC 密码",
        });
      });

      rfbAny.addEventListener("capabilities", () => {
        // 连接成功后的能力协商
      });
    } catch (err) {
      console.error("[VncBrowserPanel] 连接失败:", err);
      setConnState("error");
      if (retryCount < maxRetries) {
        setRetryCount((c) => c + 1);
        toast.warning(`VNC 连接失败，正在重试 (${retryCount + 1}/${maxRetries})`);
        setTimeout(() => connect(), 2000);
      } else {
        toast.error("VNC 连接失败，已超过最大重试次数", {
          description: "请检查 VNC 容器是否运行，或降级到截图模式",
        });
        // 通知父组件降级
        setError("VNC 连接失败，已降级到截图模式");
      }
    }
  }, [viewerUrl, retryCount, setError]);

  /** 断开连接 */
  const disconnect = useCallback(() => {
    if (rfbRef.current) {
      try { rfbRef.current.disconnect(); } catch {}
      rfbRef.current = null;
    }
    setConnState("idle");
  }, []);

  /** 提交 VNC 密码 */
  const handlePasswordSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim() || !rfbRef.current) return;
    rfbRef.current.sendCredentials({ password: passwordInput.trim() });
    setPasswordInput("");
    setRequirePassword(false);
    setConnState("connecting");
  }, [passwordInput]);

  // 自动连接：当 viewerUrl 就绪时
  useEffect(() => {
    if (isOpen && viewerUrl && connState === "idle") {
      connect();
    }
    return () => {
      // 组件卸载时断开
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, viewerUrl]);

  // 组件卸载时清理
  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  // 页面隐藏时断开（节省资源）
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden" && rfbRef.current) {
        disconnect();
      } else if (document.visibilityState === "visible" && isOpen && viewerUrl && connState === "disconnected") {
        connect();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, viewerUrl, connState]);

  const handleClose = useCallback(() => {
    disconnect();
    closeViewer();
  }, [disconnect, closeViewer]);

  const handleReconnect = useCallback(() => {
    disconnect();
    setRetryCount(0);
    setTimeout(() => connect(), 500);
  }, [disconnect, connect]);

  if (!isOpen) return null;

  // 边框样式（与 LiveBrowserPanel 一致）
  const borderClass = aiControlling
    ? "border-2 border-primary shadow-[0_0_12px_rgba(59,130,246,0.5)] animate-pulse"
    : controlMode === "human"
      ? "border-2 border-warning shadow-[0_0_8px_rgba(245,158,11,0.4)]"
      : "border-l border-border";

  return (
    <aside
      data-testid="vnc-browser-panel"
      aria-label="VNC 浏览器面板"
      className={cn(
        "h-full bg-background flex flex-col min-h-0 min-w-0",
        borderClass,
        className,
      )}
    >
      {/* 头部 */}
      <header className="flex items-center justify-between px-3 py-2 border-b border-border/60 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="size-4 text-primary shrink-0" />
          <span className="text-sm font-medium truncate">实时浏览器（完整交互）</span>
          {cookiesInjected && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/30 shrink-0">
              已用你的账户登录
            </span>
          )}
          {sessionId && (
            <span className="text-[10px] text-muted-foreground font-mono shrink-0">
              {sessionId.slice(0, 12)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {/* 连接状态指示器 */}
          <span
            className={cn(
              "size-2 rounded-full shrink-0",
              connState === "connected" && "bg-success",
              connState === "connecting" && "bg-warning animate-pulse",
              (connState === "disconnected" || connState === "error") && "bg-destructive",
              connState === "idle" && "bg-muted-foreground",
            )}
            title={`VNC: ${connState}`}
          />
          <button
            type="button"
            onClick={handleReconnect}
            aria-label="重新连接"
            className="size-7 rounded-md flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <RefreshCw className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭面板"
            className="size-7 rounded-md flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      {/* AI 控制状态提示条 */}
      {aiControlling && lastToolCall && (
        <div className="flex items-center gap-1.5 px-3 py-1 bg-primary/10 border-b border-primary/20 text-xs text-primary shrink-0">
          <Bot className="size-3 animate-pulse" />
          {lastToolCall.name === "run_task" ? (
            <span className="min-w-0">
              AI 正在自主执行任务（多步连续操作，无需逐步确认）：
              <span className="font-medium truncate inline-block align-bottom max-w-[360px] ml-1">
                {String(lastToolCall.args?.task ?? "").slice(0, 60)}
              </span>
            </span>
          ) : (
            <span>AI 正在操作：{lastToolCall.name}</span>
          )}
        </div>
      )}

      {/* 人工模式提示条 */}
      {controlMode === "human" && (
        <div className="flex items-center gap-1.5 px-3 py-1 bg-warning/10 border-b border-warning/20 text-xs text-warning shrink-0">
          <Hand className="size-3" />
          <span>人工模式 — 可直接在此面板中操作浏览器</span>
        </div>
      )}

      {/* VNC 画面容器 */}
      <div
        className="flex-1 min-h-0 relative bg-black"
        onMouseDown={() => {
          // 点击 VNC 画面区域时聚焦 canvas（确保键盘事件能被接收）
          // 用户从其他区域（如聊天输入框）切回来时，canvas 可能失去焦点
          try { rfbRef.current?.focus(); } catch {}
        }}
      >
        {/* noVNC 渲染目标 */}
        <div
          ref={containerRef}
          className="absolute inset-0 w-full h-full"
          data-testid="vnc-canvas-container"
        />

        {/* 连接中遮罩 */}
        {connState === "connecting" && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-white">
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="size-8 animate-spin" />
              <span className="text-sm">正在连接 VNC 浏览器...</span>
            </div>
          </div>
        )}

        {/* 断开连接遮罩 */}
        {connState === "disconnected" && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-white">
            <div className="flex flex-col items-center gap-3">
              <AlertCircle className="size-8 text-warning" />
              <span className="text-sm">VNC 连接已断开</span>
              <button
                type="button"
                onClick={handleReconnect}
                className="px-3 py-1.5 rounded bg-primary text-primary-foreground text-xs hover:bg-primary/90"
              >
                重新连接
              </button>
            </div>
          </div>
        )}

        {/* 错误遮罩 */}
        {connState === "error" && !requirePassword && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-white">
            <div className="flex flex-col items-center gap-3">
              <AlertCircle className="size-8 text-destructive" />
              <span className="text-sm">VNC 连接失败</span>
              <span className="text-xs text-muted-foreground">
                请确认 VNC 容器正在运行（端口 6080）
              </span>
              <button
                type="button"
                onClick={handleReconnect}
                className="px-3 py-1.5 rounded bg-primary text-primary-foreground text-xs hover:bg-primary/90"
              >
                重试
              </button>
            </div>
          </div>
        )}

        {/* 密码输入遮罩 */}
        {requirePassword && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-white">
            <form onSubmit={handlePasswordSubmit} className="flex flex-col items-center gap-3">
              <span className="text-sm">请输入 VNC 密码</span>
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                autoFocus
                className="px-2 py-1 rounded border border-border bg-background text-foreground text-sm w-48"
                placeholder="VNC 密码"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-primary text-primary-foreground text-xs hover:bg-primary/90"
              >
                连接
              </button>
            </form>
          </div>
        )}
      </div>

      {/* 底部状态栏 */}
      <footer className="flex items-center justify-between px-3 py-1.5 border-t border-border/60 shrink-0 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <ScanSearch className="size-3" />
          <span>VNC 模式 — 完整可交互浏览器</span>
        </div>
        <span className="font-mono">
          {connState === "connected" ? "● 已连接" : connState === "connecting" ? "○ 连接中" : "○ 未连接"}
        </span>
      </footer>
    </aside>
  );
}
