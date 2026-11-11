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

/**
 * 标签页切到后台后，保留 VNC 连接的时长（2026-09-13）。
 *
 * 旧实现是"一切走就断"，导致每次切标签都重建 VNC 会话（实测 21 次/小时、
 * 其中多条只传 0~87 字节），用户看到预览被反复刷新。x11vnc 只在画面变化时推送，
 * 静止画面几乎不耗带宽，因此保留连接几无成本；这里给 5 分钟宽限，
 * 超过才断开释放（例如用户真的离开了）。
 */
const HIDDEN_DISCONNECT_GRACE_MS = 5 * 60 * 1000;

/** 断线后的自动重连次数上限（超出后提示用户手动重连） */
const MAX_AUTO_RECONNECTS = 6;

/**
 * 服务端视口 resize 开关（2026-11-06 默认停用）。
 *
 * 运行时 RandR mode 切换会让 x11vnc 0.9.16 的 XDamage 增量跟踪失效
 * （生产实测 damage 事件 100% 丢失 → 画面冻结/卡顿，自 2026-10-28 起）。
 * 帧缓冲固定 1280x800 + scaleViewport 客户端缩放是当前验证过的稳定形态。
 * 重新启用前必须完成下方 resize effect 注释中列出的配套改造。
 */
const SERVER_RESIZE_ENABLED = false;

export function VncBrowserPanel({ className }: { className?: string }) {
  const {
    isOpen,
    viewerUrl,
    sessionId,
    profileId,
    cookiesInjected,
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
  /**
   * 断线自动重连计数（2026-09-13）。
   * 用 ref 而不是 state：重连定时器不应触发额外渲染，否则 effect 反复重建。
   */
  const autoReconnectRef = useRef(0);
  /** 供 RFB 事件回调读取最新值（事件回调闭包会捕获旧渲染的值） */
  const isOpenRef = useRef(false);
  const connectRef = useRef<() => void>(() => {});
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
      // - password: VNC Auth 密码（第四层认证；per-profile 模式下为该画像容器的随机密码）
      // - token: 短时效签名 token（第三层认证，server.js 在 WS upgrade 时验证；
      //   per-profile 模式下 token 携带 tgt → /vnc 代理定向到画像专属容器）
      // 2026-09-13：携带 sessionId 供后端识别 per-profile 会话（旧 vnc 模式忽略）
      const credRes = await fetch(
        `/api/browser/vnc/credentials${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`,
      );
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
      // 2026-09-16 卡顿根治（第三档，取代 2026-09-10 的 resizeSession=true 方案）：
      //   实测 x11vnc 0.9.16 没有 setDesktopSizeHook，noVNC 客户端发起的
      //   SetDesktopSize 一律被拒（"Resize is administratively prohibited"），
      //   resizeSession=true 在本容器内是死路 —— 帧缓冲恒为 1280x800，而面板仅
      //   ~440px 宽，约 2/3 像素白传，这正是"无论国内外都卡"的根源。
      //   改走服务端 resize：组件内 ResizeObserver 把面板实际尺寸 POST 到
      //   /api/browser/sessions/:id/resize → orchestrator 在容器内 exec
      //   xrandr --fb WxH → x11vnc(-randr) 跟随 → NewFBSize 推回客户端。
      //   scaleViewport 保留：对 legacy 共享容器模式（不支持 resize）兜底缩放。
      rfb.showDotCursor = true;
      // 质量参数（2026-09-16 第四档调优，接续 2026-09-13 三档）：
      //   服务端 resize 落地后，帧缓冲已对齐面板尺寸（~440px 宽），单帧字节量
      //   大幅下降 —— 压缩比不再是带宽瓶颈，CPU 才是：宿主机 4 核需同时承载
      //   至多 3 个 Chromium + 各自的 x11vnc，编码耗时会直接挤占页面渲染。
      //   zlib compressionLevel=8 的压缩耗时约为 level=2 的 3~4 倍，字节仅省
      //   ~15%（noVNC 默认即 2），故降为 2 把编码 CPU 让回给渲染链路；
      //   qualityLevel 维持 3（帧缓冲缩放到面板后 JPEG 伪影基本不可见）。
      rfb.qualityLevel = 3;
      rfb.compressionLevel = 2;

      rfbRef.current = rfb;

      // 监听连接事件（noVNC 用自定义事件名）
      // 由于 TS 类型不完整，用 any 处理事件监听
      const rfbAny = rfb as unknown as {
        addEventListener: (event: string, handler: (e: { detail: unknown }) => void) => void;
      };

      rfbAny.addEventListener("connect", () => {
        setConnState("connected");
        setRetryCount(0);
        autoReconnectRef.current = 0;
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
          // 意外断开（服务端重启 / 网络抖动 / WS 被中间层回收）自动重连。
          // 旧实现在这里只置状态、等"切回前台"才重连 —— 用户看到的是预览空白或卡住，
          // 只能靠切标签或重开面板来"刷新"，这正是"还在不断刷新/无法流畅预览"的体感来源。
          // 这里带退避重连（1.5s→8s，最多 MAX_AUTO_RECONNECTS 次），并尊重面板是否仍打开。
          if (autoReconnectRef.current < MAX_AUTO_RECONNECTS) {
            const delay = Math.min(1500 * (autoReconnectRef.current + 1), 8000);
            autoReconnectRef.current += 1;
            setTimeout(() => {
              if (isOpenRef.current) connectRef.current();
            }, delay);
          }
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
        // 经 connectRef 重试：直接自引用会捕获旧渲染的 connect（含过期 retryCount），
        // 导致重试计数失灵、无效重连反复发生；与 disconnect 路径的 ref 模式保持一致。
        setTimeout(() => {
          if (isOpenRef.current) connectRef.current();
        }, 2000);
      } else {
        toast.error("VNC 连接失败，已超过最大重试次数", {
          description: "请检查 VNC 容器是否运行，或降级到截图模式",
        });
        // 通知父组件降级
        setError("VNC 连接失败，已降级到截图模式");
      }
    }
  }, [viewerUrl, retryCount, setError, sessionId]);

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

  // 让 RFB 事件回调始终拿到最新的"面板是否打开"与最新的 connect 实现
  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);
  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // 组件卸载时清理
  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  // 预览连接的生命周期（2026-09-13 修复"还在不断刷新 / 卡顿 / 无法流畅预览"）
  //
  // 旧行为：`document.visibilityState === "hidden"` 时**立即 disconnect**，切回前台才重连。
  //   实测后果（生产日志）：1 小时内 21 次 /vnc 握手，其中多条会话只传输 0~87 字节
  //   —— 每一次切标签/切窗口都会把 VNC 会话拆掉重建，用户看到预览被反复"刷新"；
  //   重连后又要重传整屏，进一步加重卡顿。
  //
  // 新行为：
  //   1) 切走标签**不再立刻断开**：x11vnc 只在画面变化时推送 damage 区域，
  //      静止画面几乎不占带宽，保留连接几乎无成本；仅在隐藏超过 5 分钟后才断开释放资源。
  //   2) 切回前台时，若连接已断（idle/disconnected）立即重连。
  useEffect(() => {
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (hiddenTimer) clearTimeout(hiddenTimer);
        hiddenTimer = setTimeout(() => {
          if (rfbRef.current) disconnect();
        }, HIDDEN_DISCONNECT_GRACE_MS);
      } else {
        if (hiddenTimer) {
          clearTimeout(hiddenTimer);
          hiddenTimer = null;
        }
        if (isOpen && viewerUrl && (connState === "idle" || connState === "disconnected")) {
          connect();
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (hiddenTimer) clearTimeout(hiddenTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, viewerUrl, connState]);

  /**
   * 通知后端结束会话（立即回写登录态 + 释放共享容器独占锁）。
   *
   * 2026-09-10 修复（用户实测"关闭后立刻重开，cookie 又没了"）：
   *   此前 VNC 面板关闭只做 disconnect + 清本地 store，**从不通知后端** →
   *   ① 登录态要等最多 60s 的周期 checkpoint 才落库，期间重开就是未登录；
   *   ② 应用侧会话与容器锁泄漏（靠服务端僵尸锁兜底才没锁死）。
   *   现在关闭时主动 DELETE：后端会先导出 storageState 落库、再关会话、释放锁。
   *   用 keepalive 让请求在页面卸载/切页时也能发出（失败不影响前端关闭）。
   */
  const notifyBackendStop = useCallback(async (sid: string | null | undefined) => {
    if (!sid) return;
    try {
      await fetch(`/api/browser/sessions/${encodeURIComponent(sid)}`, {
        method: "DELETE",
        credentials: "include",
        keepalive: true,
      });
    } catch {
      // best-effort：网络失败时由服务端僵尸锁看门狗兜底
    }
  }, []);

  // 心跳：每 15s 一次，用于
  //   ① 续期 LiveBrowserSession.expiresAt（避免会话被回收）
  //   ② **续期共享容器独占锁**（服务端只在有心跳时才续租，客户端消失后锁自然过期）
  //
  // 2026-09-13 修复（用户实测「不停刷新 / 页面没了 / 没法登录」的根因之一）：
  //   此前 tick() 开头有 `if (document.visibilityState !== "visible") return;` ——
  //   用户一但切到别的标签页/窗口（面板所在的浏览器标签不在前台），心跳就停发。
  //   后果是连锁的、且全都发生在用户"没在看"的时候：
  //     心跳停 → 服务端不再续期容器锁 → 僵尸锁看门狗回收锁
  //     → lastHeartbeatAt 超时 → 会话回收器把会话标记 expired 并关掉浏览器
  //   等用户切回来，看到的是"页面没了/空白"，再点一下就会新建会话 →
  //   /session/acquire → pkill chromium（正在进行的登录随之丢失）。
  //   心跳是服务端判定"客户端还在用"的**唯一**存活信号，绝不能依赖标签页是否在前台。
  //   （页面真的被关闭时由 pagehide → DELETE 明确结束会话，不靠心跳缺失来推断。）
  useEffect(() => {
    if (!isOpen || !sessionId) return;
    const tick = () => {
      fetch(`/api/browser/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      }).catch(() => {});
    };
    tick();
    const iv = setInterval(tick, 15_000);
    // 切回前台立即补一次心跳：后台期间定时器可能被浏览器节流（Chrome 对后台标签
    // 会降频到 ≥1min），补一次可让服务端立刻知道客户端回来了。
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(iv);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isOpen, sessionId]);

  // 服务端视口 resize —— 2026-11-06 起默认停用（生产卡顿根因，详见下方取证）。
  //
  // 背景（2026-11-06 动态浏览器卡顿根因排障，scripts/_diag13* 系列）：
  //   运行时 RandR mode 切换（orchestrator resize）会重建 X 帧缓冲，而 x11vnc 0.9.16
  //   的 XDamage 跟踪不会在 NewFBSize 后对新的 screen pixmap 重新注册 —— 结果 damage
  //   事件 100% 丢失（生产日志 "XDAMAGE is not working well... misses: 236/236"，
  //   自 2026-10-28 起每个 per-profile 会话都在报），画面增量更新彻底失效，表现为
  //   严重卡顿/残影/冻结。对照实验：从未被 resize 的共享容器 miss 计数为 0。
  //   叠加因素：面板宽度在 382↔1364px 间振荡（16px 死区 + 400ms 防抖不够），
  //   每次切换都放大故障并触发全帧重发。
  // 处置：
  //   1. 默认停用服务端 resize —— 帧缓冲恒为容器启动尺寸（1280x800），XDamage 保持
  //      工作，画面走增量更新；显示端由 rfb.scaleViewport 缩放适配面板（2026-09-10
  //      修复后的稳定形态，带宽成本经 Tight+quality 3 压缩后可接受）。
  //   2. 若未来重启「服务端 resize」，必须配套：vnc-setup.sh 支持记忆最后一次目标
  //      分辨率（镜像内文件，非 bind mount），且 orchestrator 在 mode 切换后
  //      supervisorctl restart x11vnc 使 XDamage 对新帧缓冲重新初始化，并对宽度做
  //      分档量化（如 200px 步进）+ 最小间隔限制，杜绝 resize 风暴。
  //   3. 本 effect 仅在 SERVER_RESIZE_ENABLED=true 时才挂载 observer，默认零开销。
  useEffect(() => {
    if (!SERVER_RESIZE_ENABLED || !isOpen || !sessionId) return;
    const el = containerRef.current;
    if (!el) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSent: { w: number; h: number } | null = null;

    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      const w = Math.round(box.width);
      const h = Math.round(box.height);
      if (w < 200 || h < 200) return;
      const last = lastSent;
      if (last && Math.abs(last.w - w) < 16 && Math.abs(last.h - h) < 16) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        lastSent = { w, h };
        fetch(`/api/browser/sessions/${encodeURIComponent(sessionId)}/resize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ width: w, height: h }),
        }).catch(() => {});
      }, 400);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [isOpen, sessionId]);

  // 页面被关闭/切走时的兜底：尽力通知后端结束会话（keepalive 允许在 unload 中发出）
  useEffect(() => {
    if (!isOpen || !sessionId) return;
    const onHide = () => {
      void notifyBackendStop(sessionId);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [isOpen, sessionId, notifyBackendStop]);

  const handleClose = useCallback(() => {
    disconnect();
    closeViewer();
    // 先让面板消失，再异步通知后端（避免用户等待网络往返）
    void notifyBackendStop(sessionId);
  }, [disconnect, closeViewer, notifyBackendStop, sessionId]);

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
          {cookiesInjected ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/30 shrink-0">
              已用你的账户登录
            </span>
          ) : (
            // 2026-09-10：未注入登录态时必须显式提示，否则用户只会看到"登录没了"而无从判断
            //（真实事故：用户在多账号间切换，看到未登录却以为是功能坏了）
            <span
              className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border shrink-0"
              title="该浏览器画像尚无已保存的登录态；登录后关闭面板即可保存，下次打开自动带上"
            >
              未保存登录态（本次首次登录）
            </span>
          )}
          {profileId && (
            <span
              className="text-[10px] text-muted-foreground font-mono shrink-0"
              title={`浏览器画像: ${profileId}（Cookie 按账号+工作区+画像隔离）`}
            >
              {profileId.replace(/^bp-/, "").slice(0, 8)}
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
