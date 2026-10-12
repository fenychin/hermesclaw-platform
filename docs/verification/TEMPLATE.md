# Feature Completion Report 模板（TEMPLATE.md）

> 用途：内容工厂每个阶段（Prompt 0-10）完成后的统一验收报告模板。
> 命名规则：`docs/verification/<阶段>-<名称>.md`，如 `M0-foundation.md`、`M1-brand-context.md`（对应 02-prompt-pack §16 交付物索引）。
> 使用方式：复制本模板为当阶段报告，逐节填写；DoD 8 项自检缺一即未完成。
> 关联：红线 R1-R5 与「真实落地」定义见 [docs/content-factory/README.md](../content-factory/README.md) §1.2/§2。

---

## 0. 阶段元信息

| 项 | 值 |
|---|---|
| 阶段 / Prompt | （如 P0 / M0 工程底座） |
| 完成日期 | YYYY-MM-DD |
| 前序交付物检查 | 复制 02-prompt-pack 对应 Prompt 的「前序检查」清单并逐项标注 ✅/❌（首个阶段填 N/A） |
| 执行分支 / 提交范围 | （branch / commit 列表） |

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 领域模型 / migration | prisma/schema.prisma + prisma/migrations/… | 列出每个新增/扩展模型与迁移号 |
| 服务端 | apps/web/src/lib/server/content-factory/… | 模块与职责一句话 |
| API | apps/web/src/app/api/content-factory/… | 路由 + 角色 + 幂等/审计行为 |
| 前端 | components/content-factory/… + hooks/… | 页面入口路由 + 「模拟」标注位置（如有 Mock） |
| E2E | apps/web/e2e/content-factory/… | spec 文件与覆盖场景 |
| 文档 | docs/content-factory/… / docs/decisions/ADR-04x | 本阶段新增文档 |
| 种子数据 | … | 可演示账号/工作区/样例记录说明 |

## 2. 验证记录（命令与结果）

> 逐条记录实际执行命令与结果摘要（通过数/总数、退出码）。禁止写「已通过」而不附证据。

| # | 命令 | 结果 | 备注 |
|---|---|---|---|
| 1 | `pnpm lint` | | |
| 2 | `pnpm typecheck` | | |
| 3 | `pnpm test` | | 附关键模块通过数 |
| 4 | `pnpm build` | | 生产构建记录是否 `--concurrency=1` |
| 5 | `pnpm exec playwright test --project=chromium-content-factory` | | 本阶段涉及 E2E 时必填 |
| 6 | `npx prisma migrate dev / db:generate` | | 涉及 schema 变更时必填 |
| 7 | 防线 grep（见 §4.2） | | 附输出为 0 的证据 |

## 3. DoD 8 项自检

| # | DoD 项 | 结果 | 证据位置 |
|---|---|---|---|
| 1 | 领域对象/状态流转/权限规则明确 | ✅/❌ | 模型/代码/文档链接 |
| 2 | migration+类型+接口契约+错误处理 | ✅/❌ | |
| 3 | 真实页面或 API 入口 | ✅/❌ | |
| 4 | 正常/异常/权限三路径自动化测试 | ✅/❌ | 测试文件与用例名 |
| 5 | 可演示种子数据 | ✅/❌/N/A | |
| 6 | 审计事件落库可查（含 inputHash） | ✅/❌/N/A | 审计动作枚举 + 查询方式 |
| 7 | 验收脚本全部通过 | ✅/❌ | §2 表编号 |
| 8 | 复盘写入本报告 | ✅/❌ | 本文档 |

## 4. 红线自检（R1-R5）

### 4.1 逐条确认

| 红线 | 本阶段是否触碰 | 说明/规避方式 |
|---|---|---|
| R1 禁止前端生产编排 | 否 | 前端仅发起/订阅/渲染/决策 |
| R2 禁止假实现冒充真实 | 否 | 内部功能真实实现；外部 Mock 显式（见 §4.3） |
| R3 禁止万能审计枚举 | 否 | 使用专属 GROWTH_* 枚举；关键审计带 inputHash |
| R4 禁止绕过审批 | 否 | human_review_required 路径描述 |
| R5 蓝绿纪律 | 本阶段未部署 / 已走 §13 | |

### 4.2 防线 grep（必做）

```
# 新模块不得引用万能枚举（期望：无输出）
grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/

# 新模块不得新起并行审计写入（期望：仅 audit.ts 桥接调用 writeAuditLog）
grep -rn "prisma.auditLog.create" apps/web/src/lib/server/content-factory/
```

结果：

### 4.3 Mock 显式化清单（无外部 Mock 则填「无」）

| Provider / 能力 | 实现名 | Receipt provider 字段 | UI「模拟」标注位置 |
|---|---|---|---|
| | DeterministicMock* | | |

## 5. 遗留风险与技术债

| # | 风险/债 | 影响 | 缓解/承担人 | 计划消除阶段 |
|---|---|---|---|---|
| 1 | （如 M0：D2 legacy 万能枚举未改、D4 feedback 硬编码、D5 前端编排） | | | P7 / P5 |

（重大项同步登记 docs/verification/TECH_DEBT.md）

## 6. 下一阶段输入（交接清单）

- 下一阶段：Prompt N（名称）
- 必须可用的前序交付物：…
- 注意事项 / 已知坑：…

## 7. 复盘三分离（强制结构）

> 防止「结论先行」。三类内容不得混写。

### 7.1 可观测事实（有证据：命令输出/测试结果/截图/审计记录）

- …

### 7.2 系统推断（由事实推导，标注依据）

- …（依据：§2 命令 N / §3 DoD 项 M）

### 7.3 待验证假设（未验证，需下一阶段或人工确认）

- …（验证方式：…）
