import ScenarioEvidenceClient from "./page-client";

/**
 * Scenario WorkflowRun 证据页（Stage 1 P1）
 *
 * 显示 AI 决策路径、执行证据、人工控制点：
 *   - WorkflowRun 状态 / 事件流
 *   - ExecutionEvent timeline
 *   - ActionReceipt 完整性
 *   - AuditLog trace
 *   - 预算状态
 */

export default async function ScenarioEvidencePage({
  params,
}: {
  params: Promise<{ bindingId: string; scenarioId: string }>;
}) {
  const { bindingId, scenarioId } = await params;
  return (
    <ScenarioEvidenceClient
      bindingId={bindingId}
      scenarioId={decodeURIComponent(scenarioId)}
    />
  );
}