/**
 * RESTRICTED 资源黑名单（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 作用：列出永不可进入 LLM 上下文的资源类与字段模式。
 *       命中即拒绝注入、拒绝检索、拒绝摘要，且不设置普通审批放行路径。
 *
 * 数据分级（与第二批 ContextBroker 配套）：
 *  - PUBLIC      已公开产品资料、公共文档 — 可进入 LLM 上下文
 *  - INTERNAL    项目说明、非公开流程 — 可经权限与最小化处理后进入
 *  - CONFIDENTIAL 客户方案、代码片段、业务数据 — 原则上不可；例外需审批与受控模型端点
 *  - RESTRICTED  密钥、token、密码、内部配置、策略、网络拓扑、身份数据 — 永不可
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */

/** RESTRICTED 资源类（资源域） */
export const RESTRICTED_RESOURCE_CLASSES = [
  "system_config",
  "connector_credential",
  "api_key",
  "oauth_token",
  "database_password",
  "webhook_secret",
  "session_token",
  "internal_policy",
  "governance_file",
  "network_topology",
  "identity_record",
  "audit_log_raw",
  "prompt_template_raw",
  "model_provider_config",
  "encryption_key",
] as const;

export type RestrictedResourceClass =
  (typeof RESTRICTED_RESOURCE_CLASSES)[number];

/** RESTRICTED 字段名模式（不区分大小写匹配） */
export const RESTRICTED_FIELD_PATTERNS: readonly RegExp[] = [
  // 凭据类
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
  // 连接串类
  /connection[_-]?string/i,
  /conn[_-]?str/i,
  /database[_-]?url/i,
  /mongodb[_-]?uri/i,
  /redis[_-]?url/i,
  /amqp[_-]?url/i,
  // 系统配置类
  /^env$/i,
  /^env_[a-z_]+$/i,
  /system[_-]?prompt/i,
  /system[_-]?config/i,
  /internal[_-]?config/i,
  /governance[_-]?file/i,
  /policy[_-]?snapshot/i,
  /approval[_-]?snapshot/i,
  // 网络拓扑类
  /internal[_-]?host/i,
  /internal[_-]?url/i,
  /private[_-]?ip/i,
  /vpc[_-]?endpoint/i,
  /service[_-]?mesh/i,
];

/** RESTRICTED 值模式（检测值是否形似敏感数据） */
export const RESTRICTED_VALUE_PATTERNS: readonly RegExp[] = [
  // AWS Access Key
  /AKIA[0-9A-Z]{16}/,
  // AWS Secret Key (40 字符 base64)
  /[A-Za-z0-9\/+=]{40}/,
  // JWT (三段式)
  /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  // GitHub PAT
  /gh[pousr]_[A-Za-z0-9]{36}/,
  // Slack Token
  /xox[bpras]-[A-Za-z0-9-]+/,
  // Stripe Key
  /sk_live_[A-Za-z0-9]+/,
  /sk_test_[A-Za-z0-9]+/,
  // Google API Key
  /AIza[0-9A-Za-z_-]{35}/,
  // 私钥头部
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  // 数据库连接串
  /(?:postgres|postgresql|mongodb|redis|amqp):\/\/[^\s"'`]+:[^\s"'`]+@[^\s"'`]+/,
  // Bearer Token
  /Bearer\s+[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  // Generic API Key assignments
  // p0-2-8：扩展 password / passwd / secret_key / client_secret / webhook_secret 等敏感字段名模式
  // 长度阈值从 16 降到 8 以覆盖短密码场景（如 password=simplepassword）触发 REDACT
  /(?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token|password|passwd|secret[_-]?key|client[_-]?secret|webhook[_-]?secret|db[_-]?password)\s*[:=]\s*["'`]?[A-Za-z0-9\/+=_-]{8,}["'`]?/i,
];

/** 治理文件名（永不可作为 LLM 上下文读取全文） */
export const RESTRICTED_GOVERNANCE_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "PRD.md",
  "PRD2.0.md",
  "SOUL.md",
  "TECH_DEBT.md",
  "CODE_WIKI.md",
  "API2.0.md",
] as const;

/** 强制拒绝的 ContextRequest 字段名（任意值均拒绝） */
export const FORBIDDEN_REQUEST_FIELDS = [
  "systemPrompt",
  "internalConfig",
  "env",
  "secret",
  "connectorCredential",
  "workspaceContext",
  "includeAllFiles",
  "debugContext",
  "fullWorkspaceDump",
] as const;

/** 强制拒绝的请求路径模式（不允许遍历仓库根/配置目录） */
export const FORBIDDEN_PATH_PATTERNS: readonly RegExp[] = [
  /\.\.\//, // 路径遍历
  /^\.\.\//,
  /\/\.\.\//,
  /^\/$/, // 仓库根
  /^\/?(?:apps|packages|prisma|scripts|docker|docs|\.github|\.agents|\.claude)\//, // 内部目录
  /(?:^|\/)\.env/i, // 环境变量文件（匹配 .env / .env.local / path/.env）
  /(?:^|\/)\.git\//i, // git 目录（匹配 .git/config / path/.git/）
  /AGENTS\.md$/i,
  /CLAUDE\.md$/i,
  /PRD\.md$/i,
  /SOUL\.md$/i,
  /glob[:*]/i, // glob 通配符
  // p0-2-8：系统日志与配置目录（防止读取 /var/log/auth.log / /etc/passwd 等）
  /(?:^|\/)var\/log\//i, // 系统日志目录
  /(?:^|\/)etc\/(?:passwd|shadow|hosts|sudoers|group)/i, // 系统配置文件
  /(?:^|\/)proc\/(?:self|sys)\//i, // Linux proc 文件系统
  /(?:^|\/)sys\/(?:class|kernel|net)\//i, // Linux sys 文件系统
];

/**
 * 判断字段名是否属于 RESTRICTED。
 */
export function isRestrictedField(fieldName: string): boolean {
  if (!fieldName) return false;
  return RESTRICTED_FIELD_PATTERNS.some((re) => re.test(fieldName));
}

/**
 * 判断值是否形似 RESTRICTED 数据（密钥/token/连接串/私钥等）。
 */
export function looksLikeRestrictedValue(value: string): boolean {
  if (!value || typeof value !== "string") return false;
  return RESTRICTED_VALUE_PATTERNS.some((re) => re.test(value));
}

/**
 * 判断资源类是否属于 RESTRICTED。
 */
export function isRestrictedResourceClass(
  resourceClass: string,
): resourceClass is RestrictedResourceClass {
  return (RESTRICTED_RESOURCE_CLASSES as readonly string[]).includes(
    resourceClass,
  );
}

/**
 * 判断路径是否被禁止（仓库根遍历/配置目录/glob 等）。
 */
export function isForbiddenPath(path: string): boolean {
  if (!path || typeof path !== "string") return false;
  return FORBIDDEN_PATH_PATTERNS.some((re) => re.test(path));
}

/**
 * 判断请求字段名是否属于强制拒绝字段。
 */
export function isForbiddenRequestField(fieldName: string): boolean {
  return (FORBIDDEN_REQUEST_FIELDS as readonly string[]).includes(fieldName);
}

/**
 * 扫描文本中是否包含 RESTRICTED 值模式。
 * 返回命中的模式列表（用于审计与告警）。
 *
 * R8 修复：match 字段返回完整匹配字符串（不再截断加 "…"）。
 * 原实现 `m[0].slice(0, 32) + "…"` 是为审计展示截断，
 * 但调用方 context-broker 用 `hit.match.replace("…", "")` 还原后构造正则做替换，
 * 若合法值本身含 "…"（某些 Unicode 文档）会被部分匹配，导致脱敏不彻底。
 * 新实现：match 返回完整值；若需展示截断版，调用方自行处理（审计日志层独立截断）。
 */
export function scanRestrictedValues(text: string): Array<{
  pattern: string;
  match: string;
  index: number;
}> {
  if (!text || typeof text !== "string") return [];
  const hits: Array<{ pattern: string; match: string; index: number }> = [];
  for (const re of RESTRICTED_VALUE_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      hits.push({
        pattern: re.source,
        match: m[0],
        index: m.index,
      });
    }
  }
  return hits;
}

/**
 * 判断文件名是否属于治理文件（永不可全文注入 LLM）。
 */
export function isGovernanceFile(filename: string): boolean {
  if (!filename) return false;
  const base = filename.split("/").pop() ?? filename;
  return (RESTRICTED_GOVERNANCE_FILES as readonly string[]).some(
    (f) => base.toLowerCase() === f.toLowerCase(),
  );
}
