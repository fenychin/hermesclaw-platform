"use client";

import { create } from "zustand";
import { useEffect } from "react";
import type { Skill, SkillSource } from "@/types";
import { apiClient } from "@/lib/api-client";
import { clientEventBus, ClientEvents } from "@/lib/client/event-bus";

/**
 * 技能库状态管理
 * —— 数据源从 mock 迁移至 /api/skills
 * —— P2-2 修复：订阅 clientEventBus 自动失效广播
 */
interface SkillState {
  /** 全部技能列表 */
  skills: Skill[];
  /** 加载中 */
  loading: boolean;
  /** 错误信息 */
  error: string | null;
  /** 上次刷新时间（毫秒）—— 用于前端判断缓存新鲜度 */
  lastRefreshedAt: number | null;

  // ---- 操作方法 ----
  /** 从 API 加载技能列表（强制覆盖） */
  loadSkills: () => Promise<void>;
  /** 按来源过滤技能 */
  getSkillsBySource: (sources: SkillSource[]) => Skill[];
  /** 内部：单条 upsert（新增或更新） */
  upsertSkill: (skill: Skill) => void;
  /** 内部：单条删除 */
  removeSkillById: (skillId: string) => void;
}

export const useSkillStore = create<SkillState>((set, get) => ({
  skills: [],
  loading: false,
  error: null,
  lastRefreshedAt: null,

  loadSkills: async () => {
    set({ loading: true, error: null });
    try {
      // 一次取满（后端 pageSize 上限 100）：技能库页无分页控件，默认 20 条会截断同步导入的技能
      const data = await apiClient.getSkills({ page: 1, pageSize: 100 });
      set({
        skills: data.skills as Skill[],
        loading: false,
        lastRefreshedAt: Date.now(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "加载技能列表失败";
      set({ error: message, loading: false });
    }
  },

  getSkillsBySource: (sources) => {
    return get().skills.filter((s) => sources.includes(s.source));
  },

  upsertSkill: (skill) => {
    set((state) => {
      const idx = state.skills.findIndex((s) => s.id === skill.id);
      if (idx === -1) {
        return { skills: [skill, ...state.skills] };
      }
      const next = state.skills.slice();
      next[idx] = skill;
      return { skills: next };
    });
  },

  removeSkillById: (skillId) => {
    set((state) => ({
      skills: state.skills.filter((s) => s.id !== skillId),
    }));
  },
}));

/**
 * P2-2 修复（2026-07-13）：全局订阅技能域事件，自动触发后台 refetch 或本地 upsert/remove。
 *
 * 订阅策略：
 *   - SkillCreated / SkillDeleted：触发后台 refetch（数据量可能变化，分页需刷新）
 *   - SkillUpdated / SkillStatusChanged：本地 upsert（单条 patch，无需整页 refetch）
 *   - SkillReloadRequested：任何来源（用户操作、其他组件、自动化）手动触发 reload
 *   - SkillBindingChanged：技能绑定关系变化可能导致 usedByAgents 字段不一致，触发 refetch
 *
 * 触发去重：相同事件在 200ms 内多次触发只执行一次 refetch，避免高频抖动。
 *
 * 使用：
 *   在应用根组件（AppShell 或类似）调用一次即可（React 18 多次调用也安全，effect 会 cleanup）。
 */
export function useSkillEventBridge(): void {
  useEffect(() => {
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleReload = (reason: string) => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        // 只在当前不在加载中时才触发，避免叠加请求
        if (!useSkillStore.getState().loading) {
          useSkillStore.getState().loadSkills().catch(() => {
            // loadSkills 内部已经写 error 字段，这里吞掉即可
          });
        }
      }, 200);
    };

    const unsubCreated = clientEventBus.on(ClientEvents.SkillCreated, () => {
      scheduleReload("skill.created");
    });
    const unsubDeleted = clientEventBus.on(ClientEvents.SkillDeleted, () => {
      scheduleReload("skill.deleted");
    });
    const unsubReloadReq = clientEventBus.on(ClientEvents.SkillReloadRequested, () => {
      scheduleReload("skill.reload.requested");
    });
    const unsubBinding = clientEventBus.on(ClientEvents.SkillBindingChanged, () => {
      // usedByAgents 可能因绑定变化而过期，触发 refetch
      scheduleReload("skill.binding.changed");
    });

    // 状态切换 / 编辑走本地 upsert，避免 refetch 整页
    const unsubUpdated = clientEventBus.on(
      ClientEvents.SkillUpdated,
      (payload) => {
        const skill = useSkillStore
          .getState()
          .skills.find((s) => s.id === payload.skillId);
        if (skill) {
          // 不拿到完整对象则触发 refetch（payload 太薄无法本地 patch）
          scheduleReload("skill.updated-no-full-object");
        }
      },
    );
    const unsubStatus = clientEventBus.on(
      ClientEvents.SkillStatusChanged,
      (payload) => {
        useSkillStore.setState((state) => ({
          skills: state.skills.map((s) =>
            s.id === payload.skillId ? { ...s, status: payload.status } : s,
          ),
        }));
      },
    );

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      unsubCreated();
      unsubDeleted();
      unsubReloadReq();
      unsubBinding();
      unsubUpdated();
      unsubStatus();
    };
  }, []);
}