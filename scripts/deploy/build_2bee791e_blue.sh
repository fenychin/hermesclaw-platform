#!/usr/bin/env bash
# Blue-green build: 2bee791e (V3.00.26.00-Beta) -> candidate blue. Per AGENTS.md §13.3 + §13.9 + §13.10.
# 本轮内容：外部插件存量治理——停用死锁修复（DELETE 改 Skill 表真源卸载，不依赖目录存在
#           + 二阶段审计失败回填）+ 目录外存量详情降级渲染（getInstalledExternal）+
#           社区直通收紧（install_github_plugin README 直通仅 ADMIN/OWNER）+
#           已安装总览口径修正（工作空间名/目录归属/能力类型 + 归属过滤）+
#           孤儿清理脚本 cleanup-orphan-external-plugins.ts（部署后执行）；
#           纯应用代码改动，无新增迁移。
# 活跃色 green(088c8837, 127.0.0.1:3001) 全程不动，仅停非核心 sidecar 与闲置 blue 释放内存。
# 流程：内存/磁盘基线（<10G 中止）→ fetch + worktree + 漂移检查 → 停 sidecar 与闲置 blue
#       → 服务器本地 docker build（禁 CI；无 .env.acr，走 §13.5 清单②兜底）。
# 纪律：前台 SSH 会话执行（禁 nohup/&）；独立会话每 ~5 分钟巡检 df/free（§13.3 step3）。
set -euo pipefail
ENV_FILE=/opt/hermesclaw/env/production.env
SHA=2bee791e
FULL_SHA=2bee791e4dc2c5bc492179f7568286310c34904f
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

echo '=== 2. stop non-core sidecars + idle blue(57caa7f2-era); active green untouched ==='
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
