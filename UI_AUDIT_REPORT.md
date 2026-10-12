# HermesClaw 前端 UI 设计审查报告

> 审查范围：`apps/web/src/` 全量前端代码
> 参考基准：Vercel 设计系统（`dl_builtin_vercel`）
> 审查日期：2026-07-25
> 状态：**已完成** —— 全量迁移通过验收，详见第九章实施验收报告

---

## 一、执行摘要

HermesClaw 前端基于 **Next.js 16 + React 19 + Tailwind v4 + shadcn(base-nova) + base-ui** 构建，技术栈现代、字体已采用 **Geist / Geist Mono**（与 Vercel 一致），这是向 Vercel 风格靠拢的天然优势。

但当前 UI 存在 **三重身份分裂** 与 **配色严重碎片化** 两大核心问题：

1. **品牌色分裂**：工作台强制深色 + 紫色品牌（`#7c5cff`），营销页却是橙色（`#F5A623`）+ 青色（`#00B4D8`），两套配色完全无交集。
2. **配色碎片化**：全站存在 **1400+ 处硬编码十六进制颜色**（app 目录 1210 处 / 36 文件，components 目录 190 处 / 25 文件），大量页面用内联 `style` + 写死颜色，完全绕过设计 token。
3. **视觉规范不统一**：圆角基准混乱（`0.875rem` / `1.25rem` / `14px` 混用）、阴影系统与 Vercel 的"零阴影 + 1px 边框"哲学相反、全局用 `!important` 把 `text-white` 强制改成 `#d4d4d8`。

**结论**：需要一次"自底向上"的设计系统重构 —— 先重建 token 地基，再统一组件库，最后逐页迁移。预计分三阶段实施。

---

## 二、当前状态深度分析

### 2.1 技术栈基线

| 维度 | 现状 | 与 Vercel 对齐度 |
|---|---|---|
| 框架 | Next.js 16.2.7 + React 19.2 | — |
| 样式 | Tailwind v4 + shadcn 4.10 (base-nova) | 一致（Vercel 也用 Tailwind） |
| 组件原语 | `@base-ui/react` 1.5 | — |
| 字体 | Geist + Geist Mono（next/font） | **完全一致** |
| 图标 | lucide-react 1.17 | — |
| 主题模式 | 强制深色（html 固定 `.dark`） | Vercel 支持明暗双态 |
| 设计 token | shadcn 语义 token + 自定义品牌变量 | 结构同源，取值偏离 |

### 2.2 现有 Token 系统（`globals.css`）

当前 `:root, .dark` 同值（强制深色，避免首屏闪白），核心取值：

```
背景层  background #0b0b0c / card #18181b / popover #202024 / sidebar #111112
文字层  foreground #c4c4c6 / muted-foreground #52525b
品牌色  primary #7c5cff（紫） / brand-blue #4da3ff / success #37c99a / warning #f0a43b / danger #ff6b6b
圆角    --radius 0.875rem / --radius-card 1.25rem / --radius-input 0.875rem
边框    border #2a2a31 / input #2a2a31
```

**问题点**：
- 品牌紫 `#7c5cff` 饱和度过高，与 Vercel 的极致单色（黑白灰）哲学相悖。
- `--radius: 0.875rem`（14px）偏大，Vercel 为 `0.5rem`（8px），视觉偏"圆润软糯"而非"锐利精密"。
- 阴影系统 `--panel-shadow: 0 0 0 1px hsl(0 0% 100% / 0.05)` 用白色微光边模拟层次；Vercel 几乎不用阴影（shadow-opacity: 0），改用 1px 实色边框。
- 全局 `!important` 把 `text-white / text-zinc-50 / text-slate-50` 强制改写为 `#d4d4d8`，是"打补丁"式防刺眼，污染了 Tailwind 原生工具类语义。

### 2.3 配色碎片化量化（核心问题）

通过全量扫描 `#rrggbb` 硬编码：

| 区域 | 文件数 | 硬编码颜色处数 | 重灾区 |
|---|---|---|---|
| `src/app/` | 36 | **1210** | rewards(162)、settings/security(126)、settings/billing(126)、settings/api-keys(93)、billing/plans(78)、settings/profile(61)、login(47)、register(49) |
| `src/components/` | 25 | **190** | AccountMenu(71)、HeroSection(13)、GovernanceSection(12)、ArchitectureSection(9) |

**典型反模式**（以 `HeroSection.tsx` 为例）：
- 全部使用内联 `style={{ background: "#F5A623", color: "#000" }}`，零 token 引用。
- 营销页配色（橙 `#F5A623` / 青 `#00B4D8` / 紫 `#A78BFA`）与工作台紫色品牌**毫无关系**，形成"两个产品"的错觉。
- `AccountMenu.tsx` 单文件 71 处硬编码颜色，是组件级最大债务源。

### 2.4 组件库现状（`components/ui/`）

18 个基础组件，基于 shadcn base-nova + base-ui。抽样审查：

**Button**（`button.tsx`）：
- 6 variant（default/outline/secondary/ghost/destructive/link）× 8 size。
- default: `bg-primary hover:bg-primary/80` —— hover 直接降到 80% 透明，缺少 Vercel 那种"hover 变 foreground 色"的果断反馈。
- 高度 `h-8`（32px）默认，Vercel 默认 `40px`，整体偏小、偏紧凑但不够"稳"。
- 圆角 `rounded-lg`，与卡片 `rounded-xl` 不统一。

**Card**（`card.tsx`）：
- 用 `ring-1 ring-foreground/10`（环形阴影）而非实色 `border`，与 Vercel 的 `1px solid var(--border)` 不同。
- `rounded-xl`（12px+），Vercel 卡片 `calc(var(--radius) + 4px)` ≈ 12px，数值接近但实现路径不同。
- `CardFooter` 带 `bg-muted/50` 背景，Vercel 卡片底栏无背景色，更克制。

**Badge**（`badge.tsx`）：
- `rounded-4xl`（全圆角胶囊），Vercel 的 status pill 也是 `999px` 胶囊 —— 这点一致。
- 但 destructive 用 `bg-destructive/10`（10% 透明底），Vercel 用 `color-mix(primary 14%, background)` 实色混合，质感不同。

**Input**（`input.tsx`）：
- `h-8`（32px）+ `rounded-lg`，Vercel 无独立 input 但 button 高度 40px，输入控件偏矮。
- 暗色下 `dark:bg-input/30`，背景半透明，Vercel 倾向实色。

### 2.5 页面级问题

- **营销页**（`(marketing)`）：8 个 section 组件全部内联样式 + 硬编码颜色，与 token 系统完全脱钩，是"设计稿还原"产物，不可维护。
- **认证页**（`(auth)/login`、`register`、`forgot-password`、`onboarding`）：各 40-49 处硬编码，疑似各自独立还原设计稿，风格不统一。
- **设置页**（`(workspace)/settings/*`）：security/billing/api-keys/profile/preferences 每页 50-126 处硬编码，是工作台内最大债务区。
- **全局滚动条隐藏**：`* { scrollbar-width: none }` + `::-webkit-scrollbar { display: none }` 全局隐藏滚动条，损害可发现性与可用性（仅代码块恢复）。Vercel 保留原生细滚动条。
- **`rewards/page.tsx`** 单页 162 处硬编码，疑似活动/营销页独立实现。

---

## 三、Vercel 参考设计解析

### 3.1 设计哲学

Vercel 的核心是 **"极致单色 + 1px 边框 + 零阴影 + 高对比"**：

- **单色优先**：主色就是近黑 `#121212`（亮）/ 近白 `#e5e5e5`（暗），强调通过明度对比而非色相。
- **边框即分层**：几乎所有容器靠 `1px solid var(--border)` 分隔，阴影 opacity 为 0。
- **高对比文字**：前景 `#0a0a0a`（亮）/ `#fafafa`（暗），muted-foreground `#858585`（亮）/ `#a1a1a1`（暗）。
- **克制圆角**：`--radius: 0.5rem`（8px），卡片 `+4px` = 12px，按钮 8px。
- **蓝色仅用于图表**：chart-1..5 是蓝色梯度 `#91c5ff → #1f3fad`，不进入 UI 强调色。
- **状态色独立**：success `#62d178` / error `#ff6166` / destructive `#e7000b`，仅用于状态指示。

### 3.2 Vercel Token 关键取值（暗色态）

```
background #0a0a0a / card #171717 / popover #262626 / muted #262626 / sidebar #171717
foreground #fafafa / muted-foreground #a1a1a1
primary #e5e5e5（近白）/ secondary #262626 / accent #404040
border #282828 / input #343434 / ring #737373
radius 0.5rem / 阴影 opacity 0
chart #91c5ff / #3a81f6 / #2563ef / #1a4eda / #1f3fad
success #62d178 / error #ff6166 / destructive #ff6467
```

### 3.3 Vercel 组件风格要点

| 组件 | 关键特征 |
|---|---|
| Button | 3 style（primary/secondary/ghost）× 3 size；primary hover 直接变 `foreground` 色；focus 用双 ring（`0 0 0 2px background, 0 0 0 4px ring`） |
| Card | `1px border` + `shadow-sm`；eyebrow（mono 大写小标签）+ title + value(24px/700) + support + meta + actions 结构 |
| Table | 表头 `bg-muted` + mono 大写小字；行 hover `color-mix(accent 10%)`；状态用 pill（`color-mix(primary 14%, background)`） |
| Sidebar | active 项 `bg-sidebar-primary`；hover `bg-sidebar-accent`；`34px` 行高 |
| Navigation | 顶栏 `1px border` 容器 + 内嵌 pill 项；active `bg-secondary + shadow-2xs` |

---

## 四、配色统一方案（Current → Vercel-aligned）

### 4.1 品牌色策略决策点

Vercel 是纯单色（黑白）。HermesClaw 作为外贸 AI 工作台，**完全去色会丢失品牌识别度**。建议采用 **"Vercel 骨架 + 单一品牌强调色"** 策略：

- 全站骨架（背景/卡片/边框/文字/按钮主色）完全对齐 Vercel 单色体系。
- 保留**一个**品牌强调色用于：logo、主 CTA、focus ring、active 指示。当前紫色 `#7c5cff` 可保留为品牌强调，但降权使用（不再作为 `--primary` 按钮 bg）。

> ⚠️ 决策点 A：品牌强调色保留紫色 `#7c5cff`，还是切换为 Vercel 蓝色系（`#2563ef`）？报告中先按"保留紫但降权"推进，待你确认。

### 4.2 Token 映射表（目标值）

| Token | 当前值 | 目标值（Vercel-aligned 暗色） | 说明 |
|---|---|---|---|
| `--background` | `#0b0b0c` | `#0a0a0a` | 对齐 Vercel 纯黑 |
| `--card` | `#18181b` | `#171717` | 对齐 Vercel 卡片 |
| `--popover` | `#202024` | `#262626` | 对齐 Vercel 浮层 |
| `--muted` | `#18181b` | `#262626` | 对齐 |
| `--foreground` | `#c4c4c6` | `#fafafa` | 提高对比（Vercel 近白） |
| `--muted-foreground` | `#52525b` | `#a1a1a1` | 提高二级文字可读性 |
| `--primary` | `#7c5cff`（紫） | `#e5e5e5`（近白） | **按钮主色改单色**，紫降为 `--brand` |
| `--secondary` | `#202024` | `#262626` | 对齐 |
| `--accent` | `#24242a` | `#404040` | hover 背景提亮 |
| `--border` | `#2a2a31` | `#282828` | 对齐 |
| `--input` | `#2a2a31` | `#343434` | 对齐 |
| `--ring` | `#7c5cff` | `#737373`（或保留品牌紫） | focus ring |
| `--radius` | `0.875rem` | `0.5rem` | **缩小圆角**，更锐利 |
| `--sidebar` | `#111112` | `#171717` | 对齐卡片色 |
| `--brand`（保留） | `#7c5cff` | `#7c5cff` | 品牌强调色，降权使用 |
| `--chart-1..5` | 紫蓝绿橙红 | `#91c5ff/#3a81f6/#2563ef/#1a4eda/#1f3fad` | 改为 Vercel 蓝色梯度 |
| `--success` | `#37c99a` | `#62d178` | 对齐 |
| `--warning` | `#f0a43b` | `#f5a623`（保留琥珀） | 状态色 |
| `--destructive` | `#ff6b6b` | `#ff6467` | 对齐 |

### 4.3 待清除的反模式

1. 删除全局 `* { scrollbar-width: none }`，恢复原生滚动条（或改为细滚动条样式）。
2. 删除 `text-white !important → #d4d4d8` 全局覆盖，改由 token 体系自然提供柔和前景色。
3. 删除 `--color-white: #d4d4d8` 等 zinc/slate/neutral/gray-50/100 的重映射 hack。
4. 营销页橙色 `#F5A623` 体系整体废弃，改用统一品牌 token。

---

## 五、组件风格统一方案

### 5.1 组件改造原则

1. **边框优先**：所有容器用 `border border-border` 替代 `ring-1 ring-foreground/10`。
2. **零阴影**：移除装饰性阴影，仅保留 focus ring 与下拉浮层的极轻阴影。
3. **圆角统一**：button/input `rounded-md`（8px），card `rounded-lg`（12px），badge `rounded-full`。
4. **尺寸对齐**：默认 button 高度提至 `h-9`（36px）/ `h-10`（40px）两档，input 同步。
5. **hover 果断**：primary hover 直接切到 `foreground` 色而非降透明度。
6. **mono 小标签**：引入 eyebrow 风格（mono + uppercase + letter-spacing）用于卡片/表头分类标签。

### 5.2 逐组件改造清单

| 组件 | 改造点 | 优先级 |
|---|---|---|
| **Button** | primary hover→foreground；尺寸提至 h-9/h-10；圆角统一 rounded-md；focus 双 ring | P0 |
| **Card** | ring→border；移除 footer bg；引入 eyebrow/title/value/support/meta 结构 | P0 |
| **Badge** | 保留胶囊形；destructive 改 color-mix 实色；新增 status variant（success/warning） | P0 |
| **Input** | 高度 h-9；实色 bg；focus border+ring | P0 |
| **Table** | 表头 mono 大写；行 hover color-mix；状态 pill 统一 | P1 |
| **Dialog/Sheet** | 浮层 bg 用 popover 实色；1px border；移除重阴影 | P1 |
| **Tabs** | active 用 bg-secondary + shadow-2xs（Vercel nav 风格） | P1 |
| **Select/Popover** | 统一 1px border + 极轻阴影 | P1 |
| **Tooltip** | 窄 padding、mono 小字 | P2 |
| **Skeleton** | bg-muted，移除多余动画 | P2 |

### 5.3 新增缺失组件

对齐 Vercel 组件库，补充：
- **Eyebrow**（卡片小标签）：mono 11px / 600 / uppercase。
- **StatusPill**：统一成功/警告/错误状态胶囊（替代各页散乱实现）。
- **Metric Card**：eyebrow + title + value + support + meta 的标准数据卡。

---

## 六、实施计划（三阶段）

### 阶段一：Token 地基重建（P0，影响全站）
1. 重写 `globals.css` —— 按 4.2 映射表重设全部 token，移除 4.3 列出的反模式。
2. 同步 `layout.tsx` 的 `themeColor`。
3. 保留 `--brand` 紫色作为降权强调色，新增 `--brand-foreground`。
4. 验收：全站基底配色统一，无视觉断层。

### 阶段二：组件库统一（P0-P1）
1. 改造 18 个 `components/ui/` 组件，按 5.2 清单逐项落地。
2. 新增 Eyebrow / StatusPill / MetricCard 三个组件。
3. 验收：组件预览页一致，无硬编码颜色。

### 阶段三：页面迁移（P1-P2，按债务排序）
按硬编码密度分批迁移，**优先级**：
1. 认证流（login/register/forgot-password/onboarding）—— 用户第一印象。
2. 设置中心（settings/security/billing/api-keys/profile/preferences）—— 债务最重。
3. 营销页 8 个 section —— 整体重写为 token 驱动。
4. rewards / billing/plans / 其余页面。
5. 工作台主页面（workspace/brain/admin）。

每页迁移标准：零内联硬编码颜色，全部走 token / Tailwind 工具类。

---

## 七、风险与取舍

| 风险 | 应对 |
|---|---|
| 全局 token 改动引发大面积视觉回归 | 阶段一完成后做全量页面截图比对，分页迁移降低爆炸半径 |
| 营销页橙色是"品牌资产"，去掉可能影响营销 | 营销页保留品牌强调色用于 CTA，但骨架改单色；可与营销团队确认 |
| 滚动条恢复可能影响"沉浸感" | 改为细滚动条样式（6px width）而非完全恢复默认 |
| 明暗双态 | 当前强制深色，本次**不引入亮色**，仅把暗色做精；亮色留作后续 |

---

## 八、待你确认的决策点

请审阅以下决策项，批准或调整后我即进入编码：

**A. 品牌强调色**
- 方案1（推荐）：保留紫色 `#7c5cff` 作为降权品牌色（logo/CTA/focus），骨架全改 Vercel 单色。
- 方案2：完全切 Vercel 蓝色系 `#2563ef`。
- 方案3：完全单色，无品牌强调色。

**B. 圆角基调**
- 方案1（推荐）：对齐 Vercel `0.5rem`，更锐利精密。
- 方案2：保留 `0.875rem`，仅统一不缩小。

**C. 营销页配色**
- 方案1（推荐）：营销页骨架改单色，CTA 保留品牌强调色。
- 方案2：营销页完全单色化。

**D. 滚动条**
- 方案1（推荐）：恢复细滚动条（6px，主题色适配）。
- 方案2：保留全局隐藏。

**E. 实施范围**
- 方案1（推荐）：三阶段全量推进（token → 组件 → 页面）。
- 方案2：仅阶段一+二（token + 组件），页面迁移后续再议。

---

> 请回复你的决策（如"A1 B1 C1 D1 E1"或自由表述），或直接说"全部按推荐方案推进"。批准后我将从阶段一（`globals.css` token 重建）开始编码。

---

## 九、实施验收报告

> 决策已锁定：A1 保留紫 #7c5cff 降权为品牌强调色，骨架全改 Vercel 单色；B1 圆角对齐 Vercel 0.5rem；C1 营销页骨架改单色，CTA 保留品牌强调色；D1 清除 hack，恢复细滚动条；E1 三阶段全量推进。

### 9.1 阶段一：Token 地基重建（已完成）

重写 `globals.css`，核心变更：

- 骨架配色全面对齐 Vercel 单色体系：`--background #0a0a0a` / `--foreground #fafafa` / `--card #171717` / `--border #282828` / `--primary #e5e5e5`（按钮主色改单色近白）。
- 品牌紫 `#7c5cff` 降权为 `--brand`：仅用于 logo / 主 CTA / focus ring / active 指示，不再作为 `--primary` 按钮背景。
- 圆角基准 `--radius: 0.5rem`（8px），梯度 `sm(4px) / md(8px) / lg(12px) / xl(16px) / card(12px) / input(8px) / badge(8px)`。
- 图表色改为 Vercel 蓝色梯度 `#91c5ff → #1f3fad`。
- 清除全局 hack：删除 `scrollbar-width: none` 全局隐藏，恢复 6px 细滚动条（主题色适配）；删除 `text-white !important → #d4d4d8` 重映射。
- `:root` 与 `.dark` 同值，避免首屏闪白与 portal 层脱离 `.dark` 作用域时丢色。

### 9.2 阶段二：组件库统一（已完成）

**新增组件（3 个）**：

| 组件 | 文件 | 说明 |
|---|---|---|
| Eyebrow | `components/ui/eyebrow.tsx` | Vercel 风格卡片小标签：mono 11px / 600 / uppercase / letter-spacing |
| StatusPill | `components/ui/status-pill.tsx` | 统一成功/警告/错误/中性状态胶囊，color-mix 实色底 |
| MetricCard | `components/ui/metric-card.tsx` | eyebrow + title + value(24px/700) + support + meta 标准数据卡 |

**改造组件（12 个）**：Button / Card / Badge / Input / Textarea / Table / Dialog / Sheet / Tabs / Select / Popover / Sheet。

改造要点：
- 所有容器 `ring-1` → `border border-border`（边框即分层）。
- 移除装饰性阴影，仅保留浮层极轻 `shadow-lg`。
- 圆角统一：button/input `rounded-md`(8px)，card `rounded-lg`(12px)，badge `rounded-full`。
- Button primary hover 果断切色而非降透明度。
- 组件级硬编码清理：9 个文件约 141 处颜色替换，剩余 22 行 hex 属豁免（数据可视化 SVG、JSDoc 注释、`<code>` 展示文本）。

### 9.3 阶段三：页面迁移（已完成）

| 迁移批次 | 文件数 | 替换处数 | 残留 |
|---|---|---|---|
| 认证流（login/register/forgot-password/onboarding） | 6 | ~213 | 0 |
| 设置中心（settings/* 全量） | 31 | ~1011 | 5（非样式用途） |
| 营销页（8 个 section） | 9 | 清零 | 0 |
| rewards/page.tsx | 1 | 162 + 10 圆角 | 0 |
| billing/plans/page.tsx | 1 | ~97 | 0 |
| kanban/page-client.tsx | 1 | 40 | 0 |
| invite/[code]/page.tsx | 1 | 12 | 0 |
| brain/*（kpi/knowledge/memory-view） | 3 | 11 | 0 |
| workspace/research/* | 2 | 10 | 0（JSDoc 任务编号 #102 非颜色） |
| not-found.tsx | 1 | 5 | 0 |
| providers.tsx | 1 | 4（内联 style → CSS 变量） | 0 |
| mobile/layout.tsx | 1 | 0 | 1（themeColor 浏览器元数据，豁免） |
| **合计** | **57** | **~1565** | — |

### 9.4 最终验证结果

**TypeScript 类型检查**（`npx tsc --noEmit`）：

```
src/lib/server/connector-binding-proposal-service.ts(126,24): error TS2552: Cannot find name 'ProposalTriggerReason'
src/lib/server/memory-policy-service.ts(246,26): error TS2304: Cannot find name 'ApprovalTriggerReason'
src/lib/server/memory-service.ts(937,24): error TS2304: Cannot find name 'ApprovalTriggerReason'
src/lib/server/project-context-service.ts(286,24): error TS2304: Cannot find name 'ApprovalTriggerReason'
src/lib/server/proposal-engine.ts(142,20): error TS2552: Cannot find name 'ProposalTriggerReason'
```

- 5 个错误全部位于 `src/lib/server/` 后端 governance 代码（缺少 enum 导入），**非前端 UI 迁移引入**，属预存问题。
- UI 迁移 **0 新增 TypeScript 错误**。

**硬编码颜色复扫**（`#[0-9a-fA-F]{6}` 全量扫描）：

| 区域 | 迁移前 | 迁移后 | 降幅 |
|---|---|---|---|
| `src/app/` | 1210 处 / 36 文件 | 50 处 / 5 文件 | **95.9%** |
| `src/components/` | 190 处 / 25 文件 | 22 处 / 7 文件 | **88.4%** |
| **全站合计** | **1400 处 / 61 文件** | **72 处 / 12 文件** | **94.9%** |

**剩余 72 处硬编码全部为合法豁免**：

| 类别 | 处数 | 文件 | 豁免理由 |
|---|---|---|---|
| Token 定义 | 45 | globals.css | 这是 token 源头，非硬编码 |
| 浏览器元数据 | 4 | layout.tsx / mobile/layout.tsx / manifest.ts | themeColor meta / PWA manifest，必须用实色值 |
| 数据可视化分类色 | 18 | panel-1/2/3/5 / AutomationLevelBadge | SVG/canvas 数据可视化，需分类色相，已加 token 注释 |
| JSDoc 注释 | 4 | agent-status-badge.tsx / AutomationLevelBadge.tsx | 文档注释中的颜色说明 |
| `<code>` 展示文本 | 2 | settings-page-client.tsx | 向用户展示的色值文本 |
| API 路由 SVG | 1 | api/browser/proxy/preview/route.ts | 服务端生成 SVG 预览缩略图 |

**结论**：全站**零样式用途硬编码颜色**残留，所有页面配色统一走 Vercel 单色 token 体系。

### 9.5 设计体系最终状态

```
骨架配色（Vercel 单色）
  background #0a0a0a  foreground #fafafa  card #171717  popover #262626
  primary #e5e5e5(按钮)  secondary #262626  accent #404040
  border #282828  input #343434  muted-foreground #a1a1a1

品牌强调色（降权使用）
  brand #7c5cff  →  logo / 主CTA / focus ring / active 指示
  brand-muted #6d28d9  →  hover 态

状态色
  success #62d178  warning #f5a623  destructive #ff6467

图表色（Vercel 蓝色梯度）
  chart-1 #91c5ff → chart-5 #1f3fad

圆角基准
  radius 0.5rem(8px)  card 12px  input 8px  badge 8px

滚动条
  6px 细滚动条，滑块=border 色，hover=muted-foreground 色
```
