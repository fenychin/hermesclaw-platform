/**
 * useProjectContext — 项目空间上下文 Hook
 *
 * 替代原 project-context-store.ts 的 localStorage 方案，
 * 改为从后端 API 读取真实数据。
 *
 * 三域归属：Hermes Control Kernel（治理层 — 项目级策略）
 */
"use client"

import { useState, useEffect, useCallback } from "react"
import type { ProjectFile, ProjectSkill, ProjectConnection } from "@/types"

export interface ProjectContext {
  instruction: { content: string; updatedAt: string } | null
  files: ProjectFile[]
  skills: ProjectSkill[]
  connections: ProjectConnection[]
}

export function useProjectContext(projectId: string) {
  const [context, setContext] = useState<ProjectContext>({
    instruction: null,
    files: [],
    skills: [],
    connections: [],
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 加载项目上下文
  const loadContext = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/context`)
      if (!res.ok) throw new Error("加载失败")
      const json = await res.json()
      if (json.success) {
        setContext(json.data)
      } else {
        throw new Error(json.error || "加载失败")
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "未知错误")
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    loadContext()
  }, [loadContext])

  // 更新项目指令
  const updateInstruction = useCallback(
    async (content: string) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/context`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        })
        if (!res.ok) throw new Error("更新失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, instruction: json.data }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 添加文件
  const addFile = useCallback(
    async (file: { id?: string; name: string; type: string; mimeType: string; size: number; url: string }) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(file),
        })
        if (!res.ok) throw new Error("添加失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, files: [json.data, ...prev.files] }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 删除文件
  const removeFile = useCallback(
    async (fileId: string) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/files?fileId=${fileId}`, {
          method: "DELETE",
        })
        if (!res.ok) throw new Error("删除失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, files: prev.files.filter((f) => f.id !== fileId) }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 添加技能绑定
  const addSkill = useCallback(
    async (skillId: string) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/skill-bindings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skillId }),
        })
        if (!res.ok) throw new Error("绑定失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, skills: [json.data, ...prev.skills] }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 删除技能绑定
  const removeSkill = useCallback(
    async (bindingId: string) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/skill-bindings?bindingId=${bindingId}`, {
          method: "DELETE",
        })
        if (!res.ok) throw new Error("解绑失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, skills: prev.skills.filter((s) => s.id !== bindingId) }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 添加连接
  const addConnection = useCallback(
    async (conn: { title: string; url: string; connectorId?: string }) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/connections`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(conn),
        })
        if (!res.ok) throw new Error("添加失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({ ...prev, connections: [json.data, ...prev.connections] }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  // 删除连接
  const removeConnection = useCallback(
    async (connectorId: string) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/connections?connectorId=${connectorId}`, {
          method: "DELETE",
        })
        if (!res.ok) throw new Error("删除失败")
        const json = await res.json()
        if (json.success) {
          setContext((prev) => ({
            ...prev,
            connections: prev.connections.filter((c) => c.id !== connectorId),
          }))
          return true
        }
        return false
      } catch {
        return false
      }
    },
    [projectId],
  )

  return {
    context,
    loading,
    error,
    reload: loadContext,
    updateInstruction,
    addFile,
    removeFile,
    addSkill,
    removeSkill,
    addConnection,
    removeConnection,
  }
}
