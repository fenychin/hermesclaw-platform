import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import fs from "node:fs";
import path from "node:path";

  const allowlistPath = path.resolve(import.meta.dirname, ".ui-lint-allowlist.json");
  let allowlist = [];
  try {
    allowlist = JSON.parse(fs.readFileSync(allowlistPath, "utf-8"));
  } catch {
    // 无豁免清单时视为空
  }
  const isAllowlisted = (filePath) =>
    allowlist.some((entry) => filePath.replaceAll("\\", "/").includes(entry.file));

  const hexColorRule = (context) => ({
    Literal(node) {
      if (
        typeof node.value === "string" &&
        /#[0-9a-fA-F]{3,8}\b/.test(node.value) &&
        !isAllowlisted(context.filename)
      ) {
        context.report({
          node,
          messageId: "noHexColor",
        });
      }
    },
    JSXAttribute(node) {
      if (node.name?.name !== "style" || isAllowlisted(context.filename)) return;
      // Only flag when the style object contains visual-identity properties
      const raw = context.sourceCode.getText(node.value);
      if (
        raw &&
        /(color|backgroundColor|borderColor|borderRadius|boxShadow|background|fill|stroke|opacity)\s*:/.test(raw)
      ) {
        context.report({ node, messageId: "noInlineStyle" });
      }
    },
  });


const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // ============================================================
  // 阶段 3 lint 分层治理（2026-08-29，EX-LINT-002 配套）
  // 3d-测试域：测试代码的 mock 桩大量使用 any（决策点 2 裁定），降为 warn；
  //   生产代码维持 error。新增测试代码的 any 仍会被 CI 可见（warning 计数）。
  // 3c-unused-vars：为预期的未使用形参提供 ^_ 约定出口，降低误报噪音。
  // ============================================================
  {
    files: [
      "**/__tests__/**/*",
      "**/*.test.*",
      "**/*.spec.*",
      "src/test/**/*",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    files: ["src/**/*"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          args: "all",
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
    },
  },
  // ============================================================
  // EX-LINT-003 存量 lint 治理（2026-09-07）
  // a) React Compiler 诊断规则（react-hooks 新版新增）：存量 106 处 error
  //    （set-state-in-effect 72 / immutability 12 / refs 12 / purity 5 /
  //    preserve-manual-memoization 3 / static-components 2），真修需逐组件
  //    重构（如 effect 内 setState 改派生 state）并做 UI 回归验证；当前缺乏
  //    UI 自动化回归覆盖，批量重构风险不可控。裁定：整体降为 warn 保持
  //    CI 可见，专项治理完成后恢复 error。
  //    注意：flat config 禁止跨配置对象重复声明同名 plugin（react-hooks
  //    已由 eslint-config-next 在其首个配置对象内声明），此处必须复用该
  //    同一实例，直接 import 会触发 "Cannot redefine plugin"。
  // b) CommonJS/脚本域：.cjs/.mjs 脚本与 CJS 自定义 server 入口使用 require
  //    （含 createRequire 别名调用）属语言既定用法，关闭 no-require-imports。
  // ============================================================
  {
    plugins: { "react-hooks": nextVitals[0].plugins["react-hooks"] },
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/incompatible-library": "warn",
    },
  },
  {
    files: ["**/*.cjs", "**/*.mjs", "server.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // EX-LINT-003：测试基础设施域的 require 属测试运行时既定用法：
    // 在 vi.mock 注册前获取真实模块（mock 隔离）、配合 vi.resetModules()
    // 逐用例重新加载、测试全局 setup 的早期加载等。转静态 import 会
    // 破坏 mock 语义，故整体豁免（延续阶段 3 测试域分层先例）。
    files: ["**/__tests__/**", "**/*.{test,spec}.{js,jsx,ts,tsx}", "src/test/**"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // EX-LINT-003：scripts/ 与 e2e/ 属开发诊断/验证工具域（非生产源码），
    // 其 any 多为临时探针与 CLI 参数解析。真修收益低、返工率高，裁定降为
    // warn 保持 CI 可见（延续阶段 3 测试域分层先例）；生产 src/ 域维持
    // error 并在本专项内真修。
    files: ["scripts/**/*", "e2e/**/*", "src/scripts/**/*"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  // 三域架构边界隔离规则 (no-restricted-imports)
  {
    files: ["src/lib/server/adapters/openclaw/**/*"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          {
            group: ["**/workflow/**", "**/harness/**", "**/brain/**"],
            message: "OpenClaw 执行域适配器不得反向依赖控制内核层 (Hermes) 业务逻辑。"
          }
        ]
      }]
    }
  },
  {
    files: ["src/contracts/**/*"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          {
            group: ["**/lib/**", "**/components/**", "**/app/**"],
            message: "契约定义层 (contracts) 应该是纯粹的，禁止导入任何具体服务端实现或 UI 组件。"
          }
        ]
      }]
    }
  },
  {
    files: ["src/lib/*.ts", "src/lib/*.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: ["*/lib/server/*", "../server/*"]
      }]
    }
  },
  // PR-1B 修正 4：禁止字符串事实回流到 Streamdown/MarkdownRenderer
  // 专用 Evidence / Approval / Security 组件不得接收 outputData/reasoning/receipt/errorMessage
  {
    files: ["src/components/conversation/**/*", "src/hooks/useChat.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        // 禁止 <MarkdownRenderer content={errorMessage} /> 等模式
        {
          // 匹配 JSX 元素：MarkdownRenderer 或 Streamdown，其 content/streamdown/markdown 属性
          // 直接引用 errorMessage / outputData / reasoning / receipt / payload
          selector: "JSXOpeningElement:has(JSXAttribute[expression.name.name=/^(errorMessage|outputData|reasoning|receipt|payload)$/])",
          message: "禁止把执行事实（errorMessage/outputData/reasoning/receipt/payload）直接传给渲染组件；使用专用 block 组件（ExecutionEvidenceCard / RedactedNoticeCard）。",
        },
        // 禁止 content: JSON.stringify(workflowRun) 模式
        {
          selector: "Property[key.name='content'][value.callee.name='JSON.stringify'] > CallExpression > Identifier[name=/^(workflowRun|run|workflow)$/]",
          message: "禁止把 WorkflowRun JSON 化塞进 content；使用 execution_summary block + summaryId。",
        },
        // 禁止 content: errorMessage 直接赋值
        {
          selector: "Property[key.name='content'] > Identifier[name='errorMessage']",
          message: "禁止把 errorMessage 直接作为 content；使用 redacted_notice block + reasonCode。",
        },
      ],
    },
  },
  // 主题色对比度守护：禁止在 className 中硬写 text-white/text-foreground 配对设计 token 背景
  // 深色主题下 bg-primary(#e5e5e5)/bg-sidebar-primary(#e5e5e5) 等"近白"背景若配 text-foreground(#fafafa)/text-white 会完全不可见；
  // bg-success(#62d178)/bg-warning(#f5a623) 浅色背景配 text-white 也对比度不足。
  // 正确做法：使用对应 *-foreground token（text-primary-foreground、text-success-foreground 等），
  // 让主题切换时背景与文字色协同变化。
  // 注 1：bg-brand / bg-brand-blue 的 *-foreground 本就是 #ffffff，text-white 视觉等价，故不拦截。
  // 注 2：bg-primary/N（带透明度修饰符）会让 primary 落到深底上变深灰，配 text-foreground 可读，故排除。
  // 注 3：bg-foreground 作为 hover 态替换 bg-primary 时，配 text-primary-foreground 是合法设计，故不拦截 text-foreground。
  {
    files: ["src/**/*.tsx", "src/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        // —— text-white 配对浅色 token 背景（两种顺序）——
        {
          selector:
            "Literal[value=/bg-(primary|foreground|sidebar-primary|card|popover|secondary|muted|accent|background|success|warning)[^\"']*\\btext-white\\b/]",
          message:
            "禁止硬写 text-white 配对 bg-primary/bg-card/bg-success/bg-warning 等设计 token 背景：深色主题下会不可见或对比度不足。请改用对应 *-foreground token（如 text-primary-foreground、text-success-foreground）。",
        },
        {
          selector:
            "Literal[value=/\\btext-white\\b[^\"']*bg-(primary|foreground|sidebar-primary|card|popover|secondary|muted|accent|background|success|warning)/]",
          message:
            "禁止硬写 text-white 配对 bg-primary/bg-card/bg-success/bg-warning 等设计 token 背景：深色主题下会不可见或对比度不足。请改用对应 *-foreground token（如 text-primary-foreground、text-success-foreground）。",
        },
        // —— text-foreground 配对近白 token 背景（bg-primary / bg-sidebar-primary）——
        // 仅拦截不透明背景（bg-primary 后不跟 /数字 透明度修饰符），避免误伤 bg-primary/10 等可读组合
        {
          selector:
            "Literal[value=/bg-(primary|sidebar-primary)(?!\\/\\d)[^\"']*\\btext-foreground\\b/]",
          message:
            "禁止硬写 text-foreground 配对 bg-primary/bg-sidebar-primary：深色主题下两者都是近白色，文字完全不可见。请改用 text-primary-foreground。",
        },
        {
          selector:
            "Literal[value=/\\btext-foreground\\b[^\"']*bg-(primary|sidebar-primary)(?!\\/\\d)/]",
          message:
            "禁止硬写 text-foreground 配对 bg-primary/bg-sidebar-primary：深色主题下两者都是近白色，文字完全不可见。请改用 text-primary-foreground。",
        },
      ],
    },
  },


  // ===== UI 一致性门禁（UI Consistency Gate）=====
  // 目标：全站 UI 风格统一，禁止绕过 design token / ui/ 组件库。
  // 豁免清单：.ui-lint-allowlist.json（相对本配置文件），记录文件路径 + 原因 + 到期日期。

  {
    files: ["src/**/*.tsx", "src/**/*.ts"],
    ignores: ["src/generated/**", "**/__tests__/**", "**/*.test.*"],
    plugins: {
      "hermes-ui": {
        rules: {
          "no-hardcoded-color": {
            meta: {
              messages: {
                noHexColor:
                  "禁止硬编码颜色 {{color}}。请使用 design token（globals.css CSS 变量）或 Tailwind 语义类。",
                noInlineStyle:
                  "禁止 JSX 内联 style 属性。请使用 Tailwind 类或 design token。",
              },
              schema: [],
            },
            create: hexColorRule,
          },
        },
      },
    },
    languageOptions: {
      sourceType: "module",
      globals: { import_meta: true },
    },
    rules: {
      "hermes-ui/no-hardcoded-color": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated Prisma client directory
    "src/generated/**",
    // EX-LINT-003：env 文件非 JS/TS，被误 lint 产生 parse error，且含密钥不应读取
    ".env*",
    "**/.env*",
  ]),
]);

export default eslintConfig;

