/**
 * @hermesclaw/hermes-kernel — Memory 模块公共入口
 *
 * 三域归属：Hermes Control Kernel
 *
 * 模块拆分（v3 hardening: 3% → 33%）：
 *   - read.ts    : memoryRead（原有，未改动）
 *   - write.ts   : memoryWrite（原有，未改动）
 *   - crud.ts    : createMemory / updateMemory / deleteMemory / shouldVersion（新增，含 KCL 版本化）
 *   - search.ts  : searchMemory / recordAccess（新增，含字段权重排序 + 访问日志）
 *   - types.ts   : CreateMemoryInput / UpdateMemoryInput / SearchMemoryOpts / RecordAccessInput
 *
 * 设计边界：
 *   - 依赖注入：所有 Prisma 操作首参为 prisma，kernel 不持有 Prisma 依赖
 *   - 不写 AuditLog（属 apps/web 编排层职责）
 *   - 不调用 withTraceStep（属 apps/web 编排层职责）
 */

export { memoryRead } from "./read"
export { memoryWrite } from "./write"

export { createMemory, updateMemory, deleteMemory, shouldVersion } from "./crud"

export { searchMemory, recordAccess } from "./search"

export type {
  CreateMemoryInput,
  UpdateMemoryInput,
  SearchMemoryOpts,
  RecordAccessInput,
} from "./types"
