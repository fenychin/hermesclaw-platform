/**
 * useSandboxSubmit — 沙盘推演提交与结果轮询 Hook
 *
 * P0 修复：
 * 1. 流程改为 submit → 获取 { runId, taskId } → 用 runId 轮询 scenario-results/:id
 * 2. 改用递归 setTimeout 替代 setInterval，避免并发堆积
 * 3. 增加 progress 状态，让用户感知到轮询进度
 * 4. 超时错误消息更友好
 */
"use client"

import { useState, useCallback, useRef } from "react"
import { submitSandbox, fetchScenarioResult } from "@/services/api/industry-intel-api"
import type { SandboxSubmitInput, ScenarioResult } from "@/types/industry-intel"

interface UseSandboxSubmitReturn {
  /** 是否正在推演中 */
  isRunning: boolean
  /** 推演结果（null 表示未完成或未开始） */
  result: ScenarioResult | null
  /** 错误信息 */
  error: string | null
  /** 轮询进度（已尝试次数 / 总次数） */
  progress: { current: number; total: number } | null
  /** 提交推演请求 */
  submit: (request: SandboxSubmitInput) => Promise<void>
  /** 重置状态 */
  reset: () => void
}

export function useSandboxSubmit(): UseSandboxSubmitReturn {
  const [isRunning, setIsRunning] = useState(false)
  const [result, setResult] = useState<ScenarioResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null)
  const pollingRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const reset = useCallback(() => {
    setIsRunning(false)
    setResult(null)
    setError(null)
    setProgress(null)
    if (pollingRef.current) {
      clearTimeout(pollingRef.current)
      pollingRef.current = null
    }
  }, [])

  const submit = useCallback(
    async (request: SandboxSubmitInput) => {
      reset()
      setIsRunning(true)
      setError(null)

      try {
        // P0 修复：用 runId 轮询（service 层 WorkflowRun.runId 字段查询）
        const { runId } = await submitSandbox(request)

        // 轮询获取结果（每 2s 一次，最多 30 次 = 60s）
        const maxAttempts = 30
        let attempts = 0
        setProgress({ current: 0, total: maxAttempts })

        const pollOnce = async () => {
          attempts++
          setProgress({ current: attempts, total: maxAttempts })
          try {
            const scenarioResult = await fetchScenarioResult(runId)
            setResult(scenarioResult)
            setIsRunning(false)
            setProgress(null)
            pollingRef.current = null
          } catch (err) {
            if (attempts >= maxAttempts) {
              // 超时：使用更友好的错误消息
              setError("推演超时（60s），请稍后重试或简化场景描述")
              setIsRunning(false)
              setProgress(null)
              pollingRef.current = null
            } else {
              // 继续下一轮轮询（递归 setTimeout，避免并发堆积）
              pollingRef.current = setTimeout(pollOnce, 2000)
            }
          }
        }

        // 首次延迟 1s 再开始轮询（给 A4 Agent 一点执行时间）
        pollingRef.current = setTimeout(pollOnce, 1000)
      } catch (err) {
        setIsRunning(false)
        setProgress(null)
        setError(err instanceof Error ? err.message : "提交推演失败")
      }
    },
    [reset],
  )

  return { isRunning, result, error, progress, submit, reset }
}
