---
name: plugin-creator
description: 开发、校验 ORRIX 插件，完成本地 dev 市场安装、试用与更新。
version: 0.3.0
---

# 插件创建器

ORRIX 插件开发闭环工具：覆盖「开发 → 校验 → 本地 dev 市场安装 → 试用 → 更新」五环节。
插件源放在仓库 `plugins-dev/<pluginId>/` 目录（plugin.json 清单 + SKILL.md 技能正文），
安装真源与外部插件同口径（Skill EXTERNAL，category=external:dev-<id>）。

## 能力清单 (can_do)

- **对话内直接执行**：对话工具 `dev_marketplace` 支持 list / validate / scaffold /
  install / uninstall 五操作，在对话中即可完成全闭环（写操作两段式确认，审计与
  UI 路由同口径）。安装成功后新技能即刻可被斜杠命令（/dev-<id>）与能力目录调用。
- **开发（脚手架）**：`POST /api/plugins/dev-marketplace/scaffold`（UI/HTTP 通道；
  对话内用 `dev_marketplace` scaffold 操作），
  body `{ id, name, description, category, icon, author, capabilities }`，
  在 plugins-dev/<id>/ 生成 plugin.json + SKILL.md 模板并自检。
  id 规则：小写字母/数字/连字符，2-48 位（如 `term-quickref`）。
- **校验**：`POST /api/plugins/dev-marketplace/validate`（UI/HTTP 通道；对话内用
  `dev_marketplace` validate 操作），body `{ id }`，
  返回 errors/warnings 报告；校验项：清单 schema、id 与目录名一致、SKILL.md
  frontmatter name=清单 id、version 与清单一致。校验未通过拒绝安装（fail-closed）。
- **安装 / 更新**：`POST /api/plugins/dev-marketplace/install`（UI/HTTP 通道；对话内用
  `dev_marketplace` install 操作，confirm 两段式），body `{ id, confirm: true }`；
  已装低版本时自动走更新（version/description/SKILL.md 刷新，保留 Agent 绑定）。
- **查看市场**：`GET /api/plugins/dev-marketplace`（UI/HTTP 通道；对话内用
  `dev_marketplace` list 操作）返回全部 dev 插件及
  installed / installedVersion / upgradable 状态。
- **卸载**：`DELETE /api/plugins/dev-marketplace?id=<id>`（UI/HTTP 通道；对话内用
  `dev_marketplace` uninstall 操作。软删，重装即复活）。

## 使用方式

1. **对话内闭环（推荐）**：挂载本插件后直接说需求（如「帮我创建一个 xxx 插件，id 用 yyy」），
   模型经 `dev_marketplace` 工具完成 scaffold → 填充正文 → validate → install 全流程
   （install 前会向用户二次确认）；
2. 或在「插件市场 → 本地 dev 市场」分区操作（校验徽章 / 安装 / 更新按钮）；
3. 每次修改 plugins-dev/<id>/ 后校验（对话内 validate 或市场「校验」）确认一致；
4. 迭代时把 plugin.json 的 version 升号（如 0.1.0 → 0.2.0），市场会出现「可更新」角标，
   对话内 install（confirm=true）或市场「更新」按钮完成升级。

## 约束条件 (cannot_do)

- 不修改既有已安装插件之外的数据；不删除插件目录（由开发者手动管理源码）。
- SKILL.md 未通过校验的插件拒绝安装（fail-closed）。
- 对话内 install / uninstall 必须两段式确认（confirm=false 预览 → 用户同意 → confirm=true）。
- 插件能力声明超出纯提示词注入范围（如需真实数据读写），须另行走连接器 / MCP 接入。

## 所需工具 / 连接器

- 对话内执行依赖平台内置 `dev_marketplace` 工具（kernel 自动注入，无需配置）。
- UI/HTTP 通道经由平台内置 dev 市场接口完成，无外部依赖。
