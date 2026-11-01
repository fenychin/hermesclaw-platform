---
name: term-quickref
description: 快速查询 Incoterms 2020 贸易术语（FOB/CIF/DAP/DDP 等）的买卖双方责任划分与常用场景。
version: 0.1.0
---

# 外贸术语速查

快速查询 Incoterms 2020 贸易术语（FOB/CIF/DAP/DDP 等）的买卖双方责任划分与常用场景。

## 能力清单 (can_do)

- 按术语名查询买卖双方责任划分
- 给出适用场景与风险提示
- 支持中英术语对照

## 使用方式

安装后在本工作空间对话中描述需求即可唤起；也可在输入框「+」菜单勾选挂载完整说明。

## 约束条件 (cannot_do)

- 仅在本插件声明的能力范围内响应，超范围内容明确说明。
- 资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。

## 更新指引

修改 plugins-dev/term-quickref/plugin.json 的 version（如 0.1.0 → 0.2.0）与 SKILL.md 同步后，
在「插件市场 → 本地 dev 市场」点击「更新」即可升级到新版本。
