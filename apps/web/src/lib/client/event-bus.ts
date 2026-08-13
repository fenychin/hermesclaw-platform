"use client";

/**
 * 客户端事件总线（Client Event Bus）
 *
 * 用途：
 *   - Zustand store 间、组件间、useQuery 与 store 间的失效广播（invalidate）
 *   - 不依赖 SSE/WS 的轻量进程内 pub/sub
 *   - 零依赖，纯浏览器侧 API
 *
 * 设计依据（审查报告 §六 P2-2）：
 *   - useSkillStore 旧实现不监听创建/编辑/删除事件，
 *     依赖用户手动 refetch。SkillDetailPanel 在 /brain/skills 页面删除/编辑后，
 *     store 内缓存失效要等下一次手动 loadSkills。
 *   - 解决方案：store 订阅 `skill.created / updated / deleted / activated / deactivated`
 *     事件，收到后自动触发后台 refetch。
 *
 * 命名规范：
 *   - 主题使用 `<domain>.<verb>` 形式（与 event-contracts 保持一致）
 *   - payload 必须可 JSON 序列化
 *
 * 使用方式：
 *   ```ts
 *   import { clientEventBus, ClientEvents } from "@/lib/client/event-bus";
 *
 *   // 广播
 *   clientEventBus.emit(ClientEvents.SkillCreated, { skillId: "..." });
 *
 *   // 订阅（在 useEffect 中）
 *   useEffect(() => {
 *     const unsub = clientEventBus.on(ClientEvents.SkillUpdated, (payload) => {
 *       // 处理
 *     });
 *     return unsub;
 *   }, []);
 *   ```
 */

export const ClientEvents = {
  // 技能域
  SkillCreated: "skill.created",
  SkillUpdated: "skill.updated",
  SkillDeleted: "skill.deleted",
  SkillActivated: "skill.activated",
  SkillDeactivated: "skill.deactivated",
  SkillStatusChanged: "skill.status.changed", // 通用：开关切换
  SkillReloadRequested: "skill.reload.requested", // 手动触发全量 refetch

  // 技能绑定域（Agent / Project 维度）
  SkillBindingChanged: "skill.binding.changed", // 创建/删除/审批状态变化

  // Agent 域（影响 skill binding 反查）
  AgentUpdated: "agent.updated",
} as const;

export type ClientEventName = (typeof ClientEvents)[keyof typeof ClientEvents];

export interface SkillCreatedPayload {
  skillId: string;
  workspaceId?: string;
}
export interface SkillUpdatedPayload {
  skillId: string;
  workspaceId?: string;
}
export interface SkillDeletedPayload {
  skillId: string;
  workspaceId?: string;
}
export interface SkillStatusPayload {
  skillId: string;
  workspaceId?: string;
  status: "active" | "inactive" | "deprecated";
}
export interface SkillReloadPayload {
  workspaceId?: string;
  reason?: string;
}

export type ClientEventPayloads = {
  [ClientEvents.SkillCreated]: SkillCreatedPayload;
  [ClientEvents.SkillUpdated]: SkillUpdatedPayload;
  [ClientEvents.SkillDeleted]: SkillDeletedPayload;
  [ClientEvents.SkillActivated]: SkillStatusPayload;
  [ClientEvents.SkillDeactivated]: SkillStatusPayload;
  [ClientEvents.SkillStatusChanged]: SkillStatusPayload;
  [ClientEvents.SkillReloadRequested]: SkillReloadPayload;
  [ClientEvents.SkillBindingChanged]: { skillId: string; workspaceId?: string };
  [ClientEvents.AgentUpdated]: { agentId: string; workspaceId?: string };
};

type Handler<T = unknown> = (payload: T) => void;

interface BusState {
  listeners: Map<ClientEventName, Set<Handler>>;
}

class ClientEventBus {
  private listeners: Map<ClientEventName, Set<Handler>> = new Map();
  /** 调试用：记录最近 N 个事件，供 dev 排查 */
  private recentEvents: Array<{ name: ClientEventName; payload: unknown; ts: number }> = [];
  private readonly recentLimit = 50;

  /**
   * 订阅事件
   * @returns unsubscribe 函数
   */
  on<T extends ClientEventName>(
    name: T,
    handler: Handler<ClientEventPayloads[T]>,
  ): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    const wrapped = handler as Handler;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set && set.size === 0) {
        this.listeners.delete(name);
      }
    };
  }

  /**
   * 订阅一次后自动取消
   */
  once<T extends ClientEventName>(
    name: T,
    handler: Handler<ClientEventPayloads[T]>,
  ): () => void {
    const unsub = this.on(name, ((payload: unknown) => {
      unsub();
      (handler as Handler)(payload);
    }) as Handler);
    return unsub;
  }

  /**
   * 广播事件
   */
  emit<T extends ClientEventName>(name: T, payload: ClientEventPayloads[T]): void {
    // 记录最近事件
    this.recentEvents.push({ name, payload, ts: Date.now() });
    if (this.recentEvents.length > this.recentLimit) {
      this.recentEvents.shift();
    }

    const set = this.listeners.get(name);
    if (!set || set.size === 0) return;
    // 拷贝避免迭代中变更
    Array.from(set).forEach((handler) => {
      try {
        (handler as Handler<ClientEventPayloads[T]>)(payload);
      } catch (err) {
        // 单个 handler 抛错不应影响其他订阅者
        // eslint-disable-next-line no-console
        console.error(`[clientEventBus] handler error for "${name}":`, err);
      }
    });
  }

  /**
   * 清除某事件的所有订阅
   */
  removeAllListeners(name?: ClientEventName): void {
    if (name) {
      this.listeners.delete(name);
    } else {
      this.listeners.clear();
    }
  }

  /**
   * 调试用：查看最近事件
   */
  getRecentEvents(): ReadonlyArray<{ name: ClientEventName; payload: unknown; ts: number }> {
    return this.recentEvents.slice();
  }

  /**
   * 调试用：订阅者数量
   */
  listenerCount(name: ClientEventName): number {
    return this.listeners.get(name)?.size ?? 0;
  }
}

/** 进程内单例 */
export const clientEventBus = new ClientEventBus();