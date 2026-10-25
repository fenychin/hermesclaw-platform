import { redirect } from "next/navigation";

/**
 * `/settings/custom-survey` 兼容入口 —— 诊断罗盘工作台的正式路由为 `/diagnosis`
 * （左侧栏「诊断罗盘」入口）。此处重定向以兼容历史路径引用。
 */
export default function CustomSurveyRedirectPage() {
  redirect("/diagnosis");
}
