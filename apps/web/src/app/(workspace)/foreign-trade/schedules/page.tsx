import type { Metadata } from "next";
import { SchedulesPageClient } from "./page-client";

export const metadata: Metadata = { title: "定时任务管理" };

export default function SchedulesPage() {
  return <SchedulesPageClient />;
}