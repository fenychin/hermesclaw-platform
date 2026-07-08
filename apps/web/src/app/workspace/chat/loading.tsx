/**
 * 聊天页 Loading 骨架屏
 * ── 零外部依赖（CLAUDE.md §11.3 L0 约定：loading.tsx 禁止导入组件库）
 */
export default function ChatLoading() {
  return (
    <div className="flex h-full flex-col">
      {/* 顶部栏骨架 */}
      <div className="h-12 border-b border-border bg-card/40 animate-pulse" />
      {/* 消息区骨架 */}
      <div className="flex-1 space-y-4 p-6">
        <div className="flex gap-3">
          <div className="h-8 w-8 rounded-full bg-accent/40 animate-pulse" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-1/3 bg-accent/40 rounded animate-pulse" />
            <div className="h-3 w-2/3 bg-accent/40 rounded animate-pulse" />
          </div>
        </div>
        <div className="flex gap-3 flex-row-reverse">
          <div className="h-8 w-8 rounded-full bg-accent/40 animate-pulse" />
          <div className="flex-1 space-y-2">
            <div className="ml-auto h-3 w-1/2 bg-accent/40 rounded animate-pulse" />
            <div className="ml-auto h-3 w-1/4 bg-accent/40 rounded animate-pulse" />
          </div>
        </div>
        <div className="flex gap-3">
          <div className="h-8 w-8 rounded-full bg-accent/40 animate-pulse" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-2/5 bg-accent/40 rounded animate-pulse" />
            <div className="h-3 w-3/5 bg-accent/40 rounded animate-pulse" />
          </div>
        </div>
      </div>
      {/* 输入框骨架 */}
      <div className="h-16 border-t border-border bg-card/40 animate-pulse" />
    </div>
  )
}
