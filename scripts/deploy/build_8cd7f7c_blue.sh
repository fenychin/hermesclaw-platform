#!/usr/bin/env bash
# Build record: 8cd7f7c -> candidate blue (GitHub Actions 构建，生产零构建).
# Per AGENTS.md §13.9.5：ACR/CI 管线可用时禁止生产机本地构建。
# 本轮镜像由 .github/workflows/build-push.yml 在 push v3.00.26.00-beta 后自动构建并推送
# ghcr.io/fenychin/hermesclaw-app:8cd7f7c（2026-11-06T11:20:59Z 完成，公开可拉取）。
# 本脚本只做「拉取 + 镜像内冒烟」，不启动任何编译进程，不占生产内存。
set -euo pipefail
SHA=8cd7f7c
IMG=ghcr.io/fenychin/hermesclaw-app:$SHA

echo '=== 0. disk check（§13.5：可用 ≥6G）==='
avail_kb=$(df -P / | awk 'NR==2{print $4}'); avail_gb=$((avail_kb/1048576)); echo "disk available: ${avail_gb}G"
[ "$avail_gb" -ge 6 ] || { echo 'ABORT: disk <6G'; exit 1; }

echo '=== 1. pull '$IMG' ==='
docker pull "$IMG"

echo '=== 2. image smoke（openclaw 版本，防符号链接被 COPY 解引用）==='
docker run --rm --entrypoint openclaw "$IMG" --version | tee /tmp/openclaw_ver.txt
grep -qE '^OpenClaw [0-9]+\.' /tmp/openclaw_ver.txt || { echo 'ABORT: openclaw 冒烟失败'; exit 1; }
grep -q '0\.0\.0' /tmp/openclaw_ver.txt && { echo 'ABORT: openclaw 版本退化 0.0.0'; exit 1; } || true

echo '=== 3. image ready ==='
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep "$SHA" | head -2
echo "=== IMAGE $SHA READY（Actions 构建，无需本地编译）==="
