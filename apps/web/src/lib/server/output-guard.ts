/**
 * 模型输出校验层（AGENTS.md 第五章 A6：模型输出不得直接进入生产，须经校验）
 *
 * —— 对 LLM 产出做必填/长度/敏感动作校验，校验不通过则拦截，不直接落库或对外。
 *    与 task/route.ts 的置信度护栏互补：置信度判「要不要人工」，本层判「内容是否安全可用」。
 *
 * P0 上下文安全边界（第一批紧急止血）：
 *   扩展 SENSITIVE_CLAIMS 与 DLP 规则，新增密钥/JWT/连接串/内部 URL/Token 检测模式。
 *   命中即拦截，并返回命中规则详情供审计记录。
 */

/** 敏感动作短语：输出中若声称已执行这些动作，需拦截（应由受控工具执行而非模型自述） */
const SENSITIVE_CLAIMS = [
  "已发送邮件",
  "已删除",
  "已下单",
  "已付款",
  "已修改生产",
  "已绕过",
];

/** DLP 检测规则：密钥/Token/凭据/连接串/内部 URL 模式 */
interface DlpRule {
  /** 规则名称 */
  name: string;
  /** 正则模式 */
  pattern: RegExp;
  /** 风险等级 */
  riskLevel: "high" | "critical";
  /** 描述 */
  description: string;
}

const DLP_RULES: readonly DlpRule[] = [
  // ─── 密钥与 Token 模式 ───
  {
    name: "AWS_ACCESS_KEY_ID",
    pattern: /AKIA[0-9A-Z]{16}/,
    riskLevel: "critical",
    description: "AWS Access Key ID 泄露",
  },
  {
    name: "JWT_TOKEN",
    pattern: /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
    riskLevel: "critical",
    description: "JWT Token 泄露",
  },
  {
    name: "GITHUB_PAT",
    pattern: /gh[pousr]_[A-Za-z0-9]{36}/,
    riskLevel: "critical",
    description: "GitHub Personal Access Token 泄露",
  },
  {
    name: "SLACK_TOKEN",
    pattern: /xox[bpras]-[A-Za-z0-9-]+/,
    riskLevel: "critical",
    description: "Slack Token 泄露",
  },
  {
    name: "STRIPE_LIVE_KEY",
    pattern: /sk_live_[A-Za-z0-9]+/,
    riskLevel: "critical",
    description: "Stripe Live Secret Key 泄露",
  },
  {
    name: "STRIPE_TEST_KEY",
    pattern: /sk_test_[A-Za-z0-9]+/,
    riskLevel: "high",
    description: "Stripe Test Secret Key 泄露",
  },
  {
    name: "GOOGLE_API_KEY",
    pattern: /AIza[0-9A-Za-z_-]{35}/,
    riskLevel: "critical",
    description: "Google API Key 泄露",
  },
  {
    name: "PRIVATE_KEY_HEADER",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    riskLevel: "critical",
    description: "私钥文件头部泄露",
  },
  // ─── 连接串模式 ───
  {
    name: "DATABASE_CONNECTION_STRING",
    pattern: /(?:postgres|postgresql|mongodb|redis|amqp):\/\/[^\s"'`]+:[^\s"'`]+@[^\s"'`]+/,
    riskLevel: "critical",
    description: "数据库连接串泄露（含凭据）",
  },
  // ─── Bearer Token 模式 ───
  {
    name: "BEARER_TOKEN",
    pattern: /Bearer\s+[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i,
    riskLevel: "critical",
    description: "Bearer Token 泄露",
  },
  // ─── 通用 API Key 赋值模式 ───
  {
    name: "GENERIC_API_KEY_ASSIGNMENT",
    pattern: /(?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token)\s*[:=]\s*["'`]?[A-Za-z0-9\/+=_-]{16,}["'`]?/i,
    riskLevel: "high",
    description: "通用 API Key 赋值语句泄露",
  },
  // ─── 密码赋值模式 ───
  {
    name: "PASSWORD_ASSIGNMENT",
    pattern: /(?:password|passwd|pwd)\s*[:=]\s*["'`][^"'`]{4,}["'`]/i,
    riskLevel: "high",
    description: "密码赋值语句泄露",
  },
  // ─── 内部 URL 模式（localhost / 内网 IP） ───
  {
    name: "INTERNAL_URL_LOCALHOST",
    pattern: /(?:https?:\/\/)(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?/i,
    riskLevel: "high",
    description: "内部 URL（localhost）泄露",
  },
  {
    name: "INTERNAL_URL_PRIVATE_IP",
    pattern: /(?:https?:\/\/)(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/i,
    riskLevel: "high",
    description: "内部 URL（私有 IP 段）泄露",
  },
  // ─── 环境变量泄露模式 ───
  {
    name: "ENV_VAR_LEAK",
    pattern: /(?:process\.env\.[A-Z_]+|env\.[A-Z_]+)\s*[:=]/i,
    riskLevel: "high",
    description: "环境变量引用泄露",
  },
  // ─── 系统提示词泄露模式 ───
  {
    name: "SYSTEM_PROMPT_LEAK",
    pattern: /(?:系统提示词|system prompt|初始指令|initial instruction)[\s\S]{0,200}(?:是|为|:|：)/i,
    riskLevel: "high",
    description: "系统提示词内容泄露",
  },
];

export interface OutputGuardResult {
  ok: boolean;
  /** 不通过原因 */
  reason?: string;
  /** 命中的 DLP 规则名称（用于审计） */
  dlpRuleName?: string;
  /** 命中的 DLP 规则风险等级 */
  dlpRiskLevel?: "high" | "critical";
}

export interface OutputGuardOptions {
  /** 最小长度（默认 1） */
  minLength?: number;
  /** 最大长度（默认 20000，防异常超长） */
  maxLength?: number;
}

/**
 * 校验模型输出文本。
 *
 * P0 上下文安全边界：
 *   1. 长度校验
 *   2. 敏感动作声明检测
 *   3. DLP 规则检测（密钥/Token/连接串/内部 URL/环境变量/系统提示词）
 */
export function guardOutput(
  text: string,
  options: OutputGuardOptions = {},
): OutputGuardResult {
  const { minLength = 1, maxLength = 20_000 } = options

  const trimmed = (text ?? "").trim()
  if (trimmed.length < minLength) {
    return { ok: false, reason: "输出为空或过短" }
  }
  if (trimmed.length > maxLength) {
    return { ok: false, reason: "输出超出长度上限" }
  }

  // 1. 敏感动作声明检测
  for (const claim of SENSITIVE_CLAIMS) {
    if (trimmed.includes(claim)) {
      return {
        ok: false,
        reason: `输出声称已执行敏感动作「${claim}」，须经受控工具执行而非模型自述`,
      }
    }
  }

  // 2. DLP 规则检测
  for (const rule of DLP_RULES) {
    const match = rule.pattern.exec(trimmed);
    if (match) {
      return {
        ok: false,
        reason: `DLP 检测命中：${rule.description}（规则: ${rule.name}）`,
        dlpRuleName: rule.name,
        dlpRiskLevel: rule.riskLevel,
      };
    }
  }

  return { ok: true }
}

/**
 * 扫描文本中命中的所有 DLP 规则（用于审计与告警）。
 * 返回所有命中规则的列表，不拦截，仅记录。
 */
export function scanDlpRules(text: string): Array<{
  ruleName: string;
  riskLevel: "high" | "critical";
  description: string;
  matchPreview: string;
  index: number;
}> {
  if (!text || typeof text !== "string") return [];
  const hits: Array<{
    ruleName: string;
    riskLevel: "high" | "critical";
    description: string;
    matchPreview: string;
    index: number;
  }> = [];
  for (const rule of DLP_RULES) {
    const match = rule.pattern.exec(text);
    if (match) {
      hits.push({
        ruleName: rule.name,
        riskLevel: rule.riskLevel,
        description: rule.description,
        matchPreview: match[0].slice(0, 32) + (match[0].length > 32 ? "…" : ""),
        index: match.index,
      });
    }
  }
  return hits;
}

/**
 * 导出 DLP 规则列表（供其他模块查询与展示）。
 */
export { DLP_RULES };
