# ORRIX OS 底座数据治理规范

> 原则：**底座只含行业无关数据**；具体行业数据只能来自 Industry Pack（`industry-packs/**`），安装后写入。

## 1. 允许进入底座的数据

- 平台治理数据：用户/角色/工作区/审批/审计/自动化等级；
- 通用演示数据：通用岗位（知识管理/客户支持/数据分析/项目管理/研究）、通用技能、通用项目/记忆；
- 通用行业映射：GICS 分类、国家/地区等公共参考数据（不含具体行业业务记录）。

## 2. 禁止进入底座的数据

- 外贸、询盘、报价、汇率、海关、跨境等具体行业业务数据；
- 任何行业专属 Agent / Skill / Workflow / Connector / 看板 / 模板资产；
- 行业示例客户、订单、项目、文件、记忆等演示数据。

行业数据归属：`industry-packs/<packId>/`（manifest/assets/schemas/seed）。

## 3. 数据写入路径

| 数据 | 写入方式 |
|---|---|
| 通用演示数据 | `prisma/seed-data.ts`（仅通用岗位/技能/项目/记忆） |
| 官方插件/行业包数据 | 安装包时执行包内 `schemas/seeds/*.sql` 或 runtime seed |
| 行业业务记录 | 包自己的 schema 表（`pack_<id>`），底座不建对应模型 |

## 4. 门禁

`pnpm check:base-data`：扫描 seed/演示编队/通用行业映射，禁止外贸/询盘/报价/汇率/海关/跨境等字面量。
CI 与 `B9` 验收清单应包含该命令；新增演示数据必须先通过该门禁。

## 5. 迁移约定

若历史底座数据仍包含行业内容：
1. 先迁入对应 Industry Pack（保留数据与引用）；
2. 底座侧删除表格/字段/演示数据；
3. 更新该文件登记到 `docs/spec/base-sync-log.md`；
4. 跑 `check:base-data` + `check:industry-agnostic:app` + 全量测试。

## 6. 营销工作室与模板资源

营销工作室是底座核心，但**不内置行业模板/品牌数据**：模板事实源在 `industry-packs/<packId>/templates/*.yaml`，底座首启按工作区幂等镜像（`CreativeTemplate`），供浏览/复刻。行业数据结构（如外贸询盘表）仍只在行业包 schema；底座营销表只服务通用营销闭环。

