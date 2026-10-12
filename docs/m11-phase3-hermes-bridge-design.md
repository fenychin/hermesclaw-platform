# M11 Phase 3 · P3-1 设计 — Hermes 桥接器（sidecar 薄桥接，D1-a）

## 文档类型：架构设计（ADR 体例，已审批 2026-09-03）

### 版本：v0.9.1（P3-2 偏差收口修订 2026-09-03：五项裁决 D1-D5 见 §10a；canary 实测复核无偏差后升 v1.0.0） | 日期：2026-09-03

### 关联：docs/m11-phase3-production-plan.md v1.0.0 §3 P3-1/P3-2 ｜ docs/upstream-decisions.md #018（D1-a / D2 canary / D3-a）｜ docs/m11-phase1-contract-1.1.0-design.md（遗留裁决项：HEP 升级 PR）｜ AGENTS.md §12.9.3/§12.9.4 ｜ apps/web/src/lib/server/adapters/hermes/{client,types,memory-adapter,mock}.ts ｜ apps/web/src/lib/server/config/adapter-config.ts ｜ apps/hermes-bridge/（P3-2 桥接器实现落点）

***

## 0. 使命与事实表

**使命一句话**：交付一个零记忆逻辑的纯协议翻译 sidecar——把契约 1.1.0 的 key-value HTTP 面（client.ts 所 speaks）翻译为上游 hermes-agent v0.21.0 官方冻结版的文件式 MemoryStore（target/action 面），根治 F2 断链（生产 `HERMES_API_URL` 无进程监听），同时不破坏 adapter 三态降级协议。

| #   | 事实                                                                                                                                                                                                                                     | 证据                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| F1  | client.ts URL 模板 `${baseUrl}/v${version}${path}`，POST + JSON + `X-Hermes-Version` 头 + `AbortSignal.timeout(30000)`；非 2xx 抛 Error                                                                                                       | client.ts L65-84                                 |
| F2  | 生产真实调用面：memory-adapter L137 `readMemory` / L188 `writeMemory`；scheduler.ts L150 `runWorkflow`；`evaluateHarness` 已弃用（harness/evaluate/route.ts L5 注释）；`healthCheck` 无调用方                                                                | 全仓 grep 实证                                       |
| F3  | mock 旁路 `hermesMock.handle(path, body)` 的 path **不含版本前缀** → 版本升位不影响 mock 路由表                                                                                                                                                           | client.ts L62                                    |
| F4  | 上游真实形状：文件式 MemoryStore，`target: user/memory` + `action: add/replace/remove/apply_batch`；无 level/ttl/projectId 概念；**上游代码不在本仓库**（B2 沙盒外部检出）                                                                                              | #018 B2 结论③；计划文档 F4                              |
| F5  | 契约形状 zod 单源：write `{projectId?, level, key, value, ttl?}` → `{success: boolean}`；read `{projectId?, level, key}` → `{key, value: unknown\|null, level, writtenAt?, remainingTtl?}`                                                     | types.ts                                         |
| F6  | adapter 三态：pattern → partial\_capability（不发请求）；精确 key → remote；异常 → error + `degradedTo: ["hermes.kernel.memory"]`；write `success===false` 亦降级；read miss 判定 = `value !== null && !== undefined`                                        | memory-adapter.ts L129-145                       |
| F7  | `'0.3.2'` 影响面 4 处：adapter-config L24（真实变更点）、mock.ts L100、fixture L52（字面量）、memory-adapter L19（注释）；health route L143 直读配置自动流转                                                                                                            | 全仓 grep 实证                                       |
| F8  | Pact 机制：normalize 只规范化时间戳/HEP-ID/Session-ID 类占位符，**版本字符串为字面量** → mock 版本变更须同步 fixture                                                                                                                                                  | hermes-contract-pact.test.ts L136-159            |
| F9  | 生产 `useMock` 恒 false（client.ts L48）→ 生产请求全部走真实 HTTP，桥接器即生产唯一依赖面                                                                                                                                                                        | client.ts L47-51                                 |
| F10 | 上游公开无活体访问面：`tools/memory_tool.py` `load_on_disk_store()` 零参工厂（config 读取异常时回退默认值），docstring 明示供 messaging gateway / Desktop GUI / bare CLI 等无 live agent 上下文使用；`tools/` 为带 `__init__.py` 的可导入包                                          | memory\_tool.py L911-946                         |
| F11 | MemoryStore 条目为 `List[str]`（`memory_entries` / `user_entries` 公开属性）：**无键空间、无时间戳、无 level/ttl/projectId 概念**；以 § 分隔条目持久化；`add` 对内容全等的已存在条目去重并返回 `success:true`（无错误信号），对内容不同的新条目直接追加；`replace` 对不存在条目返回 `success:false`                   | memory\_tool.py L184-185、L418/L423/L478-485/L548 |
| F12 | 官方镜像 `nousresearch/hermes-agent`（Docker Hub，上游 `docker.yml` L30 `IMAGE_NAME`）；镜像内 `WORKDIR /opt/hermes`、venv `/opt/hermes/.venv`（含 fastapi/uvicorn 核心依赖）、`PATH` 已含 venv bin；镜像烤入 `/etc/hermes/image-provenance.json`（version+revision） | 上游 docker.yml L30；Dockerfile L169/251/428        |

***

## 1. 目标与非目标

**目标**：

- G1 端点形状与 client.ts 调用面逐字节对齐（版本前缀路径 + 头 + 超时兼容）；

- G2 翻译表覆盖 write/read 全部分支（含字段级处理策略）；

- G3 错误码映射不吞异常语义（上游故障必须以非 2xx 或 `success:false` 到达 adapter）；

- G4 幂等性明确（重试/重放安全）；

- G5 健康检查双端点（契约面 + 编排面）；

- G6 安全与资源约束（无状态 / 仅内网 / 隐私 / 血统纪律）；

- G7 HEP 独立清偿路径（`'0.3.2' → '0.21.0'`，不在翻译逻辑内顺手改）。

**非目标**：

- N1 不含任何记忆逻辑——不做 TTL 执行、不做合并/提炼、不做检索排序（pattern 查询在 adapter 层已被三态截获，根本不到桥接器）；

- N2 不代理 workflow/harness/session 路由（见 TD-4；workflow 桥接不在记忆专项范围）；

- N3 不修改上游代码——hermes-agent v0.21.0 官方冻结版零改动零复制（#018 血统纪律）；

- N4 不引入自有存储——无数据库、无持久化文件、无跨请求内存状态；

- N5 不定案部署细节（镜像/编排/healthcheck 接线归 P3-2）。

***

## 2. 端点形状（G1）

### 2.1 服务面路由表

| 方法   | 路径                      | 用途                           | 状态           |
| ---- | ----------------------- | ---------------------------- | ------------ |
| POST | `/v0.21.0/memory/write` | 契约记忆写入                       | **本期代理**     |
| POST | `/v0.21.0/memory/read`  | 契约记忆读取                       | **本期代理**     |
| GET  | `/v0.21.0/health`       | 契约面健康检查（client.healthCheck）  | **本期代理**     |
| GET  | `/healthz`              | 编排面健康探针（compose healthcheck） | 本期提供，P3-2 接线 |

版本前缀 `/v0.21.0` 来源于 client.ts URL 模板对 `ADAPTER_CONFIG.hermes.version` 的嵌入（F1）——HEP 升位后前缀同步为 `0.21.0`。这是该版本号**首次指向一个真实存在的服务面**（此前 `'0.3.2'` 为无对应物的占位抽象）。

### 2.2 请求约束

- `Content-Type: application/json`；`X-Hermes-Version` 头**必须等于**桥接器锁定版本，不等 → `400`（fail-fast 版本锁定纪律，防配置漂移静默错路由）；**版本门控范围 = POST 契约面（write/read）**——health 双端点免门控（D6，v0.9.2：client.healthCheck 为裸 GET 不携带任何头，client.ts L211-214；若 health 也门控则探活恒 400 → adapter 恒报上游宕机）；

- 载荷入口校验：桥接器内实现与 types.ts zod schema 同构的 1.1.0 契约校验；校验失败 → `400`（双端 schema 一致性列为 canary 验证项 C4 的一部分）；

- 超时：client 侧 30s（F1），桥接器对上游调用须设显著小于 30s 的内部超时（建议 10s），保证超时预算留有翻译与网络余量。

### 2.3 未代理路由（TD-4）

`/workflows/run`、`/harness/*`、`/sessions/*` 一律 `404` + JSON `{"error":"route not proxied by memory bridge"}`，**不做静默兼容层**。安全性依据：scheduler.ts L142-218 对 `runWorkflow` 失败有完整兜底（logger.error + `WORKFLOW_RUN_FAIL` 高风险审计留轨）——今日生产断链（F2：连接拒绝）走的正是同一分支，桥接器不代理该路由 = 保持现状等价行为，仅修复记忆域。workflow 桥接登记为未来批次边界。

***

## 3. 翻译表（G2）

### 3.1 写路径：`POST /v0.21.0/memory/write`

**条目编码（D1 裁决，修订 v0.9.0 原"原样透传"设计）**：上游条目为自由文本字符串列表（F11），不存在键值寻址面——契约 key-value 语义的落点只能是**寻址编码**：

```
条目格式：[[hermesclaw]]{"k":"<key>","v":<value-json>}
```

- key 与 value 整体 JSON 序列化进单一载荷 → key 含任意字符（含换行 / `§` / `]`）均无歧义（JSON 字符串转义保证）；value 为任意 JSON 值的无损编码；

- 该编码为**寻址必需的最小编码**（D5 与 TD-3 调和：TD-3 否决的是 level/writtenAt 等桥接元数据的**语义信封**；key/value 无编码则契约语义物理上无法落地）。代价：上游记忆空间出现 `[[hermesclaw]]` 前缀条目（D1-a 拍板已接受 sidecar 共享 MemoryStore 的既有代价；canary 复核项 C2 登记上游自身记忆系统对桥接条目的消费行为）；

- 解码失败（前缀命中但载荷非合法 JSON、或缺 `k`/`v` 字段）→ 该条目视为**非桥接条目**（读路径按 miss 候选跳过 + 警告日志），不 500。

| 契约字段        | 桥接器处理                                | 上游落点                     |
| ----------- | ------------------------------------ | ------------------------ |
| `key`       | 编码进条目载荷 `k` 字段（D1）                   | 条目内容（前缀检索寻址）             |
| `value`     | JSON 序列化进条目载荷 `v` 字段（D1）             | 条目内容                     |
| `level`     | 不编码不落盘；读侧以请求值回显（TD-3 维持）             | —                        |
| `ttl`       | 接受不执行（TD-2 维持）                       | —                        |
| `projectId` | 忽略（C2 已源码级回填：上游无隔离维度，维持忽略）           | —                        |
| target      | 桥接器恒用 `memory` target（契约无 target 概念） | `user` target 留给上游自身用户画像 |

**action 映射（D2 裁决，修订原 TD-1）**：**检索先行**——按 key 检索已存在桥接条目：命中 → `replace(target, old_text=旧条目全文, new_content=新条目)`；未命中 → `add(target, content=新条目)`；`replace` 返回失败（并发窗口内条目已被他者删除）→ 单次 `add` 兜底。依据（C1/C5 源码级回填）：add 对"内容全等已存在"返回 success 去重（**无错误信号可判别**）、对"同 key 不同 value"无键概念直接追加产生重复条目 → 原 TD-1"add → 已存在错误 → replace 兜底"的前提不成立；replace 对不存在条目返回失败（可判别，恰作 add 兜底触发条件）。

**响应**：store 操作返回 `success:true` → `200 {"success":true}`；上游业务性拒写（`success:false`：空内容/扫描拒/超长/合并失败）→ `200 {"success":false}`（诚实失败，adapter 据此降级，F6）；基础设施故障（store 构建失败/意外异常）→ `5xx`（§4）。

### 3.2 读路径：`POST /v0.21.0/memory/read`

**检索机制（D1 推论）**：经 `load_on_disk_store()`（F10）构建 store（含 `load_from_disk()` 磁盘重读）→ 遍历 `store.memory_entries`（公开属性只读遍历，D4）→ 前缀 `[[hermesclaw]]` 过滤 + 载荷解码 → `k` 字段精确匹配请求 key。每请求新建 store：fresh disk read + 上游文件锁（`_file_lock`）保证单次磁盘操作跨进程并发安全。

| 契约字段           | 桥接器处理                                               | 来源                                                                                        |
| -------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `key`          | 载荷 `k` 字段精确匹配（D1）                                   | 桥接条目前缀检索                                                                                  |
| `level`        | 仅用于回显                                               | 请求值                                                                                       |
| miss           | **`200 {"key":…, "value":null, "level":…}`，绝不 404** | 404 会被 client 抛错转 error+degraded（F1），破坏"miss ≠ error"语义（F6 的 hit 判定依赖 `value: null` 正常返回） |
| hit            | `200 {"key":…, "value":…, "level":…}`               | value 取解码后的 `v` 字段（反序列化还原原始 JSON 值）                                                       |
| `writtenAt`    | **永不返回**（C3 已源码级回填：上游条目无时间戳，F11）                    | 契约可选字段，省略合法                                                                               |
| `remainingTtl` | **永不返回**                                            | TD-2 的一致推论                                                                                |
| 重复条目           | 取首条命中（防御性；D2 检索先行映射下单写者语义不产生重复）                     | 并发窗口风险见 §5                                                                                |

### 3.3 信封否决（TD-3，D5 范围澄清）

否决"把 level/writtenAt/ttl 以 JSON 信封包装进上游存储值"的方案（**维持否决**）。理由：①level/ttl/writtenAt 是桥接元数据，编码持久化即引入桥接器自有状态语义（TTL 暗示执行义务）；②mock（可执行契约参照）不持久化这些字段，桥接器与之对齐使 mock→bridge 切换零语义漂移；③level 不持久化则跨 level 同 key 冲突契约未定义（mock 同样未定义，代价登记）。

**D5 调和澄清**：§3.1 的 `[[hermesclaw]]{"k":…,"v":…}` 条目编码**不是本条否决对象**——它是 key-value 语义在自由文本条目面上的寻址必需编码（无编码则契约物理不可落地），且不携带任何桥接元数据（level/ttl/writtenAt 均不编码）。原 v0.9.0"key 原样透传 / value 原样透传"的表述在 F11 事实下不可实现，由 D1 编码裁决取代；"上游记忆语义不被污染"的诉求收窄为"不引入元数据信封 + 前缀命名空间 `[[hermesclaw]]` 显式可辨"。

### 3.4 apply\_batch 规避（R2 缓解）

契约 1.1.0 记忆面只有单键 write/read，**桥接器永不发出** **`apply_batch`**——计划风险 R2（上游 batch 原子性未知）在桥接层直接规避。`remove` action 同理无契约路由触达。二者保留于翻译表备查；未来契约若出现批量/删除路由，须先以 canary 验证上游对应 action 语义（C3/C5）再扩展。

***

## 4. 错误码映射（G3）

| 桥接器响应                | 触发条件                             | client.ts 行为       | adapter 终态                                               |
| -------------------- | -------------------------------- | ------------------ | -------------------------------------------------------- |
| `200` + 合法形状         | 正常写入/读取                          | `res.json()`       | write: success（`success:false` → 降级）；read: 依 value 判 hit |
| `200` + `value:null` | 读 miss                           | 正常返回               | hit=false 分支（非错误）                                        |
| `400`                | 载荷非法 / `X-Hermes-Version` 不匹配    | 抛 Error（`!res.ok`） | error + `degradedTo`                                     |
| `404`                | 未代理路由                            | 抛 Error            | error（scheduler 自有 catch 兜底）                             |
| `5xx`                | 上游不可达 / 内部超时 / store 构建失败 / 操作失败 | 抛 Error            | error + `degradedTo: ["hermes.kernel.memory"]`           |

**不吞纪律**：桥接器永不把上游失败包装成 `200` 成功形状；上游异常必须以非 2xx（基础设施类）或 `success:false`（业务拒绝类）忠实上达——adapter 的降级协议是系统韧性的正式路径（F5/F6），桥接器吞错等于静默拆除该路径。

**隐私纪律**：桥接器日志只记 key（截断）、action、结果状态、延迟；**不落 value 内容、不落上游错误文本原文**（记忆值与错误回显可能含用户业务数据，与 B3/B4 隐私 precheck 纪律同源）。

***

## 5. 幂等性（G4）

| 场景                   | 行为                                                                                | 结果                                                     |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 相同 `(key, value)` 重放 | 检索命中 → replace（内容等价重写）                                                            | 终态一致（幂等）                                               |
| 相同 key 不同 value 重放   | 检索命中 → replace（旧条目原位替换）                                                           | last-write-wins，与 mock Map 语义一致；**不产生重复条目**（D2 修订核心收益） |
| client 超时后调用方重试      | 同上（client 无自动重试，重试由调用方发起）                                                         | 幂等安全                                                   |
| 并发同键写                | "检索+写"复合操作非原子（上游文件锁仅保证单次 store 操作原子）：A/B 同时检索未命中 → 双 add → 重复条目；读侧防御性取首条命中（结果不确定） | 单写者现状（app 单实例）下不触发；多写者竞争维持 canary 观察项                  |

***

## 6. 健康检查（G5，D3 修订探活机制）

- `GET /v0.21.0/health` → `200 {"ok":true,"version":"0.21.0","upstream":"reachable","latencyMs":…}`。client.healthCheck **只判** **`res.ok`** **不解析响应体**（client.ts L215-219），体形状为运维友好信息；探活失败 → `503 {"ok":false,…}`（非 2xx 才能被 client 正确判死）；

- 上游探活方式（D3，修订 v0.9.0 原"空读探针"）：**store 构建探活**——调用 `load_on_disk_store()`（含 config 读取 + `load_from_disk()` 磁盘 IO + 条目列表加载）成功即视为上游数据面可达。原设计"对固定不存在键做一次空读"不可实现（F11：无按键读取 API——读即全量条目遍历）；写入探针依旧禁止（污染记忆空间）。内部超时 10s（§2.2）对本地文件 IO + config 读取绰绰有余；

- `GET /healthz`：无版本前缀编排面探针，共用 store 构建探活逻辑（P3-2 compose healthcheck 接线，失败 → 503）；

- 版本一致性：健康响应 `version` 字段与 `X-Bridge-Version` 语义同源自 adapter-config 锁定值，部署门禁校验三处（adapter-config / 桥接器 / 上游 tag）一致。

***

## 7. 安全与资源约束（G6）

1. **无状态**：无数据库、无持久化文件、无跨请求内存状态（健康延迟计时器除外）；

2. **零记忆逻辑**：所有记忆语义（过期、合并、提炼、检索）留在上游与 adapter，桥接器仅翻译；

3. **网络面**：仅容器网络内可达，不映射公网端口；经 compose 服务名访问（P3-2 落地）；当前内网明文 + 版本头校验为最低粘合保障，若未来跨网络边界须加 mTLS/ACL（条件性升级项登记）；

4. **隐私**：日志不落 value 与上游错误原文（§4）；桥接器不缓存、不复述、不转发记忆值到任何第三方；

5. **血统纪律（D4 裁决细化）**：hermes-agent `v0.21.0`（tag `v2026.8.31`，commit `29112be`，🟢 活跃）官方冻结版零改动零复制；桥接器只 import 上游**公开接口面**——`tools.memory_tool.load_on_disk_store()`（F10 官方无活体工厂，docstring 明示 gateway/GUI/CLI 用途）与 MemoryStore 公共成员（`add`/`replace` 方法 + `memory_entries` 只读遍历）；**禁止** import/调用上游私有成员（下划线前缀）、写门/审批内部机制、agent 运行时与内部配置模块；**禁止**复制上游代码入桥接镜像（经 FROM 官方镜像 + 原生 venv 直用实现零复制，F12）；桥接器启动时校验镜像烤入的 `/etc/hermes/image-provenance.json` revision == `29112be`，血统不符拒绝服务（文件缺失——本地/测试环境——记警告放行）；任何上游代码修改 = 血统事故（#018 拍板纪律）；

6. **资源上限**：canary 部署 ≤1.5Gi 起步（D2 拍板）。

***

## 8. HEP 独立章节：`hermes.version '0.3.2' → '0.21.0'`

**变更点**：adapter-config.ts L24。该文件头注要求 HEP 审批，Phase 1 设计稿已预留"单开 HEP 升级 PR"（遗留裁决项），本章节即该 PR 的设计依据。

**联动同步（3 处，须同 PR 完成）**：

| 位置                                       | 现值             | 变更后             | 原因                                  |
| ---------------------------------------- | -------------- | --------------- | ----------------------------------- |
| mock.ts L100                             | `'mock-0.3.2'` | `'mock-0.21.0'` | mock 健康标签与锁定版本一致                    |
| `__fixtures__/hermes-responses.json` L52 | `"mock-0.3.2"` | `"mock-0.21.0"` | Pact 快照对版本字符串做字面量对比（F8），必须与 mock 同步 |
| memory-adapter.ts L19                    | 注释引用 `0.3.2`   | 注释引用 `0.21.0`   | 头注版本引用准确性                           |

**自动流转（0 处需改）**：health route L143 直读 `ADAPTER_CONFIG.hermes.version`；client URL/版本头/healthCheck mock 回显全部由 config 驱动（client.ts L65/L71/L204/L207/L217/L221）。

**不受影响核验**：mock 路由表按**无版本前缀** path 键控，旁路传原始 path（F3）→ 版本升位不影响任何 mock 行为，仅上述字面量标签变化。

**HEP 流程（AGENTS.md §12.9.3/§12.9.4）**：本稿审批 ≠ HEP 通过——HEP 单独拍板 → PR（版本锁定修改 + 3 处联动）→ 门禁校验（typecheck + check:boundaries + hermes-contract-pact / memory-adapter 定点复跑）→ 6 个月重评估计时起点 = 本 PR 合入日。

**拍板结果（2026-09-03）：HEP 批准升位**。变更已执行：adapter-config.ts `version: '0.21.0'`（含 HEP 审批注记）+ mock.ts 健康标签 `'mock-0.21.0'` + Pact fixture L52 同步 + memory-adapter 头注 M12 议题 2 更新；门禁复跑见 §8 末尾登记。

**门禁复跑结果（2026-09-03，HEP 变更落盘后）：三道全部通过**——

1. `pnpm typecheck`（turbo run typecheck，3 包）✅ exit 0，5 tasks successful（@hermesclaw/web cache miss 实跑 `tsc --noEmit` 成功）。
2. `pnpm check:boundaries`（= `pnpm -w lint:domains`）✅ exit 0，0 errors（15 warnings 均为 agent-os 浏览器适配器既有未使用 eslint-disable 注记，与本变更无关）。
3. vitest 定点复跑（`vitest run hermes`）✅ 4 测试文件 29 用例全绿：hermes-contract-pact 14 项（含 mock↔fixture 快照一致，`mock-0.21.0` 两侧同步零漂移）+ memory-adapter 7 项（B2 remote-call 翻转，miss → success + 空 entries）+ mcp-client 5 项 + hermes task route 3 项。

***

## 9. D2 canary 验证项清单（v0.9.1 源码级预回填；canary 实测复核保留）

| #  | 验证项              | 待裁决内容                                                 | 回填结果                                                                                                                                                              |
| -- | ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 | add/replace 严格语义 | add 对已存在 key 的行为；replace 对不存在 key 的行为 → 裁决 §3.1 主映射方向 | **源码级回填（2026-09-03）**：add 对内容全等已存在条目 → `success:true` 去重（无错误信号）；对内容不同条目 → 直接追加（无键概念）；replace 对不存在条目 → `success:false`。→ D2 裁决：检索先行（replace 主、add 垫）。canary 实测复核保留 |
| C2 | 上游键空间结构          | `target: user/memory` 的键命名与隔离维度；projectId 是否可映射       | **源码级回填**：条目为自由文本列表（F11），无键空间无隔离维度；projectId 不可映射（维持忽略）；桥接条目以 `[[hermesclaw]]` 前缀命名空间显式可辨。canary 复核：上游自身记忆系统对桥接条目的消费行为                                            |
| C3 | 条目时间戳与 batch     | 上游是否提供 writtenAt 来源；apply\_batch 原子性（未来批量需要时）         | **源码级回填（部分）**：条目 `List[str]` 无时间戳（F11）→ writtenAt 永不返回（§3.2）；apply\_batch 原子性仍未验（桥接不用，维持待验）                                                                       |
| C4 | 值类型与 schema 一致性  | 任意 JSON 值是否合法、超长值行为；桥接器入口 schema 与 types.ts 双端一致性     | **部分回填**：JSON 可编码值经 `v` 字段无损编码（D1）；超长值经上游 char limit 拒写路径 → `success:false`（诚实失败）。canary 复核：真实超长行为 + 双端 schema 漂移（桥接器测试覆盖本侧）                                      |
| C5 | 上游错误形状           | "已存在"/"不存在"的可判别错误表达 → 决定 TD-1 安全垫实现方式                 | **源码级回填**：业务拒写统一为返回 dict `{"success": false, "error": …}`（不抛异常）；成功 `{"success": true, "message": …}`。→ 无需错误文本判别（D2 检索先行使"已存在"判别问题消解；replace 失败即 add 兜底触发条件）       |

**回填状态（v0.9.1）**：C1/C2/C3(部分)/C5 已源码级回填（上游冻结版源码证据，置信度高），C3(batch)/C4 保留 canary 实测项。P3-2 以 v0.9.1 为实现依据启动；canary 部署时以真实调用复核全部五项，无偏差 → 升 v1.0.0 冻结。

***

## 10. 设计裁决记录

| #    | 裁决                                                                                                                      | 理由摘要                                                                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| TD-1 | ~~write 主映射~~ ~~`add`~~ ~~+ "已存在"转~~ ~~`replace`~~ ~~单次安全垫~~ → **D2 修订**：检索先行（命中 replace / 未命中 add / replace 失败 add 兜底） | 原"add→已存在错误"前提经 C1/C5 源码级证伪（add 去重返回 success 无错误信号、同 key 不同 value 直接追加）；幂等目标不变，机制修正 |
| TD-2 | TTL 接受不执行；`remainingTtl` 永不返回                                                                                           | 无状态约束下无法过期清除；两字段契约均可选，省略合法                                                          |
| TD-3 | 不采用元数据信封包装（level/writtenAt/ttl 不落盘）                                                                                     | 防桥接器自有状态语义 + 与 mock 零语义漂移；范围澄清见 D5                                                  |
| TD-4 | 未代理路由 404 诚实暴露，不做静默兼容层                                                                                                  | scheduler 失败兜底已存在；静默 200 兼容层 = 吞错反模式                                                |
| TD-5 | 条目编码 `[[hermesclaw]]{"k":…,"v":…}`（key+value 整体 JSON，无元数据信封）                                                            | 寻址必需最小编码（D1/D5）；key 任意字符无歧义；与 mock 读写语义等价（相同 key 读写一致）                              |

### 10a. P3-2 偏差收口裁决记录（v0.9.1，2026-09-03）

侦察阶段（p32-r）以上游冻结版源码为地面真值，对 v0.9.0 设计做出五项收口裁决：

| #  | 裁决                                                | 触发偏差                                                           | 影响章节        |
| -- | ------------------------------------------------- | -------------------------------------------------------------- | ----------- |
| D1 | 条目编码寻址：`[[hermesclaw]]{"k":…,"v":…}`              | 原"key/value 原样透传"在 F11（自由文本条目列表，无键空间）事实下物理不可实现                 | §3.1/§3.2   |
| D2 | action 映射检索先行（replace 主、add 垫）                    | 原 TD-1"add→已存在错误→replace"前提被 C1/C5 源码级证伪                       | §3.1/§5/§10 |
| D3 | 健康探活改 store 构建探活（load\_on\_disk\_store 成功 = 上游可达） | 原"空读探针"不可实现（无按键读取 API）                                         | §6          |
| D4 | 血统条款细化：公开接口面白名单 + 镜像原生 venv 零复制 + provenance 启动校验 | 原文"禁止 import 上游内部模块"与 load\_on\_disk\_store 官方公开工厂存在表述冲突，需裁决调和 | §7.5        |
| D5 | TD-3 范围澄清：寻址编码 ≠ 元数据信封                            | D1 与 §3.3 信封否决表面冲突，需划界                                         | §3.3/§10    |

***

## 11. DoD 自检清单

- [x] 翻译表覆盖 write/read 全部分支（§3.1/§3.2；上游 add/replace/remove/apply\_batch 处置全部登记）

- [x] 错误映射不吞异常语义（§4 不吞纪律 + miss≠error 保障）

- [x] 幂等性说明完整（§5）

- [x] HEP 影响面与流程登记（§8），HEP 单独拍板通过

- [x] canary 验证项源码级预回填（§9，v0.9.1）；canary 实测复核无偏差后升 v1.0.0

- [ ] P3-2 容器化以本稿为实现依据（进行中：桥接器落点 `apps/hermes-bridge/`）

***

> **审批记录（2026-09-03）**：Workspace 拍板**通过设计稿 v0.1.0**（服务面裁剪仅 memory+health、TD-1\~TD-4 四项裁决、三条硬纪律）并**批准 HEP 升位 '0.3.2' → '0.21.0'**（含 mock/fixture/注释 3 处同 PR 联动）；本稿升 v0.9.0。canary 验证项 C1-C5 回填后升 v1.0.0 并冻结为 P3-2 实现依据。

> **修订记录（v0.9.1，2026-09-03）**：P3-2 侦察（p32-r）以上游冻结版源码为地面真值完成五项偏差收口裁决——D1 条目编码寻址（`[[hermesclaw]]` 前缀 + key/value 整体 JSON）、D2 action 映射检索先行（replace 主、add 垫，原 TD-1 前提证伪）、D3 健康探活改 store 构建探活（原"空读探针"无 API 支撑）、D4 血统条款细化（公开接口面白名单 + 镜像原生 venv 零复制 + provenance 启动校验）、D5 TD-3 范围澄清（寻址编码 ≠ 元数据信封）；§0 事实表增补 F10-F12；§9 canary 清单完成源码级预回填。本稿即为 P3-2 实现依据；canary 实测复核无偏差后升 v1.0.0。

> **修订记录（v0.9.2，2026-09-03）**：桥接器实现复核（p32-d）增补 **D6 偏差裁决**——版本门控范围收窄为 POST 契约面（write/read），health 双端点免门控（client.healthCheck 裸 GET 无头实证，client.ts L211-214；若 health 门控则探活恒 400 → adapter 恒报上游宕机）；§2.2 同步修订。桥接器源码（`apps/hermes-bridge/hermes_bridge/`：encoding/store/app 三模块）与测试（`apps/hermes-bridge/tests/`，51 项全绿，真 MemoryStore + monkeypatch get\_memory\_dir 隔离）已按 D1-D6 落盘。

