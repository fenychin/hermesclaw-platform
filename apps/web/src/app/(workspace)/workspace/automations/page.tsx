import type { Metadata } from "next";
import { AutomationsPageClient } from "./page-client";

export const metadata: Metadata = { title: "自动化" };

export default function AutomationsPage() {
  return <AutomationsPageClient />;
}
