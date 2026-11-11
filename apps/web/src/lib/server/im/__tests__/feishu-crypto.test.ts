import { describe, it, expect } from "vitest";
import crypto from "crypto";
import { FeishuCryptoError, decryptFeishuEvent } from "../feishu-crypto";

/**
 * 飞书加密事件解密回归（2026-11-11）
 *
 * 飞书事件订阅可开启「加密模式」，body 只有 { encrypt }；
 * 适配器只解析明文 event，不解密会把合法事件判为格式错误。
 * 协议：AES-256-CBC，key = SHA256(encryptKey)，IV = 密文前 16B，PKCS#7。
 */

const ENCRYPT_KEY = "feishu-encrypt-key";

function encrypt(plain: string, key = ENCRYPT_KEY): string {
  const aesKey = crypto.createHash("sha256").update(key, "utf8").digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, iv);
  return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
}

describe("飞书加密事件", () => {
  it("[长期红线] 加密事件解密后还原完整事件 JSON", () => {
    const payload = {
      schema: "2.0",
      header: { event_type: "im.message.receive_v1", token: "vt" },
      event: { message: { content: "{\"text\":\"你好\"}" } },
    };
    const decrypted = decryptFeishuEvent(encrypt(JSON.stringify(payload)), ENCRYPT_KEY);
    expect(decrypted).toEqual(payload);
  });

  it("Encrypt Key 不匹配必须拒绝（不得返回部分明文）", () => {
    const encrypted = encrypt("{}", "other-key");
    expect(() => decryptFeishuEvent(encrypted, ENCRYPT_KEY)).toThrow(FeishuCryptoError);
  });

  it("缺少 Encrypt Key / 非法 base64 / 明文非 JSON 必须拒绝", () => {
    expect(() => decryptFeishuEvent("AAAA", "")).toThrow(FeishuCryptoError);
    expect(() => decryptFeishuEvent("!!!!", ENCRYPT_KEY)).toThrow(FeishuCryptoError);
    expect(() => decryptFeishuEvent(encrypt("not-json"), ENCRYPT_KEY)).toThrow(FeishuCryptoError);
  });
});
