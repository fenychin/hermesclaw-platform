/**
 * 连接器深链（设置页 ⇄ 智慧大脑）纯函数模块。
 *
 * 背景：
 * - 设置页（/settings/system?section=connectors）负责连接器授权总览，
 *   「添加连接器」「去配置凭据」等动作通过深链跳转到智慧大脑页
 *   （/brain/connectors），由后者解析 URL 参数后打开新建弹窗或
 *   Drawer 的凭据配置页签。
 * - 智慧大脑页另有「授权设置」按钮回跳设置页，形成一对一入口闭环。
 * - 审批中心回跳（?approved=<checkpointId>&connector=<id>）由独立
 *   effect 处理（自动 PATCH 激活），本模块的解析器对其让路。
 *
 * 设计：路径构造与参数解析决策均为纯函数，不触碰 DOM / history /
 * React 状态，便于单元测试覆盖全部分支。
 */

export const BRAIN_CONNECTORS_PATH = "/brain/connectors";

export const DEEP_LINK_ACTION_PARAM = "action";
export const DEEP_LINK_CONNECTOR_PARAM = "connector";
export const DEEP_LINK_APPROVED_PARAM = "approved";

/** 设置页 → 智慧大脑：仅切换到连接器页（不携带参数） */
export function buildBrainConnectorsPath(): string {
  return BRAIN_CONNECTORS_PATH;
}

/** 设置页 → 智慧大脑：打开「新建连接器」弹窗 */
export function buildCreateDeepLinkPath(): string {
  return `${BRAIN_CONNECTORS_PATH}?${DEEP_LINK_ACTION_PARAM}=create`;
}

/** 设置页 → 智慧大脑：定位指定连接器并打开凭据配置页签 */
export function buildConnectorCredentialDeepLink(connectorId: string): string {
  return `${BRAIN_CONNECTORS_PATH}?${DEEP_LINK_CONNECTOR_PARAM}=${encodeURIComponent(connectorId)}`;
}

/** 智慧大脑 → 设置页：授权设置回跳 */
export function buildSettingsConnectorsPath(): string {
  return "/settings/system?section=connectors";
}

/** 深链解析决策：智慧大脑页 effect 依据该决策执行副作用 */
export type ConnectorDeepLinkDecision = {
  /** 是否打开「新建连接器」弹窗 */
  openCreateModal: boolean;
  /** 需要打开 Drawer（config 页签）的连接器 id；未指定或目标尚未出现在列表中为 null */
  drawerConnectorId: string | null;
  /** 是否应清理 URL（移除深链参数） */
  shouldCleanupUrl: boolean;
};

/**
 * 解析深链参数为页面行为决策（纯函数）。
 *
 * 规则：
 * 1. `?approved=` 优先——审批回跳由独立 effect 激活连接器，本解析器直接让路；
 * 2. `action=create` → 打开新建弹窗（其他 action 值不触发任何弹窗）；
 * 3. `connector=<id>` → 仅当 id 已存在于列表时打开 Drawer 配置页签；
 *    目标尚未加载时保留参数（不清理 URL），等待列表加载后 effect 重跑再消费；
 * 4. 两者皆无 → 不做任何事；
 * 5. 存在任一深链参数且可立即消费时，应清理 URL 防止刷新后重复触发。
 */
export function resolveConnectorDeepLink(
  search: string,
  connectorIds: ReadonlyArray<string>,
): ConnectorDeepLinkDecision {
  const params = new URLSearchParams(search);
  const decision: ConnectorDeepLinkDecision = {
    openCreateModal: false,
    drawerConnectorId: null,
    shouldCleanupUrl: false,
  };

  if (params.get(DEEP_LINK_APPROVED_PARAM)) return decision;

  const action = params.get(DEEP_LINK_ACTION_PARAM);
  const connectorId = params.get(DEEP_LINK_CONNECTOR_PARAM);
  if (!action && !connectorId) return decision;

  decision.openCreateModal = action === "create";

  if (!connectorId) {
    decision.shouldCleanupUrl = true;
    return decision;
  }

  if (connectorIds.includes(connectorId)) {
    decision.drawerConnectorId = connectorId;
    decision.shouldCleanupUrl = true;
  }
  return decision;
}
