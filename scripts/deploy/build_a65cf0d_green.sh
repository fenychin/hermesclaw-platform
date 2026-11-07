#!/usr/bin/env bash
# Build record: a65cf0d -> candidate green（GitHub Actions 构建，生产零编译）.
# Per AGENTS.md §13.12：push v3.00.26.00-beta 自动触发 build-push.yml → ghcr.io/fenychin/hermesclaw-app:a65cf0d
# 本脚本只做「拉取（经 outbound 代理逐层下载 + sha256 校验 + docker load）+ 镜像内冒烟」，不启动编译。
set -euo pipefail
SHA=a65cf0d
IMG=ghcr.io/fenychin/hermesclaw-app:$SHA

echo '=== 0. disk check（可用 ≥6G）==='
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 6 ] || { echo 'ABORT: disk <6G'; exit 1; }

echo '=== 1. fetch + load（ACR 不可用、dockerd 直连 GHCR 卡死 → §13.12.3 代理逐层拉取）==='
if docker image inspect "$IMG" >/dev/null 2>&1; then
  echo "image already present"
else
  python3 /opt/hermesclaw/deploy-scripts/ghcr_fetch_load.py fenychin/hermesclaw-app "$SHA" \
    --proxy http://127.0.0.1:10809 --workdir /opt/hermesclaw/img-$SHA
fi

echo '=== 2. image smoke（openclaw 版本，防符号链接被 COPY 解引用）==='
docker run --rm --entrypoint openclaw "$IMG" --version | tee /tmp/openclaw_ver.txt
grep -qE '^OpenClaw [0-9]+\.' /tmp/openclaw_ver.txt || { echo 'ABORT: openclaw 冒烟失败'; exit 1; }
grep -q '0\.0\.0' /tmp/openclaw_ver.txt && { echo 'ABORT: openclaw 版本退化 0.0.0'; exit 1; } || true

echo '=== 3. image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -2
df -h / | tail -1
echo "=== IMAGE $SHA READY ==="
