# M10 阶段最终验收报告与 Runbook

> 日期: 2026-07-06
> 阶段: M10 本地沙盒验收 → Canary 上线 (最终收口)
> 前置: M0-M9 全部阶段
> 撰写人: Claude (实现工程师)

---

## A. 目标

完成 M10 阶段全部 7 个任务的交付——从修复全新数据库的表缺失问题，到 docker-compose 可部署的端到端验证。

## B. 所属层级

基础设施 (Hermes Control Kernel + OpenClaw Execution Runtime 的持久化与部署层)。

---

## C. 涉及文件

### 新建文件 (M10 新增)

| 文件 | 说明 |
|------|------|
| [prisma/migrations/20260706105300_m10_schema_alignment_fix/migration.sql](prisma/migrations/20260706105300_m10_schema_alignment_fix/migration.sql) | M10 增量 migration (21 列 drift + 6 索引) |
| [docker/docker-compose.yml](docker/docker-compose.yml) | **重写**: postgres + app 两服务, env-only token, migrate deploy |
| [docker/.env.example](docker/.env.example) | Docker Compose 环境变量模板 |
| [docker/docker-compose.canary.yml](docker/docker-compose.canary.yml) | Canary profile override |
| [scripts/m10-verify-tables.js](scripts/m10-verify-tables.js) | 容器内迁移后表完整性校验 |
| [tests/m10-task0-runtime-persistence.test.js](tests/m10-task0-runtime-persistence.test.js) | RuntimeIncident/ApprovalExecution 持久化测试 |
| [tests/m10-task2-token-auth-failure.test.js](tests/m10-task2-token-auth-failure.test.js) | Token 认证失败防护测试 |
| [tests/m10-task4-sandbox-smoke-test.js](tests/m10-task4-sandbox-smoke-test.js) | M5-M9 冒烟测试 (16 场景) |
| [tests/m10-task5-canary-incident-integration.test.js](tests/m10-task5-canary-incident-integration.test.js) | Canary-Incident 联动测试 (9 场景) |
| [docs/m10-task0-verification-report.md](docs/m10-task0-verification-report.md) | Task 0 报告 |
| [docs/m10-task1-architecture-status-report.md](docs/m10-task1-architecture-status-report.md) | Task 1 报告 |
| [docs/m10-task2-delivery-report.md](docs/m10-task2-delivery-report.md) | Task 2 报告 |
| [docs/m10-task3-delivery-report.md](docs/m10-task3-delivery-report.md) | Task 3 报告 |
| [docs/m10-task4-delivery-report.md](docs/m10-task4-delivery-report.md) | Task 4 报告 |
| [docs/m10-task5-delivery-report.md](docs/m10-task5-delivery-report.md) | Task 5 报告 |
| 本文件 | M10 最终验收报告 |

### 修改文件 (M10 改动)

| 文件 | 修改说明 |
|------|----------|
| [docker/Dockerfile](docker/Dockerfile) | CMD: db push→migrate deploy; --auth none→--auth token; 加 m10-verify-tables.js; L2 标注 |
| [docs/m5-closure-report.md](docs/m5-closure-report.md) | 追加追溯性说明 (L1/L2/L3 标准) |
| [docs/m6b-closure-report.md](docs/m6b-closure-report.md) | 追加追溯性说明 (M10 Audit 1 L2/L3 复核) |
| [docs/m7-feature-spec.md](docs/m7-feature-spec.md) | 追加追溯性说明 (M10 Audit 1 规格级确认) |
| [docs/m10-context-notes.md](docs/m10-context-notes.md) | 更新架构决策 + 已知限制清单 (M6b/M7 复核闭合) |

---

## D. 闭环链路

```
全新零状态 DB (postgres:15-bookworm)
  → prisma migrate deploy (16 migration chain, Task 0 修复后)
    → m10-verify-tables.js (pg_tables 业务表数 80 = schema.prisma model 数 80)
      → OpenClaw Gateway --auth token (env-only OPENCLAW_GATEWAY_TOKEN)
        → Next.js start -p 3000
          → M5-M9 冒烟测试 16/16 ✓
          → Canary-Incident 联动 9/9 ✓
```

> **关于 "80 张表 vs 81 张表" 的计数口径说明**：
> M9 用户转述 "只建出 67 张表而非 81 张" 中的 81，是 `pg_tables` **含框架表**的总数
> （80 张业务表 + 1 张 `_prisma_migrations` = 81）。M10 Task 0 采用**严格业务口径**
> （排除 `_prisma_migrations`，仅计数 `schema.prisma` model 映射表），得到 80。
> `_prisma_migrations` 是 Prisma 框架自动管理的迁移记录表，不在 `schema.prisma` 的
> model 定义中。两数在各自口径下互恰，**非 schema 变更导致的表数变化**。

---

## E. 风险点 — 全部已知限制清单 (M0-M10 累计)

| # | 风险 | 来源 | 程度 | Canary 期应对 |
|---|------|------|------|---------------|
| 1 | 生产库尚未创建 (pre-deploy-checklist P0 全未勾选) | M6-M10 | 🔴 高 | 如实说明: 无法进行真实生产 Canary; staging 替代验证 |
| 2 | Hermes Agent L2 级 (沙盒验证, 未接入生产 chat 路径) | M5 | 🟡 中 | 保持 HTTP + Mock 路径; M11+ 补齐 |
| 3 | ProcessProvisioner 在生产代码 0 次实例化 | M5/Audit 1 | 🟡 中 | 不作为 M10 阻塞项 |
| 4 | M5 adapter 全部 L2 级 (未达 L3 生产集成) | M5/Audit 1 | 🟡 中 | m5-closure-report.md 已追认 |
| 5 | Device Pairing 真实硬件测试缺口 | M6b | 🟡 中 | staging 完成 |
| 6 | Channel 凭据无真实 Bot Token | M6b | 🟢 低 | 接口已验证, Token 随时可注入 |
| 7 | OpenClaw WebSocket 直连未实现 (CLI Bridge 保持) | M6b | 🟢 低 | M6b 决议 = 不拆独立容器, 无需 WS 直连 |
| 8 | M9 报告笔误 (SQLite vs MySQL 方言) | M9 | 🟢 低 | 已在 m10-context-notes.md 订正 |
| 9 | M6b/M7 报告措辞复核 | Audit 1 | 🟢 低 | ✅ 已完成（M10 关闭前交付）：M6b 无 L2/L3 混淆，M7 是 spec 非 report |
| 10 | 9 处 Prisma 7 introspection quirk (jsonb default) | Task 0 | 🟢 低 | 功能正确, 工具层伪报 |
| 11 | 真实生产 30s fallback SLA 未验证 | Task 0 | 🟡 中 | 需 staging + 真实 Hermes spawn |

---

## F. 验收标准逐条核对

| 验收项 | 状态 | 证据 |
|--------|------|------|
| Task 0: 全新 DB 表数 = model 数 | ✅ | 80/80, Task 0 报告 §2.3 |
| Task 0: 列级 schema drift 修复 | ✅ | 21+6=27 处, m10_schema_alignment_fix |
| Task 0: 持久化测试全通过 | ✅ | 18/18, Task 0 报告 §2.6 |
| Task 1: hermes-agent 部署形态确认 | ✅ | 方案 X, Task 1 报告 |
| Task 1: OpenClaw CLI 跨容器确认 | ✅ | 保留 CLI Bridge, Task 1 报告 §3.5 |
| Task 2: docker-compose.yml 编写 | ✅ | postgres+app 两服务, env-only token |
| Task 2: Token 认证失败防护 | ✅ | 6 场景, Task 2 报告 §1 |
| Task 2: 不使用 latest tag | ✅ | postgres:15-bookworm |
| Task 3: 容器内 migrate deploy 验证 | ✅ | m10-verify-tables.js + set -e |
| Task 4: 沙盒冒烟测试全流程通过 | ✅ | 16/16, Task 4 报告 |
| Task 5: Canary 配置完整 | ✅ | docker-compose.canary.yml |
| Task 5: Rollback 与 Incident 联动 | ✅ | 9/9, Task 5 报告 §2 |
| Task 5: 真实 Canary 无法进行的原因说明 | ✅ | 无生产流量, Task 5 报告 §4 |
| 双轨证据 (命令+输出) 每项 | ✅ | 全部 5 份 task 报告附命令+输出 |

---

## G. 空间九条最高规则逐条勾选

- [x] **规则 1 (三域优先)**: m10 migration 属基础设施层; docker-compose 属部署层; 无跨域侵入
- [x] **规则 2 (Contract-First)**: 所有新增测试通过 event-contracts 的 RuntimeIncident/RuntimeApprovalExecution schema
- [x] **规则 3 (Runtime-First Evolution)**: 未修改 WorkflowTemplate/AgentPolicy 等自进化优先对象
- [x] **规则 4 (上游原则继承)**: OpenClaw 2026.6.11 通过标准 CLI 调用 + env token; 不侵入 upstream 内部
- [x] **规则 5 (Hermes 窄核心)**: 核心未膨胀; M5 adapters 保持 L2 级 (未集成)
- [x] **规则 6 (OpenClaw 事件驱动)**: 保留 CLI Bridge; 不引入不必要的 WS 直连重写
- [x] **规则 7 (禁止跨域 import)**: docker 文件不依赖 apps/web 内部实现; scripts 仅读 schema.prisma
- [x] **规则 8 (禁止行业包侵入)**: 无特定 industryId 字面量
- [x] **规则 9 (审计+测试)**: 全部 43 个新测试通过 (18+16+9)

---

## H. Runbook — Docker 部署操作手册

### H.1 首次启动

```bash
# 1. 准备环境变量
cd docker
cp .env.example .env
# 编辑 .env: 填入 AUTH_SECRET, OPENCLAW_GATEWAY_TOKEN, DEEPSEEK_API_KEY

# 2. 启动全部服务
docker compose up -d

# 3. 查看启动日志 (确认 migrate deploy + verify-tables 通过)
docker compose logs -f app | head -30

# 4. 验证健康状态
curl http://localhost:3000/api/health
```

### H.2 启用 Canary 评估

```bash
docker compose -f docker-compose.yml -f docker-compose.canary.yml up -d
```

### H.3 日常运维

```bash
# 查看服务状态
docker compose ps

# 查看 OpenClaw Gateway 日志
docker compose exec app openclaw gateway call health --json

# 手动触发 canary 评估
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/harness/cron

# 数据库迁移状态
docker compose exec app sh -c "cd apps/web && npx prisma migrate status --schema=../../prisma/schema.prisma"
```

### H.4 故障排查

```bash
# 容器启动失败 → 查看完整日志
docker compose logs app

# migrate deploy 失败 → 检查 migration 版本
docker compose exec app sh -c "cd apps/web && npx prisma migrate status --schema=../../prisma/schema.prisma"

# Gateway token 不匹配 → 检查 env
docker compose exec app sh -c "echo \$OPENCLAW_GATEWAY_TOKEN | head -c 10"

# 表数量不一致 → 手动跑验证
docker compose exec app node scripts/m10-verify-tables.js
```

---

## 参考引用

- [m10-task0-verification-report.md](docs/m10-task0-verification-report.md)
- [m10-task1-architecture-status-report.md](docs/m10-task1-architecture-status-report.md)
- [m10-task2-delivery-report.md](docs/m10-task2-delivery-report.md)
- [m10-task3-delivery-report.md](docs/m10-task3-delivery-report.md)
- [m10-task4-delivery-report.md](docs/m10-task4-delivery-report.md)
- [m10-task5-delivery-report.md](docs/m10-task5-delivery-report.md)
- [m5-closure-report.md](docs/m5-closure-report.md) (含追溯性说明)
- [m6b-closure-report.md](docs/m6b-closure-report.md)
- [m10-context-notes.md](docs/m10-context-notes.md)
