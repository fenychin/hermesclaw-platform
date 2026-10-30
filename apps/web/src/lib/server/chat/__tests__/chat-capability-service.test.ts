/**
 * Chat 能力调用服务 —— 纯函数单测（斜杠命令解析 / 连接器动作映射）
 *
 * 背景（2026-10-30）：对话中 `/技能名` 调用技能时，旧实现只在客户端 prompt
 * 追加一句「用户触发了以下技能命令」，从未加载 SKILL.md，模型无法按技能执行。
 * 本服务把斜杠命令解析为真实 Skill 并注入完整 SKILL.md。
 */
import { describe, it, expect } from "vitest";
import {
  extractSlashSkillNames,
  buildConnectorActions,
  canInvokeConnector,
} from "../chat-capability-service";

describe("extractSlashSkillNames", () => {
  it("[长期红线] 解析 /技能名 并归一化为小写", () => {
    expect(extractSlashSkillNames("/ft-inquiry-grading 帮我评级")).toEqual([
      "ft-inquiry-grading",
    ]);
    expect(extractSlashSkillNames("请用 /FT-Inquiry-Grading 处理")).toEqual([
      "ft-inquiry-grading",
    ]);
  });

  it("支持中文全角斜杠与中文标点分隔", () => {
    expect(extractSlashSkillNames("你好，／ft-quote-generator：帮我报价")).toEqual([
      "ft-quote-generator",
    ]);
  });

  it("支持多个技能、去重、保持出现顺序", () => {
    expect(
      extractSlashSkillNames("/ft-inquiry-grading 和 /ft-quote-generator，再来一次 /ft-inquiry-grading"),
    ).toEqual(["ft-inquiry-grading", "ft-quote-generator"]);
  });

  it("不把 URL 解析为技能候选", () => {
    expect(extractSlashSkillNames("参考 https://github.com/owner/repo 安装")).toEqual([]);
  });

  it("空文本 / 无斜杠命令返回空数组", () => {
    expect(extractSlashSkillNames("")).toEqual([]);
    expect(extractSlashSkillNames("普通对话，没有命令")).toEqual([]);
  });

  it("最多返回 5 个候选（单轮自动加载上限）", () => {
    const text = ["/a-skill", "/b-skill", "/c-skill", "/d-skill", "/e-skill", "/f-skill"].join(" ");
    expect(extractSlashSkillNames(text)).toHaveLength(5);
  });
});

describe("buildConnectorActions", () => {
  it("http / email / github 提供可执行动作", () => {
    expect(buildConnectorActions("http").map((a) => a.name)).toEqual(["http.request"]);
    expect(buildConnectorActions("email").map((a) => a.name)).toEqual(["email.send"]);
    expect(buildConnectorActions("github").map((a) => a.name)).toEqual(["github.fetch"]);
  });

  it("无执行通道的连接器返回空数组（prompt 会明确告知暂无通道）", () => {
    expect(buildConnectorActions(null)).toEqual([]);
  });
});

describe("canInvokeConnector RBAC", () => {
  it("[长期红线] HTTP 外发仅 ADMIN/OWNER 可用（对齐 /execute 路由）", () => {
    expect(canInvokeConnector("ADMIN", "http")).toBe(true);
    expect(canInvokeConnector("OWNER", "http")).toBe(true);
    expect(canInvokeConnector("MEMBER", "http")).toBe(false);
    expect(canInvokeConnector("VIEWER", "http")).toBe(false);
  });

  it("[长期红线] 邮件/GitHub 需要 MEMBER 及以上（对齐 email/send 路由）", () => {
    expect(canInvokeConnector("MEMBER", "email")).toBe(true);
    expect(canInvokeConnector("MEMBER", "github")).toBe(true);
    expect(canInvokeConnector("VIEWER", "email")).toBe(false);
    expect(canInvokeConnector("VIEWER", "github")).toBe(false);
  });

  it("非法/缺失角色按 VIEWER 保守处理", () => {
    expect(canInvokeConnector(undefined, "email")).toBe(false);
    expect(canInvokeConnector("SUPERUSER", "http")).toBe(false);
    expect(canInvokeConnector("", "github")).toBe(false);
  });

  it("无执行通道的连接器一律不可调用", () => {
    expect(canInvokeConnector("OWNER", null)).toBe(false);
  });
});
