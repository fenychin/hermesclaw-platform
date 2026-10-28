/**
 * Fallback Rule Engine —— 全球罗盘 V2 内置行业规则模板引擎（服务端保底降级）
 *
 * 约束：LLM 超时 / 网络波动 / 密钥未配置时，本引擎在 100ms 内（纯字符串拼接）
 * 产出完整五章节《90 天数字员工定制部署方案》（含属地合规分析、岗位编排、
 * 知识库 ETL 工程实施与验收路线图），返回对象以降级状态标注 —— 绝不白屏。
 *
 * 本模块为同构纯函数（无 DOM / 无 IO）；编排入口在服务端 compass-proposal-engine。
 */

import {
  flattenCompassAnswers,
  type CompassSubmission,
} from "@orrix/agent-os/event-contracts";
import { COUNTRY_BASELINES, findIndustry } from "./country-industry-const";
import { computeCompassRoi } from "./roi-engine";
import { deriveBattleMap } from "./battle-map";
import { estimateKnowledgeEtl } from "./knowledge-etl";
import { ALL_COMPASS_QUESTIONS, createDefaultKnowledgePipeline } from "./compass-draft";

function answerLabel(submission: CompassSubmission, questionId: string): string {
  const q = ALL_COMPASS_QUESTIONS.find((item) => item.id === questionId);
  const raw = flattenCompassAnswers(submission)[questionId];
  if (!q || raw == null) return "未确认";
  const values = Array.isArray(raw) ? raw : [raw];
  return values
    .map((v) => q.options.find((opt) => opt.value === v)?.label ?? v)
    .join("、");
}

/**
 * 字符条形图（标准 GFM 表格内渲染，打印 PDF 不破损）：
 * 固定 10 格宽，█ 实心 + ░ 空心，如 ██████░░░░ 60%
 */
function bar(pct: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

/** 内置规则模板引擎：拼接完整五章节跨国方案（纯函数，≤100ms） */
export function buildCompassFallbackPlan(submission: CompassSubmission): string {
  const { clientProfile: profile, guardrails, country, packageMode } = submission;
  const baseline = COUNTRY_BASELINES[country];
  const money = (n: number) => `${baseline.currencySymbol}${Math.round(n).toLocaleString("en-US")}`;
  const industry = findIndustry(country, profile.industryId);
  const roi = computeCompassRoi(submission);
  const map = deriveBattleMap(flattenCompassAnswers(submission), guardrails, {
    includeExtended: packageMode === "enterprise_6x",
  });
  const pipeline = submission.knowledgePipeline ?? createDefaultKnowledgePipeline();
  const etl = estimateKnowledgeEtl(pipeline, country);
  const clientName = profile.clientName || "贵公司";

  const agentSection = map.agents
    .map(
      (agent) =>
        `### ${agent.name}（${agent.role}）\n\n${agent.skills
          .map(
            (s) =>
              `- ${s.status === "active" ? "✅" : "⏳"} **${s.label}**${
                s.status === "active" ? "（首期激活）" : "（待后续波次确认）"
              }`,
          )
          .join("\n")}`,
    )
    .join("\n\n");

  const lockSection = map.locks
    .map((l) => `- ${l.locked ? "🔒" : "⏳"} **${l.label}**：${l.detail}${l.locked ? "" : "（待启用）"}`)
    .join("\n");

  const lawSection = baseline.complianceLaws
    .map((law) => `- **${law.label}（${law.code}）**：${law.scope}`)
    .join("\n");

  const financeSection =
    packageMode === "enterprise_6x"
      ? `\n- **财务防跑冒滴漏（6+X 追加）**：${money(roi.financeLeakPlugged)}／月（${profile.branchCount} 店 × ${money(baseline.savingsBase.financeLeakPerBranchMonthly)} 基数）\n- **HR / 财务后台工时释放（6+X 追加）**：已计入省人账（额外 ${Math.round(profile.frontlineStaffCount * 8)}%）`
      : "";

  const kbSection = `### 五阶段 ETL 工程参数（现场确认）

| 阶段 | 确认配置 |
| --- | --- |
| ① 数据源盘点 | ${pipeline.assetTypes.join("、")} ｜ 文档 ${pipeline.totalDocPages.toLocaleString("en-US")} 页 ｜ 音视频 ${pipeline.totalAvHours.toLocaleString("en-US")} 小时 |
| ② 深度清洗 | ${pipeline.cleaningOperators.join("、")} |
| ③ 语义分片 | ${pipeline.chunkingMode === "parent_child" ? "父子文档层级分片" : "语义边界自适应分片"} ｜ Chunk ${pipeline.chunkSizeTokens} Token ｜ 重叠 ${pipeline.chunkOverlapPct}% |
| ④ 向量化与图谱 | Embedding：${pipeline.embeddingModel === "openai_3_large" ? "OpenAI text-embedding-3-large（3072 维）" : "BGE-M3（1024 维）"} ｜ 混合检索${pipeline.hybridRetrieval ? "已启用" : "未启用"} ｜ 知识图谱${pipeline.graphExtraction ? "已启用" : "未启用"} |
| ⑤ 落库底座 | ${pipeline.vectorStore === "pgvector" ? "PGVector（复用现有数据库）" : pipeline.vectorStore === "qdrant_milvus" ? "Qdrant / Milvus 独立集群" : "混合检索重排护栏"} |

### 工程账：人工 vs AI 自动化

| 指标 | 人工整理 | AI 自动化 ETL |
| --- | --- | --- |
| 总耗时 | ${etl.manualHours.toLocaleString("en-US")} 小时 | **${etl.aiHours.toLocaleString("en-US")} 小时**（约 ${etl.speedupMultiple} 倍提速） |
| 折算人力成本 | ${money(etl.manualLaborCost)} | 含在平台服务内 |
| 预估切片总数 | — | **${etl.estimatedChunks.toLocaleString("en-US")} chunks** |
| 向量索引内存 | — | **约 ${etl.vectorMemoryGB} GB** |
| 检索准确率基线 | 45% | **${etl.accuracyAfterPct}%+**（混合检索 + 图谱 + 重排护栏逐级叠加） |`;

  return `# ${clientName} · 90 天数字员工定制部署方案（${baseline.flag} ${baseline.label}）

> 本方案由诊断罗盘基于现场问卷实时生成（本地规则模板模式）｜生成时间：${new Date().toLocaleString("zh-HK")}

---

## 一、执行摘要与三本经营账

**企业基线**：${industry ? industry.name : "行业待定"}（${baseline.label}业态占比参考：${baseline.sectorShares.map((s) => `${s.sector} ${s.sharePct}%`).join("、")}） ｜ ${profile.branchCount} 个网点 ｜ 前线 ${profile.frontlineStaffCount} 人 ｜ 平均月薪 ${money(profile.avgMonthlySalary)} ｜ 流失/爽约率约 ${profile.noShowRatePct}%

**90 天唯一核心目标**：${profile.coreGoal === "save_labor" ? "省人账 · 释放前线重复工时" : profile.coreGoal === "save_money" ? "省钱账 · 防失血与跑冒滴漏" : profile.coreGoal === "save_time" ? "抢时账 · 响应制胜防退单" : "未确认"}

| 经营账 | 每月测算 | 口径说明 |
| --- | --- | --- |
| 省人账 · 释放工时价值 | **${money(roi.laborSaved)}** | ${profile.frontlineStaffCount} 人 × ${money(profile.avgMonthlySalary)} × 30% 机械工时释放${packageMode === "enterprise_6x" ? "（含 8% HR/财务后台释放）" : ""}，约 ${roi.laborHoursReleased.toLocaleString("en-US")} 小时/月 |
| 省钱账 · 守住毛利与止损 | **${money(roi.moneySaved)}** | 外包与试错节省 ${money(roi.outsourcingSaved)} + 防爽约/防乱打折挽回 ${money(roi.noShowRecovered)}${financeSection} |
| **两账合计** | **${money(roi.totalSaved)}／月** | 90 天预估 **${money(roi.quarterlySaved)}** |

**抢时账**：首响 ${roi.responseBeforeLabel} → **${roi.responseAfterLabel}**；查位与客诉证据包 ≤ 3 分钟；预计拦截超时退单 **${roi.interceptionTargetPct}%+**。

**📊 省钱账构成（饼图 · 占比合计 100%）**

| 构成项 | 金额/月 | 占比 | 比例条 |
| --- | --- | --- | --- |
| 外包与试错节省 | ${money(roi.outsourcingSaved)} | ${Math.round((roi.outsourcingSaved / roi.moneySaved) * 100)}% | ${bar((roi.outsourcingSaved / roi.moneySaved) * 100)} |
| 防爽约/防乱打折挽回 | ${money(roi.noShowRecovered)} | ${Math.round((roi.noShowRecovered / roi.moneySaved) * 100)}% | ${bar((roi.noShowRecovered / roi.moneySaved) * 100)} |${packageMode === "enterprise_6x" ? `
| 财务防跑冒滴漏（6+X） | ${money(roi.financeLeakPlugged)} | ${Math.round((roi.financeLeakPlugged / roi.moneySaved) * 100)}% | ${bar((roi.financeLeakPlugged / roi.moneySaved) * 100)} |` : ""}

> 📊 图表解读：${roi.noShowRecovered >= roi.outsourcingSaved ? "防爽约挽回是省钱账的最大头 —— 收紧「放飞机」比砍外包更快见效。" : "外包与试错节省是省钱账的最大头 —— 内容工业化是第一优先。"}

**属地获客与收款生态**：${baseline.privateDomainChannels.join(" / ")} ｜ ${baseline.paymentMethods.join(" / ")}

---

## 二、${baseline.flag} ${baseline.label}属地合规与治理边界分析

**法定合规铁律**（系统底层强制执行）：

${lawSection}

**四大安全锁**：

${lockSection}

- **审批矩阵**：${map.approvalSummary}
- **免审批最低折扣红线**：${guardrails.minDiscountFloorPct} 折（越线一律升级人工审批）
- **一线免审安抚额度**：${money(guardrails.frontlineSoothingQuotaHKD)}（超额自动升级）
- **单日投放熔断上限**：${money(guardrails.dailyContentBudgetCapHKD)}（触线即停 + 即时上报）

---

## 三、${packageMode === "enterprise_6x" ? "「6+X」全域企管" : "「4+X」业务增长"}岗位编排${industry ? `（${industry.name}痛点锚定）` : ""}

${industry ? `**行业核心痛点**：${industry.painPoints.join("；")}\n\n` : ""}首期已确认激活 **${map.activeSkillTotal} / ${packageMode === "enterprise_6x" ? 24 : 16}** 个子技能：

${agentSection}

**📊 子技能激活柱状图（各数字员工已确认激活数 / 4）**

| 数字员工 | 激活 / 4 | 激活率 | 比例条 |
| --- | --- | --- | --- |
${map.agents.map((a) => `| ${a.name} | ${a.activeCount} / 4 | ${Math.round((a.activeCount / 4) * 100)}% | ${bar((a.activeCount / 4) * 100)} |`).join("\n")}

> 📊 图表解读：激活率最低的模块即首访遗留分歧点，建议二次访谈优先补齐，避免排期失衡。

**📊 ICE 优先级矩阵（痛点改造排序 · 评分为规则建议，现场可校准）**

| 痛点场景 | 影响 I | 信心 C | 简易度 E | ICE 总分 | 优先级条 |
| --- | --- | --- | --- | --- | --- |
${(industry?.painPoints ?? ["重复问答耗人", "爽约与流失失血", "响应超时退单"]).map((pain, idx) => {
  const i = 5;
  const c = 4;
  const e = Math.max(1, 4 - idx);
  const score = i * c * e;
  return `| ${pain} | ${i} | ${c} | ${e} | ${score} | ${bar((score / 100) * 100)} |`;
}).join("\n")}

> 📊 图表解读：ICE 总分最高项即为 90 天试点首个切入场景，与「唯一核心目标」对齐后写入验收基线。

**📊 SWOT 态势分析（${clientName} × 数字员工团队）**

| 维度 | 现状要点 |
| --- | --- |
| **S 优势** | ${profile.branchCount} 网点规模效应 · 前线 ${profile.frontlineStaffCount} 人可释放工时池 · 已有明确唯一目标 |
| **W 劣势** | 流失/爽约率 ${profile.noShowRatePct}% · 痛点响应仍靠人工 · 知识资产未结构化 |
| **O 机会** | ${baseline.label}同业数字化仍在早期，先落地者吃掉响应速度红利 |
| **T 威胁** | 同业价格战 · 属地合规（${baseline.complianceLaws.map((l) => l.code).join("/")}）处罚风险 · 核心员工流失带走客资 |

---

## 四、企业 AI 知识库与知识图谱（RAG + Graph）工程实施方案

${kbSection}

---

## 五、90 天验收路线图

| 阶段 | 时间 | 里程碑 | 验收指标 |
| --- | --- | --- | --- |
| 首月 · 影子陪跑 | 第 1-4 周 | 通道接通、数字员工旁听学习、样本知识库清洗入库（首批 50 份高价值文档） | 草稿采纳率 ≥ 70%；检索准确率 ≥ ${etl.accuracyAfterPct}%；零误操作 |
| 次月 · 半自动 | 第 5-8 周 | 常规问答直回、锁客与审批卡片上线${packageMode === "enterprise_6x" ? "、对账与考勤核算并轨" : ""} | 首响 ≤ 3 分钟；流失/爽约率环比降 30% |
| 三月 · 灰度放量 | 第 9-12 周 | 按网点灰度放量、跨店调度与早报驾驶舱全开 | 三本账指标达成；一键熔断演练通过 |

> 全程配备 **1 秒一键熔断回滚**：任何指标异常，立即退回上一稳定状态，业务不中断。

---

### 附一：现场补充信息（客户原话 · 落地约束）

${
  Object.entries(submission.supplements).filter(([, text]) => text.trim()).length > 0
    ? Object.entries(submission.supplements)
        .filter(([, text]) => text.trim())
        .map(([qid, text]) => {
          const question = ALL_COMPASS_QUESTIONS.find((q) => q.id === qid);
          return `- **${question ? question.title.replace(/[？?]$/, "") : qid}**：${text.trim()}`;
        })
        .join("\n")
    : "（本场问卷无文字补充）"
}

### 附二：现场诊断确认记录

${ALL_COMPASS_QUESTIONS.filter((q) => flattenCompassAnswers(submission)[q.id] != null)
  .map((q) => {
    const supplement = submission.supplements[q.id]?.trim();
    return `- ${q.title.replace(/[？?]$/, "")}：${answerLabel(submission, q.id)}${supplement ? `（客户补充：${supplement}）` : ""}`;
  })
  .join("\n") || "（问卷尚未作答）"}

---

*本文件为商业方案层摘要；实施参数明细请展开「查看系统配置 JSON 摘要」。*
`;
}
