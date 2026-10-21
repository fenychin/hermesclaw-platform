# ORRIX OS 品牌与视觉资产

## 1. 品牌基本要素

| 要素 | 值 |
|---|---|
| 产品名 | ORRIX OS |
| 控制面 | ORRIX Core |
| 执行面 | ORRIX Edge |
| 插件层 | ORRIX Pack |
| 定位语 | Every AI Action, Accounted For. 每一次 AI 行动，皆可追溯。 |
| 一句话定位 | 企业级 AI 数据员工操作系统底座 |
| 版权 | ORRIX |

品牌文案唯一出口：`apps/web/src/lib/branding.ts`（`BRAND` / `DOMAIN_LABEL` / `CAPABILITY_LABEL`）。
**禁止**在用户可见面硬编码品牌词；`pnpm check:brand` 负责守卫。

## 2. Logo

- 文件：[orrix-logo.svg](orrix-logo.svg)（矢量，深色/浅色背景均可使用）
- 最小尺寸：24px；建议导航 24-32px，登录页 48-64px
- 留白：四周 ≥ 0.25 × 图形高度；禁止拉伸、改色、加描边

## 3. 色彩与主题

主题以 CSS 变量/token 为准（`apps/web/src/app/globals.css`）：

| Token | 用途 |
|---|---|
| `--brand` / `--brand-foreground` | 主品牌色（主按钮、链接、强调） |
| `--background` / `--foreground` | 页面基底/文字 |
| `--card` / `--border` / `--muted-foreground` | 卡片/分割线/次级文字 |
| `--success` / `--warning` / `--destructive` | 状态语义色 |

规则：

- 用户可见 UI 不得硬编码 hex 颜色（`ui-lint` 门禁，豁免见 `apps/web/.ui-lint-allowlist.json`）；
- 深色模式必须完整支持（`next-themes`）；
- 数据可视化使用 `--chart-1..N` 变量。

## 4. 文案规范

- 全称首次出现用 **ORRIX OS**，后续可用「底座/平台」；
- 面向客户的错误信息必须包含：发生了什么 / 为什么 / 下一步（见 CLAUDE.md §14.4）；
- 技术文档可保留内部 legacy 标识（Hermes/OpenClaw/`/api/hermes/*`）用于兼容说明；
  对外营销物料统一使用 ORRIX 品牌名。

## 5. 发行版品牌替换

发行版（如行业版）通过 `branding.ts` + 主题 token + 部署配置替换品牌，
**不 fork 底座代码**；任何品牌差异不影响底座升级（single base trunk）。
