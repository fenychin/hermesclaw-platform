---
name: plugin-creator
description: 开发、校验 ORRIX 插件，完成本地 dev 市场安装、试用与更新。
version: 0.2.0
---

# 插件创建器

ORRIX 插件开发闭环工具：覆盖「开发 → 校验 → 本地 dev 市场安装 → 试用 → 更新」五环节。
插件源放在仓库 `plugins-dev/<pluginId>/` 目录（plugin.json 清单 + SKILL.md 技能正文），
安装真源与外部插件同口径（Skill EXTERNAL，category=external:dev-<id>）。

## 能力清单 (can_do)

- **开发（脚手架）**：`POST /api/plugins/dev-marketplace/scaffold`，
  body `{ id, name, description, category, icon, author, capabilities }`，
  在 plugins-dev/<id>/ 生成 plugin.json + SKILL.md 模板并自检。
  id 规则：小写字母/数字/连字符，2-48 位（如 `term-quickref`）。
- **校验**：`POST /api/plugins/dev-marketplace/validate`，body `{ id }`，
  返回 errors/warnings 报告；校验项：清单 schema、id 与目录名一致、SKILL.md
  frontmatter name=清单 id、version 与清单一致。
- **安装 / 更新**：`POST /api/plugins/dev-marketplace/install`，body `{ id, confirm: true }`；
  已装低版本时自动走更新（version/description/SKILL.md 刷新，保留 Agent 绑定）。
- **查看市场**：`GET /api/plugins/dev-marketplace` 返回全部 dev 插件及
  installed / installedVersion / upgradable 状态。
- **卸载**：`DELETE /api/plugins/dev-marketplace?id=<id>`（软删，重装即复活）。

## 使用方式

1. 对话中让本插件生成插件骨架，或直接在「插件市场 → 本地 dev 市场」分区操作；
2. 每次修改 plugins-dev/<id>/ 后点「校验」确认一致；
3. 点「安装」进入工作空间：对话描述需求即可唤起（或输入框「+」菜单挂载完整说明）；
4. 迭代时把 plugin.json 的 version 升号（如 0.1.0 → 0.2.0），市场会出现「可更新」角标。

## 约束条件 (cannot_do)

- 不修改既有已安装插件之外的数据；不删除插件目录（由开发者手动管理源码）。
- SKILL.md 未通过校验的插件拒绝安装（fail-closed）。
- 插件能力声明超出纯提示词注入范围（如需真实数据读写），须另行走连接器 / MCP 接入。

## 所需工具 / 连接器

- 无外部依赖；全部能力经由平台内置 dev 市场接口完成。
