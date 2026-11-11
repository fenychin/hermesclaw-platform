# =============================================================================
# Browser VNC Container —— 完整可交互浏览器环境
#
# 提供 Xvfb（虚拟显示）+ Chromium（非 headless）+ x11vnc + websockify，
# 让前端通过 noVNC 实时显示并完整操作浏览器（支持人工登录、验证码等）。
#
# 暴露端口：
#   - 6080：websockify（VNC over WebSocket，前端 noVNC 连接此端口）
#   - 9222：Chrome DevTools Protocol（Node app 通过 chromium.connectOverCDP 控制）
#
# 使用：
#   docker compose up -d
#   # 前端连 ws://localhost:6080，Node app 连 http://localhost:9222
# =============================================================================

FROM debian:bookworm-slim

# 阿里云镜像加速（服务器在阿里云上海，直连海外 Debian 源很慢）
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

# 安装系统依赖：
# - xvfb：虚拟帧缓冲（提供 X11 显示）
# - x11vnc：VNC 服务器（绑定 Xvfb 显示）
# - websockify：VNC → WebSocket 桥接（让浏览器能通过 WS 连 VNC）
# - chromium：开源 Chrome 浏览器（非 headless 模式运行）
# - fluxbox：轻量级窗口管理器（让 Chromium 窗口能正常渲染）
# - supervisor：进程管理（守护多个服务）
# - fonts-noto-cjk：中日韩字体（否则中文网站显示方块）
# - dbus-x11：Chromium 运行依赖
# - x11-xserver-utils：xrandr（2026-09-16 卡顿根治：服务端视口 resize，orchestrator 经
#   docker exec 切换 RandR mode（newmode/addmode/--output --mode，实测 --fb 缩小
#   方向必败），x11vnc -randr 跟随；vnc-setup.sh 亦用其做启动期分辨率切换）
# - ca-certificates：2026-11-06 补齐。此前镜像内 /etc/ssl/certs 为空，容器内
#   curl https 一律报 (77) error setting certificate file（cf34a2752 曾被迫给探活
#   加 -k 规避；2026-11-06 根因排障期间大量 https 探测被误读为"网络不通"）。
#   Chromium 用自带根证书不受影响，但 curl/wget 类工具与任何 https 健康检查都依赖它。
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb \
    x11vnc \
    websockify \
    chromium \
    fluxbox \
    supervisor \
    nginx \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    dbus-x11 \
    curl \
    ca-certificates \
    procps \
    x11-xserver-utils \
    && rm -rf /var/lib/apt/lists/*

# 创建工作目录
WORKDIR /app

# 拷贝配置文件
COPY supervisord.conf /etc/supervisor/conf.d/supervisord.conf
COPY nginx-cdp.conf /etc/nginx/sites-available/default
COPY start.sh /app/start.sh
COPY vnc-setup.sh /app/vnc-setup.sh
COPY chromium-start.sh /app/chromium-start.sh
RUN chmod +x /app/start.sh /app/vnc-setup.sh /app/chromium-start.sh

# Stealth 反检测扩展（抹除自动化浏览器指纹）
COPY stealth-extension/ /app/stealth-extension/

# 极简起始页（搜索栏 + 数据分析常用站点登录引导，Chromium --start-url 指向此处）
COPY start-page.html /app/start-page.html

# 暴露端口
# 6080：websockify（noVNC WebSocket）
# 9222：Chromium CDP（Node app 控制）
EXPOSE 6080 9222

# 默认环境变量（可被 docker-compose 覆盖）
ENV DISPLAY=:99
# 分辨率 1600x900（2026-09-08 优化：蓝端人工验收反馈 720p 分辨率过低；
# 从 1280x720 提升到 1600x900 —— 比 1080p 少 40% 像素数据，清晰度提升 56%，
# 配合 noVNC qualityLevel=6 兼顾公网带宽与画质）
ENV SCREEN_WIDTH=1600
ENV SCREEN_HEIGHT=900
ENV SCREEN_DEPTH=24
ENV VNC_PASSWORD=hermesclaw
ENV CHROMIUM_ARGS="--no-sandbox --incognito --disable-blink-features=AutomationControlled --disable-dev-shm-usage --start-maximized --load-extension=/app/stealth-extension --disable-features=WebDriver --start-url=file:///app/start-page.html --disable-session-crashed-bubble --hide-crash-restore-bubble"

# 复制 VNC Cookie 隔离清理服务
COPY clear-cookies.py /app/clear-cookies.py

CMD ["/app/start.sh"]
