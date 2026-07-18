import type { Metadata } from "next";

/** MVP 演示页 Metadata */
export const metadata: Metadata = { title: "Chat MVP（演示）" };

export default function MvpLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
