# ORRIX OS UI 版式规范（UI Standards）

> 适用范围：底座内所有页面（通用 Console / 设置 / 行业包管理 / 包控制台）。
> 基准页面：`/plugins`（插件市场）与 `/industry-packs`（行业包管理）。
> 任何新页面必须复用本标准；`check:brand` / UI 评审不通过的版式视为未完成。

## 1. 页面骨架（强制）

```tsx
<PageTransition>
  <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
    <PageHeader
      title="页面标题"
      description="一句话说明"
      breadcrumb={[{ label: "上级", href: "/..." }, { label: "当前" }]}
      actions={<button … />}
    />
    {/* 内容区块：每块一个 Card */}
  </div>
</PageTransition>
```

- **必须**使用 `p-6 max-w-7xl mx-auto space-y-6 pb-12` 作为页面内容容器；
- **禁止**让内容直接铺满主区域（不得使用裸 `flex flex-col` / `w-full` 作为根容器）；
- `PageTransition` 包裹整页；`PageHeader` 负责标题/描述/面包屑/右侧操作；
- 加载态页面使用同样的容器（参考 `industry-packs/loading.tsx`）。

## 2. 卡片与栅格

| 用途 | 类名 |
|---|---|
| 标准卡片 | `bg-card border border-border rounded-lg p-5` |
| 卡片内分组标题 | `flex items-center gap-2 text-sm font-semibold text-foreground` + 图标 `size-4 text-brand` |
| 卡片间距 | 页面 `space-y-6`；卡内 `space-y-4` / `gap-3` |
| 概览统计栅格 | `grid grid-cols-2 gap-3 md:grid-cols-4` |
| 双栏内容 | `grid gap-4 md:grid-cols-2` |

- 圆角统一 `rounded-lg`；边框统一 `border-border`；禁止异形圆角；
- 卡片内数字用 `text-sm font-semibold text-foreground`，辅助说明用 `text-[10px]/[11px] text-muted-foreground`。

## 3. 排版与字号

| 元素 | 规范 |
|---|---|
| 页面标题 | `text-xl font-semibold tracking-tight`（由 PageHeader 提供） |
| 页面描述 | `text-sm text-muted-foreground` |
| 卡片标题 | `text-sm font-semibold` |
| 正文 | `text-xs leading-relaxed text-muted-foreground` |
| 标识符 / 版本 / ID | `font-mono text-[10px] text-hint`（长 ID 用省略号 + `title`） |
| 中文正文 | 不使用全角括号混排英文标识符；URL/命令用 `font-mono` |

## 4. 交互元素

- 主操作按钮：`rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground`；
- 次操作：`rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground`；
- 危险操作：`text-destructive hover:bg-destructive/10`；
- 禁止整页只有按钮堆叠；操作必须放在 PageHeader `actions` 或卡片右上。

## 5. 状态与空态

- 空态：`EmptyState`（项目统一组件）或 `text-xs text-muted-foreground` 说明 + 下一步动作；
- 加载：`Loader2` + 文案（`size-4 animate-spin`），禁止白屏；
- 错误：`border-destructive/20 bg-destructive/5 text-destructive` 卡片，包含「发生了什么 / 为什么 / 下一步」三段（见 CLAUDE.md §14.4）；
- 徽标：圆角 `rounded-full` 或 `rounded`，颜色语义（success/warning/destructive/info/brand）统一使用 token，禁止硬编码 hex。

## 6. 侧栏导航规范

- 二级导航（智慧大脑）保持「分组 + 折叠」结构；
- 「插件」与「行业包」在「智慧大脑」下拉内均为**单一入口**，不做展开子菜单；
- 官方插件只在「插件」页安装/管理，行业包只在「行业包」页安装/管理，**两处不交叉展示**；
- 安装后的能力包在各自管理页查看状态并进入控制台，侧栏不重复罗列；
- 导航项高度 `py-2`、字号 `text-xs`、图标 `size-3.5`，与插件/技能等二级项一致。

## 7. 响应式与可访问性

- 最小支持 1280px 桌面宽度；统计栅格在 `md` 断点降为两列；
- 所有图标按钮必须有 `aria-label` / `title`；
- 可点击区域 ≥ 32px；键盘可聚焦（Link/button 原生语义）。

## 8. 参考实现

- 插件市场：`apps/web/src/app/(workspace)/plugins/page.tsx`
- 行业包管理：`apps/web/src/app/(workspace)/industry-packs/page.tsx`
- 通用包控制台：`apps/web/src/app/(workspace)/industry-packs/[packId]/page.tsx`
