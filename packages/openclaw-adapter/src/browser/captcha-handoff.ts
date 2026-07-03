/**
 * Captcha Handoff — 人工接管请求
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当自动引擎无法绕过 anti-bot / captcha 时，向 Hermes 提交人工接管请求。
 */

import type { SearchTaskEnvelope, SearchFailureReason } from "@hermesclaw/event-contracts"
import type { CaptchaHandoff, HandoffEvidence, HandoffResult } from "./types"

export interface CaptchaHandoffDeps {
  /** 提交人工接管请求的回调 */
  onHandoff: (task: SearchTaskEnvelope, reason: SearchFailureReason, evidence: HandoffEvidence) => Promise<HandoffResult>
}

export function createCaptchaHandoff(deps: CaptchaHandoffDeps): CaptchaHandoff {
  return {
    async requestHandoff(task, reason, evidence) {
      return deps.onHandoff(task, reason, evidence)
    },
  }
}
