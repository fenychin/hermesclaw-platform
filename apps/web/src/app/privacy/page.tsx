import Link from "next/link"

/** ORRIX OS 底座 · 隐私政策占位（B7 品牌/文档批次完善正式文本） */
export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">隐私政策</h1>
      <p className="text-muted-foreground mt-4 text-sm leading-6">
        ORRIX OS 底座默认不收集超出运行所需的数据。企业部署时，数据归属与保留策略由部署方
        依据行业合规要求配置；审计日志与运行记录的保留周期见产品配置。
      </p>
      <p className="text-muted-foreground mt-4 text-sm leading-6">
        正式隐私条款将在品牌与文档批次（B7）中提供，可由部署方替换为自有条款。
      </p>
      <Link href="/" className="text-brand mt-8 inline-block text-sm">
        返回首页
      </Link>
    </main>
  )
}
