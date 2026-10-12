/**
 * 连接器深链（设置页 ⇄ 智慧大脑）单元测试
 *
 * 背景：
 * - 设置页（/settings/system?section=connectors）的「添加连接器」「去配置凭据」
 *   通过深链跳转到智慧大脑页（/brain/connectors）：
 *   - `?action=create` → 打开「新建连接器」弹窗；
 *   - `?connector=<id>` → 打开对应连接器 Drawer 的凭据配置页签。
 * - 智慧大脑页解析参数后必须清理 URL，防止刷新后重复触发弹窗 / Drawer。
 * - 审批中心回跳（?approved=<checkpointId>&connector=<id>）由独立 effect
 *   自动 PATCH 激活连接器，深链解析器必须对其让路，避免抢占参数。
 * - connector 参数在 URL 中经 encodeURIComponent 编码，URLSearchParams
 *   读取时自动解码，需与列表中的原始 id 匹配。
 *
 * 测试覆盖：
 * - 路径构造：无参跳转 / create 深链 / connector 深链（含特殊字符转义）/ 设置页回跳
 * - 参数解析：approved 让路 / 无参数 / 仅 create / 非法 action /
 *   connector 命中 / connector 未命中（等待列表加载，不清理）/
 *   create + connector 组合 / 编码 id 往返一致性
 */
import { describe, it, expect } from "vitest";
import {
  BRAIN_CONNECTORS_PATH,
  buildBrainConnectorsPath,
  buildConnectorCredentialDeepLink,
  buildCreateDeepLinkPath,
  buildSettingsConnectorsPath,
  resolveConnectorDeepLink,
} from "../connector-deep-link";

const noopDecision = {
  openCreateModal: false,
  drawerConnectorId: null,
  shouldCleanupUrl: false,
};

describe("connector-deep-link 路径构造", () => {
  it("buildBrainConnectorsPath 返回不带参数的智慧大脑连接器页路径", () => {
    expect(buildBrainConnectorsPath()).toBe("/brain/connectors");
    expect(buildBrainConnectorsPath()).toBe(BRAIN_CONNECTORS_PATH);
  });

  it("buildCreateDeepLinkPath 携带 action=create", () => {
    expect(buildCreateDeepLinkPath()).toBe("/brain/connectors?action=create");
  });

  it("buildConnectorCredentialDeepLink 携带编码后的 connector id", () => {
    expect(buildConnectorCredentialDeepLink("cnn_123")).toBe(
      "/brain/connectors?connector=cnn_123",
    );
  });

  it("buildConnectorCredentialDeepLink 对特殊字符（空格 / & / = / 中文）转义", () => {
    const path = buildConnectorCredentialDeepLink("a b&c=d 外贸");
    expect(path).toBe(
      `/brain/connectors?connector=${encodeURIComponent("a b&c=d 外贸")}`,
    );
    expect(path).not.toContain(" ");
    expect(path).not.toContain("&c=");
  });

  it("buildSettingsConnectorsPath 指向设置页连接器授权分区", () => {
    expect(buildSettingsConnectorsPath()).toBe(
      "/settings/system?section=connectors",
    );
  });
});

describe("resolveConnectorDeepLink 参数解析", () => {
  it("无参数时返回全空决策", () => {
    expect(resolveConnectorDeepLink("", ["cnn_1"])).toEqual(noopDecision);
    expect(resolveConnectorDeepLink("?utm_source=settings", ["cnn_1"])).toEqual(
      noopDecision,
    );
  });

  it("?approved= 优先让路：审批回跳参数不触发弹窗 / Drawer / 清理", () => {
    expect(
      resolveConnectorDeepLink("?approved=cp_1&connector=cnn_1", ["cnn_1"]),
    ).toEqual(noopDecision);
    expect(
      resolveConnectorDeepLink("?approved=cp_1&action=create", ["cnn_1"]),
    ).toEqual(noopDecision);
  });

  it("?approved= 为空值时不让路（与激活 effect 的 truthy 判断语义一致）", () => {
    expect(resolveConnectorDeepLink("?approved=&action=create", [])).toEqual({
      openCreateModal: true,
      drawerConnectorId: null,
      shouldCleanupUrl: true,
    });
  });

  it("仅 action=create → 打开新建弹窗并清理 URL", () => {
    expect(resolveConnectorDeepLink("?action=create", [])).toEqual({
      openCreateModal: true,
      drawerConnectorId: null,
      shouldCleanupUrl: true,
    });
  });

  it("非 create 的 action 值不打开弹窗，但仍清理 URL", () => {
    expect(resolveConnectorDeepLink("?action=edit", [])).toEqual({
      openCreateModal: false,
      drawerConnectorId: null,
      shouldCleanupUrl: true,
    });
  });

  it("仅 connector= 且 id 在列表中 → 打开 Drawer 配置页签并清理 URL", () => {
    expect(resolveConnectorDeepLink("?connector=cnn_2", ["cnn_1", "cnn_2"])).toEqual({
      openCreateModal: false,
      drawerConnectorId: "cnn_2",
      shouldCleanupUrl: true,
    });
  });

  it("仅 connector= 但 id 未命中列表 → 不做任何事（保留参数等待列表加载）", () => {
    expect(resolveConnectorDeepLink("?connector=cnn_x", ["cnn_1"])).toEqual(
      noopDecision,
    );
    expect(resolveConnectorDeepLink("?connector=cnn_1", [])).toEqual(
      noopDecision,
    );
  });

  it("action=create 与 connector= 同时存在且 id 命中 → 弹窗与 Drawer 都打开", () => {
    expect(resolveConnectorDeepLink("?action=create&connector=cnn_1", ["cnn_1"])).toEqual({
      openCreateModal: true,
      drawerConnectorId: "cnn_1",
      shouldCleanupUrl: true,
    });
  });

  it("action=create 与 connector= 同时存在但 id 未命中 → 仅打开弹窗且不清理 URL", () => {
    expect(resolveConnectorDeepLink("?action=create&connector=cnn_x", [])).toEqual({
      openCreateModal: true,
      drawerConnectorId: null,
      shouldCleanupUrl: false,
    });
  });

  it("URL 编码的中文 id 自动解码后与列表原始 id 匹配", () => {
    const rawId = "外贸邮件群发器";
    const search = `?connector=${encodeURIComponent(rawId)}`;
    expect(resolveConnectorDeepLink(search, [rawId])).toEqual({
      openCreateModal: false,
      drawerConnectorId: rawId,
      shouldCleanupUrl: true,
    });
  });

  it("构造的 connector 深链可被解析器往返消费（Settings → Brain 闭环）", () => {
    const id = "cnn/send grid #1";
    const path = buildConnectorCredentialDeepLink(id);
    const search = path.slice(BRAIN_CONNECTORS_PATH.length);
    expect(resolveConnectorDeepLink(search, [id])).toEqual({
      openCreateModal: false,
      drawerConnectorId: id,
      shouldCleanupUrl: true,
    });
  });
});
