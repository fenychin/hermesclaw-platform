# v5 测试编排收敛验证

## 6 个测试文件路径（scripts/__tests__/）

1. `scripts/__tests__/deliverable-workflow-bootstrap.unit.test.ts`
2. `scripts/__tests__/openclaw-gateway-health-check.unit.test.ts`
3. `scripts/__tests__/docker-bootstrap-readiness.static.test.ts`
4. `scripts/__tests__/docker-bootstrap-readiness.preflight.test.ts`
5. `scripts/__tests__/seed-deliverable-workflows.integration.test.ts`
6. `scripts/__tests__/docker-bootstrap-readiness.integration.test.ts`

## 默认 test:scripts 包含的 3 个文件

`pnpm test:scripts` 排除 `*.integration.test.ts` 与 `*.preflight.test.ts`，仅运行：

1. `deliverable-workflow-bootstrap.unit.test.ts`
2. `openclaw-gateway-health-check.unit.test.ts`
3. `docker-bootstrap-readiness.static.test.ts`

默认运行不要求 `DATABASE_URL`、不要求 `V5_DOCKER_INTEGRATION`、不执行 Docker、不连接数据库。

## 专用命令

| 命令 | 运行文件 |
|------|----------|
| `pnpm test:scripts:list` | 列出全部 6 个文件（不执行） |
| `pnpm test:scripts:pg` | `seed-deliverable-workflows.integration.test.ts` |
| `pnpm test:scripts:docker-preflight` | `docker-bootstrap-readiness.preflight.test.ts` |
| `pnpm test:scripts:docker` | `docker-bootstrap-readiness.integration.test.ts` |

## Docker preflight 语义

未授权时（缺 `V5_DOCKER_INTEGRATION=1` / endpoint / 隔离 DB），preflight 产生 **1 个明确失败**。

这是"未执行 Docker integration 且失败"，**不是通过**，不是 skip。

## 阻断项

静态自检断言需修改 `scripts/__tests__/docker-bootstrap-readiness.static.test.ts`，该文件不在本任务允许修改列表中。详见任务报告。

## 未运行命令声明

本任务未运行任何命令：未执行 TypeScript typecheck、未执行 build、未执行 test list、未执行任何测试、未连接数据库、未执行 Docker、未启动 Gateway。
