#!/usr/bin/env bash
# Blue-green build: 1451f9a8 (V3.00.24.20-Beta) -> candidate blue. Per AGENTS.md §13.3.
# 活跃色 green(f97037c8, 127.0.0.1:3001) 全程不动，仅停非核心 sidecar 与闲置 blue 释放内存。
# 流程：worktree/漂移检查 → 停 sidecar 与闲置 blue → 服务器本地 docker build（禁 CI）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=1451f9a8
FULL_SHA=1451f9a84acb9392009873d8d2da6a33d987a9d5
BRANCH=V3.00.24.20-Beta
WT_DIR=/opt/hermesclaw/repo-$SHA

echo '=== 0. memory baseline ==='
free -h | head -2

echo '=== 1. worktree + compose drift check ==='
cd /opt/hermesclaw/repo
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

echo '=== 2. stop non-core sidecars + idle blue(5f0ddf99); active green untouched ==='
docker stop -t 5 docker-cron-1 docker-research-service-1 docker-vision-ocr-service-1 \
  docker-browser-vnc-1 docker-browser-use-svc-1 docker-browser-orchestrator-1 2>&1 || true
docker stop -t 5 hermesclaw-app-blue 2>&1 || true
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
