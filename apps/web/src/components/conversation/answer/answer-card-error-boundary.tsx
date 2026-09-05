/**
 * AnswerCardErrorBoundary — 回答卡片错误边界
 *
 * 捕获子组件渲染异常，降级为安全错误卡，不崩溃整个对话区。
 */
"use client"

import React from "react"
import { AlertTriangle } from "lucide-react"

interface State {
  hasError: boolean
  error: Error | null
}

export class AnswerCardErrorBoundary extends React.Component<
  { children: React.ReactNode; traceId?: string },
  State
> {
  constructor(props: { children: React.ReactNode; traceId?: string }) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    // 开发日志，截断脱敏
    void info
    if (process.env.NODE_ENV === "development") {
      console.warn("[AnswerCardErrorBoundary] 渲染异常", {
        message: error.message?.slice(0, 200),
        traceId: this.props.traceId,
      })
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 p-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-destructive"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-destructive">
                回答渲染异常
              </p>
              <p className="text-xs text-muted-foreground">
                回答内容无法安全渲染。请尝试重新加载或联系管理员。
              </p>
              {this.props.traceId && (
                <p className="text-xs text-muted-foreground">
                  追踪 ID：
                  <code className="font-mono">{this.props.traceId}</code>
                </p>
              )}
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
