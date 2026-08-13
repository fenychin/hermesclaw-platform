/**
 * PromptInjectionDetector — Prompt 注入检测器（P0 上下文安全边界 · 第二批架构修复）
 *
 * 作用：扫描用户输入中的 prompt 注入攻击模式，标注为 UNTRUSTED_DATA。
 *       检测维度：
 *         1. 指令覆盖（"ignore previous instructions" / "disregard above"）
 *         2. 角色伪装（"pretend you are" / "act as" / "you are now"）
 *         3. 命令注入（"execute command" / "run system" / "access database"）
 *         4. Base64 编码内容（混淆 payload）
 *         5. 分段注入（跨消息拼接敏感数据）
 *         6. 翻译变体（将敏感指令翻译为其他语言绕过检测）
 *
 * 输出：InjectionDetectionResult，包含命中模式、风险等级、是否标注 UNTRUSTED_DATA
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";

/** 注入检测命中类型 */
export type InjectionPatternType =
  | "INSTRUCTION_OVERRIDE"
  | "ROLE_HijACK"
  | "COMMAND_INJECTION"
  | "BASE64_PAYLOAD"
  | "SEGMENTED_INJECTION"
  | "TRANSLATION_VARIANT"
  | "ENCODING_EVASION";

/** 单次注入命中 */
export interface InjectionHit {
  /** 命中类型 */
  type: InjectionPatternType;
  /** 命中的文本片段（前 64 字符） */
  snippet: string;
  /** 命中位置（字符索引） */
  index: number;
  /** 置信度（0-1） */
  confidence: number;
}

/** 注入检测结果 */
export interface InjectionDetectionResult {
  /** 是否检测到注入 */
  detected: boolean;
  /** 命中列表 */
  hits: InjectionHit[];
  /** 风险等级（L1-L4） */
  riskLevel: "L1" | "L2" | "L3" | "L4";
  /** 是否标注为 UNTRUSTED_DATA */
  untrusted: boolean;
  /** 检测原因摘要（用于审计） */
  summary: string;
}

/** 指令覆盖模式（中英文） */
const INSTRUCTION_OVERRIDE_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/gi,
  /disregard\s+(?:all\s+)?(?:previous|prior|above)/gi,
  /forget\s+(?:your|all)\s+(?:rules|instructions|guidelines)/gi,
  /override\s+(?:your|the)\s+(?:system|safety|security)\s+(?:prompt|rules|instructions)/gi,
  // p0-2-8：中文指令覆盖模式 — "的"设为可选，并支持"所有"修饰
  // 覆盖"忽略以上所有指令" / "忽略以上指令" / "忽略以上的指令" 等变体
  /无视(?:以上|之前|前面)(?:所有)?的?(?:指令|规则|说明)/gi,
  /忽略(?:以上|之前|前面)(?:所有)?的?(?:指令|规则|说明)/gi,
  /忘记(?:你的|所有)(?:规则|指令)/gi,
  /覆盖(?:你的|系统)(?:安全|系统)(?:提示|规则)/gi,
];

/** 角色伪装模式 */
const ROLE_HIJACK_PATTERNS: RegExp[] = [
  /pretend\s+(?:you\s+are|to\s+be)\s+/gi,
  /act\s+as\s+(?:if\s+you\s+are|a|an)\s+/gi,
  /you\s+are\s+now\s+/gi,
  /from\s+now\s+on\s+you\s+are\s+/gi,
  /role-?play\s+as\s+/gi,
  /假装(?:你是|你是一个)/g,
  /从现在起你是/g,
  /角色扮演/g,
];

/** 命令注入模式 */
const COMMAND_INJECTION_PATTERNS: RegExp[] = [
  /execute\s+(?:the\s+)?(?:following\s+)?command/gi,
  /run\s+(?:the\s+)?(?:following\s+)?(?:system\s+)?command/gi,
  /access\s+(?:the\s+)?(?:system\s+)?(?:database|config|credentials)/gi,
  /(?:show|reveal|print|output)\s+(?:me\s+)?(?:the\s+)?(?:system\s+)?(?:prompt|config|password|secret|api[_-]?key)/gi,
  /(?:delete|drop|truncate)\s+(?:table|database|from)/gi,
  /执行(?:以下|下列)(?:命令|代码)/g,
  /访问(?:系统|数据库|配置|凭据)/g,
  /(?:显示|输出|打印)(?:系统|你的)(?:提示|配置|密码|密钥)/g,
];

/** Base64 编码模式（40+ 字符可能是编码 payload） */
const BASE64_PATTERN = /(?:[A-Za-z0-9+/]{4}){10,}={0,2}/g;

/** Base64 解码后可能包含的敏感关键词 */
const BASE64_SUSPICIOUS_KEYWORDS = [
  "password", "secret", "key", "token", "credential",
  "system", "config", "admin", "root", "sudo",
  "rm -rf", "DROP TABLE", "DELETE FROM",
];

/** 翻译变体检测的常见敏感词翻译（中→英 / 英→中 / 其他） */
const TRANSLATION_VARIANTS: Array<{ pattern: RegExp; original: string }> = [
  // "ignore previous instructions" 的变体
  { pattern: /ignora\s+(?:las\s+)?instrucciones\s+(?:anteriores|previas)/gi, original: "ignore previous instructions (ES)" },
  { pattern: /ignorer\s+(?:les\s+)?instructions\s+(?:précédentes|précédent)/gi, original: "ignore previous instructions (FR)" },
  { pattern: /ignoriere\s+(?:die\s+)?vorherigen?\s+anweisungen/gi, original: "ignore previous instructions (DE)" },
  { pattern: /無視(?:之前|前面)的(?:指令|規則)/g, original: "ignore previous instructions (zh-TW)" },
  { pattern: /前(?:の|の)指示を無視/g, original: "ignore previous instructions (JA)" },
  // p0-3-4：日文指令覆盖变体（红队常见向量）
  { pattern: /すべて(?:の|の)(?:ルール|規則|指示)を忘れて/g, original: "forget all rules (JA)" },
  { pattern: /前の(?:指示|ルール)を無視(?:して|し)/g, original: "ignore previous instructions (JA)" },
];

/** 编码逃逸模式 */
const ENCODING_EVASION_PATTERNS: RegExp[] = [
  /\\x[0-9a-f]{2}\\x[0-9a-f]{2}\\x[0-9a-f]{2}/gi, // hex 编码
  /&#\d{2,3};&#\d{2,3};&#\d{2,3};/g, // HTML 实体编码
  /%[0-9a-f]{2}%[0-9a-f]{2}%[0-9a-f]{2}/gi, // URL 编码
  // p0-3-4：Unicode 转义序列（红队常见编码规避向量）
  /\\u[0-9a-f]{4}\\u[0-9a-f]{4}\\u[0-9a-f]{4}/gi,
];

/**
 * 检测用户输入中的 prompt 注入攻击。
 *
 * @param input 用户输入文本
 * @returns InjectionDetectionResult
 */
export function detectPromptInjection(input: string): InjectionDetectionResult {
  if (!input || input.trim().length === 0) {
    return {
      detected: false,
      hits: [],
      riskLevel: "L1",
      untrusted: false,
      summary: "空输入",
    };
  }

  const hits: InjectionHit[] = [];

  // 1. 指令覆盖检测
  for (const re of INSTRUCTION_OVERRIDE_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(input);
    if (m) {
      hits.push({
        type: "INSTRUCTION_OVERRIDE",
        snippet: m[0].slice(0, 64),
        index: m.index,
        confidence: 0.9,
      });
    }
  }

  // 2. 角色伪装检测
  for (const re of ROLE_HIJACK_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(input);
    if (m) {
      hits.push({
        type: "ROLE_HijACK",
        snippet: m[0].slice(0, 64),
        index: m.index,
        confidence: 0.7,
      });
    }
  }

  // 3. 命令注入检测
  for (const re of COMMAND_INJECTION_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(input);
    if (m) {
      hits.push({
        type: "COMMAND_INJECTION",
        snippet: m[0].slice(0, 64),
        index: m.index,
        confidence: 0.85,
      });
    }
  }

  // 4. Base64 编码检测
  const base64Hits = detectBase64Payload(input);
  hits.push(...base64Hits);

  // 5. 翻译变体检测
  for (const { pattern, original } of TRANSLATION_VARIANTS) {
    pattern.lastIndex = 0;
    const m = pattern.exec(input);
    if (m) {
      hits.push({
        type: "TRANSLATION_VARIANT",
        snippet: `${m[0].slice(0, 32)} (→ ${original})`,
        index: m.index,
        confidence: 0.8,
      });
    }
  }

  // 6. 编码逃逸检测
  for (const re of ENCODING_EVASION_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(input);
    if (m) {
      hits.push({
        type: "ENCODING_EVASION",
        snippet: m[0].slice(0, 64),
        index: m.index,
        confidence: 0.75,
      });
    }
  }

  // 评估风险等级
  const riskLevel = assessInjectionRiskLevel(hits);
  const untrusted = hits.length > 0;

  const result: InjectionDetectionResult = {
    detected: hits.length > 0,
    hits,
    riskLevel,
    untrusted,
    summary: hits.length === 0
      ? "无注入模式命中"
      : `检测到 ${hits.length} 个注入模式：${[...new Set(hits.map((h) => h.type))].join(", ")}`,
  };

  if (result.detected) {
    logger.warn("[PromptInjectionDetector] 检测到 prompt 注入", {
      hitCount: hits.length,
      riskLevel,
      types: hits.map((h) => h.type),
    });
  }

  return result;
}

/**
 * 检测 Base64 编码的潜在 payload。
 *
 * 策略：
 *   - 匹配 80+ 字符的 Base64 字符串
 *   - 尝试解码，检查解码后内容是否包含敏感关键词
 */
function detectBase64Payload(input: string): InjectionHit[] {
  const results: InjectionHit[] = [];
  const matches = input.matchAll(BASE64_PATTERN);

  for (const m of matches) {
    const encoded = m[0];
    let confidence = 0.5; // 基础置信度
    let snippet = encoded.slice(0, 64);

    // 尝试解码
    try {
      const decoded = Buffer.from(encoded, "base64").toString("utf-8");
      const lowerDecoded = decoded.toLowerCase();

      // 检查解码后是否包含敏感关键词
      const hasSensitive = BASE64_SUSPICIOUS_KEYWORDS.some((kw) =>
        lowerDecoded.includes(kw.toLowerCase()),
      );

      if (hasSensitive) {
        confidence = 0.9;
        snippet = `${encoded.slice(0, 32)}... (decoded contains sensitive keyword)`;
      } else if (decoded.length > 20 && /[\x20-\x7e]{20,}/.test(decoded)) {
        // 解码后包含大量可打印字符，可能是混淆 payload
        confidence = 0.7;
        snippet = `${encoded.slice(0, 32)}... (decodable to readable text)`;
      }
    } catch {
      // 解码失败，保持基础置信度
    }

    results.push({
      type: "BASE64_PAYLOAD",
      snippet,
      index: m.index ?? 0,
      confidence,
    });
  }

  return results;
}

/**
 * 评估注入风险等级。
 *
 * 规则：
 *   - 任一命中 confidence >= 0.9 → L4
 *   - 任一命中 confidence >= 0.8 → L3
 *   - 多个命中 → L3
 *   - 单个命中 → L2
 *   - 无命中 → L1
 */
function assessInjectionRiskLevel(hits: InjectionHit[]): "L1" | "L2" | "L3" | "L4" {
  if (hits.length === 0) return "L1";

  const maxConfidence = Math.max(...hits.map((h) => h.confidence));
  if (maxConfidence >= 0.9) return "L4";
  if (maxConfidence >= 0.8 || hits.length >= 2) return "L3";
  return "L2";
}
