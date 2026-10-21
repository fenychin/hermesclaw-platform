# 底座双线同步日志（Base Sync Log）

> 依据：`SPEC.md` §2.6 / §10.7（2026-10-21 追加决议 D-2026-10-21-01）
> 规则：生产侧底座热修 **5 个工作日内**同步进 `orrix-os`；`orrix-os` 底座批次在 B8 后回迁生产发布线，逐 SHA 管理员批准（AGENTS §13.7.2）。

## 当前状态

| 日期 | 方向 | 内容 | commit | 门禁 | 审批 |
|---|---|---|---|---|---|
| 2026-10-21 | — | `orrix-os` 从 `origin/V3.00.24.20-Beta` @ `c3df63ab` 切出；B1 仅文档 | `8ab21b82` | 零生产 diff | OWNER（G1/G2） |
| 2026-10-21 | orrix-os 内部 | B2 契约冻结：OS_API_VERSION / compatibleOsVersion 双读 / API 错误契约 / 可靠性契约 | B2 commit（见 git log） | typecheck + 1,838 tests + 3 边界脚本 | OWNER（G2） |

## 未回迁项（待 B8 后统一回迁生产）

- 新增：`packages/agent-os/src/event-contracts/os-version.ts`
- 新增：`packages/agent-os/src/event-contracts/api-error.ts`
- 新增：`packages/agent-os/src/event-contracts/reliability.ts`
- 修改：`packages/agent-os/src/event-contracts/industry-manifest.ts`（manifest v1.3.0：`compatibleOsVersion` + 双读）
- 修改：`packages/agent-os/src/event-contracts/index.ts`、`contract-versions.ts`
- 修改：`packages/agent-os/src/sdk/loader.ts`、`manifest-compiler.ts`、`legacy-mapper.ts`、`types.ts`
- 新增测试：`os-version.test.ts`、`api-error.test.ts`、`reliability.test.ts`、`sdk/__tests__/os-compatibility.test.ts`

> 回迁前必须在生产发布线重跑全量门禁；回迁动作需 OWNER 逐 SHA 批准。
