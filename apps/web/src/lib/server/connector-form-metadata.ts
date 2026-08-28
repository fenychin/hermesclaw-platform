/**
 * 连接器凭据表单元数据解析（纯函数模块）。
 *
 * 背景（修复行业包连接器「缺少必需凭证字段」死胡同）：
 * - real-connectors 在 config JSON 中写入结构化 envVars（{key,label,required,placeholder}）
 * - 行业包连接器（mapping.yaml）写入的是 requiredEnvVars 字符串数组，服务端 setup 校验依赖它，
 *   但前端只读取 envVars —— 导致前端误判为「开放接口」，点「直接连接」后被服务端 400 拒绝，
 *   且无任何指引，用户卡在半道上。
 * - 本函数把两者统一为前端表单可渲染的结构化元数据。
 */

export interface FormEnvVar {
  key: string;
  label: string;
  required: boolean;
  placeholder?: string;
}

/**
 * 凭据字段元数据解析：
 * - 优先返回结构化 envVars（real-connectors 写入）
 * - 缺省时回填 requiredEnvVars 字符串数组 → 结构化对象（行业包连接器）
 */
export function resolveFormEnvVars(
  cfg: Record<string, unknown> | null | undefined,
): FormEnvVar[] {
  const structured = cfg?.envVars as FormEnvVar[] | undefined;
  if (Array.isArray(structured) && structured.length > 0) {
    return structured;
  }
  const requiredKeys = (cfg?.requiredEnvVars as string[] | undefined) ?? [];
  if (!Array.isArray(requiredKeys)) {
    return [];
  }
  return requiredKeys.map((key) => ({
    key,
    label: key,
    required: true,
    placeholder: `填写 ${key}`,
  }));
}
