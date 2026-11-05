import { describe, it, expect, beforeEach } from "vitest";
import { useChatTopicsStore, ensureActiveTopicId, type ChatTopic } from "../chat-topics-store";

/**
 * 多话题（Multi-Topic）store 回归测试 —— /workspace/chat
 *
 * 【长期红线】用例 1/2 锁定 2026-11-05 ADMIN 反馈的「一次点击双开」修复：
 * addTopic 语义化判空复用——尾部话题为未触达空话题时直接复用，任何触发
 * 路径（同步双触发 / 间隔超时的重复触发）都不允许产生连续两个空「新话题」。
 */

const emptyState = () => ({
  topics: [] as ChatTopic[],
  activeTopicId: "",
  inputs: {} as Record<string, string>,
});

/** 把尾部话题的 createdAt 回拨，证明防重护栏不依赖时间窗 */
const backdateLastTopic = (ms: number) => {
  const { topics } = useChatTopicsStore.getState();
  const last = topics[topics.length - 1];
  useChatTopicsStore.setState({
    topics: topics.map((t) =>
      t.id === last.id ? { ...t, createdAt: Date.now() - ms } : t,
    ),
  });
};

describe("chat-topics-store addTopic 防重护栏", () => {
  beforeEach(() => {
    useChatTopicsStore.setState(emptyState());
  });

  it("【长期红线】同步双触发（同一事件双路径）只开一个新话题", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    const id2 = useChatTopicsStore.getState().addTopic();
    expect(id1).toBe(id2);
    const { topics } = useChatTopicsStore.getState();
    expect(topics).toHaveLength(1);
  });

  it("【长期红线】间隔超时的重复触发（>400ms，旧时间窗护栏漏洞）仍不双开", () => {
    useChatTopicsStore.getState().addTopic();
    // 回拨 1 小时：旧版 400ms 时间窗护栏在该场景下会再开一个空话题
    backdateLastTopic(60 * 60 * 1000);
    const id2 = useChatTopicsStore.getState().addTopic();
    const { topics } = useChatTopicsStore.getState();
    expect(topics).toHaveLength(1);
    expect(topics[0].id).toBe(id2);
  });

  it("尾部空话题非激活态时复用并切换激活（不新增）", () => {
    // 直接构造「激活的是旧话题、尾部是未激活空话题」的场景
    const t1 = topics0("t-1");
    const t2 = topics0("t-2");
    useChatTopicsStore.setState({ topics: [t1, t2], activeTopicId: t1.id });
    const id = useChatTopicsStore.getState().addTopic();
    expect(id).toBe("t-2");
    expect(useChatTopicsStore.getState().topics).toHaveLength(2);
    expect(useChatTopicsStore.getState().activeTopicId).toBe("t-2");
  });

  it("尾部话题已有输入 → 正常新增一个话题", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicInput(id1, "帮我写一封开发信");
    const id2 = useChatTopicsStore.getState().addTopic();
    expect(id2).not.toBe(id1);
    expect(useChatTopicsStore.getState().topics).toHaveLength(2);
    expect(useChatTopicsStore.getState().activeTopicId).toBe(id2);
  });

  it("尾部话题流式中 → 新增话题（不打断后台流式）", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicStreaming(id1, true);
    const id2 = useChatTopicsStore.getState().addTopic();
    expect(id2).not.toBe(id1);
    expect(useChatTopicsStore.getState().topics).toHaveLength(2);
  });

  it("尾部话题有后台任务（backgroundRunId）→ 新增话题", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicBackgroundRunId(id1, "bg-run-1");
    const id2 = useChatTopicsStore.getState().addTopic();
    expect(id2).not.toBe(id1);
    expect(useChatTopicsStore.getState().topics).toHaveLength(2);
  });

  it("尾部话题已按首条消息改名 → 新增话题", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicTitleIfDefault(id1, "询价单跟进");
    const id2 = useChatTopicsStore.getState().addTopic();
    expect(id2).not.toBe(id1);
    expect(useChatTopicsStore.getState().topics).toHaveLength(2);
  });

  it("连续多次点击：空话题只保留一个，不累积空标签", () => {
    useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().addTopic();
    expect(useChatTopicsStore.getState().topics).toHaveLength(1);
  });
});

describe("chat-topics-store 其他行为", () => {
  beforeEach(() => {
    useChatTopicsStore.setState(emptyState());
  });

  it("removeTopic 关闭最后一个话题时自动补一个空白话题（保证入口可用）", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicInput(id1, "x");
    useChatTopicsStore.getState().removeTopic(id1);
    const { topics } = useChatTopicsStore.getState();
    expect(topics).toHaveLength(1);
    expect(topics[0].title).toBe("新话题");
    expect(useChatTopicsStore.getState().inputs[id1]).toBeUndefined();
  });

  it("setTopicStreaming：后台话题完成且未激活时打未读标记", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicStreaming(id1, true);
    const id2 = useChatTopicsStore.getState().addTopic();
    useChatTopicsStore.getState().setTopicStreaming(id1, false);
    const t1 = useChatTopicsStore.getState().topics.find((t) => t.id === id1);
    expect(t1?.hasUnread).toBe(true);
    expect(useChatTopicsStore.getState().activeTopicId).toBe(id2);
  });

  it("ensureActiveTopicId：激活 ID 失效时回退到最后一个话题", () => {
    const id1 = useChatTopicsStore.getState().addTopic();
    const id2 = useChatTopicsStore.getState().addTopic();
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
    createdAt: Date.now(),
  };
}
