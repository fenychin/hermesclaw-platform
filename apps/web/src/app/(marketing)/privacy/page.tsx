import type { Metadata } from "next"
import { BRAND } from "@/lib/branding"

export const metadata: Metadata = {
  title: `隐私政策 — ${BRAND.product}`,
  description: `${BRAND.product} 隐私政策：了解我们如何收集、使用和保护您的个人信息。`,
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    siteName: BRAND.product,
    title: `隐私政策 — ${BRAND.product}`,
  },
}

export default function PrivacyPage() {
  return (
    <div style={containerStyle}>
      <div style={contentStyle}>
        <h1 style={h1Style}>隐私政策</h1>
        <p style={updateDateStyle}>最后更新日期：2026 年 8 月 11 日</p>

        <section style={sectionStyle}>
          <h2 style={h2Style}>引言</h2>
          <p style={pStyle}>
            本隐私政策适用于 {BRAND.product}（以下简称&quot;我们&quot;或&quot;{BRAND.product}&quot;）通过
            os.acadai.cn 网站及其相关服务（以下统称&quot;本服务&quot;）处理的个人信息。
            {BRAND.product} 是一款面向中小企业的 AI 数字员工操作系统，帮助用户编排
            AI Agent 工作流、管理行业插件、执行自动化任务并追踪执行结果。
          </p>
          <p style={pStyle}>
            我们深知个人信息对您的重要性，将严格遵守适用的数据保护法律法规，
            采取合理必要的安全措施保护您的个人信息。在使用本服务前，请您仔细阅读本隐私政策。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>一、我们收集的信息</h2>

          <h3 style={h3Style}>1.1 您主动提供的信息</h3>
          <p style={pStyle}>
            <strong>账户信息：</strong>当您注册 {BRAND.product} 账户时，我们可能收集您的用户名、电子邮箱地址、
            手机号码及密码等注册所需信息。
          </p>
          <p style={pStyle}>
            <strong>用户输入内容：</strong>您在使用本服务过程中提交的提示词（Prompt）、上传的文件、
            工作流配置、Agent 策略设定、行业插件参数、反馈信息以及对话历史记录。
          </p>
          <p style={pStyle}>
            <strong>联系与支持信息：</strong>当您联系我们的支持团队或提交问题报告时，
            我们可能收集您的联系方式及沟通内容。
          </p>

          <h3 style={h3Style}>1.2 自动收集的信息</h3>
          <p style={pStyle}>
            <strong>设备与网络信息：</strong>设备型号、操作系统版本、IP 地址、设备标识符、
            浏览器类型与语言设置、崩溃日志等。
          </p>
          <p style={pStyle}>
            <strong>使用日志：</strong>您访问的功能模块、执行的工作流类型、API 调用记录、
            以及服务使用情况统计数据。
          </p>
          <p style={pStyle}>
            <strong>Cookie 与类似技术：</strong>我们使用必要的 Cookie 以保障服务安全运行，
            以及可选的统计分析 Cookie 以改进产品体验。您可以随时在浏览器设置中管理 Cookie 偏好。
          </p>

          <h3 style={h3Style}>1.3 从第三方获取的信息</h3>
          <p style={pStyle}>
            当您通过第三方账号（如 Google、GitHub）登录本服务时，我们可能根据该第三方的授权
            获取您的账户标识和基本信息。
          </p>
          <p style={pStyle}>
            当您在本服务中接入第三方连接器（如邮件服务、即时通讯、搜索 API 等）时，
            我们仅作为数据通道传递您配置的请求，不会主动采集您在这些第三方平台中的额外数据。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>二、我们如何使用信息</h2>
          <p style={pStyle}>我们将收集的信息用于以下目的：</p>
          <ul style={ulStyle}>
            <li style={liStyle}><strong>提供与维护服务：</strong>执行 AI Agent 工作流、返回执行结果、管理您的账户与订阅。</li>
            <li style={liStyle}><strong>改进与优化产品：</strong>分析服务使用趋势、训练与优化 AI 模型、提升工作流执行质量。</li>
            <li style={liStyle}><strong>安全保障：</strong>检测与防止欺诈、滥用、安全事件及非法活动，验证用户身份。</li>
            <li style={liStyle}><strong>沟通与通知：</strong>向您发送服务更新、功能变更、安全警报及支持回复。</li>
            <li style={liStyle}><strong>法律合规：</strong>遵守适用的法律法规要求，响应执法机关的合法请求。</li>
          </ul>
          <p style={pStyle}>
            我们不会基于自动化决策（包括用户画像）做出对您产生法律效力或类似重大影响的决定。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>三、信息的分享与披露</h2>
          <p style={pStyle}>
            <strong>服务提供商：</strong>我们可能与受合同约束的第三方服务提供商共享必要的信息，
            以支持我们的服务运行，包括云基础设施、内容分发、数据分析、安全监控等。
            这些提供商仅根据我们的指示处理数据。
          </p>
          <p style={pStyle}>
            <strong>法律要求：</strong>在法律要求、法院命令或政府机关的合法请求下，
            或为保护 {BRAND.product}、用户或公众的权利、财产与安全时，我们可能披露必要的信息。
          </p>
          <p style={pStyle}>
            <strong>业务变更：</strong>如发生合并、收购、资产出售或重组等情形，
            您的信息可能作为交易的一部分被转移，我们将确保接收方遵守本隐私政策的承诺。
          </p>
          <p style={pStyle}>
            未经您的明确同意，我们不会将您的个人信息出售给第三方，也不会出于商业营销目的
            与第三方共享您的个人信息。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>四、AI 处理与数据使用</h2>
          <p style={pStyle}>
            作为 AI 数字员工平台，{BRAND.product} 的核心功能涉及将您的输入（提示词、工作流配置、
            上下文数据）发送至您配置的 AI 模型提供商（如 DeepSeek、GLM、Kimi 等）以生成响应。
          </p>
          <p style={pStyle}>
            您的输入和输出内容将按照以下原则处理：
          </p>
          <ul style={ulStyle}>
            <li style={liStyle}>我们仅在执行您指定的工作流或 Agent 任务时，将必要的数据传递给对应的 AI 模型。</li>
            <li style={liStyle}>您可以在账户设置中选择是否允许将脱敏后的使用数据用于改进我们的服务质量。</li>
            <li style={liStyle}>AI 模型生成的输出不代表 {BRAND.product} 的法律意见、观点或立场。</li>
          </ul>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>五、数据的存储与跨境传输</h2>
          <p style={pStyle}>
            您的个人信息默认存储在中国境内。如因服务需要涉及跨境数据传输，
            我们将依照适用法律采取必要的保障措施，确保您的信息获得同等水平的保护。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>六、数据安全与保留</h2>
          <p style={pStyle}>
            我们采取商业上合理的技术、管理和物理安全措施来保护您的个人信息免遭未经授权的访问、
            使用、修改或披露。但请注意，没有任何互联网传输或电子存储方式是百分之百安全的。
          </p>
          <p style={pStyle}>
            我们仅在提供服务所需、遵守法律义务、解决争议以及执行协议所必需的期限内保留您的个人信息。
            超出保留期限后，我们将删除或匿名化处理相关数据。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>七、您的权利</h2>
          <p style={pStyle}>根据适用的数据保护法律，您可能享有以下权利：</p>
          <ul style={ulStyle}>
            <li style={liStyle}><strong>访问与知情权：</strong>获取我们持有的关于您的个人信息副本。</li>
            <li style={liStyle}><strong>更正权：</strong>要求更正不准确或不完整的个人信息。</li>
            <li style={liStyle}><strong>删除权：</strong>在特定条件下要求删除您的个人信息。</li>
            <li style={liStyle}><strong>限制处理权：</strong>在特定条件下要求限制对您个人信息的处理。</li>
            <li style={liStyle}><strong>数据可携带权：</strong>以结构化、通用格式获取您的数据。</li>
            <li style={liStyle}><strong>撤回同意权：</strong>对于基于同意的处理，您有权随时撤回同意。</li>
          </ul>
          <p style={pStyle}>
            如需行使上述权利，请通过本政策末尾提供的联系方式与我们联系。
            我们将在法律规定的期限内回复您的请求。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>八、儿童隐私</h2>
          <p style={pStyle}>
            本服务不面向未满 18 周岁的未成年人。我们不会在知情的情况下收集未成年人的个人信息。
            如果我们发现无意中收集了未成年人的信息，将采取措施予以删除。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>九、第三方服务</h2>
          <p style={pStyle}>
            本服务可能包含指向第三方服务（如 AI 模型提供商、行业数据源、连接器服务）的链接或集成。
            本隐私政策不适用于这些第三方服务的隐私实践，我们建议您在使用前阅读其各自的隐私政策。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十、政策更新</h2>
          <p style={pStyle}>
            我们可能不时更新本隐私政策。更新后的版本将在本页面发布，并更新&quot;最后更新日期&quot;。
            对于重大变更，我们将通过服务内通知或电子邮件等适当方式提前告知您。
            建议您定期查阅本政策以了解最新内容。
          </p>
        </section>

        <section style={sectionStyle}>
          <h2 style={h2Style}>十一、联系我们</h2>
          <p style={pStyle}>
            如果您对本隐私政策有任何疑问、意见或请求，请通过以下方式联系我们：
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
