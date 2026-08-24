# 08 - Industry Pack SDK 和服务器端加载程序

Industry Pack不是放入存储库中的业务代码；它们是带有清单的可插入捆绑包。 SDK 包处理加载和验证。服务器端加载程序协调安装、能力注册和审计。

来源：packages/agent-os/src/sdk、apps/web/src/lib/server/industry-pack-loader.ts。

> 归档说明：该 SDK 包已并入 @orrix/agent-os 伞包（Phase 5），现为 SDK 子模块。

## SDK边界（包）

来自packages/agent-os/src/sdk/index.ts中的索引注释：

>- 仅加载和验证Industry Pack资产（清单、工作流、技能、仪表板、评估规则、提示）。
>- 与文件系统和 `@orrix/agent-os/event-contracts` 对话。不导入内部服务器代码。
>- 加载由 Zod 严格验证控制；无效资产在持久化之前会被拒绝。

## SDK 公共导出

- loadIndustryManifest(packId) - 读取并验证manifest.yaml。
- getCachedManifest(packId)、setCachedManifest(...)、clearManifestCache()。
- listIndustryWorkflows(packId)、loadIndustryWorkflows(packId)、loadIndustryWorkflowDag(packId、workflowId)、loadIndustryWorkflowSteps(packId、workflowId)、loadIndustryWorkflow(packId、workflowId)。
- loadIndustryAgents、loadIndustrySkills、loadIndustrySchemas、loadIndustryEvalRules、loadIndustryConnectors、loadIndustryDashboards。
- loadIndustryPrompt(packId,promptKey) - 运行时提示加载器。
- 加载IndustryResearchProfiles，清除ResearchProfileCache。
- 加载IndustryDashboardConfig。
- validateIndustryPackCompatibility(manifest) - semver 兼容性检查。
- configureIndustryPackLoader({...}) 用于测试时注入路径。

## 架构文件

- src/schemas.ts - Agent模板、工作流模板、技能包、仪表板模式的规范 Zod。
- src/manifest-compiler.ts - 将原始 YAML 清单转换为强类型 `IndustryPackManifest`。
- src/ritic-action-registry.ts - 声明每个Industry Pack的“关键操作”。
- src/output-extractors.ts - 输出的类型提取器。
- src/skill-validator.ts - 技能定义验证器。
- src/scenario-pack-loader.ts - 场景包子加载器。
- src/legacy-mapper.ts - 旧包形状的兼容性映射器。

## 服务器端加载器

来源：apps/web/src/lib/server/industry-pack-loader.ts（55KB，最大的非 prisma 模块）。

顶层常量：

- MAX_DEPENDENCY_DEPTH = 5（防止依赖循环）。
- INSTALLATION_TIMEOUT_MS = 5 分钟。

错误类型：

- PackManifestInvalidError（packId，错误[]）。
- PackAlreadyInstalledError（packId，版本）。
- PackDependencyNotMetError（packId、dependencyPackId、requiredVersion）。
- PackInstallationNotFoundError（packId，版本？）。
- PackCoreVersionIn兼容错误（packId、systemVersion、requiredVersion）。

### 安装流程1. 验证清单：非空 ID、版本上的 semver、无重复的功能 ID、无自循环依赖项。
2. 使用 MAX_DEPENDENCY_DEPTH = 5 深度优先解决依赖关系。
3. 将敏感配置键（密码、秘密、密钥）清理到 env:PLACEHOLDER 中。
4. 插入或更新组件行。
5、通过`registerCapability(...)`注册各个能力；现有注册将被跳过（幂等）。
6. 将 IndustryPackInstallation 状态更新为已安装。
7. 如果注册过程中发生任何失败，请对已注册的功能调用 `deprecateCapability`（优雅`deprecated`，无物理删除）。

### 卸载流程

优雅`deprecated`：所有能力均转为 `deprecated`，IndustryPackInstallation 状态会转为已卸载。没有技能/工作流/Connector 记录被物理删除（AGENTS §3.5 节）。

### 健康聚合

聚合来自 CapabilityRegistry 的 24 小时使用指标，以生成每个包的运行状况摘要。

### 审计行动

- 包.安装.开始
- 包安装
- 包安装失败
- 包.卸载

## 能力版本控制

功能ID遵循capabilityType +冒号+registryType（例如Connector：电子邮件，技能：查询等级）。版本遵循严格的 semver X.Y.Z。

parseSemver和compareSemver在apps/web/src/lib/server/utils/semver中实现。

## Industry Pack布局（典型）

```
industry-packs/<pack-id>/
  manifest.yaml        required, defines pack metadata
  agents/              agent templates
  workflows/           workflow templates
  skills/              skill definitions (yaml)
  knowledge/           knowledge packs (markdown)
  connectors/          connector mappings
  schemas/             dashboard and KPI schemas
  dashboards/          dashboard configs
  eval-rules/          evaluation rule definitions
  prompts/             scenario / system prompts
  scenarios/           scenario packs
  profiles/            research profiles (foreign-trade uses this)
  src/                 optional, native handler sources (foreign-trade has this)
```

真实包：

- industry-packs/foreign-trade/ - 外贸行业（v1.2.0）。包括处理程序。
- industry-packs/industry-intelligence-v2/ - 纯声明性行业情报包。

请参阅 16-industry-packs.md 了解每个包附带的内容。