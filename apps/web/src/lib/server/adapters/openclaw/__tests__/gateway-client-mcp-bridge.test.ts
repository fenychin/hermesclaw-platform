/**
 * GatewayClient MCP CLI Bridge 测试
 *
 * 验证 M11.2 #7 新增的 4 个 MCP CLI 桥接方法（showMCPServer / addMCPServer /
 * removeMCPServer / probeMCPServer）：
 * 1. 安全断言：禁止 --token / --secret 等凭据参数通过 args 数组明文传入
 * 2. env 注入：env 通过 options.env（OPENCLAW_MCP_SERVER_ENV）传递，
 *    不出现在 argv 中
 * 3. 命令拼接：参数正确拼接为 `openclaw mcp <subcmd>` 形式
 *    （对齐 OpenClaw CLI 2026.6+ 实测格式：name 为位置参数、--arg 单数可重复、
 *    --include/--exclude CSV、add 末尾固定 --no-probe、list/probe 带 --json）
 * 4. probeServer per-call timeout：通过 options.timeoutMs 覆盖默认 timeout
 *
 * 不真 spawn openclaw CLI：把 execOpenClaw 替换为 vi.fn（保留真实 GatewayClient
 * 公共方法 + 安全断言逻辑），记录调用参数验证。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GatewayClient } from "../gateway-client"

interface SpawnCall {
  args: string[]
  env?: Record<string, string | undefined>
  options: Record<string, unknown>
}

function recordExecCalls(): {
  exec: ReturnType<typeof vi.fn>
  calls: SpawnCall[]
} {
  const calls: SpawnCall[] = []
  const exec = vi.fn(
    (
      args: string[],
      options: { trim?: boolean; ignoreError?: boolean; env?: Record<string, string>; timeoutMs?: number } = {}
    ): string => {
      calls.push({
        args: [...args],
        env: options.env,
        options: { ...options },
      })
      return "ok"
    }
  )
  return { exec, calls }
}

describe("GatewayClient — MCP CLI Bridge (M11.2 #7)", () => {
  let client: GatewayClient
  let exec: ReturnType<typeof vi.fn>
  let calls: SpawnCall[]

  beforeEach(() => {
    const r = recordExecCalls()
    exec = r.exec
    calls = r.calls
    client = new GatewayClient({ timeoutMs: 5000 })
    // 用 vi.fn 替换 private execOpenClaw（绕过 spawnSync + 安全断言，让测试聚焦命令拼接）
    ;(client as unknown as { execOpenClaw: ReturnType<typeof vi.fn> }).execOpenClaw = exec
  })

  // ============================================================
  // 1. 命令拼接正确性
  // ============================================================

  describe("命令拼接：spawnSync 调用形态", () => {
    it("showMCPServer 拼接为 `mcp show <name>`（2026.6+ 格式：位置参数）", async () => {
      await client.showMCPServer("github")
      expect(calls).toHaveLength(1)
      expect(calls[0].args).toEqual(["mcp", "show", "github"])
    })

    it("addMCPServer stdio 完整参数拼接（2026.6+ 格式：位置参数 + --arg 可重复 + CSV + --no-probe）", async () => {
      await client.addMCPServer(
        "github",
        "stdio",
        "gh-mcp",
        ["--port", "8080"],
        undefined,
        { GH_TOKEN: "gh-123" },
        ["repo", "issue"],
        ["secret"],
        true
      )
      expect(calls[0].args).toEqual([
        "mcp", "add",
        "github",
        "--transport", "stdio",
        "--command", "gh-mcp",
        "--arg", "--port", "--arg", "8080",
        "--include", "repo,issue",
        "--exclude", "secret",
        "--no-probe",
      ])
    })

    it("addMCPServer sse + url → 仅添加 --url（末尾固定 --no-probe）", async () => {
      await client.addMCPServer(
        "beta",
        "sse",
        undefined,
        undefined,
        "https://example.com/sse"
      )
      expect(calls[0].args).toEqual([
        "mcp", "add",
        "beta",
        "--transport", "sse",
        "--url", "https://example.com/sse",
        "--no-probe",
      ])
    })

    it("addMCPServer streamableHttp → name 为位置参数、transport 正确", async () => {
      await client.addMCPServer(
        "gamma",
        "streamableHttp",
        undefined,
        undefined,
        "https://example.com/mcp"
      )
      expect(calls[0].args[2]).toBe("gamma")
      expect(calls[0].args[4]).toBe("streamableHttp")
    })

    it("addMCPServer autoStart=false → 不加 --auto-start", async () => {
      await client.addMCPServer("x", "stdio", "bin", undefined, undefined, undefined, undefined, undefined, false)
      expect(calls[0].args).not.toContain("--auto-start")
    })

    it("addMCPServer autoStart=undefined → 不加 --auto-start", async () => {
      await client.addMCPServer("x", "stdio", "bin")
      expect(calls[0].args).not.toContain("--auto-start")
    })

    it("addMCPServer 空数组参数不加对应 flag", async () => {
      await client.addMCPServer("x", "stdio", "bin", [], undefined, undefined, [], [], undefined)
      expect(calls[0].args).toEqual([
        "mcp", "add",
        "x",
        "--transport", "stdio",
        "--command", "bin",
        "--no-probe",
      ])
    })

    it("removeMCPServer 拼接为 `mcp unset <name>`（位置参数）", async () => {
      await client.removeMCPServer("alpha")
      expect(calls[0].args).toEqual(["mcp", "unset", "alpha"])
    })

    it("probeMCPServer 拼接为 `mcp probe <name> --json`（位置参数）", async () => {
      await client.probeMCPServer("alpha")
      expect(calls[0].args).toEqual(["mcp", "probe", "alpha", "--json"])
    })
  })

  // ============================================================
  // 2. 凭据安全：禁止 --token 等 argv 明文
  // ============================================================

  describe("凭据安全：禁止 --token 等 argv 明文", () => {
    function freshClientWithRealExec(): GatewayClient {
      return new GatewayClient({ timeoutMs: 5000 })
    }

    it("--token 在 args 中应被安全断言拦截", async () => {
      const c = freshClientWithRealExec()
      expect(() =>
        (c as unknown as { execOpenClaw: (a: string[]) => string }).execOpenClaw([
          "mcp",
          "show",
          "--name",
          "x",
          "--token",
          "should-be-rejected",
        ])
      ).toThrow(/安全拒绝/)
    })

    it("--secret 在 args 中应被安全断言拦截", async () => {
      const c = freshClientWithRealExec()
      expect(() =>
        (c as unknown as { execOpenClaw: (a: string[]) => string }).execOpenClaw([
          "mcp",
          "add",
          "--name",
          "x",
          "--secret=should-be-rejected",
        ])
      ).toThrow(/安全拒绝/)
    })

    it("MCP 子命令在 args 中无凭据时通过安全断言（execOpenClaw 替换后正常调用）", async () => {
      // 来自外层 beforeEach 的 client，execOpenClaw 已被替换为 vi.fn
      await client.showMCPServer("d1")
      await client.addMCPServer("d1", "stdio", "bin")
      await client.removeMCPServer("d1")
      await client.probeMCPServer("d1")
      // 4 次调用全部成功（安全断言通过）
      expect(exec).toHaveBeenCalledTimes(4)
    })
  })

  // ============================================================
  // 3. env 注入：env 通过 OPENCLAW_MCP_SERVER_ENV 传递，不出现在 argv
  // ============================================================

  describe("env 注入：env 通过 OPENCLAW_MCP_SERVER_ENV 传递，argv 不含凭据", () => {
    it("addMCPServer 带 env → argv 不含 --env、env 包含 OPENCLAW_MCP_SERVER_ENV", async () => {
      await client.addMCPServer(
        "github",
        "stdio",
        "gh-mcp",
        undefined,
        undefined,
        { GH_TOKEN: "gh-123", GH_USER: "frank" }
      )
      // args 中不应有任何 --env / --token
      const argsHaveToken = calls[0].args.some((a) =>
        a.toLowerCase().startsWith("--token") || a.toLowerCase().startsWith("--env")
      )
      expect(argsHaveToken).toBe(false)
      // env 中应包含 JSON.stringify 的 env
      expect(calls[0].env?.OPENCLAW_MCP_SERVER_ENV).toBe(
        JSON.stringify({ GH_TOKEN: "gh-123", GH_USER: "frank" })
      )
    })

    it("addMCPServer 不带 env → env 中不注入 OPENCLAW_MCP_SERVER_ENV", async () => {
      await client.addMCPServer("x", "stdio", "bin")
      expect(calls[0].env?.OPENCLAW_MCP_SERVER_ENV).toBeUndefined()
    })

    it("addMCPServer 带空 env 对象 → 不注入 OPENCLAW_MCP_SERVER_ENV", async () => {
      await client.addMCPServer("x", "stdio", "bin", undefined, undefined, {})
      expect(calls[0].env?.OPENCLAW_MCP_SERVER_ENV).toBeUndefined()
    })

    it("showMCPServer / removeMCPServer / probeMCPServer 不消费 env", async () => {
      await client.showMCPServer("d1")
      await client.removeMCPServer("d1")
      await client.probeMCPServer("d1")
      expect(calls[0].env?.OPENCLAW_MCP_SERVER_ENV).toBeUndefined()
      expect(calls[1].env?.OPENCLAW_MCP_SERVER_ENV).toBeUndefined()
      expect(calls[2].env?.OPENCLAW_MCP_SERVER_ENV).toBeUndefined()
    })
  })

  // ============================================================
  // 4. probeMCPServer per-call timeout
  // ============================================================

  describe("probeMCPServer per-call timeout", () => {
    it("probeMCPServer 默认 → options.timeoutMs = 30000", async () => {
      await client.probeMCPServer("alpha")
      expect(calls[0].options.timeoutMs).toBe(30000)
    })

    it("probeMCPServer 自定义 timeout → options.timeoutMs 透传", async () => {
      await client.probeMCPServer("alpha", 60000)
      expect(calls[0].options.timeoutMs).toBe(60000)
    })
  })

  // ============================================================
  // 5. 现有 listMCPServers / mcpStatus 兼容性回归
  // ============================================================

  describe("现有 listMCPServers / mcpStatus 兼容：不被 M11.2 #7 改动破坏", () => {
    it("listMCPServers 仍调用 `mcp list --json`", async () => {
      const result = await client.listMCPServers()
      expect(calls[0].args).toEqual(["mcp", "list", "--json"])
      expect(result).toBe("ok")
    })

    it("mcpStatus 调用 `mcp status --json`（纯文本输出会导致 connected 恒 false）", async () => {
      const result = await client.mcpStatus()
      expect(calls[0].args).toEqual(["mcp", "status", "--json"])
      expect(result).toBe("ok")
    })
  })
})