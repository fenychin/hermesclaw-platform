import { describe, it, expect, beforeEach } from "vitest";
import {
  useChatTopicsStore,
  ensureActiveTopicId,
  collapseToActiveTopic,
  type ChatTopic,
} from "../chat-topics-store";

/**
 * 聊天工作区话题 store 回归测试 —— /workspace/chat
 *
 * 【长期红线】2026-11-13 交互简化（ADMIN 反馈）锁定：
 * startNewTopic 为单视图重置语义——任何情况下调用都把工作区整体替换为一个
 * 全新空白话题（不做任何判空复用），保证【新对话】点击永远得到干净的新对话框；
 * 旧多话题横向标签已退役，历史多话题 sessionStorage 数据在 rehydrate 时收拢
 * 为激活话题（collapseToActiveTopic）。
 */

const emptyState = () => ({
  topics: [] as ChatTopic[],
  activeTopicId: "",
  inputs: {} as Record<string, string>,
  topicFocusSignal: 0,
});

describe("chat-topics-store startNewTopic 单视图重置语义", () => {
  beforeEach(() => {
    useChatTopicsStore.setState(emptyState());
  });

  it("【长期红线】任何情况下调用都产生全新空白话题（工作区始终恰好一个话题）", () => {
    const id1 = useChatTopicsStore.getState().startNewTopic();
    const id2 = useChatTopicsStore.getState().startNewTopic();
    const id3 = useChatTopicsStore.getState().startNewTopic();
    expect(id1).not.toBe(id2);
    expect(id2).not.toBe(id3);
    const { topics, activeTopicId } = useChatTopicsStore.getState();
    expect(topics).toHaveLength(1);
    expect(activeTopicId).toBe(id3);
    // 新话题必须是空白状态
    const t = topics.find((x) => x.id === id3)!;
    expect(t.title).toBe("新话题");
    expect(t.conversationId).toBeNull();
    expect(t.backgroundRunId).toBeNull();
    expect(t.isStreaming).toBe(false);
  });

  it("【长期红线】当前话题流式/已挂载历史会话/有后台任务时照样重置（零响应根因场景）", () => {
    // 复刻事故场景：从【最近】打开历史对话（?load= 回填 conversationId）后再点【新对话】
    const id1 = useChatTopicsStore.getState().startNewTopic();
    useChatTopicsStore.getState().setTopicConversationId(id1, "conv-hist-1");
    useChatTopicsStore.getState().setTopicStreaming(id1, true);
    useChatTopicsStore.getState().setTopicBackgroundRunId(id1, "bg-run-1");
    useChatTopicsStore.getState().setTopicTitleIfDefault(id1, "询价单跟进");

    const id2 = useChatTopicsStore.getState().startNewTopic();
    const { topics } = useChatTopicsStore.getState();
    expect(id2).not.toBe(id1);
    expect(topics).toHaveLength(1);
    const t = topics.find((x) => x.id === id2)!;
    expect(t.conversationId).toBeNull();
    expect(t.backgroundRunId).toBeNull();
    expect(t.isStreaming).toBe(false);
    expect(t.title).toBe("新话题");
  });

  it("【长期红线】重置时清空全部输入草稿（旧话题草稿不可达，不留脏数据）", () => {
    const id1 = useChatTopicsStore.getState().startNewTopic();
    useChatTopicsStore.getState().setTopicInput(id1, "帮我写一封开发信");
    const id2 = useChatTopicsStore.getState().startNewTopic();
    const { inputs } = useChatTopicsStore.getState();
    expect(inputs[id1]).toBeUndefined();
    expect(inputs[id2] ?? "").toBe("");
    expect(Object.keys(inputs)).toHaveLength(0);
  });

  it("每次 startNewTopic 都递增 topicFocusSignal——【新对话】点击必有可见响应（focusKey 聚焦输入框）", () => {
    const s0 = useChatTopicsStore.getState().topicFocusSignal;
    useChatTopicsStore.getState().startNewTopic();
    expect(useChatTopicsStore.getState().topicFocusSignal).toBe(s0 + 1);
    useChatTopicsStore.getState().startNewTopic();
    expect(useChatTopicsStore.getState().topicFocusSignal).toBe(s0 + 2);
  });
});

describe("collapseToActiveTopic（旧多话题数据 rehydrate 收拢）", () => {
  it("多话题收拢为激活话题，仅保留激活话题的输入草稿", () => {
    const t1 = topics0("t-1");
    const t2 = topics0("t-2");
    const t3 = topics0("t-3");
    const result = collapseToActiveTopic(
      [t1, t2, t3],
      "t-2",
      { "t-1": "草稿A", "t-2": "草稿B", "t-3": "草稿C" },
    );
    expect(result.topics).toEqual([t2]);
    expect(result.activeTopicId).toBe("t-2");
    expect(result.inputs).toEqual({ "t-2": "草稿B" });
  });

  it("激活 ID 失效时收拢到最后一个话题", () => {
    const t1 = topics0("t-1");
    const t2 = topics0("t-2");
    const result = collapseToActiveTopic([t1, t2], "gone", {});
    expect(result.topics).toEqual([t2]);
    expect(result.activeTopicId).toBe("t-2");
  });

  it("单话题数据原样通过（仅兜底修正空激活 ID）", () => {
    const t1 = topics0("t-1");
    expect(collapseToActiveTopic([t1], "t-1", { "t-1": "x" })).toEqual({
      topics: [t1],
      activeTopicId: "t-1",
      inputs: { "t-1": "x" },
    });
    expect(collapseToActiveTopic([t1], "", {}).activeTopicId).toBe("t-1");
  });
});

describe("chat-topics-store 其他行为", () => {
  beforeEach(() => {
    useChatTopicsStore.setState(emptyState());
  });

  it("setTopicConversationId / setTopicBackgroundRunId / setTopicStreaming 回填生效", () => {
    const id1 = useChatTopicsStore.getState().startNewTopic();
    expect(useChatTopicsStore.getState().topics[0].conversationId).toBeNull();
    useChatTopicsStore.getState().setTopicConversationId(id1, "conv-9");
    useChatTopicsStore.getState().setTopicBackgroundRunId(id1, "bg-9");
    useChatTopicsStore.getState().setTopicStreaming(id1, true);
    const t = useChatTopicsStore.getState().topics[0];
    expect(t.conversationId).toBe("conv-9");
    expect(t.backgroundRunId).toBe("bg-9");
    expect(t.isStreaming).toBe(true);
  });

  it("setTopicTitleIfDefault：仅默认标题时用首条消息命名", () => {
    const id1 = useChatTopicsStore.getState().startNewTopic();
    useChatTopicsStore.getState().setTopicTitleIfDefault(id1, "询价单跟进，请查收");
    expect(useChatTopicsStore.getState().topics[0].title).toBe("询价单跟进，请查收".slice(0, 16));
    // 已命名的话题不再被改名
    useChatTopicsStore.getState().setTopicTitleIfDefault(id1, "另一个标题");
    expect(useChatTopicsStore.getState().topics[0].title).toBe("询价单跟进，请查收".slice(0, 16));
  });

  it("ensureActiveTopicId：激活 ID 失效时回退到最后一个话题", () => {
    const id1 = "t-a";
    const id2 = "t-b";
    expect(ensureActiveTopicId([topics0(id1), topics0(id2)], "gone")).toBe(id2);
    expect(ensureActiveTopicId([topics0(id1)], id1)).toBe(id1);
  });
});

/** 测试辅助：按 id 构造最小话题对象 */
function topics0(id: string): ChatTopic {
  return {
    id,
    title: "新话题",
    isStreaming: false,
    hasUnread: false,
    backgroundRunId: null,
    conversationId: null,
    createdAt: Date.now(),
  };
}
