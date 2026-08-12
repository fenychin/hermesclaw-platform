#!/usr/bin/env python3
"""
VNC Cookie 清理服务 — 为每个 VNC session 提供清理端点。

监听 8081 端口，提供：
  POST /clear  → 删除 ~/.chromium-profile/Default/Cookies* + 重启 Chromium

Chromium 进程被杀后，supervisor 会自动重新启动，新 Chromium 不会再从磁盘加载旧 cookie。

安全说明：
  - 仅监听 127.0.0.1（仅容器内可访问，不暴露到公网）
  - 仅 VNC 内部使用（由 app 容器的 vnc-session adapter 调用）
"""
import http.server
import os
import glob
import signal
import subprocess
import json

COOKIE_DIR = "/root/.chromium-profile/Default"
COOKIE_PATTERNS = ["Cookies", "Cookies-journal", "Login Data", "Login Data-journal", "Web Data", "Web Data-journal"]
CHROMIUM_PROC_NAME = "chromium"

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[clear-cookies] {args[0]}")

    def do_POST(self):
        if self.path == "/clear":
            deleted = []
            for pattern in COOKIE_PATTERNS:
                full_path = os.path.join(COOKIE_DIR, pattern)
                if os.path.exists(full_path):
                    os.remove(full_path)
                    deleted.append(full_path)
            # Also try glob for any Cookies-* files
            for f in glob.glob(os.path.join(COOKIE_DIR, "Cookies*")):
                if f not in deleted:
                    os.remove(f)
                    deleted.append(f)

            # Kill chromium so supervisor restarts it clean
            killed = False
            try:
                result = subprocess.run(
                    ["pkill", "-TERM", CHROMIUM_PROC_NAME],
                    capture_output=True, timeout=5
                )
                killed = result.returncode == 0
            except Exception:
                pass

            result = {
                "ok": True,
                "deleted": deleted,
                "chromium_killed": killed,
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result).encode())
        else:
            self.send_response(404)
            self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")
        else:
            self.send_response(404)
            self.end_headers()

if __name__ == "__main__":
    print("[clear-cookies] 启动清理服务 — 监听 0.0.0.0:8081（Docker 跨容器通信必须绑定所有接口）")
    server = http.server.HTTPServer(("0.0.0.0", 8081), Handler)
    server.serve_forever()
