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
const next = require("next");

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = process.env.PORT || 3000;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

const SCRECAST_WS_PATH = "/api/browser/screencast/ws";

app.prepare().then(() => {
  const server = createServer((req, res) => {
    handle(req, res);
  });

  // 处理 WS upgrade：匹配 screencast 路径时转发给 WS 服务器
  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname === SCRECAST_WS_PATH) {
        // 从 globalThis 获取 WS 服务器实例（由 instrumentation.ts 启动）
        const wss = globalThis.__screencastServer?.wss;
        if (wss) {
          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws, req);
          });
        } else {
          console.warn("[custom-server] screencast WSS 未就绪，关闭 upgrade 连接");
          socket.destroy();
        }
      } else {
        // 非 screencast 路径：关闭连接（Next.js 本身不支持 WS upgrade）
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
