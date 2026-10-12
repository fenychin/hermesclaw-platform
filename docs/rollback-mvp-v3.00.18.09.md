# V3.00.18.09-MVP 回滚预案

> **固化版本**：v3.00.18.09-mvp-freeze
> **部署 Commit**：162db95
> **镜像**：ghcr.io/fenychin/hermesclaw-app:162db95
> **固化日期**：2026-08-12
> **服务器**：阿里云 ECS 139.224.245.136

---

## 一、快速回滚

```bash
# 回滚到上一个部署版本
ssh root@139.224.245.136 "cat /opt/hermesclaw/deployed.json"

# 查看历史记录，选择目标版本
ssh root@139.224.245.136 "python3 -c \"
import json
with open('/opt/hermesclaw/deployed.json') as f:
    d = json.load(f)
for i, h in enumerate(d.get('history', [])):
    print(f'{i}: {h[\"tag\"]} — {h[\"deployedAt\"]}')
\""

# 执行回滚（替换 <SHA> 为目标版本）
cd /opt/hermesclaw/repo
IMAGE_TAG=<SHA> docker compose -f docker/docker-compose.prod.yml \
  --env-file /opt/hermesclaw/env/production.env up -d --force-recreate app
```

## 二、已部署服务

| 服务 | 容器名 | 端口 | 说明 |
|------|--------|------|------|
| Web App | docker-app-1 | 3000 | Next.js + OpenClaw Gateway |
| PostgreSQL | docker-postgres-1 | 5432 (内部) | 数据存储 |
| Browser VNC | docker-browser-vnc-1 | 6080 (内部) | 动态浏览器 |
| Research | docker-research-service-1 | 8100 (内部) | GPT Researcher |

## 三、关键配置文件

| 文件 | 路径 |
|------|------|
| 生产 compose | `/opt/hermesclaw/repo/docker/docker-compose.prod.yml` |
| 环境变量 | `/opt/hermesclaw/env/production.env` |
| 部署记录 | `/opt/hermesclaw/deployed.json` |
| Crontab | `/opt/hermesclaw/repo/docker/crontab` |

## 四、数据库

```bash
# 备份数据库
ssh root@139.224.245.136 "docker exec docker-postgres-1 pg_dump -U postgres hermesclaw > /opt/hermesclaw/backups/hermesclaw-$(date +%Y%m%d-%H%M%S).sql"

# 恢复数据库
ssh root@139.224.245.136 "docker exec -i docker-postgres-1 psql -U postgres hermesclaw < /opt/hermesclaw/backups/hermesclaw-YYYYMMDD-HHMMSS.sql"
```

## 五、环境变量检查清单

回滚后必须确认以下变量与固化版本一致：

- [ ] `NODE_ENV=production`
- [ ] `DEV_BYPASS_AUTH=false`
- [ ] `DISABLE_TURNSTILE=false`
- [ ] `AUTH_SECRET`（长度 ≥32）
- [ ] `VNC_PASSWORD`
- [ ] `CRON_SECRET`
- [ ] `DATABASE_URL`
- [ ] `OUTBOUND_PROXY`
- [ ] `BROWSER_PROXY`

## 六、健康验证

```bash
# 1. 基础健康
curl https://os.acadai.cn/api/health
curl https://os.acadai.cn/api/version

# 2. 浏览器
curl -s -o /dev/null -w "%{http_code}" "https://os.acadai.cn/api/fetch-meta?url=https://www.baidu.com"

# 3. 搜索
# 在应用内执行一次普通搜索，确认返回有效结果

# 4. 查看日志
ssh root@139.224.245.136 "cd /opt/hermesclaw/repo && docker compose -f docker/docker-compose.prod.yml logs app --tail 50"
```

## 七、固化版本修复清单（审计留痕）

| # | 类别 | 问题 | Commit |
|---|------|------|--------|
| F1 | P0 安全 | RCE 命令注入 exec→spawn | 66eab60 |
| F2 | P0 稳定 | cron 全量执行 | 66eab60 |
| F3 | P0 稳定 | LLM 无超时 | 66eab60 |
| F4 | P1 安全 | SSRF 黑名单 | 66eab60 |
| F5 | P1 安全 | skills/install ZIP | 66eab60 |
| F6 | P1 鲁棒 | in-flight 去重 | 66eab60 |
| F7 | P1 鲁棒 | runAgent 异常兜底 | 66eab60 |
| B1 | 安全 | browser-vnc 安全加固 | 8c6c8d8 |
| B2 | 功能 | stealth 反检测扩展 | bef74b4 |
| B3 | 修复 | Cookie 泄漏 + 无痕模式 | cf9412b |
| S1 | 修复 | 移除 Google HTML 抓取 | 162db95 |
| T1 | 测试 | search-routing 断言同步 | 66eab60 |
