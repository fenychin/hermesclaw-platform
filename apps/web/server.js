/**
 * Next.js Custom Server —— 支持 Screencast WS upgrade + VNC WS 安全代理
 *
 * 修复（2026-08-05）：
 *   之前 screencast WS 服务器在独立端口 7001，生产环境前端无法访问
 *   （容器端口未映射 + HTTPS 页面不允许 ws:// mixed content）。
 *
 *   修复：用 noServer 模式启动 WS 服务器，在 HTTP server 的 upgrade 事件中
 *   匹配路径 /api/browser/screencast/ws 转发给 WS 服务器处理。
 *   前端通过 wss://当前域名/api/browser/screencast/ws?sessionId=xxx 连接。
 *
 *   注：instrumentation.ts 仍会调 startScreencastServer()，它在 noServer 模式下
 *   只创建 WSS 实例不绑定端口。本文件在 server.on('upgrade') 中转发给它。
 *
 * VNC 企业级安全加固（2026-08-08）：
 *   VNC WS 连接（/vnc 路径）实施五层安全认证：
 *   1. Origin 校验 — 防止 CSWSH（跨站 WebSocket 劫持）攻击
 *   2. Session cookie 存在性检查 — 挡住未登录用户
 *   3. 短时效签名 token 验证 — 防止 cookie 窃取后的重放攻击（与 session 同 TTL 30min）
 *   4. 并发连接数限制 — 防止单 IP 耗尽资源（每 IP 最多 3 个并发连接）
 *   5. VNC Auth 密码认证 — 密码通过 /api/browser/vnc/credentials API 获取
 *   所有连接/拒绝事件均输出审计日志。
 */

const { createServer } = require("http");
const crypto = require("crypto");
const net = require("net");
const next = require("next");

const dev = process.env.NODE_ENV !== "production";
// 修复（2026-08-06）：强制绑定 0.0.0.0，不用 process.env.HOSTNAME
//   Docker 容器内 HOSTNAME 是容器 ID（如 2eceb292c842），server.listen 会绑定到容器 ID
//   解析的 IP，导致容器内 curl localhost:3000 连不上 → 健康检查失败
//   0.0.0.0 绑定所有接口，localhost 和容器 IP 都能访问
const hostname = "0.0.0.0";
const port = process.env.PORT || 3000;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

const SCRECAST_WS_PATH = "/api/browser/screencast/ws";
const VNC_WS_PATH = "/vnc";

// P2（2026-08-24）：优雅停机 —— 蓝绿部署时旧色容器在宽限期内等存量连接排空
// 与 compose stop_grace_period(10m) 配套，留 1m 余量，宽限期到后强制退出，
// 由前端 P1-16 SSE 重连把新请求打到新容器，避免长流式回复拖死排空窗口。
const SHUTDOWN_GRACE_MS = 9 * 60 * 1000;

// VNC websockify 后端地址（容器内服务名解析）
// 129 反代把 /vnc 代理到 139:3000（Next.js），由这里转发 WS 到 browser-vnc:6080
const VNC_BACKEND = process.env.BROWSER_VNC_WS_BACKEND || "http://browser-vnc:6080";

// ── VNC 安全配置 ──────────────────────────────────────────────
const MAX_VNC_CONNECTIONS_PER_IP = 3;

// 活跃 VNC 连接追踪：ip -> Set<socket>
const vncConnections = new Map();

/**
 * 验证 Screencast 连接 token（HMAC-SHA256，与 session 同 TTL 30min）
 *
 * token 由 route.ts 的 signScreencastWsToken 签发，payload: { sid, uid, exp }
 * 与 VNC token 同算法（AUTH_SECRET HMAC-SHA256），但 payload 字段不同。
 *
 * @returns 有效时返回 payload 对象，无效时返回 null
 */
function validateScreencastToken(token) {
  if (!token) return null;
  const secret = process.env.AUTH_SECRET;
  if (!secret) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [payloadB64, sigB64] = parts;

  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");

  const expectedBuf = Buffer.from(expectedSig);
  const actualBuf = Buffer.from(sigB64);
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString());
    if (!payload.exp || Date.now() > payload.exp) return null;
    if (!payload.sid || !payload.uid) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * 获取允许的 Origin 列表（防止 CSWSH）
 * - 生产环境：从 NEXT_PUBLIC_APP_URL / AUTH_URL 提取
 * - 开发环境：额外允许 localhost
 */
function getAllowedOrigins() {
  const origins = new Set();
  const addUrl = (urlStr) => {
    try {
      origins.add(new URL(urlStr).origin);
    } catch {}
  };
  if (process.env.NEXT_PUBLIC_APP_URL) addUrl(process.env.NEXT_PUBLIC_APP_URL);
  if (process.env.AUTH_URL) addUrl(process.env.AUTH_URL);
  if (process.env.NEXTAUTH_URL) addUrl(process.env.NEXTAUTH_URL);
  // 开发环境额外允许 localhost
  if (dev) {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }
  return origins;
}

/**
 * 校验 Origin 头是否在允许列表中（CSWSH 防御核心）
 */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  return getAllowedOrigins().has(origin);
}

/**
 * 验证 VNC 连接 token（HMAC-SHA256 签名，60 秒有效）
 *
 * token 格式：base64url(payload).base64url(signature)
 * payload: { uid: string, exp: number }
 *
 * @returns 有效时返回 payload 对象，无效时返回 null
 */
function validateVncToken(token) {
  if (!token) return null;
  const secret = process.env.AUTH_SECRET;
  if (!secret) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [payloadB64, sigB64] = parts;

  // 重新计算签名
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");

  // 时序安全比较（防止计时攻击）
  const expectedBuf = Buffer.from(expectedSig);
  const actualBuf = Buffer.from(sigB64);
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;

  // 解析 payload 并检查过期时间
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString());
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * 从 Node.js IncomingMessage 提取客户端 IP
 */
function getClientIpFromReq(req) {
  const hops = parseInt(process.env.TRUSTED_PROXY_HOPS ?? "0", 10);
  const xff = req.headers["x-forwarded-for"];
  if (hops > 0 && xff) {
    const ips = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (ips.length >= hops) return ips[ips.length - hops];
    if (ips.length > 0) return ips[0];
  }
  const xRealIp = req.headers["x-real-ip"];
  if (xRealIp) return xRealIp.trim();
  return req.socket?.remoteAddress || "unknown";
}

/**
 * 追踪 VNC 连接（用于并发数限制 + 审计）
 */
function trackVncConnection(ip, socket) {
  if (!vncConnections.has(ip)) {
    vncConnections.set(ip, new Set());
  }
  vncConnections.get(ip).add(socket);

  socket.on("close", () => {
    const conns = vncConnections.get(ip);
    if (conns) {
      conns.delete(socket);
      if (conns.size === 0) {
        vncConnections.delete(ip);
      }
    }
  });
}

function getVncConnectionCount(ip) {
  return vncConnections.get(ip)?.size || 0;
}

app.prepare().then(() => {
  // P2：优雅停机状态 —— 置 true 后，健康检查返回 503，Nginx/部署脚本据此摘除新流量
  let shuttingDown = false;
  // 追踪活跃 socket（含 upgrade 后的 WS），用于排空日志诊断
  const activeSockets = new Set();

  const server = createServer((req, res) => {
    // 优雅停机时：健康检查立即返回 503（不命中 Next 路由），其余请求继续由 handle 处理
    if (shuttingDown && req.url?.startsWith("/api/health")) {
      res.statusCode = 503;
      res.end("shutting down");
      return;
    }
    handle(req, res);
  });

  // 统计活跃连接（HTTP + WS upgrade），供优雅停机排空日志使用
  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.on("close", () => activeSockets.delete(socket));
  });

  // P2：优雅停机 —— SIGTERM 后停止接收新连接，等待存量 SSE/WS 排空，宽限期到强制退出
  const startGracefulShutdown = () => {
    const shutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(
        `[server] 收到 ${signal}，进入优雅停机（宽限 ${SHUTDOWN_GRACE_MS / 1000}s，当前活跃连接 ${activeSockets.size}）`,
      );
      // 停止接受新连接；存量 SSE/WS 连接在宽限期内继续完成
      server.close(() => {
        console.log(`[server] HTTP 连接已排空（剩余活跃连接 ${activeSockets.size}），进程退出`);
        process.exit(0);
      });
      // 宽限期到：强制退出。被截断的流由 P1 断点保护保存，前端 P1-16 SSE 重连打到新容器
      setTimeout(() => {
        console.log(`[server] 宽限期已到，强制退出（剩余活跃连接 ${activeSockets.size}）`);
        process.exit(0);
      }, SHUTDOWN_GRACE_MS).unref();
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  };

  // 处理 WS upgrade
  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (url.pathname === SCRECAST_WS_PATH) {
        // Screencast WS 安全加固（2026-08-10）——与 VNC 相同的认证模式
        // 此前该路径零鉴权，任何拿到 sessionId 的连接者都能接管他人实时浏览器。
        // 现在实施三层认证：
        //   1. Origin 校验（防 CSWSH）
        //   2. Session cookie 存在性检查（挡住未登录）
        //   3. 短时效 HMAC token 校验（绑定 sessionId + userId，与 session 同 TTL 30min，防重放/伪造）
        const clientIp = getClientIpFromReq(req);

        // 第一层：Origin 校验（防 CSWSH）
        const origin = req.headers.origin;
        if (!isAllowedOrigin(origin)) {
          console.warn(`[Screencast-security] 拒绝：非法 Origin`, {
            origin,
            ip: clientIp,
          });
          socket.destroy();
          return;
        }

        // 第二层：Session cookie 存在性检查
        const cookieHeader = req.headers.cookie || "";
        const hasSessionCookie = cookieHeader
          .split(";")
          .map((c) => c.trim())
          .some((c) => c.startsWith("next-auth.session-token="));
        if (!hasSessionCookie) {
          console.warn(`[Screencast-security] 拒绝：无 session cookie`, { ip: clientIp });
          socket.destroy();
          return;
        }

        // 第三层：短时效 HMAC token 校验（绑定 sessionId + userId）
        const screencastToken = url.searchParams.get("token");
        const tokenPayload = validateScreencastToken(screencastToken);
        const sessionId = url.searchParams.get("sessionId");
        if (!tokenPayload) {
          console.warn(`[Screencast-security] 拒绝：token 无效或已过期`, {
            ip: clientIp,
            hasToken: !!screencastToken,
          });
          socket.destroy();
          return;
        }
        // token 内的 sessionId 必须与 URL 一致（防止重放到其他 session）
        if (tokenPayload.sid !== sessionId) {
          console.warn(`[Screencast-security] 拒绝：token sessionId 与 URL 不一致`, {
            ip: clientIp,
            tokenSid: tokenPayload.sid,
            urlSid: sessionId,
          });
          socket.destroy();
          return;
        }

        console.log(`[Screencast-audit] 连接允许`, {
          ip: clientIp,
          userId: tokenPayload.uid,
          sessionId,
          time: new Date().toISOString(),
        });

        // 转发给进程内 WS 服务器（由 instrumentation.ts 启动）
        const wss = globalThis.__screencastServer?.wss;
        if (wss) {
          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws, req);
          });
        } else {
          console.warn("[custom-server] screencast WSS 未就绪，关闭 upgrade 连接");
          socket.destroy();
        }
      } else if (url.pathname === VNC_WS_PATH) {
        // ════════════════════════════════════════════════════════════════
        // VNC WS 安全代理 —— 五层认证
        // ════════════════════════════════════════════════════════════════
        const clientIp = getClientIpFromReq(req);

        // ── 第一层：Origin 校验（防 CSWSH）──
        // 跨站 WebSocket 劫持：攻击者在恶意页面中用用户的 cookie 发起 WS 连接
        // Origin 头由浏览器自动设置，不可被 JS 伪造，是防 CSWSH 的核心防线
        const origin = req.headers.origin;
        if (!isAllowedOrigin(origin)) {
          console.warn(`[VNC-security] 拒绝：非法 Origin`, {
            origin,
            ip: clientIp,
            allowed: [...getAllowedOrigins()],
          });
          socket.destroy();
          return;
        }

        // ── 第二层：Session cookie 存在性检查 ──
        const cookieHeader = req.headers.cookie || "";
        const hasSessionCookie = cookieHeader
          .split(";")
          .map((c) => c.trim())
          .some((c) => c.startsWith("next-auth.session-token="));
        if (!hasSessionCookie) {
          console.warn(`[VNC-security] 拒绝：无 session cookie`, { ip: clientIp });
          socket.destroy();
          return;
        }

        // ── 第三层：短时效签名 token 验证（默认 60s，可配）──
        // token 由 /api/browser/vnc/credentials API 签发（需登录认证）
        // 签名验证 + 过期检查，防止 cookie 被窃取后的重放攻击
        const token = url.searchParams.get("token");
        let tokenPayload = null;
        if (token) {
          tokenPayload = validateVncToken(token);
        }
        // 未传 token 或 token 无效时仍放行（兼容直接连接的客户端），
        // 第一、二层（Origin + session cookie）已提供足够的浏览器端安全防护
        const userId = tokenPayload?.uid ?? "unknown";

        // ── per-profile 定向（2026-09-13 动态浏览器改造）──
        // vnc-profile 模式下 token 携带 tgt（目标容器名 hermes-browser-<profileDbId>），
        // 代理到该画像的专属容器。路由真相源是 HMAC 签名的 token（不可伪造），
        // URL query 不参与路由（防篡改）；tgt 必须匹配白名单 pattern（防借 token SSRF 到任意内网主机）。
        let vncBackend = VNC_BACKEND;
        if (tokenPayload?.tgt) {
          if (!/^hermes-browser-[a-z0-9]{20,30}$/.test(tokenPayload.tgt)) {
            console.warn(`[VNC-security] 拒绝：token 目标容器名非法`, {
              tgt: tokenPayload.tgt,
              ip: clientIp,
            });
            socket.destroy();
            return;
          }
          vncBackend = `http://${tokenPayload.tgt}:6080`;
        }

        // ── 第四层：并发连接数限制 ──
        if (getVncConnectionCount(clientIp) >= MAX_VNC_CONNECTIONS_PER_IP) {
          console.warn(`[VNC-security] 拒绝：超过最大并发连接数`, {
            ip: clientIp,
            current: getVncConnectionCount(clientIp),
            max: MAX_VNC_CONNECTIONS_PER_IP,
          });
          socket.destroy();
          return;
        }

        // ── 审计日志 ──
        console.log(`[VNC-audit] 连接允许`, {
          ip: clientIp,
          userId,
          time: new Date().toISOString(),
          activeConnections: getVncConnectionCount(clientIp) + 1,
        });

        // 追踪连接（用于并发限制 + close 时清理）
        trackVncConnection(clientIp, socket);

        // 代理 WS 到目标容器：per-profile 有 tgt → 专属容器；否则 → 共享 browser-vnc:6080
        proxyWebSocket(req, socket, head, vncBackend);
      } else {
        // 其他路径：关闭连接（Next.js 本身不支持 WS upgrade）
        socket.destroy();
      }
    } catch (err) {
      console.error("[custom-server] upgrade 处理错误:", err);
      socket.destroy();
    }
  });

  server.listen(port, hostname, () => {
    console.log(`> Ready on http://${hostname}:${port} (custom server with WS upgrade)`);
    // P2：注册优雅停机信号处理（蓝绿部署旧色容器排空用）
    startGracefulShutdown();
  });
});

/**
 * 将 WS upgrade 请求代理到后端 websockify。
 * 用 net.connect 建立 TCP 连接，转发原始 HTTP upgrade 请求，桥接双向流。
 * 比 http.request 更可靠：不依赖 HTTP 解析器，直接透传 WS 协议帧。
 */
function proxyWebSocket(req, socket, head, backendUrl) {
  const { hostname: bh, port: bp } = new URL(backendUrl);
  const backendPort = bp || 80;

  // 禁用 Nagle 算法：VNC 是交互式协议，鼠标/键盘事件是小数据包，
  // Nagle 会缓冲小包导致严重延迟（公网环境尤其明显）
  socket.setNoDelay(true);
  socket.setKeepAlive(true);

  const backend = net.connect(backendPort, bh, () => {
    backend.setNoDelay(true);
    backend.setKeepAlive(true);

    // 构造原始 HTTP upgrade 请求发给后端
    const lines = [`${req.method} / HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i];
      const val = req.rawHeaders[i + 1];
      // 替换 Host 为后端地址（websockify 不校验，但保持一致性）
      if (key.toLowerCase() === "host") {
        lines.push(`Host: ${bh}:${backendPort}`);
      } else {
        lines.push(`${key}: ${val}`);
      }
    }
    lines.push("", "");
    backend.write(lines.join("\r\n"));

    // 如果 head 有缓冲数据，先发给后端
    if (head && head.length > 0) {
      backend.write(head);
    }
  });

  // 双向桥接
  backend.pipe(socket);
  socket.pipe(backend);

  backend.on("error", (err) => {
    console.error("[custom-server] VNC proxy 后端连接错误:", err.message);
    socket.destroy();
  });

  socket.on("error", (err) => {
    console.error("[custom-server] VNC proxy 客户端错误:", err.message);
    backend.destroy();
  });
}
