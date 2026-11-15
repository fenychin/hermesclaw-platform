#!/bin/bash
# =============================================================================
# Browser VNC Container 启动脚本
#
# 启动顺序：
#   1. Xvfb（虚拟显示 :99，分辨率由环境变量控制）
#   2. fluxbox（窗口管理器，让 Chromium 窗口能正常渲染）
#   3. x11vnc（VNC 服务器，绑定 :99）
#   4. websockify（VNC → WebSocket 桥接，监听 6080）
#   5. Chromium（非 headless，DISPLAY=:99，CDP 监听 9222）
#
# 所有进程由 supervisor 守护，容器不会自动退出。
# =============================================================================

set -e

echo "[start.sh] 启动 Browser VNC 容器..."
echo "[start.sh] DISPLAY=${DISPLAY}"
echo "[start.sh] 分辨率: ${SCREEN_WIDTH}x${SCREEN_HEIGHT}x${SCREEN_DEPTH}"

# 清理 Chromium profile 锁文件（容器重启时旧锁会残留，导致 Chromium 无法启动）
# 根因：Chromium 用 SingletonLock 防止多实例同时使用同一 profile，
#   容器被 force-recreate 时旧进程没机会清理锁，新进程启动时检测到锁就退出（exit 21）
rm -f /root/.chromium-profile/SingletonLock \
      /root/.chromium-profile/SingletonSocket \
      /root/.chromium-profile/SingletonCookie 2>/dev/null || true

# ── fbsetbg 弹窗根治 v2（2026-09-17，取证 [DEBUG-fb01~07]）─────────────────
# 现象：VNC 画面不断堆积「fbsetbg: I can't find an app to set the wallpaper
#   with」xmessage 弹窗；容器每重启一次（空闲回收/CDP 自愈/recreate）叠加一个。
# 根因一（v1，[DEBUG-fb01~03]）：Debian 默认样式 Squared_for_Debian/theme.cfg
#   含 `background: fullscreen` + `background.pixmap: debian-squared.jpg`，
#   fluxbox 每次启动加载样式都会调 fbsetbg 设壁纸；镜像内没有任何壁纸设置器
#   （Esetroot/feh 等）→ fbsetbg 以 xmessage 弹窗报错且永远无人点掉。
# 根因二（v2，[DEBUG-fb07] E1/E2 对照实证）：v1 向 overlay 写入
#   `background: none` 反而是残余弹窗元凶——fluxbox 1.3.5 启动解析 overlay 的
#   background 资源时内部调用 `fbsetbg -z`（二进制编译字符串，[DEBUG-fb05]），
#   无壁纸设置器依旧弹 xmessage。对照组：无 overlay 零调用零弹窗，有 overlay
#   必弹（pid 前后对照证明重启真实发生，排除 fb06 pkill 自杀假象）。
# 修复（v2；本脚本 bind-mount 进所有 browser-vnc 容器，recreate 即生效，
#   无需重建镜像，并天然覆盖旧镜像的存量容器）：
#   1) 剥离全部样式文件的 background*/rootCommand 指令 → fluxbox 回退内部
#      纯色背景，不再发起 fbsetbg 调用；
#   2) 反向处理 overlay：确保其中不含任何 background/rootCommand 行
#      （v1 存量容器若 overlay 已被写入 background: none，同样在本步剥离）。
for style_file in $(find /usr/share/fluxbox/styles -type f 2>/dev/null); do
  sed -i -e '/^background/d' -e '/^rootCommand/d' "$style_file" 2>/dev/null || true
done
if [ -f /root/.fluxbox/overlay ]; then
  sed -i -e '/^background/d' -e '/^rootCommand/d' /root/.fluxbox/overlay 2>/dev/null || true
fi
echo "[start.sh] fbsetbg 弹窗根治 v2：样式与 overlay 的背景指令均已剥离（不再向 overlay 写入 background）"

# ── per-profile 模式（2026-09-13，creao/browser-use 同款架构）──────────────
#   每个浏览器画像（BrowserProfile）一个独立容器 + 独立 named volume，
#   登录态（Cookie/localStorage/IndexedDB）由 Chromium 原生持久化。
#   ⚠️ 绝不能删除 Cookie/登录数据（那会摧毁持久化，等于回到旧架构的丢失问题），
#   也不执行共享模式的任何清理。共享模式（默认）行为与本改动前完全一致。
if [ "${PER_PROFILE_MODE:-0}" = "1" ]; then
  echo "[start.sh] PER_PROFILE_MODE=1：per-profile 容器，保留全部浏览器持久化状态（不清 Cookie）"
  # per-profile 随机 VNC 密码（RFB 层认证）：由 orchestrator 生成并经 VNC_PASSWORD 注入。
  # 写入 /root/.vnc/passwd 供 x11vnc -rfbauth 使用；失败或未设置则回退 -nopw
  # （共享模式一直如此，认证仍由 apps/web 的 /vnc 代理五层鉴权兜底）。
  if [ -n "$VNC_PASSWORD" ]; then
    mkdir -p /root/.vnc
    if x11vnc -storepasswd "$VNC_PASSWORD" /root/.vnc/passwd 2>/dev/null; then
      export X11VNC_AUTH_ARGS="-rfbauth /root/.vnc/passwd"
      echo "[start.sh] 已启用 per-profile VNC 密码认证（-rfbauth）"
    else
      export X11VNC_AUTH_ARGS="-nopw"
      echo "[start.sh] 警告：VNC 密码写入失败，回退 -nopw（仍有 /vnc 代理层鉴权）"
    fi
  else
    export X11VNC_AUTH_ARGS="-nopw"
    echo "[start.sh] VNC_PASSWORD 未设置，x11vnc 走 -nopw（/vnc 代理层鉴权兜底）"
  fi

  # ── 清理标签页/session 恢复文件（2026-09-14「登出后建会话超时 + 画面卡顿」修复）──
  # 现象：在动态浏览器里打开 TikTok/YouTube 等重 SPA 后，关闭面板再重开，
  #   `browserType.connectOverCDP: Timeout 15000ms exceeded`，且 VNC 画面严重卡顿。
  # 根因（取证确认）：Chromium 会把上次打开的标签页写入 Default/Current Session、
  #   Default/Current Tabs 与 Default/Sessions/Session_*；容器被 OOM 击杀或重启后，
  #   这些文件让 Chromium **自动恢复那些僵死的重 SPA 标签页**（实测 volume 内
  #   存在 Sessions/Session_13433825977930326，206KB）。僵死渲染器在 1 核容器里
  #   持续抢 CPU → 新标签页也卡；Playwright 连接时对每个既有 page target 发
  #   Page.enable/Runtime.enable，僵死 target 永不回复 → 15s 超时。
  # 处置：只删恢复类文件，**绝不碰 Cookies / Local Storage / IndexedDB 等登录态**
  #   （登录持久化是本架构核心，删了等于回到旧架构的丢登录问题）。
  # set -e 下必须全部 || true 容错：文件不存在或权限异常都不得阻断容器启动。
  rm -f "/root/.chromium-profile/Default/Current Session" \
        "/root/.chromium-profile/Default/Current Tabs" \
        "/root/.chromium-profile/Default/Last Session" \
        "/root/.chromium-profile/Default/Last Tabs" 2>/dev/null || true
  rm -rf /root/.chromium-profile/Default/Sessions 2>/dev/null || true
  echo "[start.sh] 已清理标签页/session 恢复文件（保留 Cookie 等登录态）"

  # ── Preferences 会话恢复设置中和（2026-11-06 connectOverCDP 挂死根因修复）────
  #   现象（生产 05:05 两次点击全部失败）：connectOverCDP 的 WS 已连上浏览器级端点，
  #   但附加既有 target 阶段挂满 15s——容器内有「正在运行的 YouTube service worker」
  #   + 重 SPA 渲染器，Playwright autoAttach 等待所有可附加 target 回复，无响应者
  #   即整体超时；而僵死探针只查 page 类型，对 service_worker 是盲区，重试同样失败。
  #   恢复出来的历史标签页是这类 worker/渲染器的高发载体，故除删文件外再把
  #   Preferences 的恢复开关永久中和：
  #     restore_on_startup: 1（继续上次）→ 5（打开新标签页）
  #     exit_type: Crashed → Normal（防「崩溃恢复」路径）
  #   登录态（Cookie/localStorage/IndexedDB）不受影响——恢复的是"标签页"不是"登录"。
  #   sed 直接改压缩 JSON 的两个键值，幂等；文件缺失/改写失败均不阻断启动。
  PREFS=/root/.chromium-profile/Default/Preferences
  if [ -f "$PREFS" ]; then
    sed -i -E 's/"restore_on_startup":[0-9]+/"restore_on_startup":5/g; s/"exit_type":"[^"]*"/"exit_type":"Normal"/g' \
      "$PREFS" 2>/dev/null || true
    echo "[start.sh] 已中和 Preferences 会话恢复设置（restore_on_startup=5 / exit_type=Normal）"
  fi
else
  # 共享模式（旧行为）：2026-08-10 隐私隔离修复 —— 删除持久化 Cookie 文件。
  # VNC 容器内 Chromium 是全局共享实例 + 共享 user-data-dir，
  # CDP Network.clearBrowserCookies 只能清内存 Cookie，磁盘上的
  # SQLite Cookies 文件会在页面刷新后重新加载，导致跨用户登录态泄漏。
  # 每次容器重建时彻底删除 Cookies/Cookies-journal，确保无存量残留。
  rm -f /root/.chromium-profile/Default/Cookies \
        /root/.chromium-profile/Default/Cookies-journal 2>/dev/null || true
  echo "[start.sh] 已清理 Chromium Cookie 持久化文件"
  export X11VNC_AUTH_ARGS="-nopw"
fi

# ── per-profile 视口尺寸（2026-11-06 逐帧卡顿修复）────────────────────────────
#   实测：滚动时 x11vnc 每帧整屏编码，像素量直接决定帧率上限（1280x800=1.02M px）。
#   面板是纵向侧栏（实测宽 380~860px、高 ~1150px），沿用横向 1280x800 会被 noVNC
#   缩小变形且白付 28% 像素。改为纵向 720x1024（0.74M px，-28%），并减少缩放模糊。
#   仅 per-profile 生效（共享容器 docker-browser-vnc-1 的既有行为保持不变）。
#   可用 BROWSER_SCREEN_WIDTH/HEIGHT 覆盖（排障/特殊场景）。
if [ "${PER_PROFILE_MODE:-0}" = "1" ]; then
  export SCREEN_WIDTH="${BROWSER_SCREEN_WIDTH:-720}"
  export SCREEN_HEIGHT="${BROWSER_SCREEN_HEIGHT:-1024}"
  echo "[start.sh] per-profile 视口 ${SCREEN_WIDTH}x${SCREEN_HEIGHT}（纵向，像素量较 1280x800 降 28%）"
fi

# ── 默认搜索引擎/新标签页/首页 = Google（2026-11-06 用户反馈修复）────────────
#   现象：用户点浏览器"新页面"会被打开 start.duckduckgo.com。
#   根因：Debian 版 Chromium（无 Google 服务绑定）的"第三方新标签页"
#     (chrome://new-tab-page-third-party) 默认跳 DuckDuckGo；omnibox 默认搜索也是 DDG。
#   处置：写入 Chromium 企业策略（管理员策略目录，客户端可覆盖全部忽略；容器内 root
#     写入，每次启动刷新，容器 recreate 后仍生效）：
#       NewTabPageLocation / HomepageLocation → https://www.google.com
#       DefaultSearchProvider* → Google（omnibox 搜索不再落 DDG）
#   本文件为 bind mount，落盘即生效；Chromium 启动时读取策略。
POLICY_DIR=/etc/chromium/policies/managed
mkdir -p "$POLICY_DIR" 2>/dev/null || true
cat > "$POLICY_DIR/00-hermesclaw-google.json" <<'POLICYEOF'
{
  "HomepageLocation": "https://www.google.com",
  "HomepageIsNewTabPage": false,
  "NewTabPageLocation": "https://www.google.com",
  "DefaultSearchProviderEnabled": true,
  "DefaultSearchProviderName": "Google",
  "DefaultSearchProviderKeyword": "google.com",
  "DefaultSearchProviderSearchURL": "https://www.google.com/search?q={searchTerms}",
  "DefaultSearchProviderSuggestURL": "https://www.google.com/complete/search?client=chrome&q={searchTerms}",
  "DefaultSearchProviderIconURL": "https://www.google.com/favicon.ico",
  "DefaultSearchProviderEncodings": ["UTF-8"]
}
POLICYEOF
if [ -f "$POLICY_DIR/00-hermesclaw-google.json" ]; then
  echo "[start.sh] 已写入 Chromium 策略：新标签页/首页/默认搜索 = Google"
else
  echo "[start.sh] 警告：Chromium 策略写入失败（新标签页将仍为 DuckDuckGo）"
fi

# ── Chromium 启动参数启动期修正（2026-11-06，免镜像重建）────────────────────
#   1) --start-url 由容器起始页改为 Google 首页（用户明确要求"默认打开 Google 首页"）
#   2) --password-store=basic：容器内无 gnome-keyring/dbus 会话时 Chromium 可能回退
#      到不稳定的密钥存储，导致 Cookie/Local Storage 加密密钥在重启间变化（登录态
#      丢失的经典成因）。锁定 basic 后密钥稳定，登录态跨重启可解密。
#   3) 移除 --disable-sync：用户需要登录 Chrome 个人账户，禁用 sync 会让账户登录
#      行为不可靠（登录态不落盘/被丢弃）。后台同步流量可接受。
#   CHROMIUM_ARGS 来自容器 create 时的 env（orchestrator 注入），这里做幂等改写，
#   export 后 supervisord 子进程继承（start.sh 以 exec supervisord 收尾）。
if [ -n "${CHROMIUM_ARGS:-}" ]; then
  CHROMIUM_ARGS="${CHROMIUM_ARGS//--start-url=file:\/\/\/app\/start-page.html/--start-url=https:\/\/www.google.com\/}"
  case "$CHROMIUM_ARGS" in
    *--password-store=*) : ;;
    *) CHROMIUM_ARGS="$CHROMIUM_ARGS --password-store=basic" ;;
  esac
  CHROMIUM_ARGS="${CHROMIUM_ARGS//--disable-sync /}"
  CHROMIUM_ARGS="${CHROMIUM_ARGS// --disable-sync/}"
  export CHROMIUM_ARGS
  echo "[start.sh] CHROMIUM_ARGS 修正：start-url=Google / password-store=basic / sync 可用"
fi

# ── x11vnc 交互延迟调优 + 滚动 CopyRect（2026-11-06，免镜像重建）──────────────
#   实测（scripts/_diag17/18，生产取证）：
#     - Chromium 滚动时 rAF=424fps（渲染非瓶颈），x11vnc 帧节奏可达 58fps/16ms；
#     - 但**每帧是整屏 1 个 rect、4MB 全量重绘** → tight 编码 + 客户端全屏解码
#       把有效帧率压到十几帧 = 用户看到的「逐帧卡顿 / 像慢动作」。
#   处置：
#     -wait 10 → 5、-deferupdate 30 → 10：每次交互少 ~25ms 合成延迟
#     -scrollcopyrect always：**关键**。x11vnc 默认不识别页面滚动，滚动时整屏重绘；
#       开启后用 CopyRect + 小脏区代替全屏，滚动帧体积降一个数量级（滚动卡顿根治）。
#     -wireframe 保留（窗口拖拽用）。
#   vnc-setup.sh 未做 bind mount → 在 start.sh 里就地改写（容器可写层，幂等）。
if [ -f /app/vnc-setup.sh ]; then
  sed -i 's/-wait 10 /-wait 5 /; s/-deferupdate 30 /-deferupdate 10 /' /app/vnc-setup.sh 2>/dev/null || true
  if ! grep -q -- '-scrollcopyrect' /app/vnc-setup.sh; then
    sed -i 's/ -wireframe/ -wireframe -scrollcopyrect always/' /app/vnc-setup.sh 2>/dev/null || true
  fi
  # 2026-11-06 逐帧卡顿最终药（生产 nginx 日志实证：真实会话均速仅 38~64KB/s，
  #   而整屏一帧需 150~300KB → 不足 1fps）。-scaling 在服务端降采样后再编码：
  #   720x1024 → 0.5 后约 360x512（0.18M px，较 1280x800 降 82%），
#   （2026-11-06 二次收紧：实测 129 反代持续吞吐仅 311~399KB/s，41KB/帧只能到 ~8fps；
#     降到 ~24KB/帧可到 ~13fps。根本解法是 129 带宽升级或直连 139，见报告）
  #   页面仍按 720px 宽布局渲染（不触发移动版式），客户端等比放大（面板宽度
  #   ~500px，放大 1.07x 几乎无感）。帧体积与编码耗时同步下降约 3 倍。
  #   可用 BROWSER_VNC_SCALING 覆盖（设为 1 关闭降采样）。
  SCALE="${BROWSER_VNC_SCALING:-0.5}"
  # 正确参数名是 -scale（-scaling 不存在，传入会让 x11vnc 直接退出→supervisord 重启循环）
  if [ "$SCALE" != "1" ] && [ -n "$SCALE" ]; then
    sed -i -E "s/-scaling[ ]+[0-9.]+//g" /app/vnc-setup.sh 2>/dev/null || true
    if grep -q -- '-scale ' /app/vnc-setup.sh; then
      sed -i -E "s/-scale[ ]+[0-9.]+/-scale ${SCALE}/" /app/vnc-setup.sh 2>/dev/null || true
    else
      sed -i "s/ -wireframe/ -scale ${SCALE} -wireframe/" /app/vnc-setup.sh 2>/dev/null || true
    fi
  elif [ "$SCALE" = "1" ]; then
    sed -i -E "s/-scaling[ ]+[0-9.]+//g; s/-scale[ ]+[0-9.]+//g" /app/vnc-setup.sh 2>/dev/null || true
  fi
  if grep -q -- '-scrollcopyrect always' /app/vnc-setup.sh && grep -q '\-deferupdate 10 ' /app/vnc-setup.sh; then
    echo "[start.sh] x11vnc 调优已应用（wait 5 / deferupdate 10 / scrollcopyrect / scaling=${SCALE}）"
  else
    echo "[start.sh] 警告：x11vnc 调优未完全命中（vnc-setup.sh 参数格式变化？）"
  fi
fi

# ── nginx CDP ws 别名自愈（2026-09-14，per-profile 建会话 404 修复）──────────
# 根因：镜像内 nginx-cdp.conf 的 sub_filter 旧版把 CDP 返回的 ws 地址写死为
#   ws://browser-vnc:9222。共享容器下 browser-vnc 正是自身别名 → 正常；
#   per-profile 容器（hermes-browser-<id>）别名只有自己 → 被改写到共享旧容器
#   → Playwright connectOverCDP 拿 404 Not Found。
#
# 为什么在这里而不是只改 nginx-cdp.conf：该文件未做 bind mount（compose 与
#   orchestrator 的 Binds 只挂 supervisord.conf / start.sh / clear-cookies.py 三件），
#   改它必须重建镜像（约 30 分钟）；而 start.sh 在两种拓扑中都被挂载 → recreate 即生效。
#
# 处置：把写死的别名就地改写为 $host 变量（与仓库版 nginx-cdp.conf 一致）。
#   用 $host 而非具体主机名：$host = 请求头 Host（app 调 http://<容器名>:9222），
#   因此对共享容器与 per-profile 容器都天然自洽，且不依赖容器 hostname 取值。
# 幂等：新版镜像里已无该字面量，grep 失配则整段跳过 —— 可安全长期保留。
NGINX_CDP_CONF=/etc/nginx/sites-available/default
if [ -f "$NGINX_CDP_CONF" ] && grep -qF 'ws://browser-vnc:9222/' "$NGINX_CDP_CONF" 2>/dev/null; then
  if sed -i 's|ws://browser-vnc:9222/|ws://$host:9222/|g' "$NGINX_CDP_CONF" 2>/dev/null; then
    echo "[start.sh] nginx CDP ws 别名已自愈为 \$host（per-profile 404 修复）"
  else
    echo "[start.sh] 警告：nginx CDP conf 改写失败，per-profile 建会话可能仍 404"
  fi
fi

# 替换 supervisord.conf 中的 VNC 密码占位符
# 根因：supervisord 的 %(ENV_VNC_PASSWORD)s 展开为空字符串，导致 x11vnc -passwd 为空，
# VNC 认证失败。改用 sed 在 supervisord 启动前直接替换占位符。
#
# 2026-09-10：该文件现在由 compose 以 **只读** bind mount 挂入（便于免重建调整 x11vnc 参数），
#   sed -i 在只读文件系统上必然失败；而 start.sh 顶部是 set -e，会把整个容器启动带崩。
#   故此处必须容错：当前 conf 已不含占位符（x11vnc 走 -nopw，认证由 apps/web 的 /vnc 代理层负责），
#   替换失败无副作用。
if [ -n "$VNC_PASSWORD" ]; then
  if sed -i "s/__VNC_PASSWORD__/$VNC_PASSWORD/" /etc/supervisor/conf.d/supervisord.conf 2>/dev/null; then
    echo "[start.sh] 已注入 VNC 密码到 supervisord.conf"
  else
    echo "[start.sh] supervisord.conf 为只读挂载或无需替换，跳过密码注入（不影响启动）"
  fi
else
  echo "[start.sh] 警告：VNC_PASSWORD 未设置，VNC 认证将失败"
fi

# 注入浏览器代理配置（用于访问 YouTube/TikTok/X/Reddit 等被墙网站）
# Chromium --proxy-server 支持 socks5:// 和 http:// 协议
#
# 2026-09-10 内部主机旁路修复（与 research-service 的 NO_PROXY 事故同源）：
#   设了 --proxy-server 后，Chromium 仅隐式旁路 localhost/127.0.0.1，
#   对 Docker 内部 hostname（app-blue/app-green、research-service、browser-vnc…）并不旁路，
#   这些内部请求会经出站代理发出，而出站代理对内部地址返回 503。
#   故显式给出 --proxy-bypass-list（分号分隔），可用 BROWSER_PROXY_BYPASS 覆盖默认值。
# 注意：supervisord 用 shlex 解析 command（非 shell），分号不会被当作命令分隔符，安全。
if [ -n "$BROWSER_PROXY" ]; then
  BROWSER_PROXY_BYPASS="${BROWSER_PROXY_BYPASS:-app;app-blue;app-green;localhost;127.0.0.1;browser-vnc;browser-use-svc;research-service;vision-ocr-service;hermes;postgres;*.internal}"
  # ── 代理探活降级（2026-09-15；2026-11-06 探活目标语义修订）──
  #   代理死了还强挂 --proxy-server，Chromium 每个境外请求都挂在 5-8s 超时上，
  #   整页卡死（VNC 画面顿挫 + CDP connectOverCDP 超时自愈重启连环触发）。
  #   处置：启动时经代理探活一次（4s 总超时）：通过 → 启用代理；失败 → 本次降级直连。
  #   降级后境内站不受影响，被墙站直连被 GFW RST 快速失败（约 0.03s），
  #   远好于死代理的 5-8s 挂起。
  #
  #   2026-11-06 修订（_diag13* 排障结论）：探活目标从境外 gstatic 改为**境内**端点
  #   （connect.rom.miui.com/generate_204，小米国内 204 探活，无 TLS 规避 CA 问题）。
  #   原因：旧语义「境外 204 通过才启用代理」把「VPN 节点死」误判成「代理不可用」——
  #   生产 2026-11-03 起三节点全死，容器每次启动探活失败降级直连，境外站点全灭且
  #   节点恢复后也要等容器重建才回到代理模式。新语义探活 = 「xray 进程存活 + 境内
  #   direct 出站可用」（依赖 xray routing 对 geoip:cn 走 direct 的配置），与节点
  #   死活解耦：节点死时境内浏览照常、境外快速失败；节点恢复后**无需重启容器**境外
  #   自动恢复。仅当 xray 进程本身死亡（极少，systemd 自愈）才降级直连。
  #   可用 BROWSER_PROXY_PROBE_URL 覆盖（E2E 可设回 https://www.gstatic.com/generate_204
  #   验证境外分支）。
  #   探活 curl 加 -k 跳过证书校验：镜像内 CA bundle 缺失会报 curl (77) 导致活代理被
  #   误判降级（139 E2E 实测）；探活语义是「链路通不通」非身份验证，且 Chromium 浏览
  #   用独立 cert 目录而非拼接 bundle 文件，正常上网不受影响。
  #   注意：探活只发生在容器启动时；代理中途死亡由重启容器/空闲回收兜底。
  PROBE_URL="${BROWSER_PROXY_PROBE_URL:-http://connect.rom.miui.com/generate_204}"
  if curl -m 4 -sS -k -x "$BROWSER_PROXY" -o /dev/null -w '%{http_code}' "$PROBE_URL" | grep -q '^2'; then
    export CHROMIUM_ARGS="$CHROMIUM_ARGS --proxy-server=$BROWSER_PROXY --proxy-bypass-list=$BROWSER_PROXY_BYPASS"
    echo "[start.sh] 已启用浏览器代理: $BROWSER_PROXY（探活通过: $PROBE_URL）"
    echo "[start.sh] 内部主机旁路: $BROWSER_PROXY_BYPASS"
  else
    echo "[start.sh] 警告：浏览器代理 $BROWSER_PROXY 探活失败（$PROBE_URL 4s 内不可达），降级为直连模式"
    echo "[start.sh] 影响：境内网站正常；被墙网站（Google/YouTube 等）不可达；避免整页挂在死代理上卡死"
  fi
else
  echo "[start.sh] 浏览器直连（未设置 BROWSER_PROXY）"
fi

# 启动 supervisor（它会按配置启动 Xvfb/fluxbox/x11vnc/websockify/chromium）
exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
