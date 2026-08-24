# 16 - Industry Pack

Industry Pack是带有清单的可插入捆绑包。它们不是分散的业务代码。每个包都是通过 validateIndustryPackCompatibility 挂载的，并且只能注入列出的资源。

地点：

industry-packs/foreign-trade/ - 外贸 v1.2.0 （包括处理程序）。
industry-packs/industry-intelligence-v2/ - 声明性行业智能 v2.0.0。
apps/web/src/lib/server/industry-pack-loader.ts（服务器端安装）。
packages/agent-os/src/sdk/（SDK）。

> 归档说明：本文档的 SDK 路径引用符合 @orrix/agent-os 伞包新架构——`packages/industry-pack-sdk/` 已并入 `packages/agent-os/src/sdk/`。

## 包布局

```
industry-packs/<pack-id>/
  manifest.yaml         required
  agents/               agent templates
  workflows/            workflow templates
  skills/               skill yaml
  knowledge/            knowledge md
  connectors/           connector mappings
  schemas/              dashboard and KPI schemas
  dashboards/           dashboard configs
  eval-rules/           evaluation rules
  prompts/              system / scenario prompts
  scenarios/            scenario packs (research)
  profiles/             research profiles (foreign-trade has this)
  src/                  optional native handlers
```

## 清单.yaml

外贸示例：

```yaml
packId: foreign-trade
name: 外贸Industry Pack
version: 1.2.0
industry: foreign-trade
compatibleHermesApi: { min: "0.12.0", max: "4.0.0" }
compatibleRuntimeApi: { min: "0.12.0", max: "4.0.0" }
directories:
  agents: true
  workflows: true
  skills: true
  knowledge: true
  connectors: true
  schemas: true
  dashboards: true
  evalRules: true
  prompts: true
  scenarios: true
directory:
  agents:
    - foreign-trade-tracker
    - lead-qualifier
    - agent-001
    - agent-002
    - agent-003
    - agent-004
    - agent-005
    - agent-006
    - agent-007
    - agent-008
```

## 外贸 (v1.2.0)

位于：Industry Pack装/外贸。

子目录：
1.agents/ - Agent商模板包括foreign-trade-tracker、lead-qualifier、agent-001到agent-008。
2. 工作流/ - 用于询价分类、报价、客户跟进、市场情报的工作流模板。
3. Skills/ - Skill YAML 包括询问级别、开发信函、报价生成、客户资料、项目空间、Agent调度。
4.knowledge/——知识包（markdown）。
5.connectors/——外贸专用Connector图。
6. 概况/ - 研究概况。
7. 场景/ - 场景包。
8.提示/-系统提示。
9. src/ - 本机处理程序（TypeScript）。

## 行业智能-v2 (v2.0.0)

位于：industry-packs/industry-intelligence-v2。

纯粹是声明性的。子目录：
1. Agent人/。
2. 工作流/。
3.技能/。
4.知识/。
5. Connector/。
6. 模式/。
7. 仪表板/。
8. 评估规则/。
9. 提示/。

没有本机处理程序。仅通过清单加载。

## 通过API安装和卸载

1. POST /api/industry-packs (body: `{ packId, confirm: true }`) - 安装包(集合根 + body.packId,需 L3 automation gate 二次确认)。
2. DELETE /api/industry-packs/{packId}/{version} - 卸载指定版本(优雅废弃 `deprecated`,不物理删除)。
3. POST /api/industry-packs/{packId}/{version}/uninstall (body: `{ confirm: true }`) - POST 形式的卸载别名。
4. GET /api/industry-packs - 列出已安装包(支持 `status` / `targetIndustry` / `page` / `pageSize` 过滤)。
5. GET /api/industry-packs/available - 扫描文件系统 `industry-packs/` 目录列出可用包。
6. POST /api/industry-packs/{packId}/activate - 激活已暂停的包(paused → installed)。
7. POST /api/industry-packs/{packId}/deactivate (body: `{ confirm: true }`) - 停用包(installed → paused)。
8. POST /api/industry-packs/{packId}/rollback (body: `{ confirm: true, targetVersion?, confirmationToken? }`) - 回滚到上一版本(高危,需 env `INDUSTRY_PACK_ROLLBACK_TOKEN` 或 `confirm=true` 双轨确认)。
9. GET /api/industry-packs/{packId}/capabilities - 获取包内全部能力(workflows/agents/skills/connectors/dashboards/schemas/evalRules)。

## 外贸发货常用技巧

根据 AGENTS §3.2.1 v3.16.00-dev，捆绑了六种规范的 YAML 技能：
1. 询价等级 - 对入站询价进行评级。
2. dev-letter - 生成开发信。
3. quote-gen - 生成报价单。
4. 客户档案 - 建立或刷新客户档案。
5. 项目空间 - 策划项目空间。
6. Agent调度 - 将入站调度给正确的Agent。