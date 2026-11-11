/**
 * 配置体检发现的问题分类（PR-2）
 *
 * 目的：把「工作区管理员自己能修」与「需要底座迭代才能修」分开。
 * 只有后者自动回流到意见反馈，避免把用户配置问题灌进产品缺陷池。
 *
 * 判定原则（保守，宁可少报）：
 * - 只有**平台侧流水线/流程失败**才判为 base-system；
 * - 用户可自行调整的（策略越界、连接器未连、技能缺正文、绑定待审）一律 user-config；
 * - 探针自身异常（probeError）单独在 autofile 中处理（说明体检链路有 bug）。
 */
import { ConfigFaultCode } from "./fault-codes";
import type { ConfigFinding } from "./types";

/**
 * 底座系统类故障码白名单。
 *
 * 新增条目必须同时说明「为什么管理员无法自行修复」，否则不应进入本集合。
 */
export const BASE_SYSTEM_FAULT_CODES: ReadonlySet<string> = new Set([
  // 知识资产长时间卡在 scanning/parsed：索引流水线未推进，属平台处理链路问题
  ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK,
  // 行业包安装失败：涉及清单解析/依赖解析/能力注册，属安装流水线问题
  ConfigFaultCode.PACK_INSTALL_FAILED,
]);

export type FindingOrigin = "base-system" | "user-config";

export function classifyFinding(finding: ConfigFinding): FindingOrigin {
  return BASE_SYSTEM_FAULT_CODES.has(finding.faultCode) ? "base-system" : "user-config";
}

/** 只保留需要回流到产品缺陷池的发现（同一次诊断内按 faultCode 去重） */
export function selectBaseSystemFindings(findings: readonly ConfigFinding[]): ConfigFinding[] {
  const seen = new Set<string>();
  const selected: ConfigFinding[] = [];
  for (const finding of findings) {
    if (classifyFinding(finding) !== "base-system") continue;
    if (seen.has(finding.faultCode)) continue;
    seen.add(finding.faultCode);
    selected.push(finding);
  }
  return selected;
}
