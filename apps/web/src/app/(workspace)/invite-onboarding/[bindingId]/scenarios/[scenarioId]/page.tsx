import ScenarioStartClient from "./page-client";

/**
 * Scenario 启动页面（Stage 1 P1）
 *
 * 显示 ScenarioPack.displaySchema（动态步骤、风险/自动化等级）
 * 并提供 inputSchema 驱动的受控输入表单。
 *
 * 鉴权：MEMBER+
 */
export default async function ScenarioStartPage({
  params,
}: {
  params: Promise<{ bindingId: string; scenarioId: string }>;
}) {
  const { bindingId, scenarioId } = await params;
  return (
    <ScenarioStartClient
      bindingId={bindingId}
      scenarioId={decodeURIComponent(scenarioId)}
    />
  );
}