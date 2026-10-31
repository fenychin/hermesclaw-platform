# ORRIX OS 能力包目录（官方插件 / 行业包）

> 分类原则（B11）：
> - **官方插件（official-plugin）**：ORRIX 官方提供、跨行业通用的能力包，属于「插件系统」；
> - **行业包（industry-pack）**：绑定具体行业垂直，按 **GICS（全球行业分类标准）** 归类。
> 行业包与官方插件共用 Pack Runtime（manifest/operations/schema/签名/控制台），但产品定位与入口不同。

## 1. 官方插件（跨行业 · 归入插件系统）

| 插件 | packId | 功能 | 主要 operations | 使用方法 |
|---|---|---|---|---|
| 内容工厂与营销获客包 | content-factory | 品牌资产 + 内容战役生产（Brief/脚本）+ 外呼获客；35 张业务表 | campaign.list/create/transition、brief.list、script.list | 插件页「官方插件」→ 安装 → 左侧「插件」分组 → 控制台 |
| 行业情报中心包 | industry-intelligence | 行业情报聚合（市场情报、信号、态势快照） | intel.list | 同上 |
| 行业特种作战情报中心 v2.0 | industry-intelligence-v2 | 五板块实时情报（态势/数据流/生态星云/推演/进化），13 能力 / 5 Agent | pack runtime 调用 | 同上 |
| 营销参考模板包 | marketing-reference | 电商视觉参考模板资产（首批 12 + 全量 206 样式） | 资产型（模板） | 同上 |
| 电商效能包 | ecommerce-performance | 跨境电商业效场景内容工厂模板资产 | 资产型（模板） | 同上 |

> 官方插件适用于所有行业的基本套装；具体行业差异通过行业包叠加，而不是 fork 底座。

## 2. 行业包（GICS 行业分类）

| 行业包 | packId | GICS sector | industryGroup | 垂直 | 功能 |
|---|---|---|---|---|---|
| 外贸行业包 | foreign-trade | Industrials（工业） | Trading Companies & Distributors（贸易公司与分销商） | 外贸 | 询盘跟进、报价、汇率、外贸智能体模板 |

### GICS 说明

GICS（Global Industry Classification Standard）由 MSCI/S&P 制定，共 11 个 Sector（能源、原材料、工业、可选消费、日常消费、医疗保健、金融、信息技术、通信服务、公用事业、房地产），Sector 下分 Industry Group / Industry / Sub-Industry。

- 业务垂直（互联网、外贸、教育、金融、医疗…）不是 GICS 的并列层级，而是映射到 GICS Sector/Industry Group：
  - 外贸/批发贸易 → Industrials / Trading Companies & Distributors
  - 互联网平台 → Communication Services 或 Information Technology
  - 金融 → Financials
  - 医疗 → Health Care
  - 教育 → Consumer Discretionary
- 行业包 manifest 建议声明：

```yaml
packType: industry-pack
gics:
  sector: "Industrials"
  sectorName: "工业"
  industryGroup: "Trading Companies & Distributors"
  vertical: "外贸"
```

- 官方插件不写 gics，写 `packType: official-plugin`。

## 3. 安装与使用

1. **安装**：官方插件 → 「插件」页「官方插件」区直接安装/卸载；行业包 → 「行业包」页安装。**两处不交叉**，侧栏「插件」「行业包」均为单一入口，不做展开子菜单。
2. **安装校验**：manifest 签名（Ed25519）+ OS API 兼容区间 + migrationRules + schema 声明。
3. **入口**：安装后在对应管理页（插件 / 行业包）查看状态，点击「控制台」进入通用包控制台。
4. **控制台**：operations 试调用（GET/POST）、schema 表、资产计数、安装与签名健康度。
5. **API**：`/api/pack-runtime/<packId>/<operation>`（manifest operations 白名单，RBAC：GET=VIEWER / POST=MEMBER）。
6. **卸载/回滚**：能力包管理页执行；审计留痕；生产部署需按双轨协议登记。

## 4. 与发行版的关系

发行版可预装官方插件 + 特定行业包；业务 UI 由发行版提供，底座保持行业无关。新增行业时优先新增行业包（GICS 分类），不修改底座。
