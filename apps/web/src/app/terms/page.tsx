import Link from "next/link"

/** ORRIX OS 底座 · 服务条款占位（B7 品牌/文档批次完善正式文本） */
export default function TermsPage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">服务条款</h1>
      <p className="text-muted-foreground mt-4 text-sm leading-6">
        ORRIX OS 底座以企业私有化部署为主，使用条款由部署方与其用户约定。底座内置的
        审计、审批与自动化等级治理能力用于满足企业合规要求。
      </p>
      <p className="text-muted-foreground mt-4 text-sm leading-6">
        正式服务条款将在品牌与文档批次（B7）中提供，可由部署方替换为自有条款。
      </p>
      <Link href="/" className="text-brand mt-8 inline-block text-sm">
        返回首页
      </Link>
    </main>
  )
}
