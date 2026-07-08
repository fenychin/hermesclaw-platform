# ISSUE-2026-07-08-004: seed.ts 仍硬编码已泄露凭据

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（环境与逃逸通道扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `prisma/seed.ts`
> **违反契约**: AGENTS.md §6.4 安全事件与处置历史

---

## 1. 问题描述

### 1.1 现象

`prisma/seed.ts` 仍使用 `bcrypt.hash('hermesclaw2026', 12)` 创建 `admin@hermesclaw.ai` 用户，并在 `console.log` 中明文打印该密码。这正是 AGENTS.md §6.4 记录的 2026-06-15 安全事件泄露的凭据，文档明确要求轮换。

### 1.2 证据

```ts
// prisma/seed.ts:99
const hashedPassword = await bcrypt.hash('hermesclaw2026', 12)

// prisma/seed.ts:104
email: 'admin@hermesclaw.ai',

// prisma/seed.ts:323
console.log('   - 用户：admin@hermesclaw.ai（密码：hermesclaw2026）')
```

### 1.3 影响

- 新环境初始化时默认创建带有已知泄露凭据的管理员账号。
- 攻击者可直接使用公开泄露的凭据登录。
- 违反 AGENTS.md §6.4 处置要求第 4 条："建议所有团队成员与部署环境轮换此前泄露的用户凭据"。

---

## 2. 根因分析

### 2.1 代码位置

- `prisma/seed.ts:99`
- `prisma/seed.ts:104`
- `prisma/seed.ts:323`

### 2.2 缺失点

seed 脚本未将管理员密码外部化为环境变量，且明文打印密码。

---

## 3. 违反的契约条款

### AGENTS.md §6.4

> 2026-06-15 安全事件处置方案第 4 条：建议所有团队成员与部署环境轮换此前泄露的用户凭据，避免使用包含该 Hash 的旧密码。

---

## 4. 修复方案（建议）

### 4.1 方案 A：环境变量化 + 随机密码兜底（推荐）

1. `seed.ts` 从 `process.env.ADMIN_PASSWORD` 读取密码，缺失时生成随机密码。
2. 仅在 seed 执行时打印一次随机生成的密码，并提示"请立即更换"。
3. 不再使用 `hermesclaw2026` 作为默认值或示例。

### 4.2 修复范围估计

- `prisma/seed.ts`
- `.env.example`（补充 `ADMIN_PASSWORD`）
- `docs/m11-staging-canary-report.md`（如其中 curl 示例仍含明文密码，一并清理）

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 无（seed 非运行时功能） |
| 安全风险 | 极高（默认管理员使用泄露凭据） |
| 合规风险 | 极高（§6.4） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §6.4
- **相关代码**: `prisma/seed.ts:99,104,323`
- **历史事件**: AGENTS.md §6.4 2026-06-15 数据库备份泄露事件

---

## 7. 验收标准

- [ ] `prisma/seed.ts` 不再硬编码 `hermesclaw2026`
- [ ] 管理员密码从 `ADMIN_PASSWORD` 环境变量读取
- [ ] 缺失时生成随机密码并打印一次
- [ ] `.env.example` 包含 `ADMIN_PASSWORD` 说明
