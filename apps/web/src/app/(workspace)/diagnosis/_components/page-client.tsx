"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Bot,
  Calculator,
  ChevronLeft,
  ChevronRight,
  FileSearch,
  FileText,
  Gauge,
  HardDrive,
  Headphones,
  LayoutDashboard,
  Megaphone,
  RotateCcw,
  ScanText,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  TrendingUp,
  Users,
  Wallet,
  Zap,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/common/page-header";
import { LabeledSlider } from "./labeled-slider";
import { StepProfile } from "./step-profile";
import { PackageSwitcher } from "./package-switcher";
import { QuestionCard } from "./question-card";
import { KbPipelineStagePanel } from "./kb-pipeline-stages";
import { RoiPanel } from "./roi-panel";
import { BattleMapPanel } from "./battle-map-panel";
import { PlanPanel } from "./plan-panel";
import { SignoffPanel } from "./signoff-panel";
import { questionsForMode } from "@/lib/diagnosis/questions";
import { FINANCE_QUESTIONS, HR_QUESTIONS } from "@/lib/compass/extended-questions";
import {
  createInitialCompassDraft,
  toCompassSubmission,
  type CompassClientProfile,
} from "@/lib/compass/compass-draft";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";
import { COUNTRY_BASELINES, findIndustry } from "@/lib/compass/country-industry-const";
import type {
  AnswerValue,
  BusinessGuardrails,
  ModuleId,
  SurveyMode,
  SurveyQuestion,
} from "@/lib/diagnosis/types";
import {
  flattenCompassAnswers,
  type CompassCountry,
  type CompassPackageMode,
  type CompassSubmission,
  type KnowledgePipeline,
} from "@orrix/agent-os/event-contracts";
import { createDefaultKnowledgePipeline } from "@/lib/compass/compass-draft";
import type { CompassDraft } from "@/lib/compass/compass-draft";
import { cn } from "@/lib/utils";
import { t, tOmit } from "@/lib/compass/i18n/locale";

const MODULE_ICONS: Partial<Record<ModuleId, typeof Megaphone>> = {
  marketing: Megaphone,
  sales: TrendingUp,
  support: Headphones,
  ops: LayoutDashboard,
  hr: Users,
  finance: Wallet,
  governance: ShieldCheck,
};

const MODULE_SHORT_LABELS: Record<ModuleId, string> = {
  marketing: "营销",
  sales: "销售",
  support: "客服",
  ops: "运营",
  hr: "HR",
  finance: "财务",
  governance: "X 治理",
};

const KB_STAGE_ICONS = [FileSearch, ScanText, SplitSquareHorizontal, Bot, HardDrive];
const KB_STAGE_TITLES = [
  "数据源盘点",
  "深度清洗",
  "语义分片",
  "向量化与图谱",
  "向量库落库",
];

type StepDef =
  | { kind: "profile"; label: string; icon: typeof Gauge }
  | { kind: "module"; id: ModuleId; label: string; icon: typeof Megaphone }
  | { kind: "kb"; index: number; label: string; icon: typeof Gauge };

/**
 * 全球企业 AI 诊断罗盘专家 V2.0（Global Diagnostic Compass V2.0）
 *
 * 左侧 55%：套餐切换（4+X / 6+X / 知识库基建）→ 国家与行业锚定 → 分模块向导问卷
 *          或知识库五阶段管线配置器
 * 右侧 45%：Sticky 实时驾驶舱（跨国经营账 / 套餐拓扑与 ETL 管线 / AI 方案流式 / 五拿签核）
 *
 * 状态：CompassDraft（扁平 answers）→ toCompassSubmission 契约载荷（Contract-First）。
 */
export function DiagnosisWorkbench() {
  const initial = createInitialCompassDraft("hk");
  const [mode, setMode] = useState<SurveyMode>(initial.mode);
  const [packageMode, setPackageMode] = useState<CompassPackageMode>(initial.packageMode);
  const [country, setCountry] = useState<CompassCountry>(initial.country);
  const [profile, setProfile] = useState<CompassClientProfile>(initial.profile);
  const [guardrails, setGuardrails] = useState<BusinessGuardrails>(initial.guardrails);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [supplements, setSupplements] = useState<Record<string, string>>({});
  const [knowledge, setKnowledge] = useState<KnowledgePipeline>(initial.knowledge);
  const [fiveGets, setFiveGets] = useState(initial.fiveGets);
  const [stepIndex, setStepIndex] = useState(0);
  const [tab, setTab] = useState("roi");
  // 自我升级：历史高频洞察（注入蓝图推荐态）
  const [insights, setInsights] = useState<Record<string, number> | undefined>(undefined);

  const draft: CompassDraft = useMemo(
    () => ({ mode, packageMode, country, profile, guardrails, answers, supplements, knowledge, fiveGets }),
    [mode, packageMode, country, profile, guardrails, answers, supplements, knowledge, fiveGets],
  );

  // 契约载荷：右侧驾驶舱与方案生成接口的唯一输入（服务端同 schema 严格校验）
  const submission: CompassSubmission = useMemo(() => toCompassSubmission(draft), [draft]);

  // ── 题库与步骤（随套餐联动）─────────────────────
  const baseQuestions = useMemo(() => questionsForMode(mode), [mode]);
  const extendedQuestions = useMemo(
    () =>
      packageMode === "enterprise_6x"
        ? [...HR_QUESTIONS, ...FINANCE_QUESTIONS].filter((q) => mode === "deep" || q.core)
        : [],
    [packageMode, mode],
  );
  const visibleQuestions: SurveyQuestion[] = useMemo(
    () => [...baseQuestions, ...extendedQuestions],
    [baseQuestions, extendedQuestions],
  );

  const steps: StepDef[] = useMemo(() => {
    const profileStep: StepDef = { kind: "profile", label: "企业基线", icon: Gauge };
    if (packageMode === "knowledge_infra") {
      return [
        profileStep,
        ...KB_STAGE_TITLES.map((label, index) => ({
          kind: "kb" as const,
          index,
          label,
          icon: KB_STAGE_ICONS[index],
        })),
      ];
    }
    const moduleIds: ModuleId[] = [
      "marketing",
      "sales",
      "support",
      "ops",
      ...(packageMode === "enterprise_6x" ? (["hr", "finance"] as ModuleId[]) : []),
      "governance",
    ];
    return [
      profileStep,
      ...moduleIds.map((id) => ({
        kind: "module" as const,
        id,
        label: MODULE_SHORT_LABELS[id],
        icon: MODULE_ICONS[id] ?? Megaphone,
      })),
    ];
  }, [packageMode]);

  const step = steps[Math.min(stepIndex, steps.length - 1)];
  const currentModule = step.kind === "module" ? step.id : null;

  const setAnswer = (questionId: string, value: AnswerValue) =>
    setAnswers((prev) => ({ ...prev, [questionId]: value }));

  const setSupplement = (questionId: string, text: string) =>
    setSupplements((prev) => ({ ...prev, [questionId]: text }));

  const handleCountryChange = (next: CompassCountry) => {
    const baseline = COUNTRY_BASELINES[next];
    setCountry(next);
    setProfile((prev) => ({
      ...prev,
      industryId: "", // 行业字典随国家切换，清空待重选
      avgMonthlySalary: Math.min(
        baseline.salarySliderMax,
        Math.max(baseline.salarySliderMin, baseline.baselineFrontlineSalary),
      ),
    }));
  };

  const handleIndustryChange = (industryId: string) => {
    setProfile((prev) => ({ ...prev, industryId }));
    // 切换行业自动预填默认三多痛点答案（映射来自常量层行业字典）
    const prefill = findIndustry(country, industryId)?.prefillAnswers;
    if (!prefill) return;
    setAnswers((prev) => ({ ...prev, ...prefill }));
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/diagnosis/insights");
        if (res.ok) {
          const body = (await res.json()) as { insights?: Record<string, number> };
          if (!cancelled && body.insights && Object.keys(body.insights).length > 0) {
            setInsights(body.insights);
          }
        }
      } catch {
        /* 洞察不可用不影响工作台 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 历史方案载入工作台：契约反解回填全部状态（免重复作答） */
  const restoreFromSubmission = useCallback((restored: CompassSubmission) => {
    setMode(restored.mode);
    setPackageMode(restored.packageMode);
    setCountry(restored.country);
    setProfile({ ...restored.clientProfile });
    setGuardrails({ ...restored.guardrails });
    const flat = flattenCompassAnswers(restored);
    setAnswers({ ...flat });
    setSupplements({ ...restored.supplements });
    setKnowledge(restored.knowledgePipeline ?? createDefaultKnowledgePipeline());
    setFiveGets({ ...restored.fiveGetsChecklist });
    setStepIndex(0);
    setTab("roi");
  }, []);

  // ── 进度（套餐 1/2 按题计；套餐 3 按阶段计）──────────────
  const answeredCount = visibleQuestions.filter((q) => answers[q.id] != null).length +
    (profile.industryId ? 1 : 0) +
    (profile.coreGoal ? 1 : 0);
  const totalCount = visibleQuestions.length + 2;
  const progressPct =
    packageMode === "knowledge_infra"
      ? Math.round(((stepIndex + 1) / steps.length) * 100)
      : Math.round((answeredCount / totalCount) * 100);

  const canGoNext =
    step.kind === "profile" ? Boolean(profile.industryId && profile.coreGoal) : true;

  const loadPreset = (key: string) => {
    const preset = DEMO_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const d = preset.draft;
    setMode(d.mode);
    setPackageMode(d.packageMode);
    setCountry(d.country);
    setProfile({ ...d.profile });
    setGuardrails({ ...d.guardrails });
    setAnswers({ ...d.answers });
    setKnowledge({ ...d.knowledge });
    setFiveGets({ ...d.fiveGets });
    setStepIndex(0);
  };

  const reset = () => {
    const fresh = createInitialCompassDraft(country);
    setMode(fresh.mode);
    setPackageMode(fresh.packageMode);
    setProfile(fresh.profile);
    setGuardrails(fresh.guardrails);
    setAnswers({});
    setSupplements({});
    setKnowledge(fresh.knowledge);
    setFiveGets(fresh.fiveGets);
    setStepIndex(0);
  };

  return (
    <div className="mx-auto w-full max-w-[1700px] px-4 py-6 md:px-6">
      {/* 打印专属样式：隐藏 AppShell 侧边栏/顶栏，解除高度裁剪，白底黑字长文打印 */}
      <style media="print">{`
        @media print {
          aside, header { display: none !important; }
          html, body { background: #fff !important; }
          div.flex.h-screen, main { display: block !important; height: auto !important; overflow: visible !important; }
          main * { overflow: visible !important; max-height: none !important; }
          main { color: #171717 !important; background: #fff !important; padding: 0 !important; }
          main .mx-auto { max-width: 100% !important; padding: 0 !important; }
          main * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>

      <PageHeader
        title="全球诊断罗盘 V2.0"
        description="四国边界基线（🇭🇰🇨🇳🇺🇸🇬🇧）· 香港 Top 20 行业锚定 · 三大套餐（4+X / 6+X / 知识库基建）· 属地合规 · 实时算账与方案生成"
      />

      {/* 第二排：四国样板快捷胶囊 + 重置（独立成行，避免窄屏挤压标题） */}
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        {DEMO_PRESETS.map((preset) => (
          <Button
            key={preset.key}
            size="sm"
            variant="outline"
            className="max-w-56"
            onClick={() => loadPreset(preset.key)}
          >
            <span className="truncate">{preset.label}</span>
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={reset} className="ml-auto">
          <RotateCcw className="size-3.5" />
          重置
        </Button>
      </div>

      {/* 三大套餐切换器 */}
      <div className="mb-4 print:hidden">
        <PackageSwitcher
          value={packageMode}
          country={country}
          onChange={(next) => {
            setPackageMode(next);
            setStepIndex(0);
          }}
        />
      </div>

      {/* 模式切换 + 进度（整行横向展开） */}
      <Card className="mb-4 print:hidden">
        <CardContent className="flex flex-col gap-3 py-4">
          <div role="radiogroup" aria-label="问卷模式" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <ModeButton
              active={mode === "quick"}
              onClick={() => setMode("quick")}
              icon={<Zap className="size-4" />}
              title="8 分钟首访破冰"
              desc={packageMode === "knowledge_infra" ? "核心配置速览" : "核心题作答"}
            />
            <ModeButton
              active={mode === "deep"}
              onClick={() => setMode("deep")}
              icon={<Search className="size-4" />}
              title="30 分钟深度立项"
              desc={packageMode === "enterprise_6x" ? "全量 52 题" : "全量 40 题"}
            />
          </div>
          <div className="flex items-center gap-3">
            <Progress value={progressPct} className="h-1.5 flex-1" />
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {packageMode === "knowledge_infra"
                ? `阶段 ${Math.min(stepIndex + 1, steps.length - 1) || 1}/${steps.length - 1}`
                : `${answeredCount}/${totalCount} 已答`}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* 步骤条（整行） */}
      <div className="mb-4 flex items-center gap-1 overflow-x-auto pb-1 print:hidden">
        {steps.map((s, i) => {
          const active = i === stepIndex;
          const passed = i < stepIndex;
          const Icon = s.icon;
          return (
            <button
              key={s.kind === "kb" ? `kb-${s.index}` : s.kind === "profile" ? "profile" : s.id}
              type="button"
              onClick={() => setStepIndex(i)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors",
                active
                  ? "border-brand bg-brand/10 font-medium text-brand"
                  : passed
                    ? "border-success/40 bg-success/5 text-success"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />
              {s.kind === "profile"
                ? `Step 0 · ${s.label}`
                : s.kind === "kb"
                  ? `S${s.index + 1} · ${s.label}`
                  : `Step ${i} · ${s.label}`}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-4 lg:flex-row">
        {/* ════════ 左侧：向导问卷区（55%）════════ */}
        <section className="flex w-full flex-col gap-4 lg:w-[55%] print:hidden">
          {/* 当前步骤内容 */}
          <Card>
            <CardContent className="space-y-6 py-5">
              {step.kind === "profile" ? (
                <>
                  <StepHeader
                    title={t("Step 0 · 国家行业锚定与企业基线", country)}
                    subtitle={t("先选国家与行业（自动切换货币、合规与痛点锚点），右侧算账随滑块即时跳动", country)}
                  />
                  <StepProfile
                    profile={profile}
                    country={country}
                    onProfileChange={(patch) => setProfile((prev) => ({ ...prev, ...patch }))}
                    onCountryChange={handleCountryChange}
                    onIndustryChange={handleIndustryChange}
                  />
                </>
              ) : step.kind === "kb" ? (
                <>
                  <StepHeader
                    title={`S${step.index + 1} · ${KB_STAGE_TITLES[step.index]}`}
                    subtitle={KB_STAGE_SUBTITLES[step.index]}
                  />
                  <KbPipelineStagePanel
                    stageIndex={step.index}
                    pipeline={knowledge}
                    country={country}
                    onChange={(patch) => setKnowledge((prev) => ({ ...prev, ...patch }))}
                  />
                </>
              ) : (
                <>
                  <StepHeader
                    title={t(`Step ${stepIndex} · ${MODULE_LABELS[currentModule as ModuleId] ?? ""}`, country)}
                    subtitle={tOmit(MODULE_SUBTITLES[currentModule as ModuleId] ?? "", country)}
                  />
                  <div className="space-y-7">
                    {visibleQuestions
                      .filter((q) => q.module === currentModule)
                      .map((q, idx) => (
                        <QuestionCard
                          key={q.id}
                          question={q}
                          index={idx}
                          value={answers[q.id]}
                          onChange={(v) => setAnswer(q.id, v)}
                          supplement={supplements[q.id]}
                          onSupplementChange={(text) => setSupplement(q.id, text)}
                          country={country}
                        />
                      ))}
                  </div>
                  {currentModule === "marketing" && (
                    <GuardrailSection
                      label="单日内容生成与投流测试熔断上限"
                      description="当日测试消耗触及该上限时，数字员工自动停止投放并上报，防止预算失控"
                      guardrails={guardrails}
                      onChange={setGuardrails}
                      guardrailKey="dailyContentBudgetCapHKD"
                    />
                  )}
                  {currentModule === "sales" && (
                    <GuardrailSection
                      label="免审批最低折扣红线"
                      description="高于该折扣（如 85 折）数字员工可按授权直接执行；触碰红线一律升级人工审批"
                      guardrails={guardrails}
                      onChange={setGuardrails}
                      guardrailKey="minDiscountFloorPct"
                    />
                  )}
                  {currentModule === "support" && (
                    <GuardrailSection
                      label="一线客服小额免审安抚额度"
                      description="该额度内一线可即时安抚补偿，超额自动升级审批，有据可查"
                      guardrails={guardrails}
                      onChange={setGuardrails}
                      guardrailKey="frontlineSoothingQuotaHKD"
                    />
                  )}
                </>
              )}
            </CardContent>
          </Card>

          {/* 上一步 / 下一步 */}
          <div className="flex items-center justify-between">
            <Button
              variant="outline"
              size="sm"
              disabled={stepIndex === 0}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft className="size-3.5" />
              {t("上一步", country)}
            </Button>
            {stepIndex < steps.length - 1 ? (
              <Button
                size="sm"
                disabled={!canGoNext}
                onClick={() => setStepIndex((i) => Math.min(steps.length - 1, i + 1))}
              >
                {t("下一步", country)}
                <ChevronRight className="size-3.5" />
              </Button>
            ) : (
              <Button
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand-muted"
                onClick={() => setTab("plan")}
              >
                <Sparkles className="size-3.5" />
                {t("完成诊断 · 生成方案", country)}
              </Button>
            )}
          </div>
        </section>

        {/* ════════ 右侧：实时预览与算账驾驶舱（45%，Sticky）════════ */}
        <aside className="w-full lg:sticky lg:top-4 lg:h-fit lg:max-h-[calc(100vh-2rem)] lg:w-[45%] lg:overflow-y-auto print:!max-h-none print:overflow-visible">
          <Card className="print:border-0 print:p-0">
            <CardContent className="space-y-3 py-4 print:p-0">
              <Tabs value={tab} onValueChange={(v) => setTab(v || "roi")}>
                <TabsList className="w-full print:hidden">
                  <TabsTrigger value="roi">
                    <Calculator className="size-3.5" />
                    {packageMode === "knowledge_infra" ? "工程账" : "三本账"}
                  </TabsTrigger>
                  <TabsTrigger value="map">
                    <Bot className="size-3.5" />
                    套餐拓扑
                  </TabsTrigger>
                  <TabsTrigger value="plan">
                    <FileText className="size-3.5" />
                    AI 方案
                  </TabsTrigger>
                  <TabsTrigger value="signoff">
                    <BarChart3 className="size-3.5" />
                    五拿签核
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="roi" className="mt-3">
                  <RoiPanel submission={submission} />
                </TabsContent>
                <TabsContent value="map" className="mt-3">
                  <BattleMapPanel submission={submission} insights={insights} />
                </TabsContent>
                <TabsContent value="plan" className="mt-3">
                  <PlanPanel submission={submission} onRestore={restoreFromSubmission} />
                </TabsContent>
                <TabsContent value="signoff" className="mt-3">
                  <SignoffPanel
                    submission={submission}
                    fiveGets={fiveGets}
                    onChange={(patch) => setFiveGets((prev) => ({ ...prev, ...patch }))}
                  />
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  icon,
  title,
  desc,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        "flex min-h-16 flex-col items-start justify-center gap-0.5 rounded-lg border px-4 py-3 text-left transition-colors",
        active ? "border-brand bg-brand/5" : "border-border bg-card hover:bg-accent/50",
      )}
    >
      <span className="flex items-center gap-2">
        <span className={active ? "text-brand" : "text-muted-foreground"}>{icon}</span>
        <span className={cn("text-sm font-semibold", active ? "text-brand" : "text-foreground")}>
          {title}
        </span>
      </span>
      <span className="text-xs text-muted-foreground">{desc}</span>
    </button>
  );
}

function StepHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="space-y-1 border-b border-border pb-3">
      <h3 className="text-base font-semibold tracking-tight text-foreground">{title}</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
    </div>
  );
}

function GuardrailSection({
  guardrailKey,
  label,
  description,
  guardrails,
  onChange,
}: {
  guardrailKey: "dailyContentBudgetCapHKD" | "minDiscountFloorPct" | "frontlineSoothingQuotaHKD";
  label: string;
  description: string;
  guardrails: BusinessGuardrails;
  onChange: (next: BusinessGuardrails) => void;
}) {
  const isDiscount = guardrailKey === "minDiscountFloorPct";
  return (
    // relative：让内部 sr-only label 的包含块落在卡片内，防止其逃逸 main 的
    // overflow 裁剪、把整份文档撑高产生页尾虚空
    <div className="relative space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-warning" />
        <span className="text-sm font-semibold text-foreground">{label}</span>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      {isDiscount ? (
        <LabeledSlider
          label="免审批最低折扣红线"
          value={guardrails.minDiscountFloorPct}
          min={70}
          max={95}
          onChange={(v) => onChange({ ...guardrails, minDiscountFloorPct: v })}
          format={(v) => `${v} 折`}
          marks={["70 折", "95 折"]}
        />
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor={`guardrail-${guardrailKey}`} className="sr-only">
            {label}
          </Label>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tabular-nums text-brand">HK$</span>
            <Input
              id={`guardrail-${guardrailKey}`}
              type="number"
              min={0}
              step={100}
              value={guardrails[guardrailKey]}
              onChange={(e) =>
                onChange({ ...guardrails, [guardrailKey]: Math.max(0, Number(e.target.value) || 0) })
              }
              className="max-w-40"
            />
            <span className="text-xs text-muted-foreground">/ 日（熔断即停 + 即时上报）</span>
          </div>
        </div>
      )}
    </div>
  );
}

const MODULE_LABELS: Record<ModuleId, string> = {
  marketing: "营销 Agent · 流量捕手与内容工厂",
  sales: "销售 Agent · 7×24 锁客与毛利守门员",
  support: "客服 Agent · 黄金 3 分钟查单与有据止损",
  ops: "运营 Agent · 跨店调度与销冠复盘教练",
  hr: "HR Agent · 人才招聘与组织赋能",
  finance: "财务 Agent · 业财对账与资金风控",
  governance: "X 治理底座 · 钥匙、账本与紧箍咒",
};

const MODULE_SUBTITLES: Partial<Record<ModuleId, string>> = {
  hr: "CV 秒筛官 + AI 面试陪练官 + 排班考勤官 + 员工政委",
  finance: "多渠对账官 + 佣金精算师 + 发票报销审计官 + 现金流预警官",
};

const KB_STAGE_SUBTITLES = [
  "勾选企业存量资产类型，拖动滑块预估规模 —— 右侧工程账即时跳动",
  "按文档形态勾选核心清洗算子，属地合规脱敏在入库前强制执行",
  "分片太细丢上下文、太粗引噪音 —— 512 Token + 15% 重叠为行业均衡值",
  "混合检索负责「找得准」，知识图谱负责「推得动」",
  "落库底座决定检索上限 —— 宁可不答、不可乱答",
];
