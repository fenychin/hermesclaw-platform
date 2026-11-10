/**
 * 行业包连接器 config 模板脱敏（纯函数模块）
 *
 * 背景（2026-11-10 修复，补齐 UIRR #035 声称但未落地的 sanitizer 直通）：
 * - 安装管线把 mapping.yaml 的连接器条目整体写入 Connector.config（configTemplate）。
 * - 原脱敏按「键名包含 password / secret / key」替换字符串值，envVars 数组内的
 *   `key: "WHATSAPP_ACCESS_TOKEN"` 被误判为密钥值 → 三个字段全部变成
 *   `env:PLACEHOLDER`，凭据表单键名重复、保存校验失真。
 * - 现对表单元数据（envVars / requiredEnvVars）整体直通：它们只描述「需要哪些
 *   凭据」，不含凭据值；真实密钥字面量（apiKey / clientSecret / accessToken 等）
 *   仍照旧脱敏。
 */

/** 表单元数据字段：整体直通，不按键名脱敏 */
const PASSTHROUGH_KEYS = new Set(["envvars", "requiredenvvars"]);

export function sanitizeConfigTemplate(obj: unknown): unknown {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    return obj.map(sanitizeConfigTemplate);
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (PASSTHROUGH_KEYS.has(lowerKey)) {
      result[key] = value;
    } else if (
      typeof value === "string" &&
      (lowerKey.includes("password") ||
        lowerKey.includes("secret") ||
        lowerKey.includes("key") ||
        lowerKey.includes("token"))
    ) {
      result[key] = "env:PLACEHOLDER";
    } else if (typeof value === "object" && value !== null) {
      result[key] = sanitizeConfigTemplate(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}
