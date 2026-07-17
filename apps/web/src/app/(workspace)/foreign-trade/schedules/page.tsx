import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "定时任务管理" };

export default function ForeignTradeSchedulesPage(): never {
  // /foreign-trade/schedules 已并入 /workspace/automations（CLAUDE.md §3.2 单一真相源）
  redirect("/workspace/automations");
}