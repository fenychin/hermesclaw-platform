// @vitest-environment jsdom
/**
 * FactorySteps 向导 Step 组件族测试（阶段 3.1 / 3.2）
 *
 * 覆盖：
 * - isStepReachable 回退边界：可回退/停留，不可向前跳步（防绕过授权校验）
 * - FactoryWizardBar：三步渲染 / 活动态 / 不可达步骤禁用 / 点击回退回调
 * - StepActions：上一步/下一步渲染 / 禁用态 / 最终步骤（开始生产）样式语义
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  FactoryWizardBar, StepActions, isStepReachable, FACTORY_WIZARD_STEPS,
} from "../factory-steps";

describe("isStepReachable（回退边界纯逻辑）", () => {
  it("当前步与已到达步均可停留/回退", () => {
    expect(isStepReachable(3, 3)).toBe(true);
    expect(isStepReachable(1, 3)).toBe(true);
    expect(isStepReachable(2, 3)).toBe(true);
  });

  it("未到达的前置步骤不可跳步（防绕过授权声明）", () => {
    expect(isStepReachable(2, 1)).toBe(false);
    expect(isStepReachable(3, 1)).toBe(false);
    expect(isStepReachable(3, 2)).toBe(false);
  });
});

describe("FactoryWizardBar（步骤导航 + 回退）", () => {
  it("渲染三步：选题 / 素材与授权 / 确认生产", () => {
    render(<FactoryWizardBar current={1} maxReached={1} onSelect={() => {}} />);
    for (const s of FACTORY_WIZARD_STEPS) {
      expect(screen.getByRole("button", { name: new RegExp(s.title) })).toBeInTheDocument();
    }
  });

  it("停在步骤 1 时，步骤 2/3 禁用（不可跳步）", () => {
    render(<FactoryWizardBar current={1} maxReached={1} onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: /素材与授权/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /确认生产/ })).toBeDisabled();
  });

  it("到达步骤 3 后回退到步骤 1：点击已完成步骤触发回调", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<FactoryWizardBar current={3} maxReached={3} onSelect={onSelect} />);
    // 步骤 1/2 已完成（< current）且可达 → 可点击回退
    await user.click(screen.getByRole("button", { name: /选题/ }));
    expect(onSelect).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole("button", { name: /素材与授权/ }));
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("回退到步骤 1 后（maxReached=3），前进到 2/3 仍可点击", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<FactoryWizardBar current={1} maxReached={3} onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: /素材与授权/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /确认生产/ }));
    expect(onSelect).toHaveBeenCalledWith(3);
  });
});

describe("StepActions（步骤操作行）", () => {
  it("默认渲染下一步（非最终步带箭头），无上一步按钮", () => {
    render(<StepActions onNext={() => {}} />);
    expect(screen.getByRole("button", { name: /下一步/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /上一步/ })).not.toBeInTheDocument();
  });

  it("提供 onPrev 时渲染上一步（回退入口）", () => {
    render(<StepActions onPrev={() => {}} onNext={() => {}} />);
    expect(screen.getByRole("button", { name: /上一步/ })).toBeInTheDocument();
  });

  it("nextDisabled 时下一步禁用（授权缺失等校验）", () => {
    render(<StepActions onNext={() => {}} nextDisabled />);
    expect(screen.getByRole("button", { name: /下一步/ })).toBeDisabled();
  });

  it("isFinal 渲染开始生产语义按钮", () => {
    render(<StepActions onNext={() => {}} nextLabel="开始生产" isFinal />);
    expect(screen.getByRole("button", { name: /开始生产/ })).toBeInTheDocument();
  });
});
