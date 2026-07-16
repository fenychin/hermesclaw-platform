/**
 * 静态回归扫描：ConversationProjection 字符串事实回流检测
 *
 * PR-1B 修正 4：防止"字符串事实回流"重新出现。
 *
 * 扫描目标：
 *   - apps/web/src/hooks/useChat.ts
 *   - apps/web/src/components/conversation/**
 *
 * 检测两类违规：
 *   A. P0 阻断模式（硬编码执行事实塞进 content / Streamdown）：
 *        content: JSON.stringify(workflowRun)
 *        content: `checkpointId=${checkpointId}`
 *        <Streamdown>{outputData}</Streamdown>
 *        <MarkdownRenderer content={errorMessage} />
 *
 *   B. 敏感字段直接渲染（需要人工逐项确认）：
 *        workflowRunId / checkpointId / outputData / errorMessage / receipt / reasoning
 *
 *      允许的合法用途（白名单）：
 *        - 类型、ID 透传、API 查询条件
 *        - 受控 data-* 属性
 *        - 审计字段
 *        - 专用 Evidence / Approval / Security 组件
 *
 * 退出码：
 *   0 = 通过（无 P0 阻断，B 类命中均已人工确认）
 *   1 = 失败（发现 P0 阻断模式）
 *
 * 使用：
 *   node scripts/scan-projection-fact-leak.mjs
 *   pnpm exec node scripts/scan-projection-fact-leak.mjs
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TARGETS = [
  "src/hooks/useChat.ts",
  "src/components/conversation",
];

// ============================================================
// P0 阻断模式（硬编码字符串事实回流）
// ============================================================
const P0_PATTERNS = [
  {
    name: "content: JSON.stringify(workflowRun)",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:workflowRun|run|workflow)\b/,
    hint: "禁止把 WorkflowRun 对象 JSON 化塞进 content；应使用 execution_summary block + summaryId。",
  },
  {
    name: "content: `checkpointId=${...}`",
    regex: /content\s*[:=]\s*`[^`]*\$\{[^}]*checkpointId[^}]*\}[^`]*`/,
    hint: "禁止把 checkpointId 拼进 content 字符串；应使用 redacted_notice block。",
  },
  {
    name: "content: `outputData=${...}`",
    regex: /content\s*[:=]\s*`[^`]*\$\{[^}]*outputData[^}]*\}[^`]*`/,
    hint: "禁止把 outputData 拼进 content 字符串；应使用 execution_summary block。",
  },
  {
    name: "content: errorMessage",
    regex: /content\s*[:=]\s*errorMessage\b/,
    hint: "禁止把 errorMessage 直接作为 content；应使用 redacted_notice block + reasonCode。",
  },
  {
    name: "<Streamdown>{outputData}</Streamdown>",
    regex: /<Streamdown[^>]*>\s*\{[^}]*outputData[^}]*\}/,
    hint: "Streamdown 只能接收 answer.markdown，禁止渲染 outputData。",
  },
  {
    name: "<Streamdown>{reasoning}</Streamdown>",
    regex: /<Streamdown[^>]*>\s*\{[^}]*reasoning[^}]*\}/,
    hint: "Streamdown 禁止渲染模型 reasoning；reasoning 不应作为用户可见内容。",
  },
  {
    name: "<Streamdown>{errorMessage}</Streamdown>",
    regex: /<Streamdown[^>]*>\s*\{[^}]*errorMessage[^}]*\}/,
    hint: "Streamdown 禁止渲染原始 errorMessage；应使用 redacted_notice block。",
  },
  {
    name: "<MarkdownRenderer content={errorMessage} />",
    regex: /<MarkdownRenderer[^>]*content\s*=\s*\{\s*errorMessage\s*\}/,
    hint: "MarkdownRenderer 禁止接收 errorMessage；应使用 redacted_notice block。",
  },
  {
    name: "<MarkdownRenderer content={outputData} />",
    regex: /<MarkdownRenderer[^>]*content\s*=\s*\{\s*outputData\s*\}/,
    hint: "MarkdownRenderer 禁止接收 outputData；应使用 ExecutionEvidenceCard。",
  },
  {
    name: "<MarkdownRenderer content={reasoning} />",
    regex: /<MarkdownRenderer[^>]*content\s*=\s*\{\s*reasoning\s*\}/,
    hint: "MarkdownRenderer 禁止接收 reasoning；reasoning 不应作为用户可见内容。",
  },
  {
    name: "<MarkdownRenderer content={receipt} />",
    regex: /<MarkdownRenderer[^>]*content\s*=\s*\{\s*receipt\b[^}]*\}/,
    hint: "MarkdownRenderer 禁止接收 receipt 原文；应使用 ExecutionEvidenceCard + summaryId。",
  },
  {
    name: "<MarkdownRenderer content={JSON.stringify(workflowRun)} />",
    regex: /<MarkdownRenderer[^>]*content\s*=\s*\{\s*JSON\.stringify\s*\(\s*(?:workflowRun|run|workflow)\b/,
    hint: "MarkdownRenderer 禁止接收 workflowRun JSON；应使用 ExecutionEvidenceCard。",
  },
  // PR-2: skill_activity 禁止字段泄露检测
  {
    name: "SkillActivityCard: toolArguments / rawPrompt / input",
    regex: /<SkillActivityCard[^>]*\b(?:toolArguments|rawPrompt|rawInput|input)\b/,
    hint: "SkillActivityCard 禁止接收 toolArguments/rawPrompt/input；应只接收 invocationId + label + status + evidence。",
  },
  {
    name: "SkillActivityCard: rawOutput / errorMessage / reasoning",
    regex: /<SkillActivityCard[^>]*\b(?:rawOutput|errorMessage|reasoning)\b/,
    hint: "SkillActivityCard 禁止接收 rawOutput/errorMessage/reasoning；失败时用 status=failed + reasonCode。",
  },
  {
    name: "SkillActivityCard: connectorPayload / receiptPayload / apiKey",
    regex: /<SkillActivityCard[^>]*\b(?:connectorPayload|receiptPayload|apiKey)\b/,
    hint: "SkillActivityCard 禁止接收 connectorPayload/receiptPayload/apiKey；只接收 evidence.eventCount + receiptCompleteness。",
  },
  {
    name: "content: JSON.stringify(stepRun) / skillInput",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:stepRun|skillInput|skillOutput)\b/,
    hint: "禁止把 StepRun/skillInput/skillOutput JSON 化塞进 content；应使用 skill_activity block。",
  },
  // PR-3: agent_activity 禁止字段泄露检测
  {
    name: "AgentActivityCard: systemPrompt / handoffPrompt / modelReasoning",
    regex: /<AgentActivityCard[^>]*\b(?:systemPrompt|handoffPrompt|modelReasoning)\b/,
    hint: "AgentActivityCard 禁止接收 systemPrompt/handoffPrompt/modelReasoning；应只接收 label + role + status + evidence。",
  },
  {
    name: "AgentActivityCard: agentMessage / memoryPayload / rawEvaluation",
    regex: /<AgentActivityCard[^>]*\b(?:agentMessage|memoryPayload|rawEvaluation|rawError)\b/,
    hint: "AgentActivityCard 禁止接收 agentMessage/memoryPayload/rawEvaluation/rawError；失败时用 status=failed。",
  },
  {
    name: "AgentActivityCard: instruction / inputData / output",
    regex: /<AgentActivityCard[^>]*\b(?:instruction|inputData|output)\b/,
    hint: "AgentActivityCard 禁止接收 instruction/inputData/output；只接收 evidence 聚合统计。",
  },
  {
    name: "content: JSON.stringify(subAgentTask) / orchestrationSession",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:subAgentTask|orchestrationSession|agentMessage)\b/,
    hint: "禁止把 SubAgentTask/OrchestrationSession/AgentMessage JSON 化塞进 content；应使用 agent_activity block。",
  },
  // PR-3B: evaluation_summary 禁止字段泄露检测
  {
    name: "EvaluationSummaryCard: rawRuleDefinition / rulePrompt / modelReasoning",
    regex: /<EvaluationSummaryCard[^>]*\b(?:rawRuleDefinition|rulePrompt|modelReasoning)\b/,
    hint: "EvaluationSummaryCard 禁止接收 rawRuleDefinition/rulePrompt/modelReasoning；应只接收 label + status + score + rules + evidence。",
  },
  {
    name: "EvaluationSummaryCard: rawEvidence / connectorPayload / receiptPayload",
    regex: /<EvaluationSummaryCard[^>]*\b(?:rawEvidence|connectorPayload|receiptPayload|agentMessage)\b/,
    hint: "EvaluationSummaryCard 禁止接收 rawEvidence/connectorPayload/receiptPayload/agentMessage；只接收 evidenceCompleteness 聚合状态。",
  },
  {
    name: "EvaluationSummaryCard: errorStack / internalScoreExplanation / summaryMd",
    regex: /<EvaluationSummaryCard[^>]*\b(?:errorStack|internalScoreExplanation|summaryMd)\b/,
    hint: "EvaluationSummaryCard 禁止接收 errorStack/internalScoreExplanation/summaryMd；失败时用 status=failed + recommendedAction。",
  },
  {
    name: "content: JSON.stringify(evaluationReport) / evalReport",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:evaluationReport|evalReport|evaluationResult)\b/,
    hint: "禁止把 EvaluationReport JSON 化塞进 content；应使用 evaluation_summary block。",
  },
  // PR-3C: proposal_activity 禁止字段泄露检测
  {
    name: "ProposalActivityCard: proposedChange / signalSnapshot / reasoning",
    regex: /<ProposalActivityCard[^>]*\b(?:proposedChange|signalSnapshot|reasoning)\b/,
    hint: "ProposalActivityCard 禁止接收 proposedChange/signalSnapshot/reasoning；应只接收 label + status + riskLevel + impactSummary。",
  },
  {
    name: "ProposalActivityCard: rollbackPlan / previousSnapshot / canaryMetrics",
    regex: /<ProposalActivityCard[^>]*\b(?:rollbackPlan|previousSnapshot|canaryMetrics|triggerData)\b/,
    hint: "ProposalActivityCard 禁止接收 rollbackPlan/previousSnapshot/canaryMetrics/triggerData；只接收 impactSummary 受控文本。",
  },
  {
    name: "ProposalActivityCard: evidence / riskAssessment / proposedChanges",
    regex: /<ProposalActivityCard[^>]*\b(?:evidence|riskAssessment|proposedChanges)\b/,
    hint: "ProposalActivityCard 禁止接收 evidence/riskAssessment/proposedChanges；只接收 riskLevel + automationLevel。",
  },
  {
    name: "content: JSON.stringify(harnessProposal) / proposal",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:harnessProposal|proposal|harnessProposalRecord)\b/,
    hint: "禁止把 HarnessProposal JSON 化塞进 content；应使用 proposal_activity block。",
  },
  // PR-3C: approval_activity 禁止字段泄露检测
  {
    name: "ApprovalActivityCard: inputSnapshot / policySnapshotVersion / requiredSigners",
    regex: /<ApprovalActivityCard[^>]*\b(?:inputSnapshot|policySnapshotVersion|requiredSigners)\b/,
    hint: "ApprovalActivityCard 禁止接收 inputSnapshot/policySnapshotVersion/requiredSigners；应只接收 decision + riskLevel + actionSummary。",
  },
  {
    name: "ApprovalActivityCard: signedList / leaseToken / signature / rawDecidedBy",
    regex: /<ApprovalActivityCard[^>]*\b(?:signedList|leaseToken|signature|rawDecidedBy|signerPersonalData)\b/,
    hint: "ApprovalActivityCard 禁止接收 signedList/leaseToken/signature/rawDecidedBy；审批人隐私字段不投影。",
  },
  {
    name: "content: JSON.stringify(approvalCheckpoint) / checkpoint",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:approvalCheckpoint|checkpoint|approvalCheckpointRecord)\b/,
    hint: "禁止把 ApprovalCheckpoint JSON 化塞进 content；应使用 approval_activity block。",
  },
  // PR-3C: rollback_activity 禁止字段泄露检测
  {
    name: "RollbackActivityCard: rollbackPlan / restoredArtifacts / errorMessage",
    regex: /<RollbackActivityCard[^>]*\b(?:rollbackPlan|restoredArtifacts|errorMessage)\b/,
    hint: "RollbackActivityCard 禁止接收 rollbackPlan/restoredArtifacts/errorMessage；应只接收 status + rollbackType + impactSummary。",
  },
  {
    name: "RollbackActivityCard: rawSnapshot / previousSnapshot / internalRestoreDetails",
    regex: /<RollbackActivityCard[^>]*\b(?:rawSnapshot|previousSnapshot|internalRestoreDetails)\b/,
    hint: "RollbackActivityCard 禁止接收 rawSnapshot/previousSnapshot/internalRestoreDetails；只接收 impactSummary 受控文本。",
  },
  {
    name: "content: JSON.stringify(rollbackRecord) / rollback",
    regex: /content\s*[:=]\s*JSON\.stringify\s*\(\s*(?:rollbackRecord|rollback|rollbackRecordRecord)\b/,
    hint: "禁止把 RollbackRecord JSON 化塞进 content；应使用 rollback_activity block。",
  },
  // PR-3C: 一键执行禁止模式（approve/reject/rollback 按钮直接调用 API）
  {
    name: "ProposalActivityCard: 一键 approve/reject 按钮",
    regex: /<ProposalActivityCard[^>]*\b(?:onApprove|onReject|onApproveClick|onRejectClick)\b/,
    hint: "ProposalActivityCard 禁止包含 onApprove/onReject 直接执行回调；审批必须通过 Hermes 治理 API + RBAC + AutomationGate。",
  },
  {
    name: "RollbackActivityCard: 一键 rollback 按钮",
    regex: /<RollbackActivityCard[^>]*\b(?:onRollback|onRollbackClick|onExecuteRollback)\b/,
    hint: "RollbackActivityCard 禁止包含 onRollback/onExecuteRollback 直接执行回调；回滚必须先创建 rollback request 再由人确认。",
  },
];

// ============================================================
// B 类：敏感字段命中（需要人工确认用途）
// ============================================================
const B_PATTERNS = [
  { name: "workflowRunId", regex: /\bworkflowRunId\b/ },
  { name: "checkpointId", regex: /\bcheckpointId\b/ },
  { name: "outputData", regex: /\boutputData\b/ },
  { name: "errorMessage", regex: /\berrorMessage\b/ },
  { name: "receipt", regex: /\breceipt\b/i },
  { name: "reasoning", regex: /\breasoning\b/ },
  // PR-2: skill_activity 敏感字段
  { name: "toolArguments", regex: /\btoolArguments\b/ },
  { name: "rawPrompt", regex: /\brawPrompt\b/ },
  { name: "connectorPayload", regex: /\bconnectorPayload\b/ },
  { name: "rawOutput", regex: /\brawOutput\b/ },
  { name: "receiptPayload", regex: /\breceiptPayload\b/ },
  { name: "apiKey", regex: /\bapiKey\b/i },
  // PR-3: agent_activity 敏感字段
  { name: "systemPrompt", regex: /\bsystemPrompt\b/ },
  { name: "handoffPrompt", regex: /\bhandoffPrompt\b/ },
  { name: "modelReasoning", regex: /\bmodelReasoning\b/ },
  { name: "memoryPayload", regex: /\bmemoryPayload\b/ },
  { name: "rawEvaluation", regex: /\brawEvaluation\b/ },
  // PR-3B: evaluation_summary 敏感字段
  { name: "rawRuleDefinition", regex: /\brawRuleDefinition\b/ },
  { name: "rulePrompt", regex: /\brulePrompt\b/ },
  { name: "rawEvidence", regex: /\brawEvidence\b/ },
  { name: "internalScoreExplanation", regex: /\binternalScoreExplanation\b/ },
  { name: "summaryMd", regex: /\bsummaryMd\b/ },
  // PR-3C: proposal / approval / rollback 敏感字段
  { name: "proposedChange", regex: /\bproposedChange\b/ },
  { name: "signalSnapshot", regex: /\bsignalSnapshot\b/ },
  { name: "rollbackPlan", regex: /\brollbackPlan\b/ },
  { name: "previousSnapshot", regex: /\bpreviousSnapshot\b/ },
  { name: "canaryMetrics", regex: /\bcanaryMetrics\b/ },
  { name: "triggerData", regex: /\btriggerData\b/ },
  { name: "riskAssessment", regex: /\briskAssessment\b/ },
  { name: "proposedChanges", regex: /\bproposedChanges\b/ },
  { name: "inputSnapshot", regex: /\binputSnapshot\b/ },
  { name: "policySnapshotVersion", regex: /\bpolicySnapshotVersion\b/ },
  { name: "requiredSigners", regex: /\brequiredSigners\b/ },
  { name: "signedList", regex: /\bsignedList\b/ },
  { name: "leaseToken", regex: /\bleaseToken\b/i },
  { name: "signature", regex: /\bsignature\b/i },
  { name: "restoredArtifacts", regex: /\brestoredArtifacts\b/ },
  { name: "rawSnapshot", regex: /\brawSnapshot\b/ },
  { name: "internalRestoreDetails", regex: /\binternalRestoreDetails\b/ },
];

// ============================================================
// 工具函数
// ============================================================

/**
 * 使用 ripgrep 扫描指定目录，返回匹配的文件路径列表。
 * 如 rg 不可用则回退到递归读取文件。
 */
function scanFiles(targetPath, patterns) {
  const absPath = resolve(ROOT, targetPath);
  if (!existsSync(absPath)) {
    return [];
  }

  const hits = [];
  for (const pattern of patterns) {
    // 使用 rg 扫描（排除 test 文件）
    let rgOutput = "";
    try {
      rgOutput = execSync(
        `rg -n -H --glob "!**/*.test.*" --glob "!**/__tests__/**" -e "${pattern.regex.source.replace(/"/g, '\\"')}" "${absPath}"`,
        { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
      );
    } catch (err) {
      // rg 退出码 1 = 无匹配，退出码 2 = 错误
      if (err.status === 1) {
        continue;
      }
      // rg 不可用或其他错误，回退到文件读取
      rgOutput = fallbackRead(absPath, pattern.regex);
    }

    if (rgOutput.trim()) {
      const lines = rgOutput.trim().split(/\r?\n/);
      for (const line of lines) {
        // Windows 路径包含盘符冒号（如 D:\...），使用贪婪匹配 .+ 避免 ^([^:]+) 截断
        const match = line.match(/^(.+):(\d+):(.*)$/);
        if (match) {
          hits.push({
            file: match[1].replace(/\\/g, "/"),
            line: parseInt(match[2], 10),
            text: match[3],
            patternName: pattern.name,
            hint: pattern.hint,
            severity: pattern.hint ? "P0" : "B",
          });
        }
      }
    }
  }
  return hits;
}

/**
 * 文件读取回退方案（rg 不可用时）
 */
function fallbackRead(absPath, regex) {
  const output = [];
  const { readdirSync, statSync } = require("node:fs");
  function walk(dir) {
    const entries = readdirSync(dir);
    for (const entry of entries) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (entry === "__tests__" || entry === "node_modules") continue;
        walk(full);
      } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
        if (full.includes(".test.")) continue;
        const content = readFileSync(full, "utf8");
        const lines = content.split("\n");
        lines.forEach((line, idx) => {
          if (regex.test(line)) {
            output.push(`${full.replace(/\\/g, "/")}:${idx + 1}:${line}`);
          }
        });
      }
    }
  }
  walk(absPath);
  return output.join("\n");
}

// ============================================================
// 主流程
// ============================================================

console.log("=".repeat(72));
console.log("ConversationProjection 静态回归扫描");
console.log("防止字符串事实回流（PR-1B 修正 4）");
console.log("=".repeat(72));

let p0Hits = [];
let bHits = [];

for (const target of TARGETS) {
  console.log(`\n扫描目标: ${target}`);
  const p0 = scanFiles(target, P0_PATTERNS);
  const b = scanFiles(target, B_PATTERNS);
  p0Hits.push(...p0);
  bHits.push(...b);
}

// 输出 P0 阻断结果
if (p0Hits.length > 0) {
  console.log("\n" + "=".repeat(72));
  console.log(`P0 阻断：发现 ${p0Hits.length} 处字符串事实回流`);
  console.log("=".repeat(72));
  for (const hit of p0Hits) {
    console.log(`\n  [P0] ${hit.patternName}`);
    console.log(`  文件: ${hit.file}:${hit.line}`);
    console.log(`  内容: ${hit.text.trim()}`);
    console.log(`  修复: ${hit.hint}`);
  }
} else {
  console.log("\n✓ P0 阻断模式：未命中");
}

// 输出 B 类命中（信息性，需人工确认）
if (bHits.length > 0) {
  console.log("\n" + "-".repeat(72));
  console.log(`B 类敏感字段命中：${bHits.length} 处（需人工确认用途）`);
  console.log("-".repeat(72));

  // 按文件分组
  const byFile = {};
  for (const hit of bHits) {
    if (!byFile[hit.file]) byFile[hit.file] = [];
    byFile[hit.file].push(hit);
  }

  for (const [file, hits] of Object.entries(byFile)) {
    console.log(`\n  ${file}`);
    const fields = [...new Set(hits.map(h => h.patternName))];
    console.log(`    字段: ${fields.join(", ")}`);
    console.log(`    命中行数: ${hits.length}`);
    console.log(`    请确认: 仅用于类型/ID 透传/API 查询/data-*/审计字段/专用组件`);
  }
}

console.log("\n" + "=".repeat(72));
if (p0Hits.length > 0) {
  console.log("扫描结果：FAILED（存在 P0 阻断）");
  console.log("=".repeat(72));
  process.exit(1);
} else {
  console.log("扫描结果：PASSED（无 P0 阻断；B 类命中需人工确认）");
  console.log("=".repeat(72));
  process.exit(0);
}
