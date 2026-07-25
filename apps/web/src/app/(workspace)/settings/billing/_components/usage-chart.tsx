"use client";

import React from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";

interface UsageData {
  date: string;
  credits: number;
}

export default function UsageChart({ data }: { data: UsageData[] }) {
  return (
    <div className="w-full h-[300px] bg-card border border-border rounded-lg p-5 relative overflow-hidden">
      <div className="text-foreground text-sm font-semibold mb-5 select-none">
        本周期每日使用量
      </div>
      <div className="w-full h-[220px]">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 5, right: 5, left: -20, bottom: 0 }}
          >
            <defs>
              <linearGradient id="colorCredits" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--brand)" stopOpacity={0.2} />
                <stop offset="95%" stopColor="var(--brand)" stopOpacity={0.0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="date"
              stroke="var(--muted-foreground)"
              fontSize={10}
              tickLine={false}
              axisLine={false}
              dy={10}
            />
            <YAxis
              stroke="var(--muted-foreground)"
              fontSize={10}
              tickLine={false}
              axisLine={false}
              dx={-5}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--card)",
                border: "1px solid var(--border)",
                borderRadius: "12px",
                fontSize: "11px",
                color: "var(--foreground)",
              }}
              labelStyle={{ color: "var(--muted-foreground)", fontWeight: 600, marginBottom: "4px" }}
              itemStyle={{ color: "var(--brand)" }}
              cursor={{ stroke: "var(--brand)", strokeWidth: 1, strokeDasharray: "4 4" }}
            />
            <Area
              type="monotone"
              dataKey="credits"
              name="消耗积分"
              stroke="var(--brand)"
              strokeWidth={2}
              fillOpacity={1}
              fill="url(#colorCredits)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
