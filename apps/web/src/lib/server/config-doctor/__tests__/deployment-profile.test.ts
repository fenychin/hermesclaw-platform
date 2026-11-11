/**
 * 部署形态双信号门禁（PR-3）
 *
 * 红线：
 * 1. 缺省 = cloud → 修复关闭（fail-closed）
 * 2. enterprise/local 必须 env 与构建期信号**一致**
 * 3. kill switch 优先级最高
 * 4. 作用域硬校验拒绝系统工作区与跨租户目标
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";
import {
  assertRepairScope,
  evaluateRepairGate,
  isRepairEnabled,
  RepairScopeViolationError,
} from "../deployment-profile";

const ORIGINAL = {
  DEPLOYMENT_PROFILE: process.env.DEPLOYMENT_PROFILE,
  BUILD_EDITION: process.env.BUILD_EDITION,
  CONFIG_DOCTOR_DISABLED: process.env.CONFIG_DOCTOR_DISABLED,
};

function restore() {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe("[PR-3] evaluateRepairGate", () => {
  beforeEach(() => {
    delete process.env.DEPLOYMENT_PROFILE;
    delete process.env.BUILD_EDITION;
    delete process.env.CONFIG_DOCTOR_DISABLED;
  });
  afterEach(restore);

  it("缺省（无任何信号）→ 关闭，原因 PROFILE_NOT_ALLOWED", () => {
    const gate = evaluateRepairGate();
    expect(gate.enabled).toBe(false);
    expect(gate.deploymentProfile).toBe("cloud");
    expect(gate.buildEdition).toBe("cloud");
    expect(gate.reason).toBe("PROFILE_NOT_ALLOWED");
  });

  it("enterprise 双信号一致 → 开启", () => {
    process.env.DEPLOYMENT_PROFILE = "enterprise";
    process.env.BUILD_EDITION = "enterprise";
    expect(evaluateRepairGate().enabled).toBe(true);
    expect(isRepairEnabled()).toBe(true);
  });

  it("local 双信号一致 → 开启", () => {
    process.env.DEPLOYMENT_PROFILE = "local";
    process.env.BUILD_EDITION = "local";
    expect(isRepairEnabled()).toBe(true);
  });

  it("只改运行期 env（构建期仍为 cloud）→ 关闭，原因 BUILD_SIGNAL_MISMATCH", () => {
    process.env.DEPLOYMENT_PROFILE = "enterprise";
    process.env.BUILD_EDITION = "cloud";
    const gate = evaluateRepairGate();
    expect(gate.enabled).toBe(false);
    expect(gate.reason).toBe("BUILD_SIGNAL_MISMATCH");
  });

  it("kill switch 优先级最高", () => {
    process.env.DEPLOYMENT_PROFILE = "enterprise";
    process.env.BUILD_EDITION = "enterprise";
    process.env.CONFIG_DOCTOR_DISABLED = "1";
    const gate = evaluateRepairGate();
    expect(gate.enabled).toBe(false);
    expect(gate.reason).toBe("KILL_SWITCH");
  });

  it("cloud 双信号一致 → 仍关闭（官方云端不开放修复）", () => {
    process.env.DEPLOYMENT_PROFILE = "cloud";
    process.env.BUILD_EDITION = "cloud";
    expect(isRepairEnabled()).toBe(false);
  });
});

describe("[PR-3] assertRepairScope", () => {
  it("同工作区 → 通过", () => {
    expect(() => assertRepairScope("ws-1", "ws-1")).not.toThrow();
  });

  it("跨工作区 → 拒绝", () => {
    expect(() => assertRepairScope("ws-2", "ws-1")).toThrow(RepairScopeViolationError);
  });

  it("系统工作区 → 拒绝", () => {
    expect(() => assertRepairScope(SYSTEM_WORKSPACE_ID, SYSTEM_WORKSPACE_ID)).toThrow(
      RepairScopeViolationError,
    );
  });

  it("空 workspaceId（全局对象）→ 拒绝", () => {
    expect(() => assertRepairScope("", "")).toThrow(RepairScopeViolationError);
  });
});
