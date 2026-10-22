import ProjectDetailClient from "./page-client";

/** P2-2 单轮运行详情（Next 16：params 为 Promise） */
export default async function GrowthProjectDetailPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  return <ProjectDetailClient runId={runId} />;
}
