/**
 * ORRIX OS 通用演示数据（seed-only）
 *
 * 原则（B11 数据净化）：
 * - 底座 seed 只包含**行业无关**的通用演示数据（办公/知识/客户支持/运营）；
 * - 禁止出现具体行业业务词（行业专属术语统一收敛到 capability pack，不在底座声明）；
 * - 行业数据只能来自 Industry Pack（industry-packs/**），通过安装包写入。
 *
 * ⚠️ 仅供 prisma seed 使用；UI/服务端禁止 import。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const ADMIN_WORKSPACE = "ws-admin";

export const mockSkills: any[] = [
  { id: "skill-001", name: "会议纪要整理", description: "将会议记录整理为结构化纪要、决议与待办", category: "知识管理", usedByAgents: ["agent-001"], scenarios: ["周会", "项目评审"] },
  { id: "skill-002", name: "需求分析", description: "把业务诉求拆解为可执行需求与验收标准", category: "产品协作", usedByAgents: ["agent-002"], scenarios: ["需求澄清", "迭代规划"] },
  { id: "skill-003", name: "知识库检索", description: "基于企业知识库回答问题并给出引用出处", category: "知识管理", usedByAgents: ["agent-003"], scenarios: ["内部问答", "新人培训"] },
  { id: "skill-004", name: "数据摘要", description: "对表格与指标做趋势摘要和异常提示", category: "数据分析", usedByAgents: ["agent-004"], scenarios: ["周报", "经营分析"] },
  { id: "skill-005", name: "客户支持回复", description: "基于服务话术生成客户支持回复草稿", category: "客户支持", usedByAgents: ["agent-005"], scenarios: ["工单回复", "FAQ"] },
  { id: "skill-006", name: "报告撰写", description: "按模板生成结构化周报/月报草稿", category: "文档写作", usedByAgents: ["agent-006"], scenarios: ["周报", "复盘"] },
  { id: "skill-007", name: "流程自动化", description: "把重复性操作编排为可审批的自动化流程", category: "效率工具", usedByAgents: ["agent-007"], scenarios: ["审批流转", "定时任务"] },
  { id: "skill-008", name: "内容校对", description: "检查错别字、术语一致性与格式规范", category: "文档写作", usedByAgents: ["agent-008"], scenarios: ["对外文档", "发布前校对"] },
  { id: "skill-009", name: "项目协调", description: "汇总项目进展、风险与待办并提醒责任人", category: "项目管理", usedByAgents: ["agent-009"], scenarios: ["项目站会", "里程碑"] },
  { id: "skill-010", name: "竞品资料整理", description: "汇总公开资料并生成对比摘要（不含行业预设）", category: "研究", usedByAgents: ["agent-010"], scenarios: ["市场调研", "方案准备"] },
  { id: "skill-011", name: "邮件草稿", description: "按场景生成得体的商务邮件草稿", category: "沟通协作", usedByAgents: ["agent-005"], scenarios: ["客户沟通", "内部通知"] },
  { id: "skill-012", name: "数据导出", description: "按字段与筛选条件导出结构化数据", category: "数据分析", usedByAgents: ["agent-004"], scenarios: ["报表导出", "对账"] },
].map((s) => ({
  ...s,
  version: "1.0.0",
  source: "BUILTIN" as const,
  status: "active" as const,
  inputSchema: "{}",
  outputSchema: "{}",
  updatedAt: "2026-01-01T00:00:00Z",
  workspaceId: ADMIN_WORKSPACE,
}));

export const mockAgents: any[] = [
  { id: "agent-001", name: "Avery", role: "知识管理助理", description: "整理会议纪要与内部知识，确保信息可检索、可追溯", category: ["知识管理"], bindSkills: ["skill-001", "skill-003"], bindConnectors: [], automationLevel: "L2", canDo: ["整理会议纪要", "检索企业知识库"], cannotDo: ["对外发送未经审核的内容"], stats: { todayTasks: 12, successRate: 0.95, avgDuration: "1m 40s" }, lastActive: "2026-06-06T10:00:00Z", createdAt: "2025-11-01T08:00:00Z" },
  { id: "agent-002", name: "Blake", role: "需求分析师", description: "把业务诉求拆解为需求与验收标准，辅助迭代规划", category: ["产品协作"], bindSkills: ["skill-002"], bindConnectors: [], automationLevel: "L2", canDo: ["需求拆解", "验收标准整理"], cannotDo: ["直接变更线上配置"], stats: { todayTasks: 8, successRate: 0.92, avgDuration: "2m 10s" }, lastActive: "2026-06-06T09:30:00Z", createdAt: "2025-11-05T08:00:00Z" },
  { id: "agent-003", name: "Casey", role: "知识库助手", description: "基于内部文档回答问题并给出引用，降低重复答疑成本", category: ["知识管理"], bindSkills: ["skill-003"], bindConnectors: [], automationLevel: "L1", canDo: ["内部问答", "引用出处"], cannotDo: ["访问无权限文档"], stats: { todayTasks: 31, successRate: 0.9, avgDuration: "40s" }, lastActive: "2026-06-06T10:20:00Z", createdAt: "2025-11-10T08:00:00Z" },
  { id: "agent-004", name: "Drew", role: "数据分析助理", description: "汇总指标趋势、生成摘要并提示异常", category: ["数据分析"], bindSkills: ["skill-004", "skill-012"], bindConnectors: [], automationLevel: "L2", canDo: ["趋势摘要", "异常提示", "导出数据"], cannotDo: ["修改源数据"], stats: { todayTasks: 15, successRate: 0.93, avgDuration: "2m 30s" }, lastActive: "2026-06-06T09:50:00Z", createdAt: "2025-11-15T08:00:00Z" },
  { id: "agent-005", name: "Eden", role: "客户支持助理", description: "生成客户支持回复草稿与商务邮件草稿", category: ["客户支持"], bindSkills: ["skill-005", "skill-011"], bindConnectors: [], automationLevel: "L2", canDo: ["工单回复草稿", "邮件草稿"], cannotDo: ["直接发送对外邮件", "承诺未经审批的条款"], stats: { todayTasks: 26, successRate: 0.91, avgDuration: "1m 10s" }, lastActive: "2026-06-06T10:35:00Z", createdAt: "2025-11-20T08:00:00Z" },
  { id: "agent-006", name: "Finn", role: "报告撰写助理", description: "按模板生成周报/月报与复盘草稿", category: ["文档写作"], bindSkills: ["skill-006"], bindConnectors: [], automationLevel: "L1", canDo: ["生成报告草稿", "按模板排版"], cannotDo: ["篡改原始指标"], stats: { todayTasks: 9, successRate: 0.94, avgDuration: "1m 50s" }, lastActive: "2026-06-06T09:10:00Z", createdAt: "2025-12-01T08:00:00Z" },
  { id: "agent-007", name: "Grey", role: "流程自动化助理", description: "编排重复性流程并接入审批检查点", category: ["效率工具"], bindSkills: ["skill-007"], bindConnectors: [], automationLevel: "L2", canDo: ["编排自动化流程", "创建审批检查点"], cannotDo: ["绕过审批执行高危动作"], stats: { todayTasks: 6, successRate: 0.96, avgDuration: "3m 00s" }, lastActive: "2026-06-06T08:45:00Z", createdAt: "2025-12-05T08:00:00Z" },
  { id: "agent-008", name: "Harper", role: "内容校对助理", description: "检查错别字、术语一致性与发布前格式", category: ["文档写作"], bindSkills: ["skill-008"], bindConnectors: [], automationLevel: "L1", canDo: ["校对文档", "术语一致性检查"], cannotDo: ["改变原意"], stats: { todayTasks: 21, successRate: 0.97, avgDuration: "35s" }, lastActive: "2026-06-06T10:05:00Z", createdAt: "2025-12-10T08:00:00Z" },
  { id: "agent-009", name: "Indigo", role: "项目协调助理", description: "汇总进展、风险与待办，提醒责任人跟进", category: ["项目管理"], bindSkills: ["skill-009"], bindConnectors: [], automationLevel: "L2", canDo: ["项目进展汇总", "风险提醒"], cannotDo: ["替责任人做决策"], stats: { todayTasks: 11, successRate: 0.9, avgDuration: "1m 20s" }, lastActive: "2026-06-06T09:40:00Z", createdAt: "2025-12-15T08:00:00Z" },
  { id: "agent-010", name: "Jules", role: "研究助理", description: "整理公开资料并生成对比摘要，辅助方案准备", category: ["研究"], bindSkills: ["skill-010"], bindConnectors: [], automationLevel: "L1", canDo: ["资料整理", "对比摘要"], cannotDo: ["采信单一未核实来源"], stats: { todayTasks: 7, successRate: 0.88, avgDuration: "4m 10s" }, lastActive: "2026-06-06T08:20:00Z", createdAt: "2026-01-05T08:00:00Z" },
].map((a) => ({
  ...a,
  status: "idle",
  source: "demo",
  memoryPermission: "read-write",
  harnessVersion: "1.0.0",
  industryId: null,
  templateId: null,
}));

export const mockProjects: any[] = [
  { id: "project-001", name: "内部知识库建设", type: "internal", status: "active", owner: "admin", activeAgents: ["agent-001", "agent-003"], riskPoints: ["知识授权边界"], nextActions: ["梳理文档目录", "配置访问权限"], tags: ["知识管理"], createdAt: "2026-01-10T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-002", name: "客户支持流程优化", type: "service", status: "active", owner: "admin", activeAgents: ["agent-005"], riskPoints: ["回复准确性"], nextActions: ["沉淀 FAQ", "抽检回复质量"], tags: ["客户支持"], createdAt: "2026-01-15T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-003", name: "季度运营复盘", type: "operations", status: "active", owner: "admin", activeAgents: ["agent-004", "agent-006"], riskPoints: ["指标口径不一致"], nextActions: ["统一指标口径", "生成复盘模板"], tags: ["运营"], createdAt: "2026-02-01T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-004", name: "审批流程自动化", type: "automation", status: "active", owner: "admin", activeAgents: ["agent-007"], riskPoints: ["高危动作审批"], nextActions: ["梳理审批节点", "配置自动化等级"], tags: ["自动化"], createdAt: "2026-02-10T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-005", name: "新人培训资料整理", type: "internal", status: "paused", owner: "admin", activeAgents: ["agent-003"], riskPoints: ["资料时效性"], nextActions: ["更新培训材料"], tags: ["培训"], createdAt: "2026-03-01T08:00:00Z", updatedAt: "2026-05-20T08:00:00Z" },
  { id: "project-006", name: "对外文档发布前校对", type: "content", status: "active", owner: "admin", activeAgents: ["agent-008"], riskPoints: ["对外表述风险"], nextActions: ["建立校对清单"], tags: ["文档"], createdAt: "2026-03-15T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-007", name: "项目周报自动化", type: "automation", status: "active", owner: "admin", activeAgents: ["agent-009"], riskPoints: ["数据来源分散"], nextActions: ["接入项目数据源"], tags: ["项目管理"], createdAt: "2026-04-01T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
  { id: "project-008", name: "通用方案资料沉淀", type: "research", status: "active", owner: "admin", activeAgents: ["agent-010"], riskPoints: ["来源可信度"], nextActions: ["建立来源标注规范"], tags: ["研究"], createdAt: "2026-04-15T08:00:00Z", updatedAt: "2026-06-01T08:00:00Z" },
].map((p) => ({
  ...p,
  relatedClient: null,
  country: null,
  productLine: null,
}));

export const mockMemories: any[] = [
  { id: "mem-001", type: "short", content: "本周优先完成知识库目录梳理。", summary: "知识库目录梳理", source: "seed", relatedProject: "project-001", relatedAgent: "agent-001", confidence: 0.9, frozen: false, tags: ["知识管理"], createdAt: "2026-06-01T08:00:00Z" },
  { id: "mem-002", type: "short", content: "客户支持回复需保留人工审核环节。", summary: "客户支持审核边界", source: "seed", relatedProject: "project-002", relatedAgent: "agent-005", confidence: 0.95, frozen: false, tags: ["客户支持"], createdAt: "2026-06-01T09:00:00Z" },
  { id: "mem-003", type: "short", content: "周报指标口径以财务确认版本为准。", summary: "指标口径", source: "seed", relatedProject: "project-003", relatedAgent: "agent-004", confidence: 0.9, frozen: false, tags: ["运营"], createdAt: "2026-06-01T10:00:00Z" },
  { id: "mem-004", type: "short", content: "自动化流程上线前必须配置审批检查点。", summary: "审批检查点", source: "seed", relatedProject: "project-004", relatedAgent: "agent-007", confidence: 0.95, frozen: false, tags: ["自动化"], createdAt: "2026-06-01T11:00:00Z" },
  { id: "mem-005", type: "mid", content: "企业知识库文档需按部门与敏感级别授权。", summary: "知识授权规则", source: "seed", relatedProject: "project-001", relatedAgent: "agent-003", confidence: 0.92, frozen: false, tags: ["知识管理", "权限"], createdAt: "2026-05-20T08:00:00Z" },
  { id: "mem-006", type: "mid", content: "客户工单回复模板每季度复核一次。", summary: "支持模板复核", source: "seed", relatedProject: "project-002", relatedAgent: "agent-005", confidence: 0.88, frozen: false, tags: ["客户支持"], createdAt: "2026-05-21T08:00:00Z" },
  { id: "mem-007", type: "mid", content: "运营数据导出需记录使用目的与范围。", summary: "数据导出规范", source: "seed", relatedProject: "project-003", relatedAgent: "agent-004", confidence: 0.9, frozen: false, tags: ["数据"], createdAt: "2026-05-22T08:00:00Z" },
  { id: "mem-008", type: "mid", content: "项目周报模板由项目协调助理维护。", summary: "周报模板维护", source: "seed", relatedProject: "project-007", relatedAgent: "agent-009", confidence: 0.85, frozen: false, tags: ["项目管理"], createdAt: "2026-05-23T08:00:00Z" },
  { id: "mem-009", type: "long", content: "平台治理原则：所有对外动作必须可审计、可追溯。", summary: "治理原则", source: "seed", relatedProject: null, relatedAgent: null, confidence: 0.99, frozen: true, tags: ["治理"], createdAt: "2026-04-01T08:00:00Z" },
  { id: "mem-010", type: "long", content: "平台安全原则：高危动作必须人工审批。", summary: "安全原则", source: "seed", relatedProject: null, relatedAgent: null, confidence: 0.99, frozen: true, tags: ["安全"], createdAt: "2026-04-02T08:00:00Z" },
  { id: "mem-011", type: "long", content: "数据最小化：只收集完成工作所需的最少数据。", summary: "数据最小化", source: "seed", relatedProject: null, relatedAgent: null, confidence: 0.97, frozen: true, tags: ["数据"], createdAt: "2026-04-03T08:00:00Z" },
  { id: "mem-012", type: "long", content: "所有插件/行业包安装需校验签名与兼容区间。", summary: "供应链安全", source: "seed", relatedProject: null, relatedAgent: null, confidence: 0.98, frozen: true, tags: ["供应链"], createdAt: "2026-04-04T08:00:00Z" },
];
