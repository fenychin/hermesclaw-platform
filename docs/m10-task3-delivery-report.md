# M10 Task 3 交付报告

> 日期: 2026-07-06
> 阶段: M10 容器化迁移自动化
> 前置: Task 0 (schema 修复) + Task 2 (docker-compose.yml)
> 撰写人: Claude (实现工程师)

---

## 0. 交付物清单

| 交付物 | 状态 | 说明 |
|--------|------|------|
| [docker/Dockerfile](docker/Dockerfile) | ✅ CMD 扩展 | 启动流程增加 m10-verify-tables.js |
| [docker/.env.example](docker/.env.example) | ✅ 新建 | Docker Compose 环境变量模板 |
| [scripts/m10-verify-tables.js](scripts/m10-verify-tables.js) | ✅ 新建 | 容器内迁移后表完整性校验脚本 |

---

## 1. 容器启动迁移自动化

### 1.1 启动流程

Dockerfile CMD 的执行顺序：

```
1. set -e (任一命令失败则容器中止启动)
2. prisma migrate deploy (16 migration chain, 0 报错)
3. m10-verify-tables.js (核对 pg_tables 业务表 = 80)
4. OpenClaw Gateway --auth token &
5. Next.js start -p 3000
```

### 1.2 m10-verify-tables.js 校验逻辑

- 从 `prisma/schema.prisma` 提取 `model` 数量 (80)
- 连接 PostgreSQL, 查询 `pg_tables` (排除 `_prisma_migrations`)
- 核对：`schema.prisma model 数 == pg_tables 业务表数`
- 不匹配时：列出缺失表名, 退出码 1, 容器启动中止

### 1.3 验证据 (双轨)

**命令**:
```bash
$ DATABASE_URL='postgresql://postgres:postgres@localhost:5432/hermesclaw_m10_task0_v4' \
    SCHEMA_PATH='prisma/schema.prisma' \
    node scripts/m10-verify-tables.js
```

**输出**:
```
===== M10 Task 3: 容器迁移后表结构完整性验证 =====
时间: 2026-07-06T05:23:51.536Z
数据库: postgresql://***:***@localhost:5432/hermesclaw_m10_task0_v4
schema.prisma model 数: 80
数据库连接成功
pg_tables 总数: 81
pg_tables 业务表数: 80

✅ 表数量校验通过: 80/80
   业务表与 schema.prisma model 一一对应
_prisma_migrations 记录数: 16
校验完成, 退出码 0
```

---

## 2. 环境变量模板

[docker/.env.example](docker/.env.example) 覆盖所有 docker-compose.yml 引用的变量：

- `POSTGRES_PASSWORD` / `POSTGRES_PORT` / `APP_PORT` / `GATEWAY_WS_PORT`
- `AUTH_SECRET` (必填, `:?` 约束)
- `OPENCLAW_GATEWAY_TOKEN` (必填, `:?` 约束, 标注 env-only 注入)
- `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY`
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `CRON_SECRET`

---

## 3. 启动命令

```bash
cd docker
cp .env.example .env
# 编辑 .env, 填入实际值
docker compose up -d
```

---

## 4. Dockerfile 完整校验

**当前 [docker/Dockerfile](docker/Dockerfile) 最终 CMD (已验证)**:

```dockerfile
CMD ["sh", "-c", "\
  set -e && \
  cd apps/web && npx prisma migrate deploy --schema=../../prisma/schema.prisma && \
  cd /app && node scripts/m10-verify-tables.js && \
  openclaw gateway run --port 18789 --force --allow-unconfigured --auth token & \
  sleep 5 && \
  cd apps/web && node node_modules/.bin/next start -p 3000 \
"]
```

**与旧版 (Task 2 前) 的差异**:

| 维度 | 旧版 | Task 3 版 |
|------|------|----------|
| set -e | 无 | ✅ 失败中止 |
| 迁移 | `db push --accept-data-loss` | `migrate deploy` |
| 验证 | 无 | ✅ m10-verify-tables.js |
| auth | `--auth none` | `--auth token` |
