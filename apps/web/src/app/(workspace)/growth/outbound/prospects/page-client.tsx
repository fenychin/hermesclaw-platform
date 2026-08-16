"use client";

/**
 * 线索库（ORRIX §3.3.4）
 * 四问：输入=已批准数据源；AI 决策=评分；执行证据=来源证据/评分理由；人工控制点=审批。
 */
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

interface Prospect {
  id: string;
  companyName: string;
  country: string | null;
  source: string;
  score: number | null;
  status: string;
  contactName: string | null;
  contactEmail: string | null;
}

function scoreTone(score: number | null) {
  if (score == null) return "text-muted-foreground";
  if (score >= 80) return "text-emerald-600";
  if (score >= 50) return "text-amber-600";
  return "text-danger";
}

export default function ProspectsClient() {
  const { data, isLoading } = useQuery({
    queryKey: ["growth-prospects"],
    queryFn: async () => {
      const res = await fetch("/api/growth/outbound/prospects");
      return (await res.json())?.data?.prospects as Prospect[];
    },
  });

  const prospects = data ?? [];

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader
        title="线索库"
        description="每条线索带来源证据与可解释评分，可展开查看评分理由与互动历史"
      />

      {isLoading ? (
        <div className="text-sm text-muted-foreground">加载中…</div>
      ) : prospects.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center text-sm text-muted-foreground">
          <Users className="size-10 mb-3 text-muted-foreground" />
          暂无线索，先去「新建获客任务」导入已批准数据源的线索。
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>公司</TableHead>
              <TableHead>国家</TableHead>
              <TableHead>来源</TableHead>
              <TableHead>联系人</TableHead>
              <TableHead>评分</TableHead>
              <TableHead>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {prospects.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="font-medium">{p.companyName}</TableCell>
                <TableCell>{p.country ?? "—"}</TableCell>
                <TableCell>
                  <Badge variant="outline" className="text-[10px]">{p.source}</Badge>
                </TableCell>
                <TableCell>{p.contactName ?? p.contactEmail ?? "—"}</TableCell>
                <TableCell className={scoreTone(p.score)}>
                  {p.score == null ? "未评分" : p.score}
                </TableCell>
                <TableCell>{p.status}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
