"use client";

import { Building2, Database, Layers } from "lucide-react";
import { PACKAGE_DEFINITIONS } from "@/lib/compass/country-industry-const";
import type { CompassCountry, CompassPackageMode } from "@orrix/agent-os/event-contracts";
import { t } from "@/lib/compass/i18n/locale";
import { cn } from "@/lib/utils";

const PACKAGE_ICONS: Record<CompassPackageMode, typeof Layers> = {
  growth_4x: Layers,
  enterprise_6x: Building2,
  knowledge_infra: Database,
};

interface PackageSwitcherProps {
  value: CompassPackageMode;
  country: CompassCountry;
  onChange: (mode: CompassPackageMode) => void;
}

/** 三大套餐模式切换器（4+X / 6+X / 知识库基建） */
export function PackageSwitcher({ value, country, onChange }: PackageSwitcherProps) {
  return (
    <div role="radiogroup" aria-label="诊断套餐" className="grid gap-2 md:grid-cols-3">
      {PACKAGE_DEFINITIONS.map((pkg, idx) => {
        const active = value === pkg.id;
        const Icon = PACKAGE_ICONS[pkg.id];
        return (
          <button
            key={pkg.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(pkg.id)}
            className={cn(
              "flex min-h-20 flex-col items-start gap-1 rounded-lg border px-4 py-3 text-left transition-colors",
              active ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
            )}
          >
            <span className="flex w-full items-center gap-2">
              <Icon className={cn("size-4 shrink-0", active ? "text-brand" : "text-muted-foreground")} />
              <span className={cn("text-sm font-semibold", active ? "text-brand" : "text-foreground")}>
                {t(`套餐 ${idx + 1}`, country)} · {t(pkg.name, country)}
              </span>
            </span>
            <span className="text-[11px] font-medium text-muted-foreground">{t(pkg.tagline, country)}</span>
            <span className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
              {t(pkg.description, country)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
