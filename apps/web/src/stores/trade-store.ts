"use client";

import { create } from "zustand";
import type { HarnessProposal } from "@/types";
import { apiClient } from "@/lib/api-client";

/** 工作台建议面板可展示的行业情报占位类型（行业实现由发行版/行业包提供） */
interface IntelSuggestion {
  id: string;
  type: string;
  title: string;
  summary: string;
}

/**
 * 工作台共享状态（ORRIX OS 底座）
 *
 * 底座只保留 Harness 提案相关能力（进化提案审批）；需求/方案/情报等
 * 行业数据已随行业包迁出，`intelligence` 保留空占位以兼容通用建议面板。
 */
interface TradeState {
  intelligence: IntelSuggestion[];
  harnessProposals: HarnessProposal[];
  loading: boolean;
  error: string | null;
  loadIntelligence: () => Promise<void>;
  loadProposals: () => Promise<void>;
  approveProposal: (id: string, reviewedBy: string, confirm?: boolean) => Promise<void>;
  rejectProposal: (id: string, reviewedBy: string) => Promise<void>;
}

export const useTradeStore = create<TradeState>((set, get) => ({
  intelligence: [],
  harnessProposals: [],
  loading: false,
  error: null,

  loadIntelligence: async () => {
    // 行业情报已迁出底座：保持空占位；发行版可注入行业 operation 拉取后写入本 store。
    set({ intelligence: [] });
  },

  loadProposals: async () => {
    set({ loading: true, error: null });
    try {
      const data = await apiClient.getProposals();
      set({
        harnessProposals: data.proposals as HarnessProposal[],
        loading: false,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "加载提案列表失败";
      set({ error: message, loading: false });
    }
  },

  approveProposal: async (id, reviewedBy, confirm = false) => {
    // 不做乐观更新：L3 缺确认会 409、L4 会 403，须等后端放行后再落地状态，
    // 否则会先误显示「已批准」。失败上抛供 UI 弹确认 / 提示。
    await apiClient.reviewProposal(id, "approve", reviewedBy, confirm);
    set((state) => ({
      harnessProposals: state.harnessProposals.map((p) =>
        p.id === id
          ? {
              ...p,
              status: "approved" as const,
              reviewedBy,
              reviewedAt: new Date().toISOString(),
            }
          : p,
      ),
    }));
  },

  rejectProposal: async (id, reviewedBy) => {
    // 乐观更新
    set((state) => ({
      harnessProposals: state.harnessProposals.map((p) =>
        p.id === id
          ? {
              ...p,
              status: "rejected" as const,
              reviewedBy,
              reviewedAt: new Date().toISOString(),
            }
          : p,
      ),
    }));
    try {
      await apiClient.reviewProposal(id, "reject", reviewedBy);
    } catch {
      get().loadProposals();
    }
  },
}));
