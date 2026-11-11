---
name: skill-creator
description: 创建、编辑和验证可复用的 ORRIX 技能。当用户想从零创建一个技能、把重复工作流沉淀为可复用技能、改进既有技能的触发描述或正文结构、或为技能升号更新时使用本技能。
version: 0.2.0
---

# 技能创建器

ORRIX 技能创作闭环工具：覆盖「理解需求 → 设计结构 → 生成骨架 → 填充正文 → 校验 → 安装试用 → 迭代改进」。
技能源放在仓库 `plugins-dev/<id>/` 目录（plugin.json 清单 + SKILL.md 技能正文），
安装后与外部插件同链路：对话 load_skill、输入框「+」菜单挂载、技能库绑定全量可用。

## 能力清单 (can_do)

按用户所处环节灵活切入（从零创建从第 1 步开始，已有草稿直接跳到校验/迭代）。
第 3/5/6/7 步在对话内可经平台内置 `dev_marketplace` 工具直接执行
（scaffold / validate / install，写操作两段式确认，审计与 UI 路由同口径）：

1. **捕获意图**：弄清技能要让智能体做成什么、何时触发（用户的哪些说法或场景）、期望输出形态。
   对话历史里已有可沉淀的重复工作流时，先从历史提取实际步骤、工具与修正记录，再向用户确认缺口。
2. **设计结构**：一个技能 = 一个目录 `plugins-dev/<id>/`，含 plugin.json（清单）与 SKILL.md（正文）。
   id 规则：小写字母/数字/连字符，2-48 位；清单 id、frontmatter name、目录名三者保持一致。
3. **生成骨架**：对话内用 `dev_marketplace` scaffold 操作（UI/HTTP 通道为
   `POST /api/plugins/dev-marketplace/scaffold`），
   body `{ id, name, description, category, icon, author, capabilities }`，
   在 plugins-dev/<id>/ 自动生成 plugin.json + SKILL.md 模板并自检。
4. **填充正文**：按下方「技能写作规范」撰写 SKILL.md，避免模板占位符残留。
5. **校验**：对话内用 `dev_marketplace` validate 操作（UI/HTTP 通道为
   `POST /api/plugins/dev-marketplace/validate`），body `{ id }`，返回 errors/warnings 报告；
   校验项：清单 schema、id 与目录名一致、frontmatter name=清单 id、version 与清单一致。
   校验未通过拒绝安装（fail-closed）。
6. **安装试用**：对话内用 `dev_marketplace` install 操作（两段式：confirm=false 预览 →
   用户确认 → confirm=true；UI/HTTP 通道为 `POST /api/plugins/dev-marketplace/install`）；
   装好后请用户用 2-3 个真实场景提问试用，观察触发是否灵敏、输出是否符合预期。
7. **迭代改进**：按试用反馈修改 SKILL.md，升号 version（如 0.1.0 → 0.2.0）后重新「校验 → 安装」，
   市场出现「可更新」角标，更新自动保留智能体绑定。

## 技能写作规范

- **描述要「略激进」**：description 是主要触发信号，须同时写清「做什么」与「什么时候用」。
  智能体倾向于漏触发，与其写「如何做销售报表」，不如写「如何做销售报表。只要用户提到报表、
  数据汇总、月度经营数据就应触发——即使没有明说报表二字」。
- **渐进披露、正文瘦身**：SKILL.md 目标 500 行以内。领域细节多时在正文写明「何时查阅哪份资料」，
  而不是全部塞进正文；常驻上下文的只有名称与描述，正文在触发时才加载。
- **四段式结构**（与既有技能保持一致）：能力清单 (can_do) / 使用方式 / 约束条件 (cannot_do) /
  所需工具 / 连接器。
- **祈使句写指令**：直接写「先做 X，再做 Y」，不要写「本技能将会……」；关键约束附正反例。
- **解释「为什么」**：约束不只写「不许做 X」，补一句原因，模型在边界情况下会更可靠地类推。

## 使用方式

1. **对话内闭环（推荐）**：挂载本技能后描述想沉淀的能力（如「帮我把这套盘问流程做成技能」），
   模型经 `dev_marketplace` 工具完成 scaffold → 填充正文 → validate → install 全流程
   （install 前会向用户二次确认）；
2. 或在「插件市场 → 本地 dev 市场」分区操作；每次修改 plugins-dev/<id>/ 后校验（对话内
   validate 或市场「校验」按钮）确认一致；
3. 安装（对话内 install 或市场「安装」）进入工作空间，用真实场景试用并反馈，按迭代环节打磨；
4. 更新时升号 plugin.json 的 version 并同步 SKILL.md，市场点「更新」或对话内 install（confirm=true）即可。

## 约束条件 (cannot_do)

- 不直接改写其他来源（行业包 / ClawHub / 精选外部）安装的技能，只引导用户到对应入口操作。
- 编辑既有 dev 技能时保持 id 与目录名不变（改名等于新建技能，绑定关系会丢失），修改后必须升号并重新校验安装。
- SKILL.md 未通过校验的技能拒绝安装（fail-closed）。
- 对话内 install / uninstall 必须两段式确认（confirm=false 预览 → 用户同意 → confirm=true）。
- 技能能力声明超出纯提示词注入范围（如需真实数据读写），须另行走连接器 / MCP 接入。

## 所需工具 / 连接器

- 对话内执行依赖平台内置 `dev_marketplace` 工具（kernel 自动注入，无需配置）。
- UI/HTTP 通道经由平台内置 dev 市场接口完成（与插件创建器同链路），无外部依赖。
