import { redirect } from "next/navigation"

/**
 * ORRIX OS 底座根路由：统一进入通用 Console（工作台）。
 * 未认证访问由 middleware 重定向到 /login。
 */
export default function RootPage() {
  redirect("/dashboard")
}
