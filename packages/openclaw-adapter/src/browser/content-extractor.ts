/**
 * Content Extractor — HTML 主内容提取（SEARCH-V3-#C2 L0 质量层）
 *
 * 三域归属：OpenClaw Execution Runtime（执行层内容处理）
 *
 * 提取策略：
 * 1. 优先 <article> / <main> / [role="main"] 语义区域
 * 2. 退化到 <body> 但移除导航/页脚/脚本/样式/广告
 * 3. 删除 script/style/nav/header/footer/aside/noscript/iframe
 * 4. 移除重复模板区块（cookie banner、subscribe popup 等）
 * 5. 保留段落文本 + 链接文本 + 标题层级
 *
 * 不依赖 cheerio/jsdom 等外部库，使用正则 + 启发式规则。
 * 在 OpenClaw 层做内容清洗，避免把原始 HTML 传给 LLM。
 */

/** 提取结果 */
export interface ExtractedContent {
  /** 提取的正文文本（已去除 HTML 标签） */
  text: string
  /** 页面标题 */
  title: string
  /** 提取的正文 HTML（保留基本结构） */
  html: string
  /** 内容长度（字符数） */
  length: number
  /** 是否检测到登录墙 */
  isLoginPage: boolean
  /** 是否检测到 CAPTCHA */
  isCaptchaPage: boolean
  /** 是否检测到 Cloudflare 挑战页 */
  isCloudflarePage: boolean
  /** 是否检测到付费墙 */
  isPaywallPage: boolean
}

/** 登录墙关键词 */
const LOGIN_WALL_PATTERNS = [
  /请登录后查看/i,
  /请先登录/i,
  /log\s*in\s*to\s*(continue|view|read|access)/i,
  /sign\s*in\s*to\s*(continue|view|read|access)/i,
  /login\s*required/i,
  /sign\s*in\s*required/i,
  /please\s*log\s*in/i,
  /please\s*sign\s*in/i,
  /continue\s*with\s*(google|facebook|apple|twitter|github)/i,
  /登录后查看/i,
  /登录后阅读/i,
  /注册后查看/i,
  /会员专享/i,
  /开通会员/i,
]

/** CAPTCHA 关键词 */
const CAPTCHA_PATTERNS = [
  /captcha/i,
  /recaptcha/i,
  /hcaptcha/i,
  /turnstile/i,
  /验证码/i,
  /请完成验证/i,
  /prove\s*you\s*are\s*human/i,
  /are\s*you\s*human/i,
  /bot\s*check/i,
  /security\s*check/i,
]

/** Cloudflare 挑战页关键词 */
const CLOUDFLARE_PATTERNS = [
  /just\s*a\s*moment/i,
  /cf-browser-verification/i,
  /cf-mitigated/i,
  /cloudflare\s*ray\s*id/i,
  /attention\s*required.*cloudflare/i,
  /enable\s*javascript.*cloudflare/i,
]

/** 付费墙关键词 */
const PAYWALL_PATTERNS = [
  /subscribe\s*to\s*(continue|read|view)/i,
  /subscribe\s*now/i,
  /paywall/i,
  /premium\s*content/i,
  /付费阅读/i,
  /订阅后查看/i,
  /开通付费/i,
  /购买后查看/i,
  /此内容为付费/i,
]

/**
 * 从 HTML 中提取主内容。
 *
 * @param rawHtml 原始 HTML 字符串
 * @returns ExtractedContent
 */
export function extractMainContent(rawHtml: string): ExtractedContent {
  if (!rawHtml || typeof rawHtml !== "string") {
    return emptyContent()
  }

  // 1. 提取标题
  const title = extractTitle(rawHtml)

  // 2. 检测特殊页面类型
  const isLoginPage = testPatterns(rawHtml, LOGIN_WALL_PATTERNS)
  const isCaptchaPage = testPatterns(rawHtml, CAPTCHA_PATTERNS)
  const isCloudflarePage = testPatterns(rawHtml, CLOUDFLARE_PATTERNS)
  const isPaywallPage = testPatterns(rawHtml, PAYWALL_PATTERNS)

  // 3. 移除不需要的元素
  let cleaned = rawHtml
  cleaned = removeElements(cleaned, "script")
  cleaned = removeElements(cleaned, "style")
  cleaned = removeElements(cleaned, "noscript")
  cleaned = removeElements(cleaned, "iframe")
  cleaned = removeElements(cleaned, "nav")
  cleaned = removeElements(cleaned, "header")
  cleaned = removeElements(cleaned, "footer")
  cleaned = removeElements(cleaned, "aside")
  // 移除常见广告/模板区块
  cleaned = removeElementsByClass(cleaned, /cookie|banner|subscribe|newsletter|popup|modal|sidebar|advert|promo|consent/i)

  // 4. 提取主内容区域（优先 article > main > body）
  const articleContent = extractElement(cleaned, "article")
  const mainContent = articleContent || extractElement(cleaned, "main") || extractElement(cleaned, "body") || cleaned

  // 5. 清理 HTML 标签，保留文本
  const text = htmlToText(mainContent)

  return {
    text,
    title,
    html: mainContent,
    length: text.length,
    isLoginPage,
    isCaptchaPage,
    isCloudflarePage,
    isPaywallPage,
  }
}

function emptyContent(): ExtractedContent {
  return {
    text: "",
    title: "",
    html: "",
    length: 0,
    isLoginPage: false,
    isCaptchaPage: false,
    isCloudflarePage: false,
    isPaywallPage: false,
  }
}

function extractTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (!match) return ""
  // 清理 HTML 实体
  return decodeHtmlEntities(match[1].trim())
}

function removeElements(html: string, tagName: string): string {
  const regex = new RegExp(`<${tagName}[^>]*>[\\s\\S]*?</${tagName}>`, "gi")
  return html.replace(regex, "")
}

function removeElementsByClass(html: string, classPattern: RegExp): string {
  // 匹配带有 class 属性包含指定模式的 div/section
  const regex = new RegExp(
    `<(?:div|section|aside|nav)[^>]*class=["'][^"']*(?:${classPattern.source})[^"']*["'][^>]*>[\\s\\S]*?</(?:div|section|aside|nav)>`,
    "gi",
  )
  return html.replace(regex, "")
}

function extractElement(html: string, tagName: string): string {
  const match = html.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, "i"))
  return match ? match[1] : ""
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      // 保留块级元素换行
      .replace(/<(?:p|div|br|h[1-6]|li|tr)[^>]*>/gi, "\n")
      // 移除所有 HTML 标签
      .replace(/<[^>]+>/g, " ")
      // 压缩空白
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  )
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
}

function testPatterns(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text))
}
