type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type LogContext = Record<string, unknown>;

/**
 * 结构化日志函数
 * - 生产环境：输出 JSON 行，便于日志平台（如 Datadog / Loki / Vercel Logs）解析
 * - 开发环境：带颜色的人类可读格式
 *
 * P0 上下文安全边界（第一批紧急止血）：
 *   新增敏感字段 redact 层，自动屏蔽日志中可能出现的密钥、token、密码等敏感字段。
 *   匹配字段名模式（不区分大小写）：
 *     - password / passwd / secret
 *     - api_key / apikey / api-key
 *     - access_token / auth_token / refresh_token
 *     - bearer / jwt / session_token / csrf_token
 *     - authorization / cookie
 *     - private_key / client_secret
 *     - webhook_secret / encryption_key
 *   匹配字段名的值统一替换为 "[REDACTED]"，字段名本身保留用于调试。
 */

/** 需要脱敏的字段名模式（不区分大小写） */
const SENSITIVE_FIELD_PATTERNS: readonly RegExp[] = [
  /password/i,
  /passwd/i,
  /secret/i,
  /api[_-]?key/i,
  /access[_-]?key/i,
  /secret[_-]?key/i,
  /private[_-]?key/i,
  /client[_-]?secret/i,
  /auth[_-]?token/i,
  /access[_-]?token/i,
  /refresh[_-]?token/i,
  /bearer/i,
  /jwt/i,
  /session[_-]?token/i,
  /csrf[_-]?token/i,
  /webhook[_-]?secret/i,
  /encryption[_-]?key/i,
  /secrets[_-]?encryption[_-]?key/i,
  /invite[_-]?recipient[_-]?key/i,
  /openclaw[_-]?gateway[_-]?token/i,
  /internal[_-]?api[_-]?token/i,
  /cron[_-]?secret/i,
  /authorization/i,
  /cookie/i,
  /credential/i,
];

/** 需要脱敏的值模式（检测值本身是否形似敏感数据） */
const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /AKIA[0-9A-Z]{16}/, // AWS Access Key
  /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/, // JWT
  /gh[pousr]_[A-Za-z0-9]{36}/, // GitHub PAT
  /xox[bpras]-[A-Za-z0-9-]+/, // Slack Token
  /sk_live_[A-Za-z0-9]+/, // Stripe Live Key
  /sk_test_[A-Za-z0-9]+/, // Stripe Test Key
  /AIza[0-9A-Za-z_-]{35}/, // Google API Key
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, // Private Key
  /(?:postgres|postgresql|mongodb|redis|amqp):\/\/[^\s"'`]+:[^\s"'`]+@[^\s"'`]+/, // Connection string
  /Bearer\s+[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/, // Bearer token
];

/** 判断字段名是否需要脱敏 */
function isSensitiveField(fieldName: string): boolean {
  if (!fieldName) return false;
  return SENSITIVE_FIELD_PATTERNS.some((re) => re.test(fieldName));
}

/** 判断值是否形似敏感数据 */
function looksLikeSensitiveValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return SENSITIVE_VALUE_PATTERNS.some((re) => re.test(value));
}

/** 对值进行脱敏（替换为 [REDACTED]） */
function redactValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return looksLikeSensitiveValue(value) ? '[REDACTED]' : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (typeof value === 'object') {
    return redactContext(value as LogContext);
  }
  return value;
}

/** 递归脱敏上下文对象中的敏感字段 */
function redactContext(ctx: LogContext): LogContext {
  const redacted: LogContext = {};
  for (const [key, value] of Object.entries(ctx)) {
    if (isSensitiveField(key)) {
      // 字段名匹配敏感模式 → 直接替换值
      redacted[key] = '[REDACTED]';
    } else if (typeof value === 'string' && looksLikeSensitiveValue(value)) {
      // 值本身形似敏感数据 → 替换
      redacted[key] = '[REDACTED]';
    } else if (value !== null && typeof value === 'object') {
      // 递归处理嵌套对象
      redacted[key] = Array.isArray(value)
        ? value.map(redactValue)
        : redactContext(value as LogContext);
    } else {
      redacted[key] = value;
    }
  }
  return redacted;
}

function log(level: LogLevel, message: string, context?: LogContext) {
  // P0 安全边界：对上下文进行敏感字段脱敏
  const safeContext = context ? redactContext(context) : undefined;

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    service: 'hermesclaw-v2',
    env: process.env['NODE_ENV'],
    ...(safeContext as Record<string, unknown>),
  };

  if (process.env['NODE_ENV'] === 'production') {
    // 生产环境：结构化 JSON，便于日志平台解析
    console.log(JSON.stringify(entry));
  } else {
    // 开发环境：可读格式
    const color: Record<LogLevel, string> = {
      debug: '\x1b[36m',
      info: '\x1b[32m',
      warn: '\x1b[33m',
      error: '\x1b[31m',
    };
    console.log(`${color[level]}[${level.toUpperCase()}]\x1b[0m ${message}`, safeContext || '');
  }
}

export const logger = {
  debug: (msg: string, ctx?: LogContext) => log('debug', msg, ctx),
  info: (msg: string, ctx?: LogContext) => log('info', msg, ctx),
  warn: (msg: string, ctx?: LogContext) => log('warn', msg, ctx),
  error: (msg: string, ctx?: LogContext) => log('error', msg, ctx),
};

/**
 * 导出脱敏工具函数，供其他模块使用。
 * 例如在审计日志写入前对 contextSnapshot 进行脱敏。
 */
export { redactContext, isSensitiveField, looksLikeSensitiveValue };
