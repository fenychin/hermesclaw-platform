#!/usr/bin/env python3
# 2026-10-14 WhatsApp 接入基础设施：bluegreen.yml 注入网关门禁 + 标准代理
# 幂等：重复执行不会重复插入。服务器为生效路径（§13.6），执行前自动备份。
import re, shutil, sys

PATH = sys.argv[1] if len(sys.argv) > 1 else "/opt/hermesclaw/repo/docker/docker-compose.bluegreen.yml"
BAK = PATH + ".bak.20261014-whatsapp"

src = open(PATH, encoding="utf-8").read()
if "START_OPENCLAW_GATEWAY" in src:
    print("ALREADY_PATCHED")
    sys.exit(0)
shutil.copyfile(PATH, BAK)

# 1) x-app-common 环境块：OUTBOUND_PROXY 行后插入标准代理 + 网关门禁直通
anchor1 = "    OUTBOUND_PROXY: ${OUTBOUND_PROXY:-}\n"
ins1 = anchor1 + (
    "    # ── 标准代理环境（2026-10-14 WhatsApp 接入）：OpenClaw 网关读 HTTPS_PROXY/NO_PROXY，\n"
    "    #    Baileys 出站连 WhatsApp 服务器必须经大陆出站代理；境内 API 走 NO_PROXY 直连 ──\n"
    "    HTTP_PROXY: ${HTTP_PROXY:-}\n"
    "    HTTPS_PROXY: ${HTTPS_PROXY:-}\n"
    "    NO_PROXY: ${NO_PROXY:-}\n"
    "    # ── M6b 网关进程门禁：openclaw_state 卷双色共享，WhatsApp 等长连接只能由活跃色\n"
    "    #    网关持有（双 Baileys 同会话互踢）。两色经 env_file 注入不同取值；promote 切流时\n"
    "    #    须与 router-3000 三切流点一并互换 gateway-active/standby 内容并 recreate 双色。\n"
    "    START_OPENCLAW_GATEWAY: ${START_OPENCLAW_GATEWAY:-true}\n"
)
assert src.count(anchor1) == 1, "anchor1 not unique"
src = src.replace(anchor1, ins1)

# 2) x-app-common 增加 command 覆盖（插在 environment anchor 之前），带门禁守卫
anchor2 = "x-app-common: &app-common\n  restart: unless-stopped\n"
ins2 = anchor2.replace(
    "  restart: unless-stopped\n",
    "  restart: unless-stopped\n"
    "  # 网关启动门禁（2026-10-14）：复刻镜像 CMD 并对 openclaw gateway 进程加\n"
    "  # START_OPENCLAW_GATEWAY 开关（默认 true 保持镜像行为）。⚠️ 镜像 Dockerfile CMD\n"
    "  # 变更时必须同步本处（已知漂移风险，以 Dockerfile 为对照源）。\n"
    "  command:\n"
    "    - sh\n"
    "    - -c\n"
    "    - >-\n"
    "      set -e && cd apps/web &&\n"
    "      NODE_PATH=/app/node_modules/.pnpm/node_modules:/app/node_modules:/app/apps/web/node_modules\n"
    "      node ./node_modules/prisma/build/index.js migrate deploy --schema=../../prisma/schema.prisma &&\n"
    "      cd /app && node scripts/m10-verify-tables.js &&\n"
    "      (node scripts/seed-auto-workflow.js || true) &&\n"
    "      { if [ \"$$START_OPENCLAW_GATEWAY\" != \"false\" ]; then (cd /usr/local/lib/node_modules/openclaw &&\n"
    "      NODE_OPTIONS=--max-old-space-size=512 openclaw gateway run --port 18789 --force\n"
    "      --allow-unconfigured --auth token || true); fi; } &\n"
    "      sleep 2 && cd apps/web &&\n"
    "      NODE_OPTIONS=--max-old-space-size=1024 exec node server.js\n"
)
assert src.count(anchor2) == 1, "anchor2 not unique"
src = src.replace(anchor2, ins2)

# 3) 每色 env_file 注入门禁取值（service 级 env_file 不与 anchor 浅合并冲突）
anchor3 = "    container_name: hermesclaw-app-blue\n"
ins3 = anchor3 + (
    "    # 活跃色持有 OpenClaw 网关（WhatsApp 长连接 + 共享会话状态唯一写入者）\n"
    "    env_file:\n"
    "      - /opt/hermesclaw/env/gateway-active.env\n"
)
assert src.count(anchor3) == 1, "anchor3 not unique"
src = src.replace(anchor3, ins3)

anchor4 = "    container_name: hermesclaw-app-green\n"
ins4 = anchor4 + (
    "    # 回滚色不启动网关（共享卷防双 Baileys；promote 时 active/standby 内容互换后 recreate）\n"
    "    env_file:\n"
    "      - /opt/hermesclaw/env/gateway-standby.env\n"
)
assert src.count(anchor4) == 1, "anchor4 not unique"
src = src.replace(anchor4, ins4)

open(PATH, "w", encoding="utf-8").write(src)
print("PATCHED_OK")
