#!/usr/bin/env bash
# Blue-green promote: active green(f97037c8) -> blue(1451f9a8). Per AGENTS.md §13.3.4 + §13.7.2.
# 管理员已在会话中对 SHA 1451f9a8 显式批准（逐版本批准原则）。
# 三切流点全改（app_pool primary / notification-channels / schedules）+ upstream conf + sidecar 重指。
set -euo pipefail
TARGET_PORT=3002
OLD_PORT=3001
SHA=1451f9a8
OLD_SHA=f97037c8
ROUTER_CONF=/etc/nginx/conf.d/router-3000.conf
UPSTREAM_CONF=/etc/nginx/conf.d/hermesclaw-upstream.conf

echo '=== 0. 写入管理员批准记录（§13.7.2 门禁）==='
echo "approved in session for $SHA by admin at $(date -u +%Y-%m-%dT%H:%M:%SZ)" > /opt/hermesclaw/verify-blue.done
cat /opt/hermesclaw/verify-blue.done

echo '=== 1. 前置校验：blue healthy + 版本一致 ==='
HC=$(curl -s -o /dev/null --max-time 8 -w '%{http_code}' http://127.0.0.1:3002/api/health)
[ "$HC" = "200" ] || { echo "PREFLIGHT_FAIL blue health=$HC"; exit 1; }
VER=$(curl -s --max-time 8 http://127.0.0.1:3002/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$VER" = "$SHA" ] || { echo "PREFLIGHT_FAIL version=$VER"; exit 1; }
echo "preflight OK: healthy + sha=$SHA"

echo '=== 2. router-3000.conf 三切流点（sed 副本 → nginx -t → 原子替换）==='
cp "$ROUTER_CONF" "$ROUTER_CONF.bak-promote-$SHA"
# ① app_pool primary/backup 互换（blue 主、green 备）
sed -i 's|server 127.0.0.1:3001 max_fails=0;|server 127.0.0.1:3002 max_fails=0;|' "$ROUTER_CONF"
sed -i 's|server 127.0.0.1:3002 backup;|server 127.0.0.1:3001 backup;|' "$ROUTER_CONF"
# ② ③ 两个硬编码 location 的默认行（整行锚定，不碰 green 预览 if 分支）
sed -i 's|^        set $api_backend "127.0.0.1:3001";$|        set $api_backend "127.0.0.1:3002";|' "$ROUTER_CONF"
CHANGED=$(grep -cE '127\.0\.0\.1:3002' "$ROUTER_CONF")
echo "router-3000.conf 中 3002 引用数: $CHANGED"
if [ "$CHANGED" -lt 3 ]; then echo "SWITCH_POINT_FAIL（少于 3 处），回滚配置"; cp "$ROUTER_CONF.bak-promote-$SHA" "$ROUTER_CONF"; exit 1; fi
nginx -t 2>&1 | grep -q successful || { echo "NGINX_T_FAIL，回滚配置"; cp "$ROUTER_CONF.bak-promote-$SHA" "$ROUTER_CONF"; nginx -t; exit 1; }
nginx -s reload
echo 'nginx reloaded'

echo '=== 3. hermesclaw-upstream.conf ACTIVE_PORT 块（标记范围内替换）==='
sed -i "/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/ s|server 127.0.0.1:$OLD_PORT;|server 127.0.0.1:$TARGET_PORT;|" "$UPSTREAM_CONF"
nginx -t 2>&1 | grep -q successful && nginx -s reload && echo 'upstream conf reloaded'

echo '=== 4. 公网瞬时验证（切流已生效）==='
sleep 2
PUB=$(curl -sk --max-time 15 https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)
[ "$PUB" = "$SHA" ] || { echo "PROMOTE_VERIFY_FAIL 公网 sha=$PUB（预期 $SHA）—— 检查 router-3000"; exit 1; }
echo "公网 /api/version = $SHA ✓"

echo '=== 5. sidecar 重指 app-blue（force-recreate 注入 ACTIVE_APP_HOST）==='
cd /opt/hermesclaw/repo
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA ACTIVE_APP_HOST=app-blue ACTIVE_APP_PORT=3000 \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file /opt/hermesclaw/env/production.env up -d cron research-service vision-ocr-service --no-deps --force-recreate 2>&1 | tail -2
IMAGE_TAG=x IMAGE_TAG_BLUE=$SHA IMAGE_TAG_GREEN=$OLD_SHA \
  docker compose -p docker -f docker/docker-compose.prod.yml -f docker/docker-compose.bluegreen.yml \
  --env-file /opt/hermesclaw/env/production.env up -d browser-vnc --no-deps 2>&1 | tail -1

echo '=== 6. 排空旧色 green（30s 上限）→ 停止（容器保留作回滚安全网）==='
CNT=99
for i in $(seq 1 30); do
  CNT=$(docker exec hermesclaw-app-green sh -c "ss -tn 2>/dev/null | grep -c ESTAB" 2>/dev/null || echo 0)
  CNT=${CNT:-0}
  [ "$CNT" -le 1 ] && break
  sleep 1
done
echo "排空完成（剩余连接 ≈ $CNT）"
docker stop -t 5 hermesclaw-app-green 2>&1 | tail -1

echo '=== 7. 写 active-color + deployed.json（approvedBy 留痕）==='
python3 -c 'import json;open("/opt/hermesclaw/active-color","w").write(json.dumps({"active":"blue","prev":"green"}))'
python3 - <<'PYEOF'
import json, os
f = "/opt/hermesclaw/deployed.json"
data = {"current": "", "history": []}
if os.path.exists(f):
    try: data = json.load(open(f))
    except Exception: pass
data["sha"] = "1451f9a8"
data["time"] = int(__import__("time").time())
data["active"] = "blue"
data["image"] = "hermesclaw-app:1451f9a8"
data["approvedBy"] = "admin (session explicit approval, §13.7.2)"
data["approvedSha"] = "1451f9a8"
data["lastSwitch"] = {"color": "blue", "target": "blue", "prev": "green", "switchedAt": data["time"]}
data.setdefault("switches", []).append(data["lastSwitch"])
json.dump(data, open(f, "w"), indent=2, ensure_ascii=False)
print("deployed.json written")
PYEOF

echo '=== 8. promote 后全链路复验 ==='
echo "公网无头 /api/version: $(curl -sk --max-time 15 https://os.acadai.cn/api/version | grep -o '"sha":"[^"]*"' | cut -d'"' -f4)"
echo "公网 /api/schedules/templates: $(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' https://os.acadai.cn/api/schedules/templates)"
echo "公网 /api/notification-channels: $(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' https://os.acadai.cn/api/notification-channels)"
echo "公网 /api/health: $(curl -sk -o /dev/null --max-time 15 -w '%{http_code}' https://os.acadai.cn/api/health)"
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'app-|cron|research|vision'
echo "=== PROMOTE $SHA DONE — green(f97037c8) 已停但保留，可秒级回滚 ==="
