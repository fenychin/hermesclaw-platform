import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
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
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated Prisma client directory
    "src/generated/**",
  ]),
]);

export default eslintConfig;

