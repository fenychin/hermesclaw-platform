"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Rocket, Clapperboard } from "lucide-react";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/growth/outbound", label: "获客工作台", icon: Rocket },
  { href: "/growth/factory", label: "内容工厂", icon: Clapperboard },
];

export default function GrowthLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div>
      <div className="flex items-center gap-1 border-b border-border px-6">
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                "flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm transition-colors",
                active
                  ? "border-brand text-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <tab.icon className="size-4" />
              {tab.label}
            </Link>
          );
        })}
      </div>
      {children}
    </div>
  );
}
