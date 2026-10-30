/**
 * 套餐 2（6+X）扩展题库 —— HR Agent（6 题）与财务 Agent（6 题）
 * 各模块 4 个子 Agent：HR（CV秒筛官/AI面试陪练官/排班考勤官/员工政委）、
 * 财务（多渠对账官/佣金精算师/发票报销审计官/现金流预警官）。
 * 客户可见文案 100% 业务语言，属地法规名（雇佣条例/MPF/418 规则）除外。
 */

import type { ModuleId, SurveyQuestion } from "@/lib/diagnosis/types";

/** 6+X 扩展模块 ID（契约分组：hrAgent / financeAgent） */
export const EXTENDED_MODULE_IDS: ModuleId[] = ["hr", "finance"];

export const HR_QUESTIONS: SurveyQuestion[] = [
  {
    id: "hr-cv-screening",
    module: "hr",
    kind: "single",
    core: true,
    title: "CV 秒筛官：多渠道简历（JobsDB / LinkedIn / 直聘平台）如何初筛？",
    subtitle: "AI 自动解析简历、按岗位模型打分排序，招聘组只看头部人选",
    options: [
      { value: "manual", label: "纯人工逐份看", hint: "海量简历消耗招聘人力" },
      { value: "auto_screen", label: "AI 解析 + 硬条件初筛", hint: "学历/经验/技能自动过滤" },
      { value: "auto_rank", label: "AI 打分排序 + 人才库沉淀", hint: "匹配度排名，落选者进人才库" },
    ],
    tip: {
      ask: "「而家请一个前线同事，平均要睇几多份 CV、用几多日？」",
      objection: "我哋请人唔多，唔使系咁先进。",
      rebuttal: "请人少就更不能看走眼——AI 把匹配度排好序，您只面试前 20%，省下的时间用来亲自把好终面关。",
    },
  },
  {
    id: "hr-interview-coach",
    module: "hr",
    kind: "single",
    core: false,
    title: "AI 面试陪练官：新人上岗前如何练兵？",
    subtitle: "用历史真实难缠客户案例做模拟对练，通关后才接待真实客户",
    options: [
      { value: "none", label: "老带新边做边学", hint: "试错成本由真实客户承担" },
      { value: "pilot", label: "重点岗位先上 AI 陪练", hint: "销售/客服岗先试点" },
      { value: "need", label: "全员上岗前 AI 对练通关", hint: "模拟逼单/投诉场景，通关才接客" },
    ],
    tip: {
      ask: "「新仔头一个月，有几多单系攞真客练手练唔台？」",
      objection: "陪练得个讲字，实战先系真。",
      rebuttal: "正因实战珍贵，先要用模拟把低级错误清零——陪练通关的新人，首月成单率高一大截。",
    },
  },
  {
    id: "hr-roster-compliance",
    module: "hr",
    kind: "single",
    core: true,
    title: "排班考勤官：排班、工时与《雇佣条例》核算怎么做？",
    subtitle: "418 规则、强积金（MPF）、有薪年假等法定项目自动核算，杜绝算错",
    options: [
      { value: "excel", label: "Excel 人手排 + 人工核算", hint: "易漏易错，审计心惊" },
      { value: "need_core", label: "系统排班 + 法定项目自动核算", hint: "工时/假期/供款自动对" },
      { value: "need_full", label: "全自动：预测排班 + 合规校验", hint: "按客流预测排班，违规即预警" },
    ],
    tip: {
      ask: "「上次算错周末工資或者假期，係点样发现嘅？补咗几多？」",
      objection: "咁多年都冇出过事。",
      rebuttal: "没出事是因为没查——法定核算写进系统，每次排班自动校验， labour 处上门都不慌。",
    },
  },
  {
    id: "hr-attrition-radar",
    module: "hr",
    kind: "single",
    core: false,
    title: "员工政委：前线离职倾向与团队状态如何掌握？",
    subtitle: "从排班异动、请假模式等信号提前预警，留人于未走之时",
    options: [
      { value: "after_fact", label: "辞职先知", hint: "核心员工说走就走" },
      { value: "manual_late", label: "店长凭感觉观察", hint: "看人准，但覆盖不全" },
      { value: "need", label: "AI 离职信号预警 + 1v1 提醒", hint: "异动打分，提前两周介入" },
    ],
    tip: {
      ask: "「上年走咗几个老手？每走一个，重请同补课使几多？」",
      objection: "呢啲嘢好玄，AI 点测到？",
      rebuttal: "不靠玄学靠信号——请假模式突变、排班回避、绩效连降，这些数据AI天天看，比感觉早两周。",
    },
  },
  {
    id: "hr-employee-qa",
    module: "hr",
    kind: "single",
    core: false,
    title: "员工自助问答：假期/薪筹/福利问题占 HR 多少时间？",
    options: [
      { value: "over_half", label: "超过一半", hint: "HR 沦为问答复读机" },
      { value: "some", label: "三成左右", hint: "偶发但要翻文件" },
      { value: "little", label: "很少", hint: "制度清晰" },
    ],
    tip: {
      ask: "「『下个月有薪假有几多日』呢啲问题，HR 姐姐一日答几多次？」",
      objection: "答下啫，好快嘅。",
      rebuttal: "一次快，一日四十次就唔快——AI 7×24 按公司制度即时答准，HR 姐姐去做真正重要的事。",
    },
  },
  {
    id: "hr-data-isolation",
    module: "hr",
    kind: "single",
    core: false,
    title: "员工数据边界：薪酬与考评数据的可见范围？",
    options: [
      { value: "need", label: "严格分级：店长只见本店，薪酬只见 HR 与老板", hint: "推荐" },
      { value: "loose", label: "管理层互通", hint: "方便但有风险" },
      { value: "chaos", label: "目前无明确边界", hint: "表格满天飞" },
    ],
    tip: {
      ask: "「而家A店店长，睇唔睇到B店同事嘅人工？」",
      objection: "都係自己人。",
      rebuttal: "薪酬透明是隐患不是透明——分级隔离既是属地私隐法规要求，也防内部攀比失和。",
    },
  },
];

export const FINANCE_QUESTIONS: SurveyQuestion[] = [
  {
    id: "fin-reconciliation",
    module: "finance",
    kind: "single",
    core: true,
    title: "多渠对账官：多收款渠道（PayMe / FPS / Stripe / POS / 银行流水）如何对账？",
    subtitle: "每日自动对账、差异自动标红，消灭阴阳账单",
    options: [
      { value: "manual_monthly", label: "月底人工 Excel 对", hint: "差异像大海捞针" },
      { value: "weekly_auto", label: "每周系统初对 + 人工复核", hint: "半自动起步" },
      { value: "daily_auto", label: "每日自动对账 + 差异即时报", hint: "推荐：隔夜差异朝早见" },
    ],
    tip: {
      ask: "「上个月有冇试过收款同系统对唔上？最后点解？追唔追得返？」",
      objection: "我哋数目简单，唔会对错。",
      rebuttal: "数目简单才更要习惯每日对——等月底发现，钱早冻咗喺某个环节；每日对，差一蚊当日就现形。",
    },
  },
  {
    id: "fin-commission",
    module: "finance",
    kind: "single",
    core: true,
    title: "佣金精算师：顾问阶梯提成与耗卡率如何核算？",
    subtitle: "阶梯提成、跨店业绩归属、耗卡率自动计算，月底不再扯皮",
    options: [
      { value: "manual_excel", label: "人工 Excel 计算", hint: "常有争议" },
      { value: "auto_calc", label: "系统自动核算 + 员工自助查询", hint: "规则透明化" },
      { value: "auto_plus_audit", label: "自动核算 + 异常单自动复核", hint: "低毛利单/异常折扣单自动标记" },
    ],
    tip: {
      ask: "「每个月 commission 出咗之后，有几多人嚟同你拗数？」",
      objection: "拗下咪拗下囉，都係咁过。",
      rebuttal: "每次拗数都在消耗信任——规则进系统、每笔可自查，员工信服，老板省心。",
    },
  },
  {
    id: "fin-invoice-audit",
    module: "finance",
    kind: "single",
    core: false,
    title: "发票报销审计官：供应商单据与员工报销如何核验？",
    subtitle: "单据识别入账、重复报销与真伪异常自动拦截",
    options: [
      { value: "manual", label: "人手录入 + 抽查", hint: "慢且漏" },
      { value: "ocr_verify", label: "单据自动识别 + 真伪核验", hint: "号码/金额/抬头自动校验" },
      { value: "ocr_plus_match", label: "识别核验 + 与订单/合同自动匹配", hint: "三单匹配，重复报销现形" },
    ],
    tip: {
      ask: "「上年有冇捉到重复报销或者假单？凭咩捉到？」",
      objection: "我信我啲同事。",
      rebuttal: "信人不碍制度——系统只是帮好人自证清白、让坏单无处藏身，抽查时间省下来做预算。",
    },
  },
  {
    id: "fin-cashflow-guard",
    module: "finance",
    kind: "single",
    core: false,
    title: "现金流预警官：大额异常支出与毛利破线如何处置？",
    options: [
      { value: "month_review", label: "月结先发现", hint: "事后诸葛亮" },
      { value: "alert_forecast", label: "实时预警 + 13 周现金流预测", hint: "提前看到缺口" },
      { value: "freeze_redline", label: "预警 + 红线秒级冻结待审批", hint: "大额异常/毛利破线即冻结" },
    ],
    tip: {
      ask: "「如果琴日有一笔双倍价钱嘅采购，您几耐先会知？」",
      objection: "签咗名先知咪照赔囉。",
      rebuttal: "红线冻结就是让您「签名之前先知道」——异常单触线即停，等您批了才走得过。",
    },
  },
  {
    id: "fin-expense-visibility",
    module: "finance",
    kind: "single",
    core: false,
    title: "成本可见度：各店/各项目成本结构多久看得清一次？",
    options: [
      { value: "quarter", label: "季度盘点", hint: "滞后严重" },
      { value: "monthly", label: "月度报表", hint: "行业常态" },
      { value: "daily", label: "每日成本看板", hint: "老板早报直达" },
    ],
    tip: {
      ask: "「而家边间分店最赚、边个项目蚀住做，您几耐先知一次？」",
      objection: "生意好就唔使日日睇。",
      rebuttal: "生意好更要知道钱从边度嚟——每日看板让赚的加码、蚀的止血，不等月结。",
    },
  },
  {
    id: "fin-approval-matrix-money",
    module: "finance",
    kind: "single",
    core: false,
    title: "资金审批链：付款与报销的审批层级？",
    options: [
      { value: "all_boss", label: "全部老板批", hint: "最安全，老板最攰" },
      { value: "tiered", label: "分级：店长小额、总监中额、老板大额", hint: "推荐：快而不失控" },
      { value: "chaos", label: "无明确层级", hint: "谁在谁签" },
    ],
    tip: {
      ask: "「您上个月批咗几多张单？有冇一张其实唔使您亲自批？」",
      objection: "钱嘢梗係我自己嚟。",
      rebuttal: "分级审批让您只看大额与异常——小额店长批、中额总监批，每一笔照样留痕可查。",
    },
  },
];
