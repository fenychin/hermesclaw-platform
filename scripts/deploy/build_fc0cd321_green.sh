#!/usr/bin/env bash
# Blue-green build: fc0cd321 (v3.00.26.00-beta) -> candidate green. Per AGENTS.md §13.3 + §13.9 + §13.10.
# 本轮内容：动态浏览器「无法联网/响应慢/卡顿」三根因修复（d6482ced）+ build-push 触发分支补登（fc0cd321）
#           —— 前端停用服务端 resize（XDamage 恢复）/ vnc-session 非阻塞恢复 / start.sh 境内探活 / CA bundle；
#           纯应用代码改动，无新增迁移。
# 镜像来源说明（§13.9.5）：ACR 管线当前不可用——本机无容器引擎、无 .env.acr 凭据、GHCR workflow
#           历史 15/15 失败（2026-09-14 起）——按 §13.5 清单②兜底走服务器本地构建。
# 窗口公告（§13.9.5 ②）：Workspace ADMIN 已于会话内选定「现在构建（公告约 15 分钟）」。
# 活跃色 blue(2bee791e, 127.0.0.1:3002) 全程不动；停非核心 sidecar + 闲置 green + per-profile 画像容器。
# 纪律：前台 SSH 会话执行（本地后台任务托管 SSH 连接 + 输出文件轮询 = 独立可观测，禁 nohup/&）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=fc0cd321
FULL_SHA=fc0cd321ad18b34af0d2c675212c96dcfe43437e
BRANCH=v3.00.26.00-beta
WT_DIR=/opt/hermesclaw/repo-$SHA

echo '=== 0. memory + disk baseline（磁盘 <10G 直接中止，§13.5/§13.10）==='
free -h | head -2
avail_kb=$(df -P / | awk 'NR==2{print $4}')
avail_gb=$((avail_kb / 1048576))
echo "disk available: ${avail_gb}G"
if [ "$avail_gb" -lt 10 ]; then echo "ABORT: disk <10G (§13.5 硬门槛)"; exit 1; fi

echo '=== 0.5 恢复循环清点（§13.10：pkill/while-ssh 后台循环残留 = 事故源）==='
if ps aux | grep -vE 'grep' | grep -qE 'pkill -f|while.*ssh'; then
  echo 'ABORT: 检测到事故恢复类后台循环残留，先清点终止后再构建（§13.10）'; exit 1
fi
echo '无残留后台循环'

echo '=== 1. fetch + worktree + compose drift check（§13.6）==='
cd /opt/hermesclaw/repo
git fetch origin "$BRANCH" 2>&1 | tail -2
git cat-file -e "$FULL_SHA^{commit}" || { echo "commit $FULL_SHA not found, abort"; exit 1; }
if [ -d "$WT_DIR" ]; then git worktree remove --force "$WT_DIR" || true; fi
git worktree add --detach "$WT_DIR" "$FULL_SHA"
cd "$WT_DIR"
git log --oneline -1
for f in docker-compose.prod.yml docker-compose.bluegreen.yml; do
  if ! diff -q "docker/$f" "/opt/hermesclaw/repo/docker/$f" >/dev/null; then
    echo "DRIFT: $f differs from server repo working tree"; diff "docker/$f" "/opt/hermesclaw/repo/docker/$f" | head -20; exit 1
  fi
done
echo 'compose files identical — no drift (13.6)'

echo '=== 2. stop non-core sidecars + idle green + per-profile browser containers（§13.9.5 窗口开始）==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
docker stop -t 5 hermesclaw-app-green 2>&1 || true
for c in $(docker ps --format '{{.Names}}' | grep -E '^hermes-browser-'); do
  docker stop -t 5 "$c" 2>&1 || true
done
docker image prune -f >/dev/null 2>&1 || true
free -h | head -2

echo '=== 3. build hermesclaw-app:'"$SHA"' ==='
get() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
VNC_PASSWORD="$(get VNC_PASSWORD)"
TURNSTILE_KEY="$(get NEXT_PUBLIC_TURNSTILE_SITE_KEY)"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker build --progress=plain \
  --build-arg GIT_SHA="$SHA" \
  --build-arg BUILD_TIME="$BUILD_TIME" \
  --build-arg NEXT_PUBLIC_APP_URL="https://os.acadai.cn" \
  --build-arg NEXT_PUBLIC_GIT_SHA="$SHA" \
  --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY="$TURNSTILE_KEY" \
  --build-arg VNC_PASSWORD="$VNC_PASSWORD" \
  -t ghcr.io/fenychin/hermesclaw-app:$SHA \
  -t hermesclaw-app:$SHA \
  -f docker/Dockerfile .

echo '=== 4. image ready ==='
docker images --format '{{.Repository}}:{{.Tag}}  {{.ID}}  {{.Size}}' | grep "$SHA" | head -3
free -h | head -2
df -h / | tail -1
echo "=== BUILD $SHA DONE ==="
