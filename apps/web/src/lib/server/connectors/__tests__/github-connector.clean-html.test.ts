// @vitest-environment node
import { describe, it, expect } from "vitest";
import { cleanHtmlToText } from "../github-connector";

describe("cleanHtmlToText — 基础标签剥离", () => {
  it("普通 HTML 段落正确保留正文 + 去标签", () => {
    const html = `
      <html>
        <head><title>测试</title></head>
        <body>
          <h1>你好</h1>
          <p>这是一段 <b>重要</b> 文字。</p>
        </body>
      </html>
    `;
    const out = cleanHtmlToText(html);
    expect(out).toContain("你好");
    expect(out).toContain("这是一段 重要 文字");
    expect(out).not.toContain("<h1>");
    expect(out).not.toContain("<p>");
  });
});

describe("cleanHtmlToText — CSS / Script / Template 残留清理", () => {
  it("完全删除 <style> 标签及其内容（含跨行）", () => {
    const html = `
      <style>
        .foo { color: red; }
        :host { display: block; }
        .bar { background: blue; }
      </style>
      <div>真实正文</div>
    `;
    const out = cleanHtmlToText(html);
    expect(out).not.toContain("color: red");
    expect(out).not.toContain(":host");
    expect(out).not.toContain(".bar");
    expect(out).toContain("真实正文");
  });

  it("删除 <script> 标签及其内容（含 JS hydrate 数据）", () => {
    const html = `
      <script>window.__INITIAL_STATE__ = {"secret":"abc"};</script>
      <p>用户可见文本</p>
    `;
    const out = cleanHtmlToText(html);
    expect(out).not.toContain("__INITIAL_STATE__");
    expect(out).not.toContain('"secret"');
    expect(out).toContain("用户可见文本");
  });

  it("删除 <template> / <noscript> / <svg> / HTML 注释", () => {
    const html = `
      <template id="tpl"><div>模板内部</div></template>
      <noscript>请启用 JS</noscript>
      <svg viewBox="0 0 24 24"><path d="M1 2L3 4"/></svg>
      <!-- 隐藏的内部注释 -->
      <p>公开正文</p>
    `;
    const out = cleanHtmlToText(html);
    expect(out).not.toContain("模板内部");
    expect(out).not.toContain("请启用 JS");
    expect(out).not.toContain("M1 2L3 4");
    expect(out).not.toContain("隐藏的内部注释");
    expect(out).toContain("公开正文");
  });

  it("防御性兜底：非常规 <style> 块漏删时，CSS 选择器模式二次清理", () => {
    // 模拟：某非常规 attribute 让第一层正则漏掉，CSS 残留
    const html = `
      <div>
        .number-flow-react { padding: calc(0.25em / 2); }
        :host { display: inline-block; }
        普通文字段落
      </div>
    `;
    const out = cleanHtmlToText(html);
    expect(out).not.toMatch(/\.number-flow-react\s*\{/);
    expect(out).not.toMatch(/:host\s*\{/);
    expect(out).toContain("普通文字段落");
  });

  it("X.com 场景：包含 number-flow 等 Shadow DOM CSS 不污染正文", () => {
    const html = `
      <html>
        <head>
          <title>逸尘 (@gengdaJ) / X</title>
          <meta property="og:title" content="逸尘" />
          <meta property="og:description" content="Codex 记忆系统体验" />
        </head>
        <body>
          <article>
            <p>逸尘 в X：我这个 Codex 元老用户也没忍住去试了</p>
          </article>
          <style>
            :host(:where(number-flow-react)){line-height:1}
            .number,.digit{padding:round(nearest, calc(var(--number-flow-mask-height, 0.25em) / 2), 1px) 0}
          </style>
          <script>window.__INITIAL_STATE__={"x":1}</script>
        </body>
      </html>
    `;
    const out = cleanHtmlToText(html);
    expect(out).not.toContain(":host(:where");
    expect(out).not.toContain("number-flow-react");
    expect(out).not.toContain("__INITIAL_STATE__");
    // meta 应被保留
    expect(out).toContain("网站标题: 逸尘");
    expect(out).toContain("og:title");
    // 正文应保留
    expect(out).toContain("Codex 元老用户");
  });
});

describe("cleanHtmlToText — 实体解码与空白归一", () => {
  it("&nbsp; / &lt; / &gt; 等简单 HTML 实体正确解码（不含已转义的 &amp; 嵌套）", () => {
    const html = `<p>价格 &nbsp;100&lt;200&gt;500</p>`;
    const out = cleanHtmlToText(html);
    expect(out).toContain("100<200>500");
    expect(out).not.toMatch(/&nbsp;|&lt;|&gt;/);
  });

  it("多余空白归一为单个空格，不丢失换行结构", () => {
    const html = `<p>行1


行2



行3</p>`;
    const out = cleanHtmlToText(html);
    // 不应该出现连续 3+ 个空格
    expect(out).not.toMatch(/ {3,}/);
    expect(out).toContain("行1");
    expect(out).toContain("行2");
    expect(out).toContain("行3");
  });
});

describe("cleanHtmlToText — SPA 元信息兜底", () => {
  it("SPA 页面正文极短时（< 200 字符），自动附加 meta 信息作为主要内容", () => {
    const html = `
      <html>
        <head>
          <title>My SPA App</title>
          <meta name="description" content="A single page application with dynamic content" />
          <meta property="og:title" content="My SPA App" />
        </head>
        <body><div id="root"></div><script>/* hydrate */</script></body>
      </html>
    `;
    const out = cleanHtmlToText(html);
    expect(out).toContain("SPA 单页应用");
    expect(out).toContain("网站标题: My SPA App");
    expect(out).toContain("description");
  });

  it("普通页面同时返回 meta + 正文（meta 在前）", () => {
    // 注意：cleanHtmlToText 不区分 head/body，title 文本会进入 bodyText。
    // 因此正文必须 > 200 字符才能触发非 SPA 分支。
    const longBody = "这是测试文档的正文部分 ".repeat(50);
    const html = `
      <html>
        <head><title>文档</title></head>
        <body><p>${longBody}</p></body>
      </html>
    `;
    const out = cleanHtmlToText(html);
    expect(out).toContain("页面元信息");
    expect(out).toContain("页面正文");
    expect(out.indexOf("页面元信息")).toBeLessThan(out.indexOf("页面正文"));
    expect(out).not.toContain("SPA 单页应用");
  });
});