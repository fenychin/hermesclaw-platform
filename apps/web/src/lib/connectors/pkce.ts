/**
 * PKCE（RFC 7636）工具 — S256 方式（2026-10-31 UIRR #030 追加）
 *
 * 背景：HubSpot 对新建应用强制要求授权请求携带 code_challenge（PKCE），
 * 否则报「缺少 code challenge 参数。此授权请求需要 PKCE」。
 *
 * 流程：start 路由生成 verifier/challenge → challenge 进授权 URL，
 * verifier 暂存 OAuth state 会话（5 分钟 TTL、单次有效）→ 回调换 token 时
 * 携带 code_verifier。纯 Node crypto，无外部依赖。
 */
import { createHash, randomBytes } from "node:crypto";

export interface PkcePair {
  /** 43-128 字符 base64url 随机串（回调换 token 时回传） */
  verifier: string;
  /** BASE64URL(SHA256(verifier))（授权 URL 明文携带） */
  challenge: string;
}

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(48).toString("base64url"); // 64 chars
  const challenge = createHash("sha256").update(verifier, "utf-8").digest("base64url");
  return { verifier, challenge };
}
