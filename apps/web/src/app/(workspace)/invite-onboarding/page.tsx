import OnboardingIndexClient from "./page-client";

/**
 * Tester Onboarding 索引页（Stage 1 P1）
 *
 * 显示当前 user 的所有 ACTIVE binding 及其可用的 ScenarioPack。
 * 提供 binding→scenario 启动入口。
 *
 * 鉴权：MEMBER+
 */
export default function OnboardingIndexPage() {
  return <OnboardingIndexClient />;
}