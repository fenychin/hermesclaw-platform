import { redirect } from "next/navigation";

/** 素材库已并入项目管理（2026-09-30 重组）：旧路由重定向到对应页签 */
export default function GrowthAssetsPage() {
  redirect("/growth/projects?tab=assets");
}
