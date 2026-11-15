import { describe, it, expect } from "vitest";
import crypto from "crypto";
import {
  WecomCryptoError,
  buildWecomAdapterPayload,
  computeWecomSignature,
  decryptWecomPayload,
  extractWecomXmlTag,
  parseWecomXmlMessage,
  safeEqualHex,
} from "../wecom-crypto";

/**
 * 企微真实回调加解密回归（2026-11-11）
 *
 * 背景：原适配器只接受明文 JSON，生产企微回调是 AES-256-CBC 加密 XML，
 * 导致「渠道已启用但永远收不到消息」。本测试锁定官方协议：
 * - 签名：SHA1(sort(token, timestamp, nonce, encrypt))
 * - 明文结构：16B random + 4B msgLen(BE) + msg + receiveId(corpId)
 * - AES-256-CBC + 按 32 字节块 PKCS#7 填充；IV = key[0..16]
 */

const ENCODING_AES_KEY = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"; // 43 位
const CORP_ID = "ww_test_corp";
const TOKEN = "wecom-token";

function encrypt(input: {
  message: string;
  encodingAESKey?: string;
  corpId?: string;
  random?: Buffer;
}): string {
  const aesKey = input.encodingAESKey ?? ENCODING_AES_KEY;
  const key = Buffer.from(`${aesKey}=`, "base64");
  const random = input.random ?? crypto.randomBytes(16);
  const msg = Buffer.from(input.message, "utf8");
  const receiveId = Buffer.from(input.corpId ?? CORP_ID, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(msg.length, 0);
  let plain = Buffer.concat([random, len, msg, receiveId]);
  const pad = 32 - (plain.length % 32 || 32);
  const padLen = pad === 0 ? 32 : pad;
  plain = Buffer.concat([plain, Buffer.alloc(padLen, padLen)]);

  const cipher = crypto.createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64");
}

describe("企微回调签名", () => {
  it("[长期红线] 签名按 token/timestamp/nonce/encrypt 字典序排序后 SHA1", () => {
    const expected = crypto
      .createHash("sha1")
      .update([TOKEN, "1700000000", "nonce", "cipher"].sort().join(""), "utf8")
      .digest("hex");
    expect(
      computeWecomSignature({
        token: TOKEN,
        timestamp: "1700000000",
        nonce: "nonce",
        encrypt: "cipher",
      }),
    ).toBe(expected);
  });

  it("常量时间比较忽略大小写，长度/内容不等返回 false", () => {
    expect(safeEqualHex("ABCDEF", "abcdef")).toBe(true);
    expect(safeEqualHex("abcdef", "abcdee")).toBe(false);
    expect(safeEqualHex("abcdef", "abcde")).toBe(false);
  });
});

describe("企微回调解密", () => {
  it("[长期红线] 加密 XML 可解出原文与 CorpID", () => {
    const xml =
      "<xml><ToUserName><![CDATA[ww_test_corp]]></ToUserName>" +
      "<FromUserName><![CDATA[zhangsan]]></FromUserName>" +
      "<CreateTime>1700000000</CreateTime><MsgType><![CDATA[text]]></MsgType>" +
      "<Content><![CDATA[你好 ORRIX]]></Content><MsgId>123456789</MsgId>" +
      "<AgentID>1000002</AgentID></xml>";
    const encrypted = encrypt({ message: xml });
    const decrypted = decryptWecomPayload({
      encrypted,
      encodingAESKey: ENCODING_AES_KEY,
      corpId: CORP_ID,
    });
    expect(decrypted.message).toBe(xml);
    expect(decrypted.receiveId).toBe(CORP_ID);
  });

  it("CorpID 不匹配必须拒绝（防跨企业伪造）", () => {
    const encrypted = encrypt({ message: "<xml/>", corpId: "ww_other" });
    expect(() =>
      decryptWecomPayload({ encrypted, encodingAESKey: ENCODING_AES_KEY, corpId: CORP_ID }),
    ).toThrow(WecomCryptoError);
  });

  it("非法 EncodingAESKey / 非 32 字节倍数密文必须拒绝", () => {
    expect(() =>
      decryptWecomPayload({ encrypted: "AAAA", encodingAESKey: "short" }),
    ).toThrow(WecomCryptoError);
    expect(() =>
      decryptWecomPayload({ encrypted: "AAAA", encodingAESKey: ENCODING_AES_KEY }),
    ).toThrow(WecomCryptoError);
  });
});

describe("企微 XML 解析", () => {
  const xml =
    "<xml><ToUserName><![CDATA[ww_test_corp]]></ToUserName>" +
    "<FromUserName><![CDATA[zhangsan]]></FromUserName>" +
    "<CreateTime>1700000000</CreateTime><MsgType><![CDATA[text]]></MsgType>" +
    "<Content><![CDATA[你好 ORRIX]]></Content><MsgId>123456789</MsgId>" +
    "<AgentID>1000002</AgentID></xml>";

  it("提取 CDATA 标签", () => {
    expect(extractWecomXmlTag(xml, "FromUserName")).toBe("zhangsan");
    expect(extractWecomXmlTag(xml, "Missing")).toBeNull();
  });

  it("[长期红线] XML → 适配器 JSON 投影保留全部入站字段", () => {
    const parsed = parseWecomXmlMessage(xml);
    expect(parsed).toMatchObject({
      fromUserName: "zhangsan",
      msgType: "text",
      content: "你好 ORRIX",
      msgId: "123456789",
      agentId: "1000002",
      createTime: 1700000000,
    });
    expect(buildWecomAdapterPayload(parsed)).toMatchObject({
      FromUserName: "zhangsan",
      MsgId: "123456789",
      MsgType: "text",
      Content: "你好 ORRIX",
      AgentID: "1000002",
    });
  });
});
