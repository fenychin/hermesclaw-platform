/**
 * CapsuleStore 单元测试（P0 第二批架构修复）
 *
 * 覆盖：
 * 1. store_capsule + consume 基本流程
 * 2. 不可复用 — 第二次 consume 返回 null
 * 3. TTL 过期 — 超过 expiresAt 后 consume / peek 返回 null
 * 4. tenant/project 隔离 — 不匹配时返回 null
 * 5. 熔断器联动 — tripped 时 consume / peek 返回 null
 * 6. peek 不消费
 * 7. inspect 元数据查询
 * 8. purgeExpired 手动清理
 * 9. 不存在的 capsuleId
 *
 * Fail Closed 核心断言：
 *   - 熔断器 tripped → consume / peek 返回 null
 *   - 过期 → consume / peek 返回 null
 *   - tenant/project 不匹配 → consume / peek 返回 null
 *   - 已消费 → consume 返回 null
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ContextCapsule } from "@orrix/agent-os/event-contracts";

// ─── 熔断器 mock ────────────────────────────────────────────────────

vi.mock("../emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: vi.fn(() => false),
}));

import { isContextInjectionBlocked } from "../emergency-circuit-breaker";
import {
  createCapsuleStore,
  getCapsuleStore,
  resetCapsuleStore,
  type CapsuleStore,
} from "../capsule-store";

// ─── logger mock ────────────────────────────────────────────────────

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// ─── fixture ─────────────────────────────────────────────────────────

function makeCapsule(overrides: Partial<ContextCapsule> = {}): ContextCapsule {
  const now = Date.now();
  const expiresAt = new Date(now + 5 * 60 * 1000).toISOString(); // 5 分钟后
  return {
    capsuleId: "cap-test-001",
    taskId: "task-001",
    workflowRunId: "run-001",
    tenantId: "tenant-001",
    purpose: "reasoning",
    classification: "INTERNAL",
    expiresAt,
    content: [
      {
        sourceRef: "doc:doc-001",
        excerpt: "项目说明文本",
        provenanceHash: "a".repeat(16),
        allowedUse: "answer",
      },
    ],
    denied: [],
    policyVersion: "1.0.0",
    traceId: "trace-001",
    ...overrides,
  };
}

const PROJECT_ID = "proj-001";

// ============================================================
// 测试初始化
// ============================================================

let store: CapsuleStore;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isContextInjectionBlocked).mockReturnValue(false);
  store = createCapsuleStore();
});

afterEach(() => {
  store.stopAutoPurge();
  store.clear();
  vi.clearAllMocks();
});

// ============================================================
// 1. store_capsule + consume 基本流程
// ============================================================

describe("store_capsule + consume 基本流程", () => {
  it("存储后可通过 capsuleId 消费", () => {
    const capsule = makeCapsule();
    const id = store.store_capsule(capsule, PROJECT_ID);
    expect(id).toBe("cap-test-001");

    const consumed = store.consume(id, "tenant-001", PROJECT_ID);
    expect(consumed).not.toBeNull();
    expect(consumed!.capsuleId).toBe("cap-test-001");
    expect(consumed!.content[0].excerpt).toBe("项目说明文本");
  });

  it("存储后 size 递增", () => {
    expect(store.size()).toBe(0);
    store.store_capsule(makeCapsule(), PROJECT_ID);
    expect(store.size()).toBe(1);
  });
});

// ============================================================
// 2. 不可复用
// ============================================================

describe("不可复用", () => {
  it("第二次 consume 返回 null", () => {
    const capsule = makeCapsule();
    store.store_capsule(capsule, PROJECT_ID);

    const first = store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(first).not.toBeNull();

    const second = store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(second).toBeNull();
  });

  it("consume 后 inspect 显示 consumed=true", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    store.consume("cap-test-001", "tenant-001", PROJECT_ID);

    const meta = store.inspect("cap-test-001");
    expect(meta.exists).toBe(true);
    expect(meta.consumed).toBe(true);
    expect(meta.consumedAt).not.toBeNull();
  });
});

// ============================================================
// 3. TTL 过期
// ============================================================

describe("TTL 过期", () => {
  it("超过 expiresAt 后 consume 返回 null", () => {
    // 创建一个已过期的 capsule
    const expiredCapsule = makeCapsule({
      expiresAt: new Date(Date.now() - 1000).toISOString(), // 1 秒前过期
    });
    store.store_capsule(expiredCapsule, PROJECT_ID);

    const result = store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("超过 expiresAt 后 peek 返回 null", () => {
    const expiredCapsule = makeCapsule({
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    store.store_capsule(expiredCapsule, PROJECT_ID);

    const result = store.peek("cap-test-001", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("过期条目被 consume 时自动清理", () => {
    const expiredCapsule = makeCapsule({
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    store.store_capsule(expiredCapsule, PROJECT_ID);
    expect(store.size()).toBe(1);

    store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(store.size()).toBe(0); // 已清理
  });
});

// ============================================================
// 4. tenant/project 隔离
// ============================================================

describe("tenant/project 隔离", () => {
  it("tenantId 不匹配时 consume 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const result = store.consume("cap-test-001", "tenant-OTHER", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("projectId 不匹配时 consume 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const result = store.consume("cap-test-001", "tenant-001", "proj-OTHER");
    expect(result).toBeNull();
  });

  it("tenantId 不匹配时 peek 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const result = store.peek("cap-test-001", "tenant-OTHER", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("projectId 不匹配时 peek 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const result = store.peek("cap-test-001", "tenant-001", "proj-OTHER");
    expect(result).toBeNull();
  });

  it("不同 tenant 的同名 capsuleId 互不干扰（实际 capsuleId 应唯一，但隔离校验仍需正确）", () => {
    const cap1 = makeCapsule({ tenantId: "tenant-A" });
    store.store_capsule(cap1, "proj-A");

    // tenant-B 尝试消费 tenant-A 的 capsule
    const result = store.consume("cap-test-001", "tenant-B", "proj-A");
    expect(result).toBeNull();
  });
});

// ============================================================
// 5. 熔断器联动
// ============================================================

describe("熔断器联动", () => {
  it("熔断器 tripped 时 consume 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);

    const result = store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("熔断器 tripped 时 peek 返回 null", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);

    const result = store.peek("cap-test-001", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("熔断器 tripped 时 store_capsule 不实际存储", () => {
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);
    store.store_capsule(makeCapsule(), PROJECT_ID);
    expect(store.size()).toBe(0);
  });
});

// ============================================================
// 6. peek 不消费
// ============================================================

describe("peek 不消费", () => {
  it("peek 后仍可 consume", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);

    const peeked = store.peek("cap-test-001", "tenant-001", PROJECT_ID);
    expect(peeked).not.toBeNull();

    const consumed = store.consume("cap-test-001", "tenant-001", PROJECT_ID);
    expect(consumed).not.toBeNull();
  });

  it("peek 后 inspect 显示 consumed=false", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    store.peek("cap-test-001", "tenant-001", PROJECT_ID);

    const meta = store.inspect("cap-test-001");
    expect(meta.consumed).toBe(false);
  });
});

// ============================================================
// 7. inspect 元数据查询
// ============================================================

describe("inspect", () => {
  it("存在的 capsuleId 返回完整元数据", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const meta = store.inspect("cap-test-001");
    expect(meta.exists).toBe(true);
    expect(meta.consumed).toBe(false);
    expect(meta.consumedAt).toBeNull();
    expect(meta.tenantId).toBe("tenant-001");
    expect(meta.projectId).toBe(PROJECT_ID);
    expect(meta.expiresAt).toBeGreaterThan(Date.now());
    expect(meta.storedAt).toBeLessThanOrEqual(Date.now());
  });

  it("不存在的 capsuleId 返回 exists=false", () => {
    const meta = store.inspect("cap-NONEXIST");
    expect(meta.exists).toBe(false);
    expect(meta.tenantId).toBeNull();
    expect(meta.projectId).toBeNull();
  });
});

// ============================================================
// 8. purgeExpired 手动清理
// ============================================================

describe("purgeExpired", () => {
  it("清理过期条目", () => {
    const valid = makeCapsule({ capsuleId: "cap-valid" });
    const expired = makeCapsule({
      capsuleId: "cap-expired",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    store.store_capsule(valid, PROJECT_ID);
    store.store_capsule(expired, PROJECT_ID);
    expect(store.size()).toBe(2);

    const purged = store.purgeExpired();
    expect(purged).toBe(1);
    expect(store.size()).toBe(1);
  });

  it("无过期条目时返回 0", () => {
    store.store_capsule(makeCapsule(), PROJECT_ID);
    const purged = store.purgeExpired();
    expect(purged).toBe(0);
  });

  it("空 store 返回 0", () => {
    const purged = store.purgeExpired();
    expect(purged).toBe(0);
  });
});

// ============================================================
// 9. 不存在的 capsuleId
// ============================================================

describe("不存在的 capsuleId", () => {
  it("consume 返回 null", () => {
    const result = store.consume("cap-NONEXIST", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });

  it("peek 返回 null", () => {
    const result = store.peek("cap-NONEXIST", "tenant-001", PROJECT_ID);
    expect(result).toBeNull();
  });
});

// ============================================================
// 10. 单例模式
// ============================================================

describe("单例模式", () => {
  it("getCapsuleStore 返回同一实例", () => {
    resetCapsuleStore();
    const s1 = getCapsuleStore();
    const s2 = getCapsuleStore();
    expect(s1).toBe(s2);
  });

  it("resetCapsuleStore 后获取新实例", () => {
    const s1 = getCapsuleStore();
    resetCapsuleStore();
    const s2 = getCapsuleStore();
    expect(s1).not.toBe(s2);
  });

  it("createCapsuleStore 每次返回独立实例", () => {
    const s1 = createCapsuleStore();
    const s2 = createCapsuleStore();
    expect(s1).not.toBe(s2);
    s1.stopAutoPurge();
    s2.stopAutoPurge();
  });
});
