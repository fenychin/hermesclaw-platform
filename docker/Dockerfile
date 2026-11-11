# syntax=docker/dockerfile:1.7
# ─── HermesClaw 生产构建阶段 ───
# 优化（2026-08-03）：启用 BuildKit cache mounts 加速增量构建
#   - pnpm store 持久化 → pnpm install 仅下载新增包（1-2分钟 → 10-20秒）
#   - Next.js .next/cache 持久化 → next build 增量构建（2-3分钟 → 30-60秒）
#   - Playwright cache 持久化 → Chromium 不重复下载（1分钟 → 0秒）
# 使用方式：DOCKER_BUILDKIT=1 docker compose build
FROM node:24.22.1-bookworm-slim AS builder

# 国内镜像加速（阿里云服务器直连海外 npm/apt 源慢）
# apt → 阿里云 Debian 镜像；npm/pnpm/corepack → 淘宝 npmmirror
# 注意：pnpm 不读 npm_config_registry 环境变量，必须用 .npmrc 配置（见下方）
# 修复（2026-08-04）：阿里云镜像 GPG 签名可能过期，跳过有效期检查完成切换
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true && \
    apt-get update && apt-get install -y debian-archive-keyring && \
    rm /etc/apt/apt.conf.d/99check-valid-until
ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com

RUN apt-get update && apt-get install -y --no-install-recommends \
  python3 python3-pip python3-venv git ca-certificates curl make g++ \
  && rm -rf /var/lib/apt/lists/*

# pnpm
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

# OpenClaw 2026.11.2（冻结版本；2026-11-10 由 2026.6.11 升级）
# —— 升级动因：官方 WhatsApp 个人号扫码插件 @openclaw/whatsapp 要求插件 API
#    >=2026.11.2；旧版 2026.6.11 安装时被硬拒绝（"requires plugin API
#    >=2026.11.2, but this OpenClaw runtime exposes 2026.6.11"），导致
#    /settings/im-channels 的 WhatsApp 扫码永远拿不到二维码。
# —— Node 24.22.1 为 2026.11.2 的运行时准入下限（>=24.16.0 <25），
#    并满足安全补丁下限 24.22.1（eMudhra 事件）。
# —— 回滚注意：新版本会前向迁移 openclaw_state SQLite schema（state 22 /
#    agent 27），降级不保证兼容；蓝绿回滚前必须备份 openclaw_state 卷。
# 修复（2026-08-04）：npm install -g 创建的是文件副本而非符号链接，
# 导致 openclaw bin 脚本的 import("./dist/entry.js") 相对于 /usr/local/bin/ 解析，
# 查找 /usr/local/bin/dist/entry.js 不存在。用 ln -sf 创建符号链接指向包内文件，
# 使 import.meta.url 解析为包目录，相对路径 ./dist/entry.js 正确找到。
RUN npm install -g openclaw@2026.11.2 --registry=https://registry.npmmirror.com && \
    ln -sf /usr/local/lib/node_modules/openclaw/openclaw.mjs /usr/local/bin/openclaw

WORKDIR /build

# .npmrc：pnpm 读这个文件获取 registry（pnpm 不读 npm_config_registry 环境变量）
# fetch-retries/fetch-retry-factor 提高对慢速 tarball 的容忍度
RUN printf 'registry=https://registry.npmmirror.com\nfetch-retries=5\nfetch-retry-factor=2\nfetch-retry-mintimeout=20000\nfetch-retry-maxtimeout=120000\n' > /build/.npmrc

# 跳过 Playwright Chromium 下载（177MB 海外 CDN，生产环境不需要浏览器自动化）
# openclaw-adapter 的 postinstall 钩子会触发下载，设此环境变量跳过
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# ── 依赖层 ──
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
# 2026-08-24 修复：五包合并为 @orrix/agent-os 伞包后 packages/ 下仅剩
# agent-os + shared-types，旧五包 COPY 路径（hermes-runtime-pool/event-contracts/
# hermes-kernel/openclaw-adapter/industry-pack-sdk）已不存在导致构建失败
COPY packages/agent-os/package.json packages/agent-os/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
# prisma schema 需在 pnpm install 前复制，apps/web postinstall 依赖它生成客户端
COPY prisma/schema.prisma prisma/schema.prisma
# 根 postinstall（cdda3399 起为 node scripts/setup-githooks.mjs）需在 install 前就位，
# 否则 Docker 构建层无 scripts/ 目录 → postinstall MODULE_NOT_FOUND → install 整体失败
# （2026-10-28 服务器构建实测；脚本自身对无 .git 环境已静默跳过，仅需文件存在）
COPY scripts/setup-githooks.mjs scripts/setup-githooks.mjs

# 优化：--mount=type=cache 持久化 pnpm store
#   首次构建：正常下载所有依赖（~1-2分钟）
#   后续构建（lockfile 不变）：命中 cache，仅 link 不下载（~10秒）
#   后续构建（lockfile 变动）：仅下载新增/变更的包（~20-30秒）
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod=false

# ── 源码层 ──
COPY . .

# Prisma 客户端已在 pnpm install postinstall 阶段生成，无需重复执行
# （Prisma 7.x config 文件在构建阶段无 DATABASE_URL 会报错）

# 构建所有 monorepo 包
# 设置占位环境变量：Next.js "Collecting page data" 阶段会加载所有路由模块，
# 多个模块在顶层检查环境变量（prisma / auth / env / audit-recorder 等），
# 构建阶段缺少这些变量会导致构建失败。运行时由 docker-compose env 覆盖。
ENV DATABASE_URL="postgresql://placeholder:placeholder@placeholder:5432/placeholder"
ENV AUTH_SECRET="build-phase-placeholder-secret-not-used-at-runtime-32chars"
ENV CRON_SECRET="build-phase-placeholder-cron-secret"
ENV DEEPSEEK_API_KEY="build-phase-placeholder"
ENV ANTHROPIC_API_KEY="build-phase-placeholder"
ENV GOOGLE_CLIENT_ID="build-phase-placeholder.apps.googleusercontent.com"
ENV GOOGLE_CLIENT_SECRET="build-phase-placeholder"
ENV TURNSTILE_SECRET_KEY="1x0000000000000000000000000000000AA"
# NEXT_PUBLIC_TURNSTILE_SITE_KEY 在构建时内联到前端 JS bundle，运行时无法覆盖，
# 必须通过 ARG 注入真实站点密钥（默认官方测试密钥，仅用于开发/未配置场景）。
# 生产由 docker-compose.prod.yml build.args / CI build-args 显式传入。
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY="1x00000000000000000000AA"
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY
ENV INVITE_DEFAULT_PASSWORD="build-placeholder"
ENV INVITE_RECIPIENT_KEY="build-phase-placeholder-recipient-key-32chars"
ENV ADMIN_PASSWORD="build-phase-placeholder"
ENV OPENCLAW_GATEWAY_TOKEN="build-phase-placeholder-gateway-token"
# VNC_PASSWORD 是运行时环境变量（非 NEXT_PUBLIC_），不内联到客户端 JS bundle
# 通过 /api/browser/vnc/credentials API（需登录认证）返回给前端
# browser-vnc 容器侧也用同名环境变量配置 x11vnc 密码
ARG VNC_PASSWORD="buildplaceholder"
ENV VNC_PASSWORD=$VNC_PASSWORD
# NEXT_PUBLIC_APP_URL 在构建时内联到客户端代码（og:image、metadataBase 等），
# 必须用真实域名，否则 HTTPS 页面会出现 http://localhost 混合内容
# 通过 ARG 注入，默认 http://localhost（开发），生产构建时由 docker-compose build.args 传入
ARG NEXT_PUBLIC_APP_URL="http://localhost"
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
# NEXT_PUBLIC_GIT_SHA 在构建时内联到客户端 JS bundle，供「新版本已就绪」横幅
# （useVersionCheck）比对运行时 /api/version 的 sha，检测生产部署版本更新。
# 必须通过 ARG 注入（与 version.json 同一 GIT_SHA 来源），默认 unknown（本地开发不触发横幅）。
# 生产由 CI build-args 显式传入。
ARG NEXT_PUBLIC_GIT_SHA="unknown"
ENV NEXT_PUBLIC_GIT_SHA=$NEXT_PUBLIC_GIT_SHA
# NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED 在构建时内联到客户端 bundle（登录页 Google 按钮开关，
# login/page.tsx 客户端读取），运行时环境变量对其无效；生产由 build.args / CI build-args
# 显式传入，默认 false（不渲染 Google 登录入口）。
ARG NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED="false"
ENV NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED=$NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED
ENV AUTH_URL="http://localhost/api/auth"
ENV NEXTAUTH_URL="http://localhost/api/auth"
ENV AUDIT_HMAC_SECRET="build-phase-placeholder-audit-hmac-secret-32chars"
# 优化：--mount=type=cache 持久化 Next.js 构建缓存
#   .next/cache 跨构建复用 → next build 增量编译（2-3分钟 → 30-60秒）
#   注：cache mount 不会进入最终镜像，不影响镜像体积
# 修复（2026-08-06）：限制 Node.js 堆内存 2GB，避免构建时内存耗尽导致服务器 OOM
#     7.3GB 服务器跑完整 next build 时曾导致内存耗尽 SSH 失联
# 修复（2026-09-08）：2048 → 4096。39085e98 全量重建时 Next.js build worker
#     出现 v8 OOM（SIGABRT），2048 堆在独立 build worker 并发场景下不够；
#     4096 上限在「停 sidecar + 停候选色」后的构建窗口内仍受控（见 §13.3）
# 修复（2026-09-09）：pnpm build === "turbo build"，默认并行构建所有 workspace
#     （agent-os / web / research-service…），每个包进程共享 NODE_OPTIONS=4096，
#     多包并发叠加在仅停 green+sidecar 的 7.3G 机器上仍 OOM（exit 137）。强制
#     --concurrency=1 串行构建，单包独立受限 4096，避免多包内存叠加。
#
# 配置医生（2026-11-11）：构建期版本信号。
#   next.config.ts 会把 process.env.BUILD_EDITION 内联进产物，因此必须在
#   next build **之前**注入；运行时改环境变量无效（AGENTS.md §6.5.1 第 7 条）。
#   默认 cloud = 修复能力关闭（fail-closed）；企业独立服务器/本地安装版传 enterprise。
ARG BUILD_EDITION="cloud"
ENV BUILD_EDITION=$BUILD_EDITION
# 构建堆上限（2026-11-11）：默认 4096；内存紧张时用 --build-arg NODE_HEAP=3072 降峰。
# 实证背景：7.3G 机器在活跃色持有网关时，4096 堆的 Turbopack 峰值把宿主可用内存压到
# 110–120MB，触发 128MB 安全看门狗（构建被杀、服务保住）。3072 可显著降低峰值。
ARG NODE_HEAP=4096
RUN --mount=type=cache,target=/build/apps/web/.next/cache \
    NODE_OPTIONS="--max-old-space-size=${NODE_HEAP}" pnpm build --concurrency=1

# 注意：不执行 pnpm install --prod 裁剪 dev 依赖。
# 原因：next.config.ts 顶层 import @next/bundle-analyzer（devDep），
# prisma.config.ts import @next/env 和 @prisma/config，裁剪后这些包丢失导致运行时崩溃。
# MVP 阶段镜像体积较大可接受，后续可用 pnpm deploy 或条件加载优化。

# ──────────────────────────────────────────────────────────────
# 启动镜像（Node 24.22.1：OpenClaw 2026.11.2 准入下限 + 安全补丁下限）
FROM node:24.22.1-bookworm-slim

# 国内镜像加速（启动阶段同样替换 apt 源 + npm 源，corepack prepare 需下载 pnpm）
# 修复：阿里云镜像 GPG 签名可能过期，跳过有效期检查完成切换
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true && \
    apt-get update && apt-get install -y debian-archive-keyring && \
    rm /etc/apt/apt.conf.d/99check-valid-until
ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com

RUN apt-get update && apt-get install -y --no-install-recommends \
  python3 python3-venv python3-pip ca-certificates curl ffmpeg unzip \
  # P0 修复（2026-08-22）：unzip 是 /api/skills/install 路由解压技能 zip 的依赖。
  #   旧镜像未装 unzip，process.platform==='linux' 时 execSync('unzip ...') 抛 ENOENT，
  #   catch 块只 logger.warn，zip 实际未解压 → skillMdContent 为空 → 校验报"SKILL.md 内容为空"。
  #   unzip 是 Debian slim 最小化镜像默认未装的工具，需显式 apt 安装。
  #   Debian Bookworm 主源自带 unzip 6.0，无需额外 PPA。
  && rm -rf /var/lib/apt/lists/*

# ── 视频归档依赖（转存 OSS 抓取管线）──
# yt-dlp：pip 装最新版（apt 的 yt-dlp 版本过旧，TikTok/YouTube 反爬结构频繁更新会解析失败）
# 清华 pip 镜像加速，失败回退官方源；以 root 装到 /usr/local/bin/yt-dlp
# --break-system-packages：Debian 12 (PEP 668) 需显式允许写系统 Python 环境
RUN pip3 install --no-cache-dir --break-system-packages -i https://pypi.tuna.tsinghua.edu.cn/simple yt-dlp \
    || pip3 install --no-cache-dir --break-system-packages yt-dlp

# 注：yt-dlp 解析 YouTube 格式所需 JS runtime 用容器自带 Node（--js-runtimes node），无需额外装 deno

# D-P0-3 修复：添加 non-root user，避免容器以 root 运行
# —— 原配置无 USER 指令，容器以 root 运行；与 read_only: true + openclaw_state:/root/.openclaw
#    卷配套，逃逸风险高
# —— 新增 hermes 用户（UID 1001），后续 WORKDIR / 卷路径 / 文件归属均切换到此用户
RUN groupadd -g 1001 hermes && useradd -m -u 1001 -g 1001 -s /bin/bash hermes

# 从 builder 复制 OpenClaw（全局 npm 包）
COPY --from=builder /usr/local/lib/node_modules/openclaw /usr/local/lib/node_modules/openclaw
# 修复（2026-08-28）：禁止 COPY /usr/local/bin/openclaw——builder 中它是指向
# openclaw.mjs 的符号链接（2026-08-04 修复），而 Docker COPY 会解引用符号链接，
# 落到运行镜像后退化为普通文件副本。launcher 以 import.meta.url 相对自身解析
# ./dist/entry.js，副本游离在 /usr/local/bin/ 时必然抛
# "missing dist/entry.(m)js (build output)"（生产 Gateway 不可达的根因）。
# 改为在运行镜像内重建符号链接；末尾 --version 校验版本字符串——
# 冒烟结论（2026-08-28 实测）：坏副本（符号链接被 COPY 解引用）跑 --version 走 help
# fast-path 不 import dist，退出码仍为 0，仅版本退化为 "0.0.0"；好链接输出真实版本，
# 故不能用退出码判成败，必须校验版本字符串 != 0.0.0。
RUN ln -sf /usr/local/lib/node_modules/openclaw/openclaw.mjs /usr/local/bin/openclaw && \
    v=$(openclaw --version) && \
    echo "openclaw --version => $v" && \
    echo "$v" | grep -qE '^OpenClaw [0-9]+\.' && \
    ! echo "$v" | grep -q '0\.0\.0'

# pnpm
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

WORKDIR /app

# ── Playwright Chromium 系统依赖 ──
# 优化（2026-08-07）：此层不依赖任何 builder 产物，移到所有 COPY 之前。
#   原位置在 COPY .next 之后，源码变化导致 .next 层失效时，此层也被迫重建（浪费 ~32s）。
#   现在只有基础镜像变化时才重建。
# 修复（2026-08-04）：补齐 Chromium 启动所需的全部共享库
#   之前缺失 libcairo2 / libpango-1.0-0 / libdbus-1-3 / libxext6 等，
#   导致 chromium 二进制启动时报 "error while loading shared libraries: libcairo.so.2"。
RUN apt-get update && apt-get install -y --no-install-recommends \
  libnss3 libnspr4 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
  libxrandr2 libgbm1 libasound2 libatspi2.0-0 libxshmfence1 \
  libcairo2 libpango-1.0-0 libpangocairo-1.0-0 libgdk-pixbuf-2.0-0 \
  libgtk-3-0 libglib2.0-0 libx11-xcb1 libxcb-dri3-0 \
  fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

# 复制构建产物
# COPY 完整 node_modules（含 .bin 符号链接和包链接），而非仅 .pnpm
# 否则 npx/next 找不到本地安装的可执行文件
# 优化（2026-08-06）：所有 COPY 用 --chown=hermes:hermes 直接设置归属，
#   省去构建末尾的 chown -R /app（在 4.85GB 目录树上递归 chown 需 ~3 分钟）
COPY --from=builder --chown=hermes:hermes /build/node_modules ./node_modules

# ── Playwright Chromium 安装（Live Browser 功能依赖）──
# 优化（2026-08-07）：此层仅依赖 node_modules，移到 COPY .next 之前。
#   原位置在 COPY .next 之后，源码变化导致 .next 层失效时，此层也被迫重建（浪费 ~8s + 重新下载）。
#   现在只有 pnpm-lock.yaml 变化（node_modules 重建）时才重新执行。
# BuildKit cache mount 加速：首次下载 177MB，后续 cache 命中仅 cp（~2秒）
# 修复（2026-08-04）：同时下载 chromium 和 chromium-headless-shell
#   Playwright 1.61 headless:true 默认查找 chrome-headless-shell-XXXX，
#   仅下载 chromium 会导致 "Executable doesn't exist at chromium_headless_shell-XXXX"。
ENV PLAYWRIGHT_DOWNLOAD_HOST=https://registry.npmmirror.com/-/binary/playwright
USER hermes
RUN --mount=type=cache,target=/tmp/pw-cache,uid=1001,gid=1001 \
    PLAYWRIGHT_BROWSERS_PATH=/tmp/pw-cache \
    node $(find ./node_modules/.pnpm -path "*/playwright-core/cli.js" | head -1) install chromium chromium-headless-shell && \
    mkdir -p /home/hermes/.cache/ms-playwright && \
    cp -a /tmp/pw-cache/. /home/hermes/.cache/ms-playwright/
USER root

COPY --from=builder --chown=hermes:hermes /build/package.json /build/pnpm-lock.yaml /build/pnpm-workspace.yaml ./
COPY --from=builder --chown=hermes:hermes /build/apps/web/.next apps/web/.next
COPY --from=builder --chown=hermes:hermes /build/apps/web/node_modules apps/web/node_modules
COPY --from=builder --chown=hermes:hermes /build/apps/web/package.json apps/web/package.json
COPY --from=builder --chown=hermes:hermes /build/apps/web/next.config.* apps/web/
COPY --from=builder --chown=hermes:hermes /build/apps/web/prisma.config.* apps/web/
COPY --from=builder --chown=hermes:hermes /build/apps/web/tsconfig.json apps/web/tsconfig.json
# 修复（2026-08-06）：复制 custom server 入口（CMD 中 node server.js 启动）
#   缺少此行导致容器启动时 MODULE_NOT_FOUND 崩溃重启
COPY --from=builder --chown=hermes:hermes /build/apps/web/server.js apps/web/server.js
COPY --from=builder --chown=hermes:hermes /build/packages packages

# Prisma client + schema
COPY --from=builder --chown=hermes:hermes /build/apps/web/src/generated apps/web/src/generated
COPY --from=builder --chown=hermes:hermes /build/prisma prisma

# 2026-11-05：运行时镜像补带磁盘源目录（此前遗漏）——
#   plugins-dev/  dev 市场源（dev-marketplace.ts 读 <cwd>/plugins-dev/<id>/，缺失 = 插件板块为空）
#   .agents/      vendored-skill-sync 读 .agents/skills/guizang-ppt-skill（缺失 = PPT deck 缝合退化）
#   .claude/      local-executor 技能兜底读 .claude/skills/<name>/SKILL.md
COPY --from=builder --chown=hermes:hermes /build/plugins-dev plugins-dev
COPY --from=builder --chown=hermes:hermes /build/.agents .agents
COPY --from=builder --chown=hermes:hermes /build/.claude .claude
# 2026-11-11：vendored 技能 cwd 解析修复 —— resolveVendoredSkillDir 候选是
#   <cwd>/.agents/skills 与 <cwd>/../.agents/skills（容器 cwd=/app/apps/web），
#   上面只拷到 /app/.agents，两个候选都命中不了 → 生产 PPT 拼接永远失败（预览裸文本）。
#   guizang-ppt-skill 实际存于 apps/web/.agents/skills/，按 cwd 相对路径补拷；
#   拼接器另有内嵌模板兜底（ppt-deck-template-bundle.ts，零 fs 依赖），此处保证
#   依赖真实文件的能力（SKILL.md 物化 / 技能文件树预览）同样可用。
COPY --from=builder --chown=hermes:hermes /build/apps/web/.agents apps/web/.agents

# 公共资源
COPY --from=builder --chown=hermes:hermes /build/apps/web/public apps/web/public

# 行业包（文件系统 manifest，/api/industry-packs/available 运行时读取）
# 路径解析候选：cwd/industry-packs → cwd/../industry-packs → cwd/../../industry-packs
# 容器内 cwd=/app/apps/web（next start 工作目录），故放在 /app/industry-packs
COPY --from=builder --chown=hermes:hermes /build/industry-packs industry-packs

# COPY 验证脚本（容器内迁移后校验使用）
COPY --chown=hermes:hermes scripts/m10-verify-tables.js scripts/m10-verify-tables.js

# COPY 自动化调度 Workflow seed 脚本（migrate deploy 后、app 启动前执行）
COPY --chown=hermes:hermes scripts/seed-auto-workflow.js scripts/seed-auto-workflow.js

# 预创建文件上传目录并放置占位文件，确保命名卷首次挂载时复制目录及权限
# —— read_only: true 下，命名卷挂载点是唯一可写持久化路径
# —— 首次挂载时 Docker 会将镜像中该目录的内容（含 .gitkeep）复制到卷中并继承权限
# —— 不放置占位文件会导致目录被视为空，Docker 不会复制权限，卷归属 root → hermes 无法写入
# —— mkdir 以 root 创建，需 chown 该目录给 hermes（仅此目录，非 /app 全树）
RUN mkdir -p apps/web/public/uploads && \
    touch apps/web/public/uploads/.gitkeep && \
    chown hermes:hermes apps/web/public/uploads

# D-P0-3 修复：/app 目录归属已通过各 COPY --chown=hermes:hermes 直接设置，
# 无需再 chown -R /app（该操作在 4.85GB 目录树上递归需 ~3 分钟，已移除）。
# 但 WORKDIR /app 创建的目录本身仍属 root，需单独 chown 该目录，
# 否则 hermes 无法在 /app 根目录写入 version.json（仅此一个目录，成本可忽略）。
# 此处同时处理 /home/hermes/.openclaw/state（copy 自镜像层，需预创建并设归属）
# 修复（2026-08-04）：预创建 /home/hermes/.openclaw/state 目录
# —— openclaw_state 命名卷首次挂载时，会从镜像复制此目录结构和权限到卷中
# —— 不预创建则卷为空归属 root，hermes 用户 mkdir /home/hermes/.openclaw/state 失败（EACCES）
RUN chown hermes:hermes /app && \
    mkdir -p /home/hermes/.openclaw/state && \
    chown -R hermes:hermes /home/hermes/.openclaw

# D-P0-3 修复：切换到 non-root 用户
# —— 后续所有进程（next start / openclaw gateway / prisma migrate）均以 hermes 身份运行
USER hermes

# ── Hermes Agent Adapters 完成度（L2 级）──
# ProcessProvisioner / mcp-client / session-adapter / memory-adapter /
# skill-invoke 当前为 L2 级完成度（沙盒/单元测试验证），未接入生产 chat
# 路径。hermesClient 走 HTTP + Mock（dev 默认 mock，prod 可选真实 HTTP）。
# 详见 docs/m10-task1-architecture-status-report.md + docs/m5-closure-report.md
# 追溯性说明。
#
# ── OpenClaw Gateway 认证方式 ──
# --auth token 模式：仅使用 OPENCLAW_GATEWAY_TOKEN 环境变量注入，
# 不执行 openclaw config set 双写（避免 OpenClaw issue #9028 双来源
# 不一致导致的静默认证失败）。
# OPENCLAW_GATEWAY_TOKEN 由 docker-compose env_file 注入，Gateway 进程
# 从环境变量直接读取（process.env.OPENCLAW_GATEWAY_TOKEN）。
#
# ── prisma migrate deploy（非 db push）──
# 使用 Task 0 修复后的完整 16 migration chain。
# 容器首次启动自动建表，后续启动检验 migration 幂等性。

# ── 容器内迁移验证（m10-verify-tables.js）──
# 在 migrate deploy 之后、app 启动之前执行。
# 核对 pg_tables 业务表数量 = schema.prisma model 数量。
# 不得仅依赖 "migrate deploy 零报错"，必须额外核对实际建表数量。
# 校验失败时容器启动中止（set -e），避免在残废数据库上运行应用。

# 环境变量（部署时覆盖）
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# D-P0-4 修复：移除硬编码 DATABASE_URL 默认值
# —— 原默认 postgresql://postgres:postgres@localhost:5432/hermesclaw 是弱密码且 localhost 在容器内不可达
# —— DATABASE_URL 必须由 docker-compose env 注入（prod 文件已用 ${DATABASE_URL:?} 强制必填）
ENV OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789

# ── 版本可追溯（2026-08-04 修复）──
# GitHub Actions 构建时传入 GIT_SHA + BUILD_TIME，写入 version.json
# /api/version 端点读取此文件，部署脚本 smoke test 校验版本一致性
# 本地 docker build 不传 ARG 时默认 unknown，不影响开发
ARG GIT_SHA=unknown
ARG BUILD_TIME=unknown
RUN echo "{\"sha\":\"$GIT_SHA\",\"time\":\"$BUILD_TIME\",\"image\":\"hermesclaw-app\"}" > /app/version.json

EXPOSE 3000

# S3/P2-1 修复：添加 Dockerfile HEALTHCHECK（独立 docker run 时也有健康检查）
# —— docker-compose.prod.yml 已有更细粒度的 healthcheck，此处为 docker run 兜底
# —— curl 已在启动镜像安装（见上方 apt-get install curl）
# 优化（2026-08-07）：与 docker-compose.prod.yml 一致，interval 10s / start-period 20s
HEALTHCHECK --interval=10s --timeout=10s --retries=3 --start-period=20s \
  CMD curl -f http://localhost:3000/api/health || exit 1

# 启动流程：
#   1. prisma migrate deploy（使用 Task 0 修复后的完整 16 migration chain）
#   2. m10-verify-tables.js — 核对表数量 = 80（set -e，失败时终止）
#   3. seed-auto-workflow.js — 初始化自动化调度默认 Workflow（|| true，失败不阻断）
#   4. OpenClaw Gateway 以 token 模式启动（--auth token）
#      OPENCLAW_GATEWAY_TOKEN 仅通过 env 注入，不执行 openclaw config set
#   5. Next.js 生产启动
#
# ── NODE_PATH 修复 ──
# pnpm 生成的 .bin/next 和 .bin/prisma 脚本中硬编码了构建阶段路径
# NODE_PATH="/build/node_modules/.pnpm/..."，运行时 /build/ 不存在。
# 直接用 node 执行入口文件绕过 .bin 脚本。
# 注意：NODE_PATH 只在 prisma 命令中设置（让 @prisma/config 可被解析），
#   不能全局 export——会干扰 next 的模块解析，导致 "Could not find a production build"。
#   next start 不需要 NODE_PATH，其依赖通过 pnpm 符号链接正确解析。
#
# ── P1-3 修复：Node.js 堆内存上限 ──
# 容器内存 2G，需同时运行 Next.js + OpenClaw Gateway 双进程。
# Next.js 默认堆上限约 1.5G，与 Gateway 共享容器内存时易 OOMKilled。
# 显式限制 Next.js 堆上限为 1G，留 1G 给 Gateway + Prisma + WS 服务器 + 系统。
# —— 此修复针对深度研究长任务（300s）+ 大 Workflow 场景下的 OOM 问题。
CMD ["sh", "-c", "\
  set -e && \
  cd apps/web && NODE_PATH=/app/node_modules/.pnpm/node_modules:/app/node_modules:/app/apps/web/node_modules node ./node_modules/prisma/build/index.js migrate deploy --schema=../../prisma/schema.prisma && \
  cd /app && node scripts/m10-verify-tables.js && \
  (node scripts/seed-auto-workflow.js || true) && \
  { if [ ! -f /home/hermes/.openclaw/.whatsapp-plugin-ready ]; then (cd /usr/local/lib/node_modules/openclaw && NPM_CONFIG_REGISTRY=https://registry.npmmirror.com timeout 300 openclaw plugins install @openclaw/whatsapp@2026.11.2 && touch /home/hermes/.openclaw/.whatsapp-plugin-ready) || true; fi; } && \
  (cd /usr/local/lib/node_modules/openclaw && NODE_OPTIONS='--max-old-space-size=512' openclaw gateway run --port 18789 --force --allow-unconfigured --auth token || true) & \
  sleep 2 && \
  cd apps/web && NODE_OPTIONS='--max-old-space-size=1024' exec node server.js \
"]
