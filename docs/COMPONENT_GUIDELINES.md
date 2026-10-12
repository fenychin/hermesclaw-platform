# UI 组件规范（Component Guidelines）

> 版本: 1.0  
> 状态: 生效中  
> 关联: `apps/web/eslint.config.mjs` (UI Consistency Gate) / `apps/web/.ui-lint-allowlist.json`

---

## 一、核心原则

1. **Token 是唯一颜色真相源**：所有颜色、圆角、阴影、间距必须通过 `apps/web/src/app/globals.css` 中的 CSS 变量（design token）或 Tailwind 语义类引用。
2. **组件库是唯一组件真相源**：所有 Button / Card / Badge / Dialog / Table 等基础 UI 元素必须从 `@/components/ui/` 导入。
3. **禁止硬编码**：`.tsx` 文件中不允许出现 `#rrggbb` 颜色字面量或含颜色属性的内联 `style={{ }}`。
4. **豁免需登记**：确有合理场景（如数据可视化 SVG 调色板）时，必须在 `.ui-lint-allowlist.json` 中登记原因和到期日期。

---

## 二、Design Token 使用指南

### 颜色

| 场景 | Token / Tailwind 类 | 说明 |
|---|---|---|
| 页面背景 | `bg-background` | 暗色 #0a0a0a |
| 卡片背景 | `bg-card` | 暗色 #171717 |
| 浮层背景 | `bg-popover` | 暗色 #262626 |
| 主文字 | `text-foreground` | 近白 #fafafa |
| 二级文字 | `text-muted-foreground` | 中灰 #a1a1a1 |
| 边框 | `border-border` | #282828 |
| 主按钮背景 | `bg-primary` | 近白 #e5e5e5 |
| 品牌强调色 | `text-brand` / `bg-brand` | 紫 #7c5cff（降权使用） |
| 成功 | `text-success` / `bg-success` | 绿 #62d178 |
| 警告 | `text-warning` / `bg-warning` | 琥珀 #f5a623 |
| 危险 | `text-destructive` / `bg-destructive` | 红 #ff6467 |
| 图表色板 | `--chart-1` ~ `--chart-5` | Vercel 蓝色梯度 |

### 圆角

| 元素 | Token | 值 |
|---|---|---|
| 按钮/输入框 | `rounded-md` | 8px |
| 卡片 | `rounded-lg` | 12px |
| 大容器 | `rounded-xl` | 16px |
| 徽章/胶囊 | `rounded-full` | 999px |

### 文字层级

| 层级 | 类 | 说明 |
|---|---|---|
| 小标签 | `<Eyebrow>` 组件 | mono / uppercase / 11px / 600 |
| 正文 | `text-sm text-foreground` | 14px |
| 辅助文字 | `text-xs text-muted-foreground` | 12px |

---

## 三、组件选用表

| UI 元素 | 必须使用的组件 | 导入路径 |
|---|---|---|
| 按钮 | `<Button>` | `@/components/ui/button` |
| 卡片 | `<Card>` + 子组件 | `@/components/ui/card` |
| 状态胶囊 | `<StatusPill>` | `@/components/ui/status-pill` |
| 数据指标卡 | `<MetricCard>` | `@/components/ui/metric-card` |
| 小标签 | `<Eyebrow>` | `@/components/ui/eyebrow` |
| 对话框 | `<Dialog>` | `@/components/ui/dialog` |
| 抽屉 | `<Sheet>` | `@/components/ui/sheet` |
| 表格 | `<Table>` | `@/components/ui/table` |
| 标签页 | `<Tabs>` | `@/components/ui/tabs` |
| 下拉菜单 | `<DropdownMenu>` | `@/components/ui/dropdown-menu` |
| 选择器 | `<Select>` | `@/components/ui/select` |
| 弹出层 | `<Popover>` | `@/components/ui/popover` |
| 提示 | `<Tooltip>` | `@/components/ui/tooltip` |
| 输入框 | `<Input>` | `@/components/ui/input` |
| 多行输入 | `<Textarea>` | `@/components/ui/textarea` |
| 复选框 | `<Checkbox>` | `@/components/ui/checkbox` |
| 开关 | （暂无，用 Checkbox 替代） | — |
| 进度条 | `<Progress>` | `@/components/ui/progress` |
| 骨架屏 | `<Skeleton>` | `@/components/ui/skeleton` |
| 分隔线 | `<Separator>` | `@/components/ui/separator` |
| 徽章 | `<Badge>` | `@/components/ui/badge` |
| Toast | `<Toaster>` (sonner) | `@/components/ui/sonner` |
| 可拖拽面板 | `<ResizablePanelGroup>` | `@/components/ui/resizable` |
| 滚动区域 | `<ScrollArea>` | `@/components/ui/scroll-area` |

> **禁止**在页面内手写同语义结构。例如：不要自己拼 `<div className="rounded-full bg-...">` 做状态胶囊——用 `<StatusPill>`。

---

## 四、禁止行为清单

以下行为会被 ESLint 规则 `hermes-ui/no-hardcoded-color` 自动拦截：

```tsx
// ❌ 硬编码 hex 颜色
<div style={{ color: "#fafafa" }}>
<div className="bg-[#171717]">
const colors = { blue: "#3b82f6" }

// ❌ 内联 style 含视觉属性
<div style={{ backgroundColor: "var(--background)", borderRadius: 12 }}>
<span style={{ boxShadow: "0 0 10px rgba(0,0,0,0.3)" }}>

// ✅ 正确做法
<div className="bg-card text-foreground rounded-lg">
<StatusPill variant="success">已完成</StatusPill>
```

---

## 五、豁免流程

1. 在 `.ui-lint-allowlist.json` 中添加条目：
   ```json
   {
     "file": "components/pages/panel-3-nebula-core-map.tsx",
     "reason": "3D 力导向图节点需要 10 色区分度，token 体系无对应多色板",
     "expires": "2026-09-30"
   }
   ```
2. `file` 字段为相对 `src/` 目录的子路径（模糊匹配）。
3. `expires` 到期后应在下一次维护时清除并迁移。
4. 永久豁免使用 `"expires": "never"`，仅限浏览器元数据等非样式用途。

---

## 六、新增组件流程

1. 确认现有 24 个 `ui/` 组件无法覆盖需求。
2. 新组件放入 `src/components/ui/`，命名 kebab-case。
3. 使用 design token，禁止硬编码。
4. 如引入新的视觉模式（如新色板），先在 `globals.css` 定义 token。
5. 更新本文档的组件选用表。
