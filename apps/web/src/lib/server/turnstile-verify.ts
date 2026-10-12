import "server-only";

// ============================================================
// Turnstile 服务端校验（与 /api/auth/login 内联实现同一规则）
// - DISABLE_TURNSTILE=true 仅非生产生效（S-R3：防 fail-open）
// - 未配置 TURNSTILE_SECRET_KEY 时开发环境免检、生产抛错
// ============================================================

export async function validateTurnstile(token: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === "development") return true; // 开发环境免检
    throw new Error("TURNSTILE_SECRET_KEY is required");
  }
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `secret=${encodeURIComponent(secret)}&response=${encodeURIComponent(token)}`,
    });
    const data = await res.json();
    return !!data.success;
  } catch (err) {
    console.error("Cloudflare Turnstile verification failed:", err);
    return false;
  }
}

/** 与 login 路由一致的 bypass 判定：仅非生产且显式关闭时跳过人机验证 */
export function isTurnstileBypassed(): boolean {
  return process.env.DISABLE_TURNSTILE === "true" && process.env.NODE_ENV !== "production";
}
