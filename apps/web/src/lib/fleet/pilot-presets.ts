/**
 * 标准编队打样定制层（Fleet Pilot Presets）
 *
 * /brain/agents 套餐对齐的延伸（2026-10-19）：标准编队定义（lib/fleet/fleet-blueprint）
 * 是「所有行业通用」的骨架；打样定制层按行业以【诊断罗盘】产出的客户诊断为蓝本，
 * 把场景定制（获客渠道、守护参数、合规红线、外挂声明）落到每个主/子 Agent。
 *
 * 蓝本来源（首个打样）：诊断罗盘样板「香港悦容医美集团 · 🇭🇰 4+X 业务增长标准包」
 *（demo-presets hk-aesthetic / compass 行业字典 hk-medical-aesthetic）：
 *   - clientProfile：5 门店 · 28 前线 · No-Show 25%（旺季 35%） · 核心目标省钱
 *   - guardrails：日内容预算熔断 HK$2,000 / 折扣底线 85 折 / 前线安抚额度 HK$300
 *   - 渠道：IG + 小红书 + WhatsApp Status；合规 strict_medical（医疗广告红线）
 *   - 连接器底账：WhatsApp Business ×1 + 粉丝群 12 个约 4,000 人（PayMe/FPS、Google Cal）
 *
 * 应用规则（fleet-service）：
 *   - deployFleet 时按工作区最新 CompassProposal.industryId 匹配预设注册表；
 *   - 命中则把 sceneTag 追加到描述、canDo/cannotDo 追加场景定制与合规红线、
 *     pluginHooks 并集合并、industryId 落列 —— 全部为 additive 合并，不覆盖标准定义；
 *   - 未命中预设的行业按通用定义部署（零回归）。
 *
 * 纯函数、无 IO：预设内容为业务打样资产，禁止在预设内写代码逻辑。
 */

import type { FleetPluginHook } from "./fleet-blueprint";

/** 单个主/子 Agent 的打样定制 */
export interface FleetPilotAgentCustomization {
  /** 场景锚点（一句话，追加到 Agent 描述尾部，列表页可见） */
  sceneTag: string;
  /** 场景任务（追加到 canDo，含守护参数，可直接测试验证） */
  canDo: string[];
  /** 合规红线（追加到 cannotDo） */
  cannotDo?: string[];
  /** 追加的插件外挂声明（与标准定义 pluginHooks 按 id 去重并集） */
  pluginHooks?: FleetPluginHook[];
}

export interface FleetPilotPreset {
  pilotId: string;
  label: string;
  /** 匹配键：compass 行业字典 ID（= CompassProposal.industryId） */
  industryId: string;
  industryName: string;
  country: string;
  /** 蓝本客户（诊断罗盘样板） */
  clientName: string;
  /** 打样依据说明（审计 contextSnapshot 与部署详情） */
  blueprintNote: string;
  /** 主 Agent 定制：key = fleet-blueprint 主 Agent key */
  mains: Record<string, FleetPilotAgentCustomization>;
  /** 子 Agent 定制：key = fleet-blueprint 子 Agent key */
  subs: Record<string, FleetPilotAgentCustomization>;
}

/** 🇭🇰 香港线下健康医疗连锁打样（蓝本：香港悦容医美集团 4+X 诊断） */
export const HK_MEDICAL_AESTHETIC_PILOT: FleetPilotPreset = {
  pilotId: "hk-medical-aesthetic",
  label: "香港健康医疗连锁 · 医美抗衰打样",
  industryId: "hk-medical-aesthetic",
  industryName: "医学美容与抗衰中心",
  country: "hk",
  clientName: "香港悦容医美集团",
  blueprintNote:
    "以诊断罗盘「香港悦容医美集团 · 4+X」为蓝本：IG/小红书获客矩阵、医疗广告合规、85 折底线 + HK$200 定金锁客、旺季 No-Show 35% 召回、粤语情绪降温 + 盲退证据链、5 门店削峰填谷 + 套票漏损治理（守护参数：日预算熔断 HK$2,000 / 折扣底线 85 折 / 安抚额度 HK$300）",
  mains: {
    marketing: {
      sceneTag: "IG/小红书获客矩阵 · 医疗广告合规",
      canDo: [
        "按「香港悦容医美集团」诊断定制：IG + 小红书 + WhatsApp Status 三渠道内容矩阵，日更选题雷达（皮秒/热玛吉/水光针等爆款示踪）",
        "执行日预算熔断 HK$2,000：当日投放建议超限即冻结并上报主 Agent",
        "医疗广告合规预审：疗效承诺、术前术后对比等违规表述一律拦截并出合规改写稿",
      ],
      cannotDo: [
        "产出任何医疗功效承诺类表述（香港《不良广告(医疗)条例》红线，strict_medical 档）",
      ],
    },
    sales: {
      sceneTag: "定金锁客 + 85 折底线 · No-Show 召回",
      canDo: [
        "按「香港悦容医美集团」诊断定制：疗程报价强制校验 85 折底线，越线自动转店长审批",
        "HK$200 定金锁客流程：WhatsApp 水单核验 + 订单关联，旺季（圣诞/农历年）No-Show 35% 唤醒召回",
        "S/A/B/C 分级后 30 分钟内首响，7×24 顾问跟单不断线",
      ],
      cannotDo: [
        "未经审批向客户承诺超过 85 折底线的折扣、赠送疗程或免单",
      ],
    },
    support: {
      sceneTag: "粤语情绪降温 · 盲退止损证据链",
      canDo: [
        "按「香港悦容医美集团」诊断定制：粤语/英语/普通话三语 3 分钟穿透查单（预约、疗程套票余次、治疗记录）",
        "客诉证据链归档：聊天记录 + 预约凭证 + 消费水单自动打包，堵住口头承诺盲退漏洞（上季度盲退 3 单约 HK$18,000 的教训场景）",
        "情绪降温分级：前线安抚额度 HK$300 内自主执行，超额自动升级店长",
      ],
      cannotDo: [
        "无证据链情况下答应任何退款/赔偿，或超出 HK$300 额度的补偿承诺",
      ],
    },
    ops: {
      sceneTag: "5 门店削峰填谷 · 套票漏损治理",
      canDo: [
        "按「香港悦容医美集团」诊断定制：5 门店治疗室与顾问档期削峰填谷调度，周中空档定向引流对冲 25% No-Show",
        "套票漏损治理周报：未核销、睡眠卡、私单三类漏损分店分项盘点",
        "每日 9:00 老板早报：业绩 / No-Show / 客诉 / 针剂库存 / 漏损预警 + 今日风险清单",
        "销冠顾问话术萃取：从成交记录提炼升单、挽回、约复诊三类可复制话术",
      ],
      cannotDo: [
        "跨门店共享未脱敏客户数据（PDPO 个人资料隐私红线）",
      ],
    },
  },
  subs: {
    "mkt-radar": {
      sceneTag: "医美爆款选题雷达（日更）",
      canDo: ["示踪 IG/小红书医美爆款内容（皮秒、热玛吉、水光针等），日更拆解可复制打法"],
    },
    "mkt-trilingual": {
      sceneTag: "粤语/繁中/英文三语医疗合规改写",
      canDo: ["粤语口语、繁体中文、英文三语内容生产，医疗广告合规词库自动改写"],
    },
    "mkt-distribution": {
      sceneTag: "三渠投放 · 日熔断 HK$2,000",
      canDo: ["IG/小红书/WhatsApp Status 一次生产三渠投放，追踪分渠表现并执行日预算熔断"],
    },
    "mkt-intercept": {
      sceneTag: "同商圈医美广告截流",
      canDo: ["监测同商圈竞品医美投放素材与关键词变化，高意图流量截流建议"],
    },
    "mkt-social-prospect": {
      sceneTag: "IG 互动粉丝 → WhatsApp 私域筛选",
      canDo: ["IG 互动粉丝筛选与私域迁移：WhatsApp Status 引流 + 破冰话术（基于 12 个粉丝群约 4,000 人底账）"],
    },
    "sal-grading": {
      sceneTag: "S 级 30 分钟首响",
      canDo: ["按疗程预算、到店意愿、时间窗三维分级，S 级 30 分钟内首响并回写客户档案"],
    },
    "sal-quote": {
      sceneTag: "疗程组合报价 30 分钟达",
      canDo: ["疗程价目秒查 + 按医生等级/时段生成组合方案，报价 30 分钟内送达客户"],
    },
    "sal-deposit": {
      sceneTag: "HK$200 定金 + PayMe/FPS 水单核验",
      canDo: ["HK$200 定金跟进与 WhatsApp 水单核验，旺季 No-Show 高峰自动唤醒召回"],
      pluginHooks: [
        {
          id: "fleet-pilot-hk-payme",
          name: "PayMe/FPS 到账核验外挂",
          description: "PayMe/FPS 到账播报与订单关联核验（HK$200 定金场景）",
          pluginType: "other",
          autonomyLevel: "approve",
        },
      ],
    },
    "sal-margin": {
      sceneTag: "85 折底线 + 飞单预警",
      canDo: ["报价前 85 折底线自动校验，赠疗程走审批流，顾问乱打折飞单行为预警上报"],
    },
    "sal-customer-profile": {
      sceneTag: "复购画像（PDPO 脱敏）",
      canDo: ["老客复购画像：疗程史、过敏史、消费力分层，回访节奏建议（字段按 PDPO 脱敏）"],
    },
    "sup-lookup": {
      sceneTag: "预约/套票余次 3 分钟查清",
      canDo: ["预约、疗程套票余次、治疗记录一次查清（替代人工回电 20 分钟的旧流程）"],
      pluginHooks: [
        {
          id: "fleet-pilot-hk-gcal",
          name: "Google Cal 预约同步外挂",
          description: "Google Calendar 门店预约档期同步与冲突识别",
          pluginType: "other",
          autonomyLevel: "auto",
        },
      ],
    },
    "sup-cooling": {
      sceneTag: "粤语优先安抚 · HK$300 额度分级",
      canDo: ["粤语优先的安抚话术推荐，前线 HK$300 额度内自主执行、超额升级店长"],
    },
    "sup-evidence": {
      sceneTag: "三凭证打包堵盲退",
      canDo: ["聊天记录 + 预约凭证 + 消费水单三凭证自动归档打包，支撑有据止损"],
    },
    "sup-review": {
      sceneTag: "疗程后 48h 好评黄金窗",
      canDo: ["疗程结束 48 小时内邀约 IG / Google Reviews 好评，合规模板不涉及疗效对比"],
    },
    "sup-smart-reply": {
      sceneTag: "项目咨询草稿 · 人工放行",
      canDo: ["项目咨询、价格、预约改期三类 inquiry 的多语种应答草稿，人工审核后经 WhatsApp 发出"],
    },
    "ops-schedule": {
      sceneTag: "5 店档期统筹 · 周中空档引流",
      canDo: ["5 门店治疗室 + 顾问档期统筹调度，周中空档定向引流对冲 No-Show"],
    },
    "ops-urge": {
      sceneTag: "顾问 → 店长 → 督导三级升级",
      canDo: ["跟进、核销、回访节点超期自动逐级升级催办，堵住拖延漏单"],
    },
    "ops-brief": {
      sceneTag: "9:00 老板早报 · 针剂库存盘点",
      canDo: ["每日 9:00 前送达：业绩 / No-Show / 客诉 / 针剂库存 / 漏损预警 + 今日风险清单"],
    },
    "ops-coach": {
      sceneTag: "升单/挽回/复诊话术库",
      canDo: ["从成交顾问沟通记录提炼升单、挽回、约复诊三类话术并沉淀团队话术库"],
    },
    "ops-fulfill-monitor": {
      sceneTag: "套票履约链路监控",
      canDo: ["疗程套票全链路监控（购买 → 预约 → 治疗 → 核销），断点异常自动预警"],
    },
  },
};

/** 打样预设注册表：按行业 ID 匹配（新增行业打样时在此登记） */
const FLEET_PILOT_PRESETS: FleetPilotPreset[] = [HK_MEDICAL_AESTHETIC_PILOT];

/** 按行业 ID 取打样预设；未登记行业返回 null（按通用标准定义部署） */
export function getPilotPresetForIndustry(industryId?: string | null): FleetPilotPreset | null {
  if (!industryId) return null;
  return FLEET_PILOT_PRESETS.find((p) => p.industryId === industryId) ?? null;
}
