import type { Metadata } from "next";
import { DiagnosisWorkbench } from "./_components/page-client";

export const metadata: Metadata = {
  title: "全球诊断罗盘 V2.0 · 4+X 数字员工",
  description:
    "全球企业 AI 诊断罗盘专家 V2.0 —— 四国边界基线（香港/内地/美国/英国）、香港 Top 20 行业锚定、三大套餐（4+X / 6+X / 知识库基建）、属地合规与实时方案生成工作台",
};

export default function DiagnosisPage() {
  return <DiagnosisWorkbench />;
}
