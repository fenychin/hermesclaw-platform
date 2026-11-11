import path from "path";
import webpack from "webpack";
import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";
import createNextIntlPlugin from "next-intl/plugin";

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  // 2026-10-17 修复：允许 127.0.0.1 等本机回环变体的 dev Origin。
  //   Next 16 对 HMR WebSocket 做 Origin 校验，非白名单 Origin（如 127.0.0.1 访问
  //   localhost 启动的 dev server）握手被拒 → HMR 连接失败 → dev 水合被拖死，
  //   页面可渲染但全部交互失效（「新建连接器」模板选不动的根因之一）。
  allowedDevOrigins: ["127.0.0.1", "localhost"],

  // P1-7 修复：关闭 ignoreBuildErrors，恢复构建时类型检查
  // —— 类型错误可能掩盖运行时漏洞，生产构建必须拦截类型不安全的代码
  //
  // 短期方案（audit 推荐）：生产环境严格（false），开发环境宽松（true）
  // —— 生产部署时 `next build` 会因类型错误失败，强制修复后才能发布
  // —— 本地开发时 `next dev` 不阻断，避免历史类型错误阻塞日常开发
  //
  // TODO(P2): 修复 event-contracts 包导出缺失（RiskLevel / EvaluationReport /
  //   TaskEnvelope / AutomationLevel 等 40+ 类型未从 @hermesclaw/event-contracts
  //   导出），完成后改为 `ignoreBuildErrors: false`（全环境严格）
  typescript: { ignoreBuildErrors: process.env.NODE_ENV !== "production" },
  // 配置医生（PR-3）：构建期版本信号。
  // 与运行期 DEPLOYMENT_PROFILE 组成双信号门禁（见 docs/design/config-doctor-plan-v2.md §1.2）：
  // BUILD_EDITION 在打包时内联，运行时改环境变量无效；单点泄露不足以打开修复通道。
  // 默认 cloud = 关闭修复（fail-closed）。
  env: {
    BUILD_EDITION: process.env.BUILD_EDITION ?? "cloud",
  },
  // ★ Next.js 15.3+ 默认启用 Instrumentation Hook，无需 experimental.instrumentationHook

  // ★ 按 CLAUDE.md §11.3(L1) — 对 barrel-export 库做模块级 tree-shaking
  //   将所有命名导出映射为独立文件路径，避免打包未使用的模块
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "framer-motion",
      "recharts",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-select",
      "@radix-ui/react-tabs",
      "@radix-ui/react-tooltip",
      "react-hook-form",
      "zod",
    ],
  },

  // 显式锁定项目根目录，避免 Next 因上层目录残留的 package-lock.json 误判 workspace root
  turbopack: {
    root: path.join(__dirname, "../.."),
  },

  // ★ 将原生 Node 模块从 webpack 打包中排除（serverExternalPackages 对 webpack 与 Turbopack 均生效）
  //    —— 避免 webpack 误将 better-sqlite3 / bcryptjs 打入客户端 bundle 导致 fs 等模块解析失败
  //    —— pg / @prisma/adapter-pg 内部 require('fs') 读 SSL 证书，客户端 bundle 无 fs → 必须外部化
  //    —— @prisma/client runtime 用 ESM import "node:crypto" 等协议，webpack 5 默认不识别 → 必须外部化
  //    —— @orrix/agent-os 依赖 playwright → chromium-bidi（含 node: 协议），同样必须外部化
  serverExternalPackages: [
    "@prisma/client",
    "@prisma/adapter-pg",
    "pg",
    "pg-connection-string",
    "@orrix/agent-os",
    "playwright",
    "playwright-core",
    "chromium-bidi",
    "bcryptjs",
    "undici",
    // 视频归档转存 OSS：ali-oss 及其传递依赖（undici/proxy-agent）服务端外部化，
    // 避免 Turbopack 打包时解析不到 pnpm 隔离的传递依赖导致构建失败
    "ali-oss",
    "proxy-agent",
  ],

  // ★ webpack 层显式 external 配置（与 serverExternalPackages 互补，确保 webpack 模式也不会误打包）
  webpack: (config, { isServer }: { isServer: boolean; isEdge?: boolean }) => {
    // 服务端 + 客户端：将 Prisma/pg 链路全部外部化（含子路径 import）
    // - 服务端：由 Node.js 原生 require 加载（含 node: 协议）
    // - 客户端：这些模块仅服务端使用，外部化避免打包（即使客户端代码引用类型也只会做类型擦除）
    // 用正则匹配包名 + 子路径（如 @prisma/client/runtime/client）
    //
    // 2026-07-27 修复：webpack externals 对象格式 { pkg: regex } 不支持正则作为值，
    //   导致这些模块仍被 webpack 打包，触发 Next.js require-hook bug。
    //   改用正则直接作为数组元素，webpack 会把匹配的模块外部化为 commonjs 同名模块。
    const externalPattern = (pkg: string) => new RegExp(`^${pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\/.*)?$`)
    config.externals = [
      ...(Array.isArray(config.externals) ? config.externals : []),
      externalPattern("@prisma/client"),
      externalPattern("@prisma/adapter-pg"),
      externalPattern("pg"),
      externalPattern("pg-connection-string"),
      externalPattern("@orrix/agent-os"),
      externalPattern("playwright"),
      externalPattern("playwright-core"),
      externalPattern("chromium-bidi"),
      "bcryptjs",
      externalPattern("undici"),
    ];

    // macOS chokidar 可选依赖 fsevents 是 .node 原生二进制，webpack 无法解析。
    // 用 IgnorePlugin 忽略：chokidar 内部已对 require 失败做 try/catch 降级到轮询。
    // 仅 webpack 模式需要处理（Turbopack 不打包原生模块）。
    config.plugins = config.plugins || []
    config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^fsevents$/ }))
    // pg 可选 native binding，pg 内部已 try/catch 降级到纯 JS，忽略即可
    config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^pg-native$/ }))

    // webpack 5 默认不识别 node: 协议。用 NormalModuleReplacementPlugin 把
    // node:xxx 重定向到 xxx，让 webpack 用内置的 NodeStuffPlugin 处理（服务端）
    // 或 fallback 处理（客户端）。
    // 仅服务端：客户端 bundle 不应引用 node:* 模块，由 fallback 兜底。
    if (isServer) {
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(
        /^node:/,
        (resource: { request: string }) => {
          resource.request = resource.request.replace(/^node:/, "")
        },
      ))
    }

    // 2026-07-27 修复：客户端 bundle 和 edge runtime 用 stub 替换 instrumentation-node.ts
    //   instrumentation.ts 用静态 import("./instrumentation-node") 让 webpack 在 nodejs runtime
    //   正常编译 instrumentation-node.ts。但 Next.js 16 webpack 模式默认在所有 runtime 都编译
    //   instrumentation.ts，导致客户端 bundle 和 edge runtime 也编译 instrumentation-node.ts
    //   及其依赖（prisma 等 Node 专用模块），触发 node:path 等模块找不到错误。
    //   方案：客户端 bundle 和 edge runtime 用 NormalModuleReplacementPlugin 把 instrumentation-node
    //   替换为 instrumentation-node-browser-stub.ts（空实现）。
    //   nodejs runtime（config.name === "server"）正常编译，运行时 Node.js 能加载编译后的 .js 文件。
    //   注：Next.js 16 webpack 配置参数中没有 isEdge，用 config.name 区分 runtime：
    //     - "server" → nodejs runtime
    //     - "edge-server" → edge runtime
    //     - "client" → 客户端 bundle
    if (config.name !== "server") {
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(
        /instrumentation-node$/,
        (resource: { request: string }) => {
          // 只替换 instrumentation-node（不替换 instrumentation-node-browser-stub）
          if (/instrumentation-node$/.test(resource.request) && !/stub/.test(resource.request)) {
            resource.request = resource.request.replace(/instrumentation-node$/, "instrumentation-node-browser-stub")
          }
        },
      ))
    }

    // 兜底：万一某条路径绕过 externals 引用了 Node 内置模块，
    // 客户端 bundle 不应尝试解析（webpack 5 移除了自动 polyfill）。
    if (!isServer) {
      config.resolve = config.resolve || {}
      config.resolve.fallback = {
        ...(config.resolve.fallback || {}),
        fs: false,
        path: false,
        stream: false,
        tls: false,
        net: false,
        dns: false,
        child_process: false,
        "util/types": false,
        crypto: false,
        url: false,
        os: false,
        process: false,
        module: false,
        events: false,
        http: false,
        https: false,
        zlib: false,
        assert: false,
        util: false,
        buffer: false,
        querystring: false,
      }
      // 客户端遇到 node: 前缀的导入也直接置 false（不应执行服务端代码）
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        "node:fs": false,
        "node:path": false,
        "node:crypto": false,
        "node:os": false,
        "node:url": false,
        "node:process": false,
        "node:stream": false,
        "node:tls": false,
        "node:net": false,
        "node:module": false,
        "node:events": false,
        "node:http": false,
        "node:https": false,
        "node:zlib": false,
        "node:child_process": false,
        "node:util": false,
        "node:buffer": false,
      }
    }
    return config;
  },

  // 安全响应头（生产安全加固）
  // 注：Content-Security-Policy 由 src/middleware.ts 动态生成（nonce-based），
  //     此处不再设置静态 CSP。其余安全头仍在此静态配置（对所有响应生效）。
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-DNS-Prefetch-Control", value: "on" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // M-09 修复：HSTS 头 —— 强制 HTTPS，防止 SSL 降级攻击
          // —— 邀约 redeem 链接若被降级为 HTTP，token 可能在明文传输中被截获
          // —— 生产环境生效（Vercel 默认 HTTPS），开发环境 localhost 不受影响（浏览器不强制 HSTS on localhost）
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
        ],
      },

      // ---- 档位一：严格禁止缓存（写操作 / 认证 / 实时流）----
      // 涵盖：认证、对话消息、连接器执行、SSE 流、Harness 提案写操作
      {
        source:
          "/api/(auth|chat|messages|connectors/execute|openclaw|harness/proposals)(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, no-cache, must-revalidate",
          },
        ],
      },

      // ---- 档位二：短缓存（只读列表，30s 内可复用）----
      // 涵盖：大盘统计、智能体列表、项目列表、询盘、报价、对话列表、贸易情报
      // s-maxage=30：CDN / 共享缓存最多复用 30 秒
      // stale-while-revalidate=60：过期后 60 秒内仍可返回旧值，同时后台静默重取
      // 与 dashboard/page.tsx 的 revalidate=60（ISR 60s）协作：
      //   服务端每分钟最多重新生成一次，客户端 30s 内直接命中缓存，互不冲突
      {
        source:
          "/api/(dashboard|agents|projects|quotations|inquiries|conversations|trade)(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=30, stale-while-revalidate=60",
          },
        ],
      },

      // ---- 档位二·1：项目空间写后读路径必须 no-store（覆盖档位二）----
      // 修复：上传文件后 /api/projects/{id}/context 和 /files 必须实时返回最新数据，
      // 否则前端 reload() 命中 s-maxage=30 缓存，需等 30~90s 后才能看到新文件。
      // Next.js headers 规则：多个规则匹配同一路径时，后声明的同名 header 覆盖前者。
      // 覆盖范围：context（含 files/instruction/skills/connections）、files（独立列表）
      {
        source: "/api/projects/:projectId/context",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/api/projects/:projectId/files",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },

      // ---- 档位三：其余 API 保守兜底（禁止缓存）----
      // 负向匹配：排除档位一、档位二已明确处理的前缀，其余全部 no-store
      {
        source:
          "/api/((?!auth|chat|messages|connectors/execute|openclaw|harness/proposals|dashboard|agents|projects|quotations|inquiries|conversations|trade).*)",
        headers: [
          { key: "Cache-Control", value: "no-store" },
        ],
      },

      // ---- PR-4C 安全核查 2：preview-content 响应必须 no-referrer + no-store ----
      // 覆盖全局 strict-origin-when-cross-origin：preview-content 携带一次性 grant，
      // 禁止 Referer 泄露 grantId 或 artifact 路径到跨域目标
      {
        source: "/api/artifacts/:artifactId/preview-content",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },

      // ---- HTML 页面缓存控制（修复 2026-08-08）----
      // 问题：force-static 页面（如营销页 /）默认 s-maxage=31536000（一年），
      //   部署后 CDN 仍返回旧 HTML → 引用的旧 CSS hash 已不存在 → 404 → 样式丢失。
      // 修复：覆盖为短缓存 s-maxage=60，CDN 最多缓存 60 秒，
      //   部署后 60 秒内用户获取新版本。stale-while-revalidate 允许过期后静默重取。
      // 注意：此规则放最后，确保覆盖前面所有规则的 Cache-Control。
      //   _next/static/* 仍由 Next.js 默认设置 immutable 一年缓存（不受此规则影响）。
      {
        source: "/((?!_next/static|_next/image|favicon|api|manifest|.*\\..*).*)",
        headers: [
          { key: "Cache-Control", value: "public, s-maxage=60, stale-while-revalidate=300" },
        ],
      },
    ];
  },

  // 路由重定向：废弃旧路由→新路由
  async redirects() {
    return [
      {
        source: "/api/proposals/:path*",
        destination: "/api/harness/proposals/:path*",
        permanent: true,
      },
      {
        source: "/api/task",
        destination: "/api/hermes/task",
        permanent: true,
      },
      {
        source: "/api/industry/:path*",
        destination: "/api/industry-packs/:path*",
        permanent: true,
      },
      {
        source: "/new",
        destination: "/workspace/chat",
        permanent: true,
      },
      {
        source: "/new-chat",
        destination: "/workspace/chat",
        permanent: true,
      },
      {
        source: "/agents",
        destination: "/workspace/agents",
        permanent: true,
      },
      {
        source: "/brain",
        destination: "/brain/memory",
        permanent: false,
      },
    ];
  },

  // 禁止暴露 X-Powered-By 头
  poweredByHeader: false,
};

export default withBundleAnalyzer(withNextIntl(nextConfig));
