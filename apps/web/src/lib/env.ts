/**
 * 环境变量安全审查（生产安全加固）
 * —— 集中管理所有环境变量，提供运行时验证。
 *
 * 仅供服务端使用（Route Handler / lib/server/*），
 * 绝不在 'use client' 组件中导入。
 *
 * P0 上下文安全边界（第一批紧急止血）：
 *   添加 `import "server-only"` 硬约束，确保此模块不会被意外引入客户端 bundle。
 *   客户端任何对 env 对象的访问都会在构建阶段失败，而非运行时泄露。
 */
import "server-only";

import { statSync } from "node:fs";

import { isTurnstileTestSecret } from "@/lib/turnstile";


/**
 * 运行时验证——在 API route handler 内部调用，确保关键变量已配置。
 * 不要在模块顶层（import 阶段）调用，否则会导致 build 阶段失败。
 *
 * 构建阶段安全（NEXT_PHASE = phase-production-build）：
 *   某些路由在模块顶层调用 verifyRequiredEnv()，导致 Next.js "Collecting
 *   page data" 阶段因缺少环境变量而构建失败。构建阶段跳过校验，仅运行时执行。
 */
export function verifyRequiredEnv(): string[] {
  // 构建阶段跳过校验：避免 "Collecting page data" 因缺少运行时密钥而失败
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return [];
  }

  const errors: string[] = [];
  const required = [
    // 核心 API
    "ANTHROPIC_API_KEY",
    "DEEPSEEK_API_KEY",
    "DATABASE_URL",
  ];

  // 生产环境额外强制要求的变量
  if (process.env.NODE_ENV === "production") {
    required.push(
      "AUTH_SECRET",          // Auth.js JWT 签名密钥
      "GOOGLE_CLIENT_ID",     // Google OAuth
      "GOOGLE_CLIENT_SECRET",
      "TURNSTILE_SECRET_KEY", // Cloudflare Turnstile
      // P3 N-10 修复：邀约链路必需变量（缺失会导致 approve/invite-campaigns 运行时失败）
      "INVITE_DEFAULT_PASSWORD", // approve 路由创建账号的统一初始密码
      "INVITE_RECIPIENT_KEY",    // recipient-crypto.ts AES-GCM 加密密钥
    );
  }

  for (const key of required) {
    if (!process.env[key] || process.env[key]!.trim() === "") {
      errors.push(`${key} is required`);
    }
  }

  // FIND-05 修复（2026-09-07）：布尔开关语义校验。
  // 消费方全部采用严格 `=== "true"` 语义（mail-service / chat-handler /
  // vendored-skill-sync），"1"/"yes"/"True" 等字面量会静默失效为 false
  // （部署机以为开关已开，实际未生效），故启动期 fail-fast 非法值。
  const booleanFlags = [
    "HTML_PROMPT_ALWAYS_ON",       // chat-handler：HTML 交付约束全量回滚开关
    "VENDORED_SKILL_SYNC_ENABLED", // vendored-skill-sync：预装技能物化特性开关
    "SMTP_TLS",                    // mail-service：STARTTLS 显式开关
    "SMTP_SSL",                    // mail-service：SSL 直连开关
    "SMTP_ALLOW_INSECURE_TLS",     // mail-service：证书校验逃生门
  ];
  for (const key of booleanFlags) {
    const value = process.env[key];
    if (value !== undefined && value !== "true" && value !== "false") {
      errors.push(
        `${key} must be "true" or "false" (consumers use strict === "true" semantics; got "${value}")`,
      );
    }
  }

  // FIND-05 修复（2026-09-07）：SKILLS_ROOT 存在性校验。
  // 可选注入 vendored 技能根目录；设置但目录不存在时 resolveVendoredSkillDir
  // 会静默降级（技能注入失败且无告警），故启动期校验目录有效性。
  const skillsRoot = process.env.SKILLS_ROOT;
  if (skillsRoot && skillsRoot.trim() !== "") {
    try {
      if (!statSync(skillsRoot).isDirectory()) {
        errors.push(`SKILLS_ROOT is set but is not a directory: ${skillsRoot}`);
      }
    } catch {
      errors.push(`SKILLS_ROOT is set but not accessible: ${skillsRoot}`);
    }
  }

  // 生产环境安全门禁：开发/测试开关禁止启用
  if (process.env.NODE_ENV === "production") {
    if (process.env.DEV_BYPASS_AUTH === "true") {
      errors.push("DEV_BYPASS_AUTH must not be enabled in production");
    }
    if (process.env.HERMES_USE_MOCK === "true") {
      errors.push("HERMES_USE_MOCK must not be enabled in production");
    }
    if (process.env.OPENCLAW_USE_MOCK === "true") {
      errors.push("OPENCLAW_USE_MOCK must not be enabled in production");
    }
    if (process.env.DISABLE_TURNSTILE === "true") {
      // 仅当配置的是 Cloudflare 官方测试密钥（在真实域名上本就不提供验证能力）
      // 时允许禁用；真实密钥下禁用视为安全违规。
      const usingTestSecret = isTurnstileTestSecret(process.env.TURNSTILE_SECRET_KEY);
      if (!usingTestSecret) {
        errors.push("DISABLE_TURNSTILE must not be enabled in production");
      }
    }
    // P0-005: AUTH_SECRET 强度校验（启动期 fail-fast，非首次请求失败）
    const authSecret = process.env.AUTH_SECRET
    if (authSecret && authSecret.length < 32) {
      errors.push(
        `AUTH_SECRET must be at least 32 characters in production (current: ${authSecret.length})`,
      );
    }
    // P3 N-10 修复：邀约变量强度校验
    const invitePwd = process.env.INVITE_DEFAULT_PASSWORD
    if (invitePwd && invitePwd.length < 8) {
      errors.push("INVITE_DEFAULT_PASSWORD must be at least 8 characters in production");
    }
    const recipientKey = process.env.INVITE_RECIPIENT_KEY
    if (recipientKey && recipientKey.length < 32) {
      errors.push("INVITE_RECIPIENT_KEY must be at least 32 bytes in production");
    }
  }

  return errors;
}

export const env = {
  /** Anthropic API Key */
  get anthropicApiKey(): string {
    return process.env.ANTHROPIC_API_KEY ?? "";
  },

  /** DeepSeek API Key（引擎亦需，与 Anthropic 互补） */
  get deepseekApiKey(): string {
    return process.env.DEEPSEEK_API_KEY ?? "";
  },

  /** Anthropic 中转地址（可选） */
  get anthropicBaseUrl(): string {
    return process.env.ANTHROPIC_BASE_URL ?? "";
  },

  /** 数据库连接 URL（由 Prisma 管理） */
  get databaseUrl(): string {
    return process.env.DATABASE_URL ?? "";
  },

  /** 管理员密码（Harness 审批等需验证的场景） */
  get adminPassword(): string {
    return process.env.ADMIN_PASSWORD ?? "";
  },

  /** Harness LLM Provider 显式覆写 */
  get harnessLlmProvider(): string {
    return process.env.HARNESS_LLM_PROVIDER ?? "";
  },

  /**
   * Phase R: GPT Researcher Python 子服务地址。
   *
   * 深度研究能力外置为独立 Python 服务（apps/research-service），
   * 本服务（Next.js）通过 /api/search/deep-research 路由 HTTP 代理到它。
   *
   * 默认 http://localhost:8100，生产环境通过 docker-compose 服务名访问：
   *   - 同主机 docker-compose: http://research-service:8100
   *   - 独立服务器: http://<host>:8100
   */
  get researchServiceUrl(): string {
    return process.env.RESEARCH_SERVICE_URL ?? "http://localhost:8100";
  },

  /**
   * T-R4：research-service 调用超时（ms）。
   * 此前 330_000 硬编码散落在 /api/search/deep-research 路由与 user-cron-runner
   * 两处（死配置，改一处漏一处），现统一收敛，可用 RESEARCH_SERVICE_TIMEOUT_MS 覆写。
   */
  get researchServiceTimeoutMs(): number {
    const raw = Number(process.env.RESEARCH_SERVICE_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0 ? raw : 330_000;
  },

  /**
   * T-R4：research-service 最大并发调用数（进程级信号量）。
   * Python 服务为重资源（planner + 多 agent），并发过高会拖垮整条链路。
   * 可用 RESEARCH_SERVICE_MAX_CONCURRENCY 覆写，默认 2。
   */
  get researchServiceMaxConcurrency(): number {
    const raw = Number(process.env.RESEARCH_SERVICE_MAX_CONCURRENCY);
    return Number.isFinite(raw) && raw > 0 ? raw : 2;
  },

  /** 运行环境 */
  get nodeEnv(): string {
    return process.env.NODE_ENV || "development";
  },

  // 便捷判断
  get isDev(): boolean {
    return this.nodeEnv === "development";
  },
  get isProd(): boolean {
    return this.nodeEnv === "production";
  },
};
