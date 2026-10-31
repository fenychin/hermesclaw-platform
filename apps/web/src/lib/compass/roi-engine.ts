/**
 * 跨国三本账实时精算引擎（套餐 1 / 2）—— 前端纯函数
 *
 * 口径随所选国家/地区动态切换货币与基数：
 * - 省人账：前线人数 × 平均月薪 × 30% 机械工时释放（6+X 追加 8% HR/财务后台释放）
 * - 省钱账：外包与试错基础节省（按国家基数）+ 防爽约挽回（店数 × 国家基数 × 流失率/20）
 *           （6+X 追加财务防跑冒滴漏：店数 × 国家基数）
 * - 抢时账：首响 45-120 分钟 → 黄金 3 分钟内；证据包 ≤3 分钟；拦截退单 60%+
 */

import {
  flattenCompassAnswers,
  type CompassCountry,
  type CompassSubmission,
} from "@orrix/agent-os/event-contracts";
import { COUNTRY_BASELINES } from "./country-industry-const";

const LABOR_RELEASE_RATIO = 0.3;
/** 6+X：HR / 财务后台机械工时额外释放系数 */
const BACK_OFFICE_RELEASE_RATIO = 0.08;
const NOSHOW_BASELINE_PCT = 20;
const MONTHLY_WORK_HOURS = 176;

/** 现场校准因子（痛点答案 → 省钱账乘子；未作答不校准，保持基线口径） */
export interface CalibrationFactor {
  label: string;
  factor: number;
}

export interface CompassRoiSummary {
  country: CompassCountry;
  laborSaved: number;
  moneySaved: number;
  outsourcingSaved: number;
  noShowRecovered: number;
  financeLeakPlugged: number;
  totalSaved: number;
  quarterlySaved: number;
  laborHoursReleased: number;
  responseBeforeLabel: string;
  responseAfterLabel: string;
  interceptionTargetPct: number;
  /** 现场校准因子列表（作用于省钱账；空 = 未校准） */
  calibrationFactors: CalibrationFactor[];
  /** 是否经过现场答案校准 */
  calibrated: boolean;
}

export function computeCompassRoi(
  submission: CompassSubmission,
): CompassRoiSummary {
  const { clientProfile: profile, packageMode, country } = submission;
  const baseline = COUNTRY_BASELINES[country];
  const { branchCount, frontlineStaffCount: staff, avgMonthlySalary: salary, noShowRatePct } = profile;

  // 省人账（6+X 追加 HR/财务后台释放）
  const backOfficeRatio = packageMode === "enterprise_6x" ? BACK_OFFICE_RELEASE_RATIO : 0;
  const laborSaved = Math.round(staff * salary * (LABOR_RELEASE_RATIO + backOfficeRatio));

  // 省钱账
  const outsourcingSaved = baseline.savingsBase.outsourcingMonthly;
  const noShowRecovered = Math.round(
    branchCount *
      baseline.savingsBase.noShowPerBranchMonthly *
      (noShowRatePct / NOSHOW_BASELINE_PCT),
  );
  const financeLeakPlugged =
    packageMode === "enterprise_6x"
      ? branchCount * baseline.savingsBase.financeLeakPerBranchMonthly
      : 0;
  let moneySaved = outsourcingSaved + noShowRecovered + financeLeakPlugged;

  // ── 现场校准：痛点答案 → 省钱账乘子（保守区间 0.9-1.2，UI 标注「含现场校准」）──
  const answers = flattenCompassAnswers(submission);
  const calibrationFactors: CalibrationFactor[] = [];
  const refundHole = Array.isArray(answers["sup-refund-hole"]) ? undefined : answers["sup-refund-hole"];
  if (refundHole === "mass") calibrationFactors.push({ label: "退单黑洞规模大（每月大量）", factor: 1.15 });
  else if (refundHole === "rare") calibrationFactors.push({ label: "退单很少（流程可控）", factor: 0.9 });
  const discountLeak = Array.isArray(answers["sal-discount-leak"]) ? undefined : answers["sal-discount-leak"];
  if (discountLeak === "both") calibrationFactors.push({ label: "乱打折 + 飞单双重失血", factor: 1.1 });
  const blindComp = Array.isArray(answers["sup-blind-compensation"]) ? undefined : answers["sup-blind-compensation"];
  if (blindComp === "often") calibrationFactors.push({ label: "常为息事宁人盲目退赔", factor: 1.08 });
  if (packageMode === "enterprise_6x") {
    const recon = Array.isArray(answers["fin-reconciliation"]) ? undefined : answers["fin-reconciliation"];
    if (recon === "manual_monthly") calibrationFactors.push({ label: "月底人工对账（阴阳账单风险）", factor: 1.08 });
  }
  if (calibrationFactors.length > 0) {
    const combined = Math.min(
      1.25,
      Math.max(0.85, calibrationFactors.reduce((product, f) => product * f.factor, 1)),
    );
    moneySaved = Math.round(moneySaved * combined);
  }

  const totalSaved = laborSaved + moneySaved;

  return {
    country,
    laborSaved,
    moneySaved,
    outsourcingSaved,
    noShowRecovered,
    financeLeakPlugged,
    totalSaved,
    quarterlySaved: totalSaved * 3,
    laborHoursReleased: Math.round(staff * MONTHLY_WORK_HOURS * (LABOR_RELEASE_RATIO + backOfficeRatio)),
    responseBeforeLabel: "45–120 分钟",
    responseAfterLabel: "黄金 3 分钟内",
    interceptionTargetPct: 60,
    calibrationFactors,
    calibrated: calibrationFactors.length > 0,
  };
}
