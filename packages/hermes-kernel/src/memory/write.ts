/**
 * @hermesclaw/hermes-kernel — memoryWrite
 *
 * 三域归属：Hermes Control Kernel
 *
 * 从原 memory/index.ts 拆分而来，行为保持不变。
 * 保留 createMemoryFn 注入签名，供早期调用方平滑过渡（新代码请优先使用 ./crud 的 createMemory）。
 */

export async function memoryWrite(
  createMemoryFn: (workspaceId: string, data: any, actor: string) => Promise<any>,
  workspaceId: string,
  data: any,
  actor: string
): Promise<any> {
  return createMemoryFn(workspaceId, data, actor)
}
