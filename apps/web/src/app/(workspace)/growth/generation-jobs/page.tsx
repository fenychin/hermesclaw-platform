import { redirect } from "next/navigation";

/** 生成队列已并入项目管理（2026-09-30 重组）：旧路由重定向到对应页签 */
export default function GrowthGenerationJobsPage() {
  redirect("/growth/projects?tab=jobs");
}
