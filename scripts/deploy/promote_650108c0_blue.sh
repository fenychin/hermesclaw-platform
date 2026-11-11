#!/usr/bin/env bash
# Blue-green promote: 650108c0 blue -> 活跃色。Per AGENTS.md §13.3 step4 + §13.7.2。
# ⚠️ 硬门禁：本脚本只能在管理员对 650108c0 显式批准后运行，批准人作为第一个参数传入留痕。
#    会话内的概括性部署指令不构成批准（§13.7.2 逐版本显式批准原则）。
# 动作：router-3000 三切流点全改（app_pool primary + /api/notification-channels + /api/schedules，
#       preview 头分流块保持不动）→ hermesclaw-upstream 活跃端口 → nginx -t 失败自动回滚配置 →
#       recreate 三个 sidecar 注入 ACTIVE_APP_HOST=app-blue → 写 active-color/deployed.json →
#       公网全链路验证 + 预览头残留检查。green 保留运行作回滚安全网（§13.3 step5）。
set -euo pipefail
SHA=650108c0
OLD_SHA=c3df63ab
APPROVED_BY=${1:-}
if [ -z "$APPROVED_BY" ]; then
  echo 'ABORT: usage: promote_650108c0_blue.sh <approvedBy>（§13.7.2 需显式批准人留痕）'
  exit 1
fi
NGINX=/etc/nginx/conf.d/router-3000.conf
UPSTREAM=/etc/nginx/conf.d/hermesclaw-upstream.conf
ENV_FILE=/opt/hermesclaw/env/production.env

echo '=== 0. preflight: candidate blue healthy + version ==='
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3002/api/health || true)
if [ "$code" != "200" ]; then echo "ABORT: blue not healthy ($code)"; exit 1; fi
ver=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
if [ "$ver" != "$SHA" ]; then echo "ABORT: blue sha=$ver expect=$SHA"; exit 1; fi
if [ -f /opt/hermesclaw/verify-blue.done ]; then echo 'verify-blue.done 存在（管理员候选验收已做）'; else echo 'WARN: verify-blue.done 不存在——确认管理员已完成候选色生产验收（§13.7.3）'; fi

echo '=== 1. nginx three switch points -> blue(3002) ==='
cp "$NGINX" "$NGINX.bak-$SHA"
cp "$UPSTREAM" "$UPSTREAM.bak-$SHA"
# ① app_pool primary/backup 互换（primary=blue 3002 max_fails=0，backup=green 3001）
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|; s|server 127.0.0.1:3002 backup;|server 127.0.0.1:3001 backup;|' "$NGINX"
# ② ③ 硬编码 location 默认端口 3001->3002（仅锚定行首默认行；preview if 分流块不动）
sed -i 's|^\( *\)set \$api_backend "127.0.0.1:3001";|\1set $api_backend "127.0.0.1:3002";|' "$NGINX"
# hermesclaw-upstream 活跃端口块（标记行之间）3001->3002
sed -i '/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|127.0.0.1:3001|127.0.0.1:3002|' "$UPSTREAM"
if ! nginx -t; then
  echo 'nginx -t FAILED, rolling back configs'
  cp "$NGINX.bak-$SHA" "$NGINX"
  cp "$UPSTREAM.bak-$SHA" "$UPSTREAM"
  nginx -t
  exit 1
fi
nginx -s reload
echo 'nginx reloaded (three switch points all -> blue/3002)'

echo '=== 2. recreate sidecars -> ACTIVE_APP_HOST=app-blue ==='
# --no-deps：sidecar 的 depends_on 含遗留单实例 app 服务（蓝绿拓扑下永不启动，会绑 0.0.0.0:3000 冲突宿主 Nginx）
cd /opt/hermesclaw/repo
ACTIVE_APP_HOST=app-blue IMAGE_TAG=$SHA IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file "$ENV_FILE" up -d --force-recreate --no-deps cron research-service vision-ocr-service 2>&1 | tail -3
sleep 5
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'cron|research|vision' | head -3

echo '=== 3. write active-color + deployed.json ==='
printf '{"active": "blue", "prev": "green"}' > /opt/hermesclaw/active-color
if command -v jq >/dev/null 2>&1; then
  ts=$(date +%s)
  tmp=$(mktemp)
  jq --arg ts "$ts" --arg by "$APPROVED_BY" --arg sha "$SHA" --arg old "$OLD_SHA" \
    '.sha = $sha | .active = "blue" | .image = "hermesclaw-app:" + $sha |
     .approvedBy = $by | .approvedSha = $sha | .approvedAt = (now | todate) |
     .lastSwitch = {"color":"blue","target":$sha,"prev":$old,"switchedAt":($ts|tonumber),"approvedBy":$by,"reason":"PPT visual self-check loop + history hygiene trim + upstream stream watchdog + background task error persistence (per-version approval in session)"} |
     .switches += [.lastSwitch]' \
    /opt/hermesclaw/deployed.json > "$tmp" && mv "$tmp" /opt/hermesclaw/deployed.json
  echo 'deployed.json updated'
else
  echo 'WARN: jq not found — deployed.json needs manual update'
fi
cat /opt/hermesclaw/active-color

echo '=== 4. public full-chain verify ==='
echo "public no-head:   $(curl -sk --max-time 10 https://os.acadai.cn/api/version | head -c 120)"
echo "public blue-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: blue' https://os.acadai.cn/api/version | head -c 120)"
echo "public green-head: $(curl -sk --max-time 10 -H 'X-Hermes-Preview: green' https://os.acadai.cn/api/version | head -c 120)"
tpl=$(curl -sk --max-time 10 https://os.acadai.cn/api/schedules/templates 2>/dev/null | head -c 80)
echo "public /api/schedules/templates: $tpl"
code=$(curl -sk -o /dev/null --max-time 10 -w '%{http_code}' https://os.acadai.cn/api/notification-channels 2>/dev/null || true)
echo "public /api/notification-channels (未登录): HTTP $code（401/403 为正常）"

echo '=== 5. preview residue check (router3000_access.log, §13.8.6) ==='
tail -50 /var/log/nginx/router3000_access.log | grep -o 'preview=\[[a-z]*\]' | sort | uniq -c | tail -5 || echo 'no preview hits'

echo "=== PROMOTE $SHA DONE (blue active, green $OLD_SHA kept as rollback safety net) ==="
