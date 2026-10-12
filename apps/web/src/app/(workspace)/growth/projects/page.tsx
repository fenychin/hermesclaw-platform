import { Suspense } from "react";
import ProjectsClient from "./page-client";

export const metadata = {
  title: "项目管理 · 营销工作室",
};

export default function GrowthProjectsPage() {
  // useSearchParams 需 Suspense 边界（Next SSR 静态化要求）
  return (
    <Suspense fallback={null}>
      <ProjectsClient />
    </Suspense>
  );
}
