import { describe, it, expect } from "vitest"
import {
  SkillDraftSchema,
  SKILL_DRAFT_VERSION,
  type SkillDraft,
} from "../skill-draft"

const valid: SkillDraft = {
  draftId: "draft_001",
  sourceSkillId: "skill_email_followup",
  workspaceId: "ws_default",
  proposedBy: "agent",
  trigger: "高频失败 5 次触发自我升级",
  proposedContent: "name: skill_email_followup_v2\nsteps:\n  - ...\n",
  rationale: "原 Skill 在 GDPR 区域邮件模板缺失导致 5 次失败",
  status: "draft",
  createdAt: "2026-07-06T10:00:00.000Z",
  version: SKILL_DRAFT_VERSION,
}

describe("SkillDraft Schema（M11.2 #10 Skill 自学习契约）", () => {
  it("合法 payload 通过", () => {
    const parsed = SkillDraftSchema.parse(valid)
    expect(parsed.draftId).toBe("draft_001")
    expect(parsed.proposedBy).toBe("agent")
    expect(parsed.status).toBe("draft")
    expect(parsed.version).toBe(SKILL_DRAFT_VERSION)
  })

  it("枚举：proposedBy 必须为 user/agent/system", () => {
    expect(() =>
      SkillDraftSchema.parse({ ...valid, proposedBy: "robot" })
    ).toThrow()
  })

  it("枚举：status 必须为 draft/approved/rejected", () => {
    expect(() =>
      SkillDraftSchema.parse({ ...valid, status: "deleted" })
    ).toThrow()
  })

  it("必填字段缺失会失败", () => {
    const { draftId, ...rest } = valid
    expect(() => SkillDraftSchema.parse(rest)).toThrow()
    expect(() =>
      SkillDraftSchema.parse({ ...valid, trigger: "" })
    ).toThrow()
  })

  it("createdAt 必须是 ISO8601", () => {
    expect(() =>
      SkillDraftSchema.parse({ ...valid, createdAt: "not-a-date" })
    ).toThrow()
  })

  it("SKILL_DRAFT_VERSION 常量存在且非空", () => {
    expect(SKILL_DRAFT_VERSION.length).toBeGreaterThan(0)
  })
})