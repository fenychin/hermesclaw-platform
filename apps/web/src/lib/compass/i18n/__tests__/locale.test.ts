/**
 * 地区语言体系测试（t 管线：短语表 → OpenCC 港繁 / en 字典 → GB 覆盖）
 */
import { describe, expect, it } from "vitest";
import { t, tOmit, localeForCountry } from "@/lib/compass/i18n/locale";

describe("localeForCountry", () => {
  it("国家 → 语言映射", () => {
    expect(localeForCountry("hk")).toBe("zh-HK");
    expect(localeForCountry("cn")).toBe("zh-CN");
    expect(localeForCountry("us")).toBe("en-US");
    expect(localeForCountry("uk")).toBe("en-GB");
  });
});

describe("t（zh-HK 粤语繁体管线：短语表 → OpenCC）", () => {
  it("领域短语先于字级转换（docx 措辞对齐）", () => {
    expect(t("数字员工", "hk")).toBe("數碼員工");
    expect(t("客服 Agent", "hk")).toBe("客戶服務 Agent");
    expect(t("门店", "hk")).toBe("分店");
    expect(t("定金锁客官", "hk")).toBe("訂金鎖客官");
    expect(t("签核", "hk")).toBe("簽核");
  });

  it("整句转换（题干样本）", () => {
    expect(t("目前最核心的获客渠道是哪一个？", "hk")).toBe(
      "目前最核心的獲客渠道是哪一個？",
    );
  });

  it("zh-CN 直出", () => {
    expect(t("数字员工", "cn")).toBe("数字员工");
  });
});

describe("t（en 字典）", () => {
  it("题干/选项命中字典", () => {
    expect(t("目前最核心的获客渠道是哪一个？", "us")).toBe(
      "Which is your core customer acquisition channel?",
    );
    expect(t("WhatsApp 私域", "us")).toBe("WhatsApp private domain");
  });

  it("未命中回退 zh-CN 源文本", () => {
    expect(t("不存在的字符串xyz", "us")).toBe("不存在的字符串xyz");
  });
});

describe("tOmit（en 未译次级文本隐藏，防中英混排）", () => {
  it("命中则翻译", () => {
    expect(tOmit("决定营销 Agent 首月兵力投放的主战场", "us")).toBe(
      "Decides where the Marketing Agent focuses in month one",
    );
  });
  it("未命中返回空串（zh 系不受影响）", () => {
    expect(tOmit("不存在的长说明文本abc", "us")).toBe("");
    expect(tOmit("不存在的长说明文本abc", "hk")).not.toBe("");
  });
});
