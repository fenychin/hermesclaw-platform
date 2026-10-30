#!/usr/bin/env bash
# Blue-green build: b3914fcf (v3.00.25.00，含 81a76e7c 修复批次 + Dockerfile COPY 修复) -> candidate blue. Per AGENTS.md §13.3/§13.5/§13.9.
# 活跃色 green(c3df63ab, 127.0.0.1:3001) 全程不动，仅停非核心 sidecar 释放内存。
# 前置（§13.5）：磁盘 ≥10G；无恢复类后台循环残留；本镜像在服务器本地构建（禁 CI）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=b3914fcf
FULL_SHA=b3914fcf0e9bedeb84a44110a69b572f7d6ecd84
BRANCH=v3.00.25.00
WT_DIR=/opt/hermesclaw/repo-$SHA
SIDECARS="docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1"

echo '=== 0. baseline: mem / disk / residual loops ==='
free -h | head -2
avail=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
echo "disk avail: ${avail}G"
if [ "$avail" -lt 10 ]; then echo 'ABORT: disk < 10G (§13.3 hard check)'; exit 1; fi
if ps aux | grep -E 'pkill|while.*ssh' | grep -v grep; then echo 'ABORT: residual recovery loops found (§13.10)'; exit 1; fi
echo 'no residual loops'

echo '=== 1. fetch + worktree + compose drift check ==='
cd /opt/hermesclaw/repo
git fetch origin "$BRANCH" --quiet
git cat-file -e "$FULL_SHA^{commit}" || { echo "commit $FULL_SHA not found, abort"; exit 1; }
if [ -d "$WT_DIR" ]; then git worktree remove --force "$WT_DIR" || true; fi
git worktree add --detach "$WT_DIR" "$FULL_SHA"
cd "$WT_DIR"
git log --oneline -1
for f in docker-compose.prod.yml docker-compose.bluegreen.yml; do
  if ! diff -q "docker/$f" "/opt/hermesclaw/repo/docker/$f" >/dev/null; then
    echo 'DRIFT: $f differs from server repo working tree'; diff "docker/$f" "/opt/hermesclaw/repo/docker/$f" | head -20; exit 1
  fi
done
echo 'compose files identical — no drift (§13.6)'

echo '=== 2. stop non-core sidecars; active green untouched ==='
docker stop -t 5 $SIDECARS 2>&1 || true
docker image prune -f >/dev/null 2>&1 || true
free -h | head -2
avail=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
echo "disk avail before build: ${avail}G"
if [ "$avail" -lt 10 ]; then
  echo 'ABORT: disk < 10G before build, restarting sidecars'
  docker start $SIDECARS >/dev/null 2>&1 || true
  exit 1
fi

echo "=== 3. build hermesclaw-app:$SHA ==="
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
  -t "ghcr.io/fenychin/hermesclaw-app:$SHA" \
  -t "hermesclaw-app:$SHA" \
  -f docker/Dockerfile .

echo '=== 4. image ready ==='
docker images --format '{{.Repository}}:{{.Tag}}  {{.ID}}  {{.Size}}' | grep "$SHA" | head -3
free -h | head -2
df -h / | tail -1
echo "=== BUILD $SHA DONE ==="
