# ORRIX OS 术语表

> 原则：**对外品牌名**统一 ORRIX；**内部技术标识**（Hermes / OpenClaw / `/api/hermes/*` 等）保持兼容不变。
> 对外文案一律从 `apps/web/src/lib/branding.ts` 的 `BRAND` 常量读取。

## 1. 品牌与产品

| 术语 | 中文 | 说明 |
|---|---|---|
| ORRIX OS | ORRIX 操作系统 | 本仓库交付的底座产品名 |
| ORRIX Core | 控制内核 | 对外名；内部标识 Hermes / hermes-kernel |
| ORRIX Edge | 执行运行时 | 对外名；内部标识 OpenClaw / openclaw-adapter |
| ORRIX Pack | 行业包/企业包 | 插件层可装卸能力包（Industry Pack） |
| Distribution | 发行版 | 消费底座 + 签名包 + 品牌配置的交付物（如外贸版、内容工厂版） |

## 2. 三域架构

| 术语 | 说明 |
|---|---|
| Control Kernel（控制域） | 意图解析、工作流生成、策略/审批/审计、模型路由；**唯一治理真相源** |
| Execution Runtime（执行域） | 通道、设备、连接器执行、ExecutionEvent、ActionReceipt、沙箱 |
| Industry Pack Layer（插件域） | 行业/企业能力包：agents/workflows/skills/knowledge/connectors/schemas/dashboards |
| Pack Runtime | 底座加载与调用包能力的运行时（manifest 白名单 + `PackRuntimeContext`） |
| 能力缝（Capability Seam） | 通过契约/注入点扩展能力的边界，禁止直接 import 内部实现 |

## 3. 包与数据

| 术语 | 说明 |
|---|---|
| Industry Pack | 行业包；`industry-packs/<packId>/`，含 manifest/资产/schema/runtime |
| Manifest | 包元数据与契约声明（`operations[]`、`schemaDeclarations[]`、`runtimeModules[]`、兼容版本） |
| Pack Runtime Operation | 包对外暴露的通用操作，经 `/api/pack-runtime/<packId>/<operation>` 调用 |
| Pack 独立 schema | 每个包拥有 PostgreSQL schema（如 `pack_content_factory`）与独立 Prisma Client |
| Host shim | 包访问宿主能力的唯一入口（db/audit/llm/approval/receipt 等适配） |
| 建表 provisioner | 安装期按 `schemas/migrations/*.sql` 幂等建表（`ORRIX_PACK_SCHEMA_PROVISION`） |
| 清单签名 | `manifest.yaml` 字节 SHA-256 的 Ed25519 detached 签名（`manifest.sig.json`） |
| trust store | 信任公钥来源：`industry-packs/trusted-keys.json` / `ORRIX_PACK_TRUSTED_KEYS_JSON` / DB `PackSigningKey` |

## 4. 治理对象

| 术语 | 说明 |
|---|---|
| Automation Level | 自动化等级 L1-L4（L3/L4 需审批或硬性禁止） |
| Approval Checkpoint | 审批检查点（人工裁决，落库 AuditLog） |
| AuditLog | 治理审计真相源；AgentLog/ExecutionEvent/Receipt 为执行留痕 |
| Harness | 运行时治理对象：WorkflowTemplate/AgentPolicy/SkillBinding/MemoryPolicy 等 |
| Evaluation / Evolution | 执行评估与自演化提案（提案需审批，可灰度/回滚） |

## 5. 可靠性对象（B4）

| 术语 | 说明 |
|---|---|
| `OperationOutbox` | 事务性 outbox（保证事件与业务写入原子） |
| `IdempotencyKey` | 变更幂等键（安装/写操作 replay 与冲突检测） |
| `DeadLetterJob` | 死信任务（重试耗尽后人工处置） |
| `ModelProviderConfig` | LLM Gateway Provider 中立端点 |
| `PackSigningKey` | 包签名公钥登记（B5） |
| `PackDataRecord` | 包长尾数据 JSONB 统一存储 |

## 6. 批次（SPEC 里程碑）

| 批次 | 内容 |
|---|---|
| B1-B2 | SPEC 冻结、契约冻结（`CONTRACT_VERSION`/`OS_API_VERSION`）、分支基线 |
| B3.1-B3.5 | 包运行时、官方包数据/服务层、底座瘦身、行业债清零 |
| B4-B6 | 迁移基线、安装器硬化、LLM Gateway |
| B7-B10 | 品牌文档、官方包、全量验收、Draft PR |
