import { Suspense } from "react";
import { RecentPageClient } from "@/components/pages/recent/recent-page-client";

export default function RecentPage() {
  return (
    // useSearchParams 需要在 Suspense 内部以避免 build 阶段 SSG 报错
    <Suspense fallback={null}>
      <RecentPageClient />
    </Suspense>
  );
}
