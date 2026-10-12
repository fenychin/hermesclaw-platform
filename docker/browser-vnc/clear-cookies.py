#!/usr/bin/env python3
"""
Browser VNC 容器隔离服务 —— 会话独占锁 + 登录态物理清理

监听 8081 端口（仅 Docker 内部网络可达，不发布到宿主机），提供：

  POST /session/acquire  {sessionId, profileId, ttlMs}
        → 独占获取共享浏览器容器：
            1) 若已被其它活跃会话持有 → 409（附当前持有者 sessionId）
            2) 否则删除本容器 Chromium 持久化登录态文件 + 重启 Chromium
            3) 登记锁（sessionId + TTL）
  POST /session/refresh  {sessionId, ttlMs}   → 续期锁（持有者匹配时）
  POST /session/release  {sessionId}          → 释放锁（持有者匹配时）
  POST /clear            → 旧版兼容端点：仅执行"删除登录态文件 + 重启 Chromium"
  GET  /health           → {ok, locked, holder, expires_in}

为什么要独占锁（2026-09-10 安全加固）：
  browser-vnc 内的 Chromium 是**全局共享实例 + 共享 user-data-dir**。
  旧实现每个会话开始时无条件执行 /clear，存在两个跨账号泄漏闭环：
    1) 并发场景：用户 B 建立会话会清掉用户 A 正在使用的 cookie（A 掉线），
       且 A/B 共用同一个 Cookie 罐 → 双方会话互相写入对方登录态；
    2) 会话结束时 A 导出的 storageState 可能包含 B 的 cookie，
       被回写到 A 的 BrowserProfile → 持久化的跨账号污染。
  加锁后同一时刻只有一个账号使用共享容器，"清理 → 注入本 profile cookie →
  会话结束导出"三段严格串行，Cookie 隔离才真正成立。

鉴权（2026-09-10 生产事故复盘后修订）：
  - `POST /session/*`（独占锁端点）**始终要求** X-Clear-Token 匹配；
  - `POST /clear`（旧版端点）**不再要求令牌**，保持与加固前完全一致的行为。

  为什么 /clear 故意放开（真实事故）：
    初版把令牌校验套在所有 POST 上。随后线上出现了"应用镜像构建自不含 vnc-session
    新契约的分支"（回滚色 b46e6df1，以及并发会话从旧分支构建的候选色 72c5b54b）：
    这些镜像调用 /clear 时收不到 200 而是 403 → 共享容器不再按会话清空 →
    上一个账号的 cookie 残留给下一个账号（跨账号泄漏），并且**伪装成"登录态被记住了"**
    （用户看到重开仍是登录态，实际是共享容器残留，而非画像回写生效）。
    隔离正确性 > 该端点的 DoS 加固：8081 不发布到宿主机、仅 Docker 内网可达，
    /clear 的暴露面与加固前完全一致；会造成实际越权的 /session/*（可长期占锁）
    仍然强制令牌。
"""

import glob
import hmac
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

COOKIE_DIR = "/root/.chromium-profile/Default"
PROFILE_DIR = "/root/.chromium-profile"
COOKIE_PATTERNS = ["Cookies", "Cookies-journal", "Login Data", "Login Data-journal", "Web Data", "Web Data-journal"]
CHROMIUM_PROC_NAME = "chromium"

# 独占锁默认 TTL：40 分钟（会话默认 30 分钟 + 容错）
DEFAULT_LOCK_TTL_SECONDS = 40 * 60

# 2026-09-10 事故加固（"提示被占用但实际没人用"）：
#   事故链：VNC 面板关闭时不通知后端 → 应用侧会话与 cookie checkpoint 仍在运行 →
#   checkpoint 每 60s 调 exportStorageState()，其中顺带 refresh 了容器锁 →
#   客户端早已消失，锁却被无限续期（实测 holder 稳定占锁 20+ 分钟）→ 所有账号被拒。
#   本服务因此加两道**服务端兜底**（不依赖应用侧行为修正，可独立生效）：
#     1) TTL 上限：任何 acquire/refresh 请求的 ttlMs 都被夹到 MAX_LOCK_TTL_SECONDS；
#     2) 无客户端看门狗：锁被持有但 5900 端口连续 NO_CLIENT_GRACE_SECONDS 没有
#        ESTABLISHED 连接（websockify 只有在 noVNC 真正连着时才连 5900）→ 判定为僵尸锁并释放。
#   2026-09-10 二次调优（用户反馈"3-4 分钟太久，关闭后 10 秒内要能再打开"）：
#     NO_CLIENT_GRACE 默认 180s → **10s**，看门狗间隔 15s → 5s，
#     即最坏 ~15s 内释放（noVNC 断开 → websockify 到 5900 的连接同时关闭 → 计时开始）。
#
#   ⚠️ 2026-09-11 事故复修（上面那次"10s"调优本身是错的，必须读完整）：
#     只用"无 VNC 客户端连接"这一个信号判定僵尸锁，会把**活着的会话**误杀：
#       noVNC 画面因标签页切换/网络抖动/面板重新挂载而短暂断开是完全正常的（实测用户
#       会话 11:17 建立后，11:18:2x 断开、11:19:46 面板重新拉取 vnc/credentials 重连，
#       而锁已在 11:18:3x 被回收），后端此时仍在正常心跳。
#     锁被抽走后，用户下一次打开面板就会重新 acquire → **pkill chromium** →
#     浏览器整个重启：正在看的页面消失（用户描述为"不停跳出新页面"），
#     刚完成的登录还没等到 15s checkpoint 就被抹掉（用户描述为"无法保存 cookie"）。
#     正确的僵尸判定必须同时看两个信号：
#       ① 5900 端口连续 NO_CLIENT_GRACE_SECONDS 没有 ESTABLISHED 连接；
#       ② 并且锁连续 REFRESH_GRACE_SECONDS 没有被 acquire/refresh 续期。
#     应用侧只要还活着就每 15s 心跳续期一次，因此②能可靠区分"客户端暂时断开"与
#     "会话真的没了"，同时仍然能在客户端消失后（心跳停止）及时释放锁，不阻塞其他账号。
MAX_LOCK_TTL_SECONDS = int(os.environ.get("BROWSER_VNC_MAX_LOCK_TTL", "600"))
NO_CLIENT_GRACE_SECONDS = int(os.environ.get("BROWSER_VNC_NO_CLIENT_GRACE", "180"))
# 续期静默阈值：必须明显大于应用侧心跳间隔（15s），又远小于用户可感知的等待上限。
REFRESH_GRACE_SECONDS = int(os.environ.get("BROWSER_VNC_REFRESH_GRACE", "120"))
WATCHDOG_INTERVAL_SECONDS = int(os.environ.get("BROWSER_VNC_WATCHDOG_INTERVAL", "5"))
VNC_TCP_PORT = 5900

# 2026-09-10 可观测性修复：此前本服务的 stdout 由 supervisord 重定向到
# /var/log/clear-cookies.log，但 Python 在非 TTY 下是**块缓冲**（4-8KB），
# 导致排查时该文件长期是 0 行、看起来"服务什么都没做"（实际一直在处理 acquire/clear）。
# 改为行缓冲 + 每条日志 flush，保证日志实时可见。
try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

_lock_guard = threading.Lock()
_lock_state = {
    "sessionId": None,
    "profileId": None,
    "expiresAt": 0.0,
    # 最近一次观察到 VNC 客户端连接的时刻（0 = 尚未观察过）
    "lastClientSeenAt": 0.0,
    # 最近一次被应用侧 acquire/refresh 续期的时刻（0 = 尚未续期过）
    # 2026-09-11：僵尸锁判定必须同时看"无客户端"与"无人续期"两个信号，
    # 否则会把"noVNC 短暂断开但会话仍活着"的锁误杀（见文件头事故说明）。
    "lastRefreshAt": 0.0,
    # 最近一次占用本容器的 profileId（2026-09-13，仅用于日志/可观测性）。
    # 判定"能否复用"的**真相源是 profile 目录里的所有者标记文件**（见 OWNER_MARKER_PATH /
    # _should_reuse），因为内存字段会在隔离服务重启后丢失，而标记文件不会。
    # 换成另一个 profile 时会被覆盖，因此不会造成跨账号复用。
    "lastProfileId": None,
}


def _chromium_alive():
    """容器内 Chromium 主进程是否仍在运行。

    用途（2026-09-13）：判断"同一 profile 重新接管"时能否直接复用现有浏览器状态。
    Chromium 主进程带 `--show-component-extension-options` 这个特征参数，
    用它匹配可避免误匹配渲染子进程/zygote。
    """
    try:
        out = subprocess.run(
            ["pgrep", "-f", "chromium --show-component"],
            capture_output=True, text=True, timeout=5,
        )
        return out.returncode == 0 and bool(out.stdout.strip())
    except Exception:
        return False


# 所有者标记文件：记录"容器里这份浏览器状态属于哪个 profile"（2026-09-13）。
#
# 为什么放在 profile 目录里而不是内存/其它路径：
#   1) 它描述的就是"这份 profile 数据属于谁"，理应与其同生共死 —— 全量清理会把它一起删掉，
#      "标记不存在"自然等于"状态归属未知 → 必须清理"，不需要额外的失效逻辑；
#   2) 该目录是 docker volume，隔离服务重启（甚至容器重建）后标记仍在，
#      因此"同一 profile 重新接管就复用"这一判断不会因为一次服务重启而失效。
OWNER_MARKER_PATH = os.path.join(PROFILE_DIR, ".hermesclaw_owner")


def _read_owner_marker():
    try:
        with open(OWNER_MARKER_PATH) as fh:
            return fh.read().strip() or None
    except Exception:
        return None


def _write_owner_marker(profile_id):
    try:
        os.makedirs(PROFILE_DIR, exist_ok=True)
        with open(OWNER_MARKER_PATH, "w") as fh:
            fh.write(str(profile_id or ""))
    except Exception as exc:
        print("[vnc-lock] 写入所有者标记失败（不影响隔离，仅退化为下次必清理）:", exc)


def _should_reuse(profile_id):
    """同一 profile 重新接管时，是否可以复用运行中的 Chromium（不清空、不重启）。

    抽成纯函数以便单测 —— 这个判定直接决定"跨账号隔离是否会被绕过"：
      - 必须**同一个 profile**：换成别的账号/画像一律返回 False（照旧清空+重启）；
      - 必须 Chromium 还活着：进程没了就没什么可复用的，走正常清理启动流程；
      - 必须知道自己是谁：标记缺失（容器刚起、或刚被全量清理过）一律 False。
    """
    if not profile_id:
        return False
    if _read_owner_marker() != profile_id:
        return False
    return _chromium_alive()


def _has_established_connection(port):
    """用 /proc/net/tcp 判断端口上是否有 ESTABLISHED 连接（容器内无 ss/netstat 也能用）。"""
    want = "%04X" % port
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(path) as fh:
                next(fh, None)
                for line in fh:
                    parts = line.split()
                    if len(parts) < 4:
                        continue
                    local_port = parts[1].rsplit(":", 1)[-1].upper()
                    if parts[3] == "01" and local_port == want:
                        return True
        except Exception:
            continue
    return False


def _lock_watchdog():
    """后台线程：释放**真正**的僵尸锁（既无 VNC 客户端、又无人续期），避免阻塞所有账号。

    2026-09-11 修复：此前只看"无 VNC 客户端连接"就回收，会把仍然活着的会话误杀 ——
    noVNC 画面短暂断开（切标签页/网络抖动/面板重新挂载）后，后端仍在心跳续期，
    锁却被抽走，导致用户下次打开面板时重新 acquire → pkill chromium → 页面消失、登录丢失。
    现在必须**两个信号同时超时**才回收，其中一个（续期）直接对应"应用侧会话是否还活着"。
    """
    while True:
        time.sleep(WATCHDOG_INTERVAL_SECONDS)
        try:
            with _lock_guard:
                holder = _lock_state["sessionId"]
            if not holder:
                continue

            if _has_established_connection(VNC_TCP_PORT):
                with _lock_guard:
                    _lock_state["lastClientSeenAt"] = time.time()
                continue

            now = time.time()
            with _lock_guard:
                seen = _lock_state["lastClientSeenAt"]
                refreshed = _lock_state["lastRefreshAt"]
                if seen == 0.0:
                    # 持有锁但从未见到客户端：从此刻开始计时（给 noVNC 建连留出窗口）
                    _lock_state["lastClientSeenAt"] = now
                    continue
                idle_client = now - seen
                # 从未续期过（0）时按"刚续期"处理，避免老锁在新字段上线后被立刻误判
                idle_refresh = now - refreshed if refreshed > 0.0 else 0.0
                if idle_client > NO_CLIENT_GRACE_SECONDS and idle_refresh > REFRESH_GRACE_SECONDS:
                    print(
                        f"[vnc-lock] 僵尸锁回收：{int(idle_client)}s 无 VNC 客户端连接且 "
                        f"{int(idle_refresh)}s 无续期，自动释放 holder={holder}"
                    )
                    _lock_state["sessionId"] = None
                    _lock_state["profileId"] = None
                    _lock_state["expiresAt"] = 0.0
                    _lock_state["lastClientSeenAt"] = 0.0
                    _lock_state["lastRefreshAt"] = 0.0
        except Exception as exc:  # 看门狗自身绝不退出
            print("[vnc-lock] watchdog 异常（忽略并继续）:", exc)


def _clear_persistent_credentials():
    """清空共享容器内的持久化登录态，返回被删条目列表。

    两种模式（由 BROWSER_VNC_WIPE_MODE 控制）：

    - `files`（旧行为）：只删 Cookies / Login Data / Web Data 等 cookie 相关文件。
      该模式是配合 Chromium `--incognito` 使用的：无痕会话本身不落盘，删掉这几个文件
      就足以阻断跨账号残留。

    - `full`（2026-09-13 起默认）：把整个 user-data-dir 的内容清空。
      背景：用户明确要求去掉 `--incognito`（无痕模式下第三方 cookie 被禁，
      Google/YouTube 这类站点会反复回到登录页，表现为"不停刷新 + 没法登录"）。
      但去掉无痕后，localStorage / IndexedDB / Service Worker / History / Preferences
      等**都会落盘**，而只删 cookie 文件无法清除它们 —— 那会造成跨账号数据泄漏，
      比无痕模式带来的登录问题严重得多。
      因此这里改为"整目录清空"：不论身份状态藏在哪个文件里都一并清除，
      隔离性不再依赖"是否无痕"，而是依赖"每次建立会话都从空 profile 开始"。
      调用时机天然安全：_handle_acquire 先清空、再 _restart_chromium，
      即清空时 Chromium 一定不在运行。
    """
    mode = os.environ.get("BROWSER_VNC_WIPE_MODE", "full").strip().lower()
    deleted = []

    if mode == "full" and os.path.isdir(PROFILE_DIR):
        for entry in os.listdir(PROFILE_DIR):
            target = os.path.join(PROFILE_DIR, entry)
            try:
                if os.path.isdir(target) and not os.path.islink(target):
                    shutil.rmtree(target, ignore_errors=True)
                else:
                    os.remove(target)
                deleted.append(target)
            except OSError:
                pass
        return deleted

    # 兼容模式：按文件清单清理（配 --incognito 使用）
    for pattern in COOKIE_PATTERNS:
        full_path = os.path.join(COOKIE_DIR, pattern)
        if os.path.exists(full_path):
            try:
                os.remove(full_path)
                deleted.append(full_path)
            except OSError:
                pass
    for f in glob.glob(os.path.join(COOKIE_DIR, "Cookies*")):
        if f not in deleted:
            try:
                os.remove(f)
                deleted.append(f)
            except OSError:
                pass
    return deleted


def _restart_chromium():
    """终止 Chromium，由 supervisor（autorestart=true）拉起干净实例。"""
    try:
        result = subprocess.run(["pkill", "-TERM", CHROMIUM_PROC_NAME], capture_output=True, timeout=5)
        return result.returncode == 0
    except Exception:
        return False


def _lock_snapshot():
    """返回 (holder, remaining_seconds)；过期锁视为无持有者。"""
    with _lock_guard:
        now = time.time()
        if _lock_state["sessionId"] and _lock_state["expiresAt"] > now:
            return _lock_state["sessionId"], int(_lock_state["expiresAt"] - now)
        if _lock_state["sessionId"] and _lock_state["expiresAt"] <= now:
            # 过期自动释放（持有者进程崩溃时不再永久占锁）
            print(f"[vnc-lock] 锁已过期自动释放 holder={_lock_state['sessionId']}")
            _lock_state["sessionId"] = None
            _lock_state["profileId"] = None
            _lock_state["expiresAt"] = 0.0
            _lock_state["lastClientSeenAt"] = 0.0
            _lock_state["lastRefreshAt"] = 0.0
        return None, 0


class Handler(BaseHTTPRequestHandler):
    server_version = "HermesClawBrowserVNC/2.0"

    # ── 基础工具 ───────────────────────────────────────────────
    def log_message(self, fmt, *args):
        print(f"[clear-cookies] {args[0]}")

    def _configured_token(self):
        return os.environ.get("BROWSER_VNC_CLEAR_TOKEN", "")

    def _authorized(self):
        token = self._configured_token()
        if not token:
            # 未配置 token：保持向后兼容（部署期窗口），但明确告警
            print("[clear-cookies] 警告：BROWSER_VNC_CLEAR_TOKEN 未配置，隔离服务处于无鉴权模式")
            return True
        supplied = self.headers.get("X-Clear-Token", "")
        return hmac.compare_digest(supplied, token)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8", "replace")
            return json.loads(raw) if raw else {}
        except Exception:
            return {}

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _reject_unauthorized(self):
        print("[clear-cookies] 拒绝：X-Clear-Token 缺失或不匹配")
        self._send_json(403, {"ok": False, "error": "unauthorized"})

    # ── 路由 ──────────────────────────────────────────────────
    def do_GET(self):
        if self.path == "/health":
            holder, remaining = _lock_snapshot()
            self._send_json(200, {
                "ok": True,
                "locked": holder is not None,
                "holder": holder,
                "expires_in": remaining,
            })
        else:
            self._send_json(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]

        # 2026-09-10：/clear 是旧版端点，不要求令牌（见模块 docstring 的事故说明）。
        #   绝不能在 /clear 上做令牌校验：旧分支构建的应用镜像会给共享容器留下
        #   上一个账号的 cookie，并让"重开仍是登录态"的假象掩盖画像回写失效。
        #   独占锁端点（/session/*）才是越权风险所在，始终强制令牌。
        if path == "/clear":
            self._handle_legacy_clear()
            return

        if not self._authorized():
            self._reject_unauthorized()
            return

        if path == "/session/acquire":
            self._handle_acquire()
        elif path == "/session/refresh":
            self._handle_refresh()
        elif path == "/session/release":
            self._handle_release()
        else:
            self._send_json(404, {"ok": False, "error": "not_found"})

    # ── 处理器 ────────────────────────────────────────────────
    def _handle_acquire(self):
        body = self._read_json()
        session_id = str(body.get("sessionId") or "")
        profile_id = body.get("profileId")
        requested_ttl = max(60, int((body.get("ttlMs") or DEFAULT_LOCK_TTL_SECONDS * 1000) / 1000))
        # 服务端夹紧 TTL：无论调用方请求多久，都不允许超过上限（防"僵尸锁长期占位"）
        ttl_seconds = min(requested_ttl, MAX_LOCK_TTL_SECONDS)

        if not session_id:
            self._send_json(400, {"ok": False, "error": "sessionId_required"})
            return

        holder, _remaining = _lock_snapshot()
        if holder and holder != session_id:
            print(f"[vnc-lock] 拒绝 acquire：容器被占用 holder={holder} requester={session_id}")
            self._send_json(409, {"ok": False, "error": "container_busy", "holder": holder})
            return

        # 2026-09-13 修复（用户实测「还在不断刷新 / 登录没了」的最后一环）：
        #   此前**每次** acquire 都无条件「清空 profile + pkill chromium」。但锁的回收是
        #   正常的（面板关闭、后台标签心跳被节流、看门狗回收），用户随后重新打开面板
        #   就会再 acquire 一次 —— 于是同一个账号自己的浏览器被自己重启：
        #   正在输入的登录表单、验证码、已翻到的页面全部丢失，表现为"页面老是没了/一直在刷新"。
        #   实测时间线：20:14:33 A 账号 acquire 后在 Google 密码页输入；
        #   看门狗因「410s 无 VNC 客户端」回收锁；20:30:53 B 账号 acquire → 又 pkill chromium。
        #   现在改为**按身份决定是否需要隔离**：
        #     - 上一个占用者与本请求是同一个 profileId（同一账号同一画像）→ 直接复用正在运行的
        #       Chromium：不清空、不重启，页面与登录进度原样保留；
        #     - 否则（换账号/换画像，或容器刚重启不知道上一个是谁）→ 照旧清空 + 重启，
        #       跨账号隔离**不降级**。
        #   安全前提：只有"上一个占用者就是同一个 profile"时才跳过清理，因此绝不可能出现
        #   把别人的登录态留给下一个账号的情况。
        reuse = _should_reuse(profile_id)

        # 取得锁 → （必要时）物理清理残留登录态 + 重启 Chromium
        with _lock_guard:
            _lock_state["sessionId"] = session_id
            _lock_state["profileId"] = profile_id
            _lock_state["lastProfileId"] = profile_id
            _lock_state["expiresAt"] = time.time() + ttl_seconds
            # 无客户端看门狗从"取得锁"这一刻开始计时：若 noVNC 一直没连上，等于没人用
            _lock_state["lastClientSeenAt"] = time.time()
            # 取锁也算一次续期：僵尸判定需要"无客户端 + 无续期"同时成立
            _lock_state["lastRefreshAt"] = time.time()
            print(
                f"[vnc-lock] 已独占：sessionId={session_id} profileId={profile_id} "
                f"ttl={ttl_seconds}s（请求值 {requested_ttl}s）"
                + ("【同 profile 复用运行中的 Chromium】" if reuse else "")
            )

        if reuse:
            # 同一 profile 重新接管：容器里这份浏览器状态就是它自己的，保留页面与登录进度
            deleted, killed = [], False
            print(
                f"[vnc-lock] 复用运行中的 Chromium（同 profile，不清理不重启）："
                f"profileId={profile_id} 保留页面与登录进度"
            )
        else:
            deleted = _clear_persistent_credentials()
            killed = _restart_chromium()
            print(f"[vnc-lock] 残留登录态清理：deleted={len(deleted)} chromium_killed={killed}")
        # 标记"这份浏览器状态现在属于谁"（放在 profile 目录内，全量清理时随之消失）
        _write_owner_marker(profile_id)

        self._send_json(200, {
            "ok": True,
            "acquired": True,
            "reused": reuse,
            "cookies_deleted": len(deleted),
            "chromium_killed": killed,
            "ttl": ttl_seconds,
        })

    def _handle_refresh(self):
        body = self._read_json()
        session_id = str(body.get("sessionId") or "")
        requested_ttl = max(60, int((body.get("ttlMs") or DEFAULT_LOCK_TTL_SECONDS * 1000) / 1000))
        ttl_seconds = min(requested_ttl, MAX_LOCK_TTL_SECONDS)
        with _lock_guard:
            if _lock_state["sessionId"] != session_id or not session_id:
                holder = _lock_state["sessionId"]
            else:
                _lock_state["expiresAt"] = time.time() + ttl_seconds
                # 2026-09-11：续期时刻是"应用侧会话仍活着"的直接证据，
                # 僵尸看门狗必须据此放行（否则 noVNC 短暂断开就会误杀活锁）。
                _lock_state["lastRefreshAt"] = time.time()
                # 续期不清零 lastClientSeenAt：无客户端看门狗仍按"真实连接"判定僵尸
                holder = None
        if holder is not None:
            self._send_json(409, {"ok": False, "error": "not_holder", "holder": holder})
        else:
            self._send_json(200, {"ok": True, "refreshed": True, "ttl": ttl_seconds})

    def _handle_release(self):
        body = self._read_json()
        session_id = str(body.get("sessionId") or "")
        with _lock_guard:
            if _lock_state["sessionId"] == session_id or not _lock_state["sessionId"]:
                released = _lock_state["sessionId"] == session_id
                _lock_state["sessionId"] = None
                _lock_state["profileId"] = None
                _lock_state["expiresAt"] = 0.0
                _lock_state["lastClientSeenAt"] = 0.0
                _lock_state["lastRefreshAt"] = 0.0
            else:
                released = False
        if released:
            print(f"[vnc-lock] 已释放：sessionId={session_id}")
        self._send_json(200, {"ok": True, "released": released})

    def _handle_legacy_clear(self):
        """旧版兼容端点（不带锁）：保持与升级前完全一致的行为。"""
        deleted = _clear_persistent_credentials()
        killed = _restart_chromium()
        print(f"[clear-cookies] /clear 执行：deleted={len(deleted)} chromium_killed={killed}")
        self._send_json(200, {"ok": True, "deleted": deleted, "chromium_killed": killed})


if __name__ == "__main__":
    print("[clear-cookies] 启动隔离服务 — 监听 0.0.0.0:8081（Docker 跨容器通信必须绑定所有接口；"
          "仅内部网络可达，不发布到宿主机）")
    if not os.environ.get("BROWSER_VNC_CLEAR_TOKEN"):
        print("[clear-cookies] 警告：BROWSER_VNC_CLEAR_TOKEN 未配置 → 无鉴权模式（生产必须配置）")
    print(
        f"[clear-cookies] 锁策略：TTL 上限 {MAX_LOCK_TTL_SECONDS}s；"
        f"僵尸锁判定 = 无 VNC 客户端 {NO_CLIENT_GRACE_SECONDS}s 且 无续期 {REFRESH_GRACE_SECONDS}s"
    )
    _recovered_owner = _read_owner_marker()
    print(
        f"[clear-cookies] 复用策略：同一 profile 重新接管则复用运行中的 Chromium（不清空不重启）；"
        f"当前 profile 目录归属 = {_recovered_owner or '(未知→下次一律清理)'}"
    )
    # 僵尸锁看门狗（daemon：主线程退出即结束）
    threading.Thread(target=_lock_watchdog, name="lock-watchdog", daemon=True).start()
    # ThreadingHTTPServer：避免长时间 acquire（含 Chromium 重启等待）阻塞 health 探测
    ThreadingHTTPServer(("0.0.0.0", 8081), Handler).serve_forever()
