import { withRBAC } from "@/lib/server/api-handler"
import { getMetricsImportTemplate } from "@/lib/server/content-factory/metrics-service"

/** CSV 列模板（注入 4：文档化契约，UI 下载与 M5 报告引用） */
export const GET = withRBAC(async () => {
  const data = getMetricsImportTemplate()
  return Response.json({ success: true, data })
}, "VIEWER")
