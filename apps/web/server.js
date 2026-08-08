/**
 * Next.js Custom Server —— 支持 Screencast WS upgrade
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
 */

const { createServer } = require("http");
const net = require("net");
const next = require("next");

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = process.env.PORT || 3000;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

const SCRECAST_WS_PATH = "/api/browser/screencast/ws";
const VNC_WS_PATH = "/vnc";

// VNC websockify 后端地址（容器内服务名解析）
// 129 反代把 /vnc 代理到 139:3000（Next.js），由这里转发 WS 到 browser-vnc:6080
const VNC_BACKEND = process.env.BROWSER_VNC_WS_BACKEND || "http://browser-vnc:6080";

app.prepare().then(() => {
  const server = createServer((req, res) => {
    handle(req, res);
  });

  // 处理 WS upgrade
  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (url.pathname === SCRECAST_WS_PATH) {
        // Screencast：转发给进程内 WS 服务器（由 instrumentation.ts 启动）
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
        // 安全（企业级）：VNC WS 连接必须携带 NextAuth session cookie
        // 第一层认证：检查 session cookie 存在（挡住未登录用户）
        // 第二层认证：VNC Auth 密码（密码通过已认证 API /api/browser/vnc/credentials 获取）
        const cookieHeader = req.headers.cookie || "";
        const hasSessionCookie = cookieHeader
          .split(";")
          .map((c) => c.trim())
          .some((c) => c.startsWith("next-auth.session-token="));
        if (!hasSessionCookie) {
          console.warn("[custom-server] VNC upgrade 拒绝：无 session cookie");
          socket.destroy();
          return;
        }
        proxyWebSocket(req, socket, head, VNC_BACKEND);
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
