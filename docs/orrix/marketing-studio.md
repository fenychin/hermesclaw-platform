# 营销工作室（Marketing Studio）— ORRIX-OS 底座核心

> 定位：ORRIX-OS 数据员工的**主动获客核心工具**，与「智慧大脑」**同级的一级入口**；
> 完成 **内容生产 → 分发 → 引流 → 复盘 → 监测** 的营销闭环。
> 入口：`/growth`（侧栏一级入口：新对话 / 空间 / 自动化 / 智能体 / 营销工作室 / 智慧大脑）。

## 1. 五阶段闭环

| 阶段 | 底座入口 | 能力 | 主要页面 |
|---|---|---|---|
| 内容生产 | `/growth` | 模板复刻、BrandKit、商品、素材、Campaign、Brief、Script、生成任务 | 首页/模板/品牌/商品/素材/战役/脚本/生成任务 |
| 分发 | `/growth/publishing` | 发布审批、渠道导出、投放素材包 | 发布任务、导出包 |
| 引流 | `/growth/library` | 爆款参考库、钩子/CTA 拆解、复刻引流素材 | 参考库 |
| 复盘 | `/growth/insights` | 数据回流、归因、实验结论、下一轮建议 | 复盘/实验 |
| 监测 | `/growth/monitor` | 发布监控、异常预警、效果看板 | 监测 |

侧栏形态：与「智慧大脑」同级、位于其下方，可展开下拉子菜单（工作台 / 模板库 / 项目管理 / 发布中心 / 复盘中心 / 流量监测）；组件 `apps/web/src/components/layout/sidebar-growth.tsx`。

## 2. 底座与插件边界

| 层 | 归属 | 内容 |
|---|---|---|
| 底座 | `apps/web` + `prisma` | 营销工作室 UI/API、营销数据模型（BrandKit/Product/Asset/Campaign/Brief/Script/GenerationJob/PublishTask/Metric/Experiment）、闭环编排 |
| 官方插件/行业包 | `industry-packs/<packId>/templates/*.yaml` | 模板作为**可组装资源**：行业模板、品牌/产品示例、渠道策略；由插件安装/分发提供 |
| 模板镜像 | 底座 `CreativeTemplate` | 首启按工作区幂等镜像包模板（事实源仍是包 YAML）；运行时 API 按工作区隔离 |

**模板发现规则**：底座不硬编码包清单，动态扫描 `industry-packs/*/templates/` + `manifest.yaml`（`discoverTemplatePackIds`）。
当前仓库 3 个模板资源包（foreign-trade / ecommerce-performance / marketing-reference）共 230 条模板可被营销工作室浏览/复刻。

## 3. 权限与数据

- 访问：登录用户即可进入营销工作室；写操作按 API 的 RBAC（模板浏览 VIEWER+，模板创建/治理 ADMIN）。
- 数据：营销数据落底座 `public` 域（工作区隔离）；行业业务数据仍只在行业包 schema。
- 数据治理：见 [data-policy.md](data-policy.md)；营销工作室不内置行业业务数据，模板资源来自插件包。

## 4. 关键 API

- `/api/growth/campaigns`、`/api/growth/briefs/*`、`/api/growth/scripts/*`、`/api/growth/publishing/*`、`/api/growth/monitor/*`、`/api/growth/insights/*`
- `/api/content-factory/templates`（包模板镜像 + 浏览）、`/api/content-factory/assets/*`、`/brand-kits/*`
- `/marketing-reference/[...path]`：营销参考素材静态路由（由 marketing-reference 包 assets 提供）

## 5. 验收

- `/growth` 五阶段导航可见；`/growth/publishing|library|insights|monitor` 均 200。
- 模板浏览数 >0（来自插件包 YAML，幂等镜像）；空工作区首访自动 seed。
- `pnpm check:base-data` / `check:sync-log` / `app-industry-agnostic` 保持全绿。
- 构建：`pnpm -F @hermesclaw/web build` 成功。

