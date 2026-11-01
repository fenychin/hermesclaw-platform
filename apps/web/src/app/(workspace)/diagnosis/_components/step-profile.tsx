"use client";

import { Coins, Gauge } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LabeledSlider } from "./labeled-slider";
import { CountryIndustryPicker } from "./country-industry-picker";
import {
  COUNTRY_BASELINES,
  formatMoney,
} from "@/lib/compass/country-industry-const";
import type { CompassClientProfile, CompassCountry } from "@orrix/agent-os/event-contracts";
import { cn } from "@/lib/utils";

const GOAL_OPTIONS: {
  value: NonNullable<CompassClientProfile["coreGoal"]>;
  label: string;
  hint: string;
}[] = [
  { value: "save_labor", label: "A. 省人账", hint: "解放重复问答与后台杂务，释放前线工时" },
  { value: "save_money", label: "B. 省钱账", hint: "砍外包试错 + 防爽约/乱打折/跑冒滴漏失血" },
  { value: "save_time", label: "C. 抢时账", hint: "死守黄金 15 分钟防退单，响应制胜" },
];

interface StepProfileProps {
  profile: CompassClientProfile;
  country: CompassCountry;
  onProfileChange: (patch: Partial<CompassClientProfile>) => void;
  onCountryChange: (country: CompassCountry) => void;
  /** 行业选择回调（工作台据此应用行业痛点预填答案） */
  onIndustryChange?: (industryId: string) => void;
}

/** Step 0：国家/行业锚定 + 企业基线与 90 天唯一目标（货币随国家联动） */
export function StepProfile({ profile, country, onProfileChange, onCountryChange, onIndustryChange }: StepProfileProps) {
  const baseline = COUNTRY_BASELINES[country];
  return (
    <div className="space-y-8">
      {/* 国家 / 行业 */}
      <CountryIndustryPicker
        country={country}
        industryId={profile.industryId}
        onCountryChange={onCountryChange}
        onIndustryChange={(industryId) => {
          onProfileChange({ industryId });
          onIndustryChange?.(industryId);
        }}
      />

      {/* 客户名称 */}
      <div className="space-y-2">
        <Label htmlFor="client-name" className="text-sm font-medium">
          客户名称
        </Label>
        <Input
          id="client-name"
          value={profile.clientName}
          placeholder={`如：${country === "hk" ? "香港悦容医美集团" : country === "us" ? "Bay Area Family Clinic" : country === "uk" ? "Thames Legal LLP" : "深圳精航智造"}`}
          onChange={(e) => onProfileChange({ clientName: e.target.value })}
          className="max-w-md"
        />
      </div>

      {/* 经营规模滑块 */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md border border-border bg-card text-brand">
            <Gauge className="size-4" />
          </span>
          <h3 className="text-sm font-semibold text-foreground">
            经营规模基线（{baseline.flag} {baseline.label} · {baseline.currencySymbol} 口径，拖动即时测算）
          </h3>
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          <LabeledSlider
            label="网点 / 分店数量"
            value={profile.branchCount}
            min={1}
            max={50}
            onChange={(v) => onProfileChange({ branchCount: v })}
            format={(v) => `${v} 家`}
            marks={["1 家", "50 家"]}
          />
          <LabeledSlider
            label="前线顾问 / 客服 / 门店员工人数"
            value={profile.frontlineStaffCount}
            min={1}
            max={200}
            onChange={(v) => onProfileChange({ frontlineStaffCount: v })}
            format={(v) => `${v} 人`}
            marks={["1 人", "200 人"]}
          />
          <LabeledSlider
            label="前线员工平均月薪"
            value={profile.avgMonthlySalary}
            min={baseline.salarySliderMin}
            max={baseline.salarySliderMax}
            step={baseline.salarySliderStep}
            onChange={(v) => onProfileChange({ avgMonthlySalary: v })}
            format={(v) => formatMoney(country, v)}
            marks={[
              formatMoney(country, baseline.salarySliderMin),
              formatMoney(country, baseline.salarySliderMax),
            ]}
            hint={`国家基准：${formatMoney(country, baseline.baselineFrontlineSalary)}`}
          />
          <LabeledSlider
            label="预约「放飞机（No-Show）」或超时流失率预估"
            value={profile.noShowRatePct}
            min={1}
            max={80}
            onChange={(v) => onProfileChange({ noShowRatePct: v })}
            format={(v) => `${v}%`}
            marks={["1%", "80%"]}
            hint="切换行业后自动锚定行业典型流失水位"
          />
        </div>
      </section>

      {/* 90 天唯一核心目标 */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md border border-border bg-card text-brand">
            <Coins className="size-4" />
          </span>
          <h3 className="text-sm font-semibold text-foreground">90 天试点唯一核心目标（三本账选其一）</h3>
        </div>
        <div role="radiogroup" aria-label="核心目标" className="grid gap-2 sm:grid-cols-3">
          {GOAL_OPTIONS.map((option) => {
            const selected = profile.coreGoal === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onProfileChange({ coreGoal: option.value })}
                className={cn(
                  "flex min-h-16 flex-col items-start justify-center gap-1 rounded-lg border px-4 py-3 text-left transition-colors",
                  selected ? "border-brand bg-brand/5 text-foreground" : "border-border bg-card text-foreground hover:bg-accent/50",
                )}
              >
                <span className={cn("text-sm font-medium", selected && "text-brand")}>{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
