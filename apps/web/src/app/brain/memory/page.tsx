"use client";

import { use } from "react";
import { MemoryView } from "../_components/memory-view";

interface MemoryPageProps {
  searchParams: Promise<{ tab?: string; view?: string }>;
}

export default function MemoryPage({ searchParams }: MemoryPageProps) {
  const resolvedSearchParams = use(searchParams);
  const initialTab = (resolvedSearchParams?.tab === "short" || resolvedSearchParams?.tab === "mid" || resolvedSearchParams?.tab === "long")
    ? (resolvedSearchParams.tab as "short" | "mid" | "long")
    : undefined;
  // 深链支持：/brain/memory?view=admin 直达「策略配置」Tab（组件内仍按角色过滤，非管理员回退记忆浏览）
  const initialView = resolvedSearchParams?.view === "admin" ? "admin" as const : undefined;

  return <MemoryView initialTab={initialTab} initialView={initialView} />;
}
