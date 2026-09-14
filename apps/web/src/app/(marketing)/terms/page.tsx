import type { Metadata } from "next"
import { BRAND } from "@/lib/branding"

export const metadata: Metadata = {
  title: `服务条款 — ${BRAND.product}`,
  description: `${BRAND.product} 服务条款：使用 ORRIX AI 数字员工操作系统的规则与约定。`,
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    siteName: BRAND.product,
    title: `服务条款 — ${BRAND.product}`,
  },
}

export default function TermsPage() {
  return (
    <div style={containerStyle}>
      <div style={contentStyle}>
        <h1 style={h1Style}>服务条款</h1>
        <p style={updateDateStyle}>最后更新日期：2026 年 8 月 11 日</p>

        <section style={sectionStyle}>
          <h2 style={h2Style}>一、服务说明</h2>
          <p style={pStyle}>
            {BRAND.product}（以下简称&quot;本服务&quot;或&quot;我们&quot;）是一款面向中小企业的 AI 数字员工操作系统。
            本服务通过 os.acadai.cn 网站提供，功能包括但不限于：AI Agent 工作流编排与执行、
            行业插件（Industry Pack）管理、多模型路由、多层记忆协同、治理审批流程、
            连接器集成以及执行审计追踪。
          </p>
          <p style={pStyle}>
            本服务基于大型语言模型（LLM）等 AI 技术构建。您通过本服务提交输入（提示词、工作流配置、
            上下文数据、连接器参数等），本服务将依据您的配置生成输出（任务执行结果、决策建议、
            代码片段、文本文档等）。
          </p>
          <p style={pStyle}>
            我们保留在不影响已承诺核心功能的前提下，新增、升级、调整、暂停或终止部分功能的权利。
            重大变更将提前通过服务内通知或电子邮件告知。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>二、账户注册与管理</h2>
          <p style={pStyle}>
            本服务仅供年满 18 周岁或所在司法管辖区法律规定的最低签约年龄以上的自然人及合法成立的实体使用。
          </p>
          <p style={pStyle}>
            注册时，您必须提供真实、准确、完整的信息，并及时更新以保持其有效性。
            您对自身账户下的所有活动负责，应妥善保管账户凭据，不得将账户转让、出借或出租给他人。
          </p>
          <p style={pStyle}>
            禁止恶意注册、批量注册或以虚假身份注册账户。
            如发现未经授权使用您账户的情况，请立即通知我们。
          </p>
          <p style={pStyle}>
            您可随时申请注销账户。注销后，我们将按照隐私政策的规定处理您的数据，
            但对于注销前已发生的违约行为，我们保留追究的权利。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>三、使用规范与限制</h2>
          <p style={pStyle}>我们授予您一项可撤销、非排他、不可转让的有限使用权。使用本服务时，您不得：</p>

          <h3 style={h3Style}>3.1 禁止发布的内容</h3>
          <ul style={ulStyle}>
            <li style={liStyle}>仇恨言论、诽谤、辱骂、骚扰、歧视性内容；</li>
            <li style={liStyle}>淫秽色情、暴力极端、恐怖主义相关或危害未成年人身心健康的内容；</li>
            <li style={liStyle}>未经授权而冒充他人（包括公众人物），或以虚假陈述误导他人对内容来源的判断；</li>
            <li style={liStyle}>侵犯他人知识产权、商业秘密、隐私权、名誉权等合法权益的内容；</li>
            <li style={liStyle}>违法犯罪的教唆、实现手段说明或相关工具传播。</li>
          </ul>

          <h3 style={h3Style}>3.2 禁止的行为</h3>
          <ul style={ulStyle}>
            <li style={liStyle}>对服务进行网络攻击、植入恶意代码、未经授权的漏洞扫描或渗透测试；</li>
            <li style={liStyle}>逆向工程、反编译、提取模型参数或试图绕过服务的安全机制；</li>
            <li style={liStyle}>使用自动化方式（爬虫、脚本等）大规模抓取或复制服务内容；</li>
            <li style={liStyle}>干扰或破坏服务的正常运行，包括发起超出合理使用范围的请求；</li>
            <li style={liStyle}>将本服务用于任何违反适用法律法规的用途。</li>
          </ul>

          <h3 style={h3Style}>3.3 合理使用</h3>
          <p style={pStyle}>
            我们保留对超出正常使用范围的账户采取限制措施的权利，包括但不限于：
            API 调用频率限制、并发工作流数量限制、存储配额限制。
            如您的使用需求超出标准范围，请联系我们获取企业级方案。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>四、知识产权</h2>

          <h3 style={h3Style}>4.1 平台知识产权</h3>
          <p style={pStyle}>
            {BRAND.product} 的软件、模型、代码、界面设计、文本、图形、商标、Logo、
            域名等均受知识产权法律保护，归我们或我们的许可方所有。
            未经明确授权，您不得以任何方式使用 {BRAND.product} 的品牌标识、商标或域名，
            亦不得注册与 {BRAND.product} 相似或容易混淆的商标、域名或社交媒体账号。
          </p>

          <h3 style={h3Style}>4.2 用户内容</h3>
          <p style={pStyle}>
            您保留对所提交输入内容（提示词、工作流配置、上传文件等）的知识产权。
            您授予我们在提供服务所必需的范围内使用、处理及存储这些内容的非独占许可。
          </p>
          <p style={pStyle}>
            由 AI 根据您的输入生成的输出内容，其权利在适用法律允许的范围内归属于您。
            但请注意，AI 生成的输出可能不具有唯一性——相同的输入配置可能产生相似的输出给其他用户。
          </p>

          <h3 style={h3Style}>4.3 行业插件知识产权</h3>
          <p style={pStyle}>
            {BRAND.product} 平台上的行业插件（Industry Pack）可能包含第三方提供的知识库、
            工作流模板或连接器。其知识产权归属适用各行业插件的独立许可条款。
            用户在安装与使用行业插件前应自行审查其许可条件。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>五、AI 生成内容的特别约定</h2>
          <p style={pStyle}>
            本服务的核心价值在于通过 AI Agent 自动化执行工作流并提供决策辅助。
            您理解并同意以下关于 AI 生成内容的特别约定：
          </p>
          <ul style={ulStyle}>
            <li style={liStyle}>
              <strong>非专业建议：</strong>AI 生成的输出（包括工作流执行结果、决策建议、分析报告等）
              不构成法律、医疗、金融、税务等专业领域的建议。在据此做出重要商业决策前，
              您应进行独立的人工审核与验证。
            </li>
            <li style={liStyle}>
              <strong>准确性与事实核查：</strong>尽管我们持续优化模型与工作流质量，
              AI 输出仍可能包含错误、遗漏或过时信息。您有责任对关键输出进行事实核查。
            </li>
            <li style={liStyle}>
              <strong>公开发布 AI 内容：</strong>如您将本服务生成的 AI 内容公开发布或分享，
              应自行核实内容的准确性，以适当方式标注其 AI 生成属性，并确保不违反本条款第三条的内容限制。
            </li>
            <li style={liStyle}>
              <strong>自动化决策：</strong>本服务提供的 Agent 自动化能力旨在辅助而非替代人类判断。
              对于可能对个人权益产生重大影响的决策（如信贷、雇佣、住房等），
              必须经过人类审核与确认，由此产生的责任由使用方自行承担。
            </li>
          </ul>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>六、第三方服务与连接器</h2>
          <p style={pStyle}>
            本服务支持通过连接器（Connector）与第三方服务（如邮件系统、即时通讯工具、
            搜索引擎、AI 模型 API 等）集成。您自行负责获取与维护使用这些第三方服务所需的
            账户、凭证和授权。
          </p>
          <p style={pStyle}>
            我们对第三方服务的可用性、安全性、准确性或内容不承担任何责任。
            您与第三方服务之间的争议应直接与相关第三方解决，但我们在合理范围内可提供必要的协助。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>七、付费服务</h2>
          <p style={pStyle}>
            本服务的部分功能可能需付费使用。具体定价方案、计费周期、退款政策将在订购页面明确展示。
            费用一旦产生，除法律规定或订购页面明确承诺的情形外，原则上不予退还。
          </p>
          <p style={pStyle}>
            我们保留根据市场情况和成本变化调整定价的权利，调整前将提前通知现有付费用户。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>八、免责声明与责任限制</h2>
          <p style={pStyle}>
            本服务按&quot;现状&quot;和&quot;可提供&quot;的基础提供，在法律允许的最大范围内，
            我们不做出任何明示或默示的保证，包括但不限于对服务不中断、无错误、
            结果准确可靠或满足特定用途需求的保证。
          </p>
          <p style={pStyle}>
            在适用法律允许的范围内，对于因使用或无法使用本服务而产生的任何间接、
            附带、特殊、惩罚性或结果性损害，我们不承担责任。我们的累计赔偿责任总额，
            不超过产生索赔的服务在索赔发生前 12 个月内您实际支付的费用金额。
          </p>
          <p style={pStyle}>
            上述责任限制不适用于因我们故意或重大过失造成的人身伤害，也不影响
            适用法律赋予您的不可通过协议排除的消费者权益。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>九、赔偿</h2>
          <p style={pStyle}>
            您同意赔偿并使我们免受因以下原因导致的任何第三方索赔、损失或费用
            （包括合理的律师费）：
          </p>
          <ul style={ulStyle}>
            <li style={liStyle}>您违反本服务条款的行为；</li>
            <li style={liStyle}>您使用本服务进行的任何违法或侵权行为；</li>
            <li style={liStyle}>您提交的内容侵犯第三方合法权益。</li>
          </ul>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十、服务变更、暂停与终止</h2>
          <p style={pStyle}>
            对于违反本条款的用户，我们有权根据违规的严重程度采取相应措施，
            包括但不限于：发出警告、限制功能使用、暂停账户、永久关闭账户，
            并保留相关记录以配合法律程序。
          </p>
          <p style={pStyle}>
            账户终止后，您在终止前已经产生的义务仍然有效。我们将按照隐私政策
            和适用法律的要求处理您的数据。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十一、适用法律与争议解决</h2>
          <p style={pStyle}>
            本条款的订立、执行、解释及争议解决，适用中华人民共和国法律（为本条款之目的，
            不包括香港特别行政区、澳门特别行政区和台湾地区的法律）。
          </p>
          <p style={pStyle}>
            因本条款产生的任何争议，双方应首先通过友好协商解决。
            协商不成的，任何一方均有权将争议提交至有管辖权的人民法院诉讼解决。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十二、条款更新</h2>
          <p style={pStyle}>
            我们保留不时修订本服务条款的权利。更新后的条款将在本页面发布，
            并更新页面顶部的&quot;最后更新日期&quot;。重大修订将通过服务内通知或
            电子邮件提前告知您。
          </p>
          <p style={pStyle}>
            您在条款更新后继续使用本服务，视为您同意接受修订后的条款。
            如您不同意更新后的条款，应停止使用本服务并注销账户。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十三、联系我们</h2>
          <p style={pStyle}>
            如果您对本服务条款有任何疑问、意见或投诉，请通过以下方式联系我们：
          </p>
          <p style={{ ...pStyle, marginTop: 12 }}>
            电子邮箱：<a href="mailto:support@acadai.cn" style={linkStyle}>support@acadai.cn</a>
          </p>
        </section>
      </div>
    </div>
  )
}

/* ========== Styles ========== */

const containerStyle: React.CSSProperties = {
  maxWidth: 860,
  margin: "0 auto",
  padding: "80px 24px 64px",
}

const contentStyle: React.CSSProperties = {
  color: "var(--foreground)",
  lineHeight: 1.8,
}

const h1Style: React.CSSProperties = {
  fontSize: "2rem",
  fontWeight: 800,
  color: "var(--foreground)",
  marginBottom: 8,
}

const updateDateStyle: React.CSSProperties = {
  fontSize: "0.85rem",
  color: "var(--muted-foreground)",
  marginBottom: 48,
}

const sectionStyle: React.CSSProperties = {
  marginBottom: 40,
}

const h2Style: React.CSSProperties = {
  fontSize: "1.25rem",
  fontWeight: 700,
  color: "var(--foreground)",
  marginBottom: 16,
  paddingBottom: 8,
  borderBottom: "1px solid rgba(255,255,255,0.08)",
}

const h3Style: React.CSSProperties = {
  fontSize: "1rem",
  fontWeight: 600,
  color: "var(--foreground)",
  marginTop: 20,
  marginBottom: 10,
}

const pStyle: React.CSSProperties = {
  fontSize: "0.925rem",
  color: "var(--muted-foreground)",
  marginBottom: 12,
}

const ulStyle: React.CSSProperties = {
  paddingLeft: 24,
  marginBottom: 12,
}

const liStyle: React.CSSProperties = {
  fontSize: "0.925rem",
  color: "var(--muted-foreground)",
  marginBottom: 8,
  listStyle: "disc",
}

const linkStyle: React.CSSProperties = {
  color: "var(--brand)",
  textDecoration: "none",
}
