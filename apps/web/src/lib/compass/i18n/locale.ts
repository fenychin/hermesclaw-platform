/**
 * 诊断罗盘 · 地区语言体系
 *
 * 国家/地区 → 界面语言自动切换：
 * - HK  → zh-HK 香港粤语繁体（OpenCC 简→港繁 + 领域短语表，对齐《4+X 數碼員工業務深度診斷問卷》HK 版）
 * - CN  → zh-CN 简体（源文本直出）
 * - US  → en-US 美式英语（源文本键字典，i18n/en/dictionary.ts）
 * - UK  → en-GB 英式英语（en-US + 英式拼写覆盖）
 *
 * t(text, country) 全同步：组件渲染零改造（传 zh-CN 源文本即可）。
 */

import * as OpenCC from "opencc-js";
import type { CompassCountry } from "@orrix/agent-os/event-contracts";
import { ZH_HK_PHRASES } from "./zh-hk-phrases";
import { EN_DICTIONARY } from "./en/dictionary";
import { EN_GB_OVERRIDES } from "./en-gb-overrides";

export type CompassAppLocale = "zh-CN" | "zh-HK" | "en-US" | "en-GB";

export function localeForCountry(country: CompassCountry): CompassAppLocale {
  switch (country) {
    case "hk":
      return "zh-HK";
    case "cn":
      return "zh-CN";
    case "us":
      return "en-US";
    case "uk":
      return "en-GB";
  }
}

const toZhHk = OpenCC.Converter({ from: "cn", to: "hk" });

function applyZhHk(text: string): string {
  // 顺序铁律：先 OpenCC 简→港繁，再套粤语短语表。
  // 反过来会让短语产出的已繁字符（如「戶」）被转换器二次 Normalization 回简体。
  const converted = toZhHk(text);
  let out = converted;
  for (const [pattern, replacement] of ZH_HK_PHRASES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function applyEnGb(text: string): string {
  let out = text;
  for (const [pattern, replacement] of EN_GB_OVERRIDES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * 翻译：zh-CN 源文本 → 地区语言。
 * - en 未命中字典时回退 zh-CN 源文本（渐进覆盖，不空白）
 * - dictKey 可选：传入稳定 ID 键（优先于源文本匹配）
 */
export function t(text: string, country: CompassCountry, dictKey?: string): string {
  const locale = localeForCountry(country);
  switch (locale) {
    case "zh-CN":
      return text;
    case "zh-HK":
      return applyZhHk(text);
    case "en-US":
    case "en-GB": {
      const en = (dictKey && EN_DICTIONARY[dictKey]) || EN_DICTIONARY[text] || text;
      return locale === "en-GB" ? applyEnGb(en) : en;
    }
  }
}

/**
 * 翻译或省略：en 地区下未命中字典时返回空串（用于副标题/提示等次级文本，
 * 避免中英混排）；zh 系地区永远返回全文。
 */
export function tOmit(text: string, country: CompassCountry): string {
  const locale = localeForCountry(country);
  if (locale === "en-US" || locale === "en-GB") {
    const en = EN_DICTIONARY[text];
    if (!en) return "";
    return locale === "en-GB" ? applyEnGb(en) : en;
  }
  return t(text, country);
}
