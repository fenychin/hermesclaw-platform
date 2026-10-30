/**
 * 诊断罗盘行业业态 → 行业包亲和解析（P1-8，2026-10-29 审查修复批次）
 *
 * 职责：把项目上的行业业态 ID（lib/compass/country-industry-const.ts 字典，如
 * hk-foreign-trade / cn-medical-aesthetic）解析为应加载人格 prompt 的行业包 ID。
 *
 * UIRR 结论（§12.7）：复用既有 compass 常量层字典与 industry-pack-loader 的
 * loadIndustryPrompt(packId, key) 通道，不新建第三套行业枚举（§12.2.3 红线）。
 *
 * 解析规则：
 * 1. 命中亲和表 → 返回对应包（前提：loadIndustryPrompt 对未安装包返回 null，安全降级）；
 * 2. 未命中 → 返回 null，调用方回退到 workspace 最新安装包（既有行为，多包 workspace 不劣化）。
 */

/** 诊断罗盘业态关键词 → 行业包亲和表（按业态 id 子串匹配，小写） */
const INDUSTRY_PACK_AFFINITY: ReadonlyArray<{ packId: string; patterns: RegExp[] }> = [
  {
    // 外贸包（industry-packs/foreign-trade）：跨境贸易/进出口/物流仓配/工业品出口
    packId: "foreign-trade",
    patterns: [
      /foreign-trade/,
      /b2b-industrial-trade/,
      /trade-ecommerce/,
      /logistics-crossborder/,
      /logistics-transport/,
    ],
  },
  {
    // 电商运营性能包：零售电商/直播带货/本地零售
    packId: "ecommerce-performance",
    patterns: [/ecommerce/, /livestream/, /retail/],
  },
  {
    // 营销参照包：数字营销/MCN/文创媒体
    packId: "marketing-reference",
    patterns: [/marketing-mcn/, /content-mcn/, /creative-media/],
  },
];

/**
 * 解析项目行业对应的行业包。
 * @param industryId 项目 industryId（诊断罗盘业态 ID；空 = 暂不分类）
 * @param fallbackPackId workspace 当前安装包（解析不命中时的回退）
 */
export function resolvePackIdForIndustry(
  industryId: string | null | undefined,
  fallbackPackId: string | null | undefined,
): string | null {
  if (!industryId) return fallbackPackId ?? null;
  const id = industryId.toLowerCase();
  for (const rule of INDUSTRY_PACK_AFFINITY) {
    if (rule.patterns.some((p) => p.test(id))) return rule.packId;
  }
  return fallbackPackId ?? null;
}
