"use client";

import { Globe2 } from "lucide-react";
import {
  COUNTRY_BASELINES,
  findIndustry,
  industriesForCountry,
} from "@/lib/compass/country-industry-const";
import { getGicsForIndustry } from "@/lib/compass/gics";
import type { CompassCountry } from "@orrix/agent-os/event-contracts";
import { t } from "@/lib/compass/i18n/locale";
import { cn } from "@/lib/utils";

interface CountryIndustryPickerProps {
  country: CompassCountry;
  industryId: string;
  onCountryChange: (country: CompassCountry) => void;
  onIndustryChange: (industryId: string) => void;
}

/** 国家/地区选择（四国边界基线卡）+ 行业业态网格（香港 Top 20 / 其他 Top 10） */
export function CountryIndustryPicker({
  country,
  industryId,
  onCountryChange,
  onIndustryChange,
}: CountryIndustryPickerProps) {
  const baseline = COUNTRY_BASELINES[country];
  const industries = industriesForCountry(country);
  const selectedIndustry = findIndustry(country, industryId);
  const selectedGics = selectedIndustry ? getGicsForIndustry(selectedIndustry.id) : null;

  return (
    <div className="space-y-5">
      {/* 国家选择 */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Globe2 className="size-3.5 text-brand" />
          <h4 className="text-sm font-semibold text-foreground">国家 / 地区（切换货币、用工成本与合规基线）</h4>
        </div>
        <div role="radiogroup" aria-label="国家或地区" className="grid grid-cols-2 gap-2 xl:grid-cols-4">
          {Object.values(COUNTRY_BASELINES).map((b) => {
            const active = b.country === country;
            return (
              <button
                key={b.country}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onCountryChange(b.country)}
                className={cn(
                  "flex min-h-20 flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                  active ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span className="text-base leading-none">{b.flag}</span>
                  <span className={cn("text-sm font-semibold", active ? "text-brand" : "text-foreground")}>
                    {b.label}
                  </span>
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {b.currencySymbol} {b.baselineFrontlineSalary.toLocaleString("en-US")}/月基准
                </span>
                <span className="text-[11px] text-muted-foreground">
                  服务业 {b.sectorShares[0]?.sharePct}% · {b.paymentMethods[0]}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 行业选择 */}
      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold text-foreground">
            细分行业业态{country === "hk" ? "（香港 Top 20）" : `（${baseline.label} Top 10）`}
          </h4>
          <span className="text-[11px] text-muted-foreground">选择后自动锚定行业痛点并预填诊断答案</span>
        </div>
        <div
          role="listbox"
          aria-label="行业业态"
          className="grid max-h-64 grid-cols-2 gap-1.5 overflow-y-auto pr-1 xl:grid-cols-3"
        >
          {industries.map((industry) => {
            const active = industry.id === industryId;
            return (
              <button
                key={industry.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => onIndustryChange(active ? "" : industry.id)}
                className={cn(
                  "flex min-h-12 flex-col justify-center gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                  active ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
                )}
              >
                <span className="flex items-start justify-between gap-1.5">
                  <span className={cn("text-xs font-medium leading-snug", active ? "text-brand" : "text-foreground")}>
                    {t(industry.name, country)}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1 py-0.5 text-[10px] font-semibold tabular-nums",
                      active ? "bg-brand/15 text-brand" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {industry.sharePct}%
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        {selectedIndustry && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2">
            {selectedGics && (
              <span className="rounded-full border border-brand/30 bg-brand/5 px-2 py-0.5 text-[11px] text-brand">
                GICS：{selectedGics.sectorName} / {selectedGics.industryGroup}
              </span>
            )}
            <span className="text-[11px] font-medium text-foreground">行业痛点锚点：</span>
            {selectedIndustry.painPoints.map((pain) => (
              <span
                key={pain}
                className="rounded-full border border-warning/40 bg-background px-2 py-0.5 text-[11px] text-warning"
              >
                {t(pain, country)}
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
