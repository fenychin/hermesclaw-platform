# 深度研究系统信息源策略与高说服力报告生成实践调研

> **调研日期**：2026-09-02
> **调研方式**：WebSearch + WebFetch 逐条核验一手来源；文中所有引用链接均经过内容验证，无法验证的已明确标注。
> **适用对象**：HermesClaw-v3 深度研究引擎（TS / 多轮搜索 + 综合报告 + HTML 渲染）的信息源与报告质量升级。

***

## 一、官方深度研究产品的公开实践

### 1.1 OpenAI Deep Research

**查询分解**

- 先起草**多步研究计划**，用户可在执行前审阅、修改（交互式 plan review）。

- 对模糊输入先**追问澄清问题**再开工；官方 API 指南提供专门的 rewriting prompt（把用户问题改写为"明确、自包含"的研究指令，并内置来源优先级准则）。

**信息源多样化**

- 端到端强化学习驱动，自主浏览网页，单次任务**处理数百个来源**，耗时 5–30 分钟。

**引用呈现**

- 每条结论附**清晰引用**；界面侧边栏展示完整步骤与访问过的来源；报告含"所用来源"汇总段。

- API 层面用 **annotations** 实现 inline citation：`start_index` / `end_index` 定位文本片段，附 `title` + `url`；官方报告 prompt 明确要求定量对比用**表格**呈现。

来源：

- <https://openai.com/index/introducing-deep-research/>

- <https://help.openai.com/zh-hans-cn/articles/10500283-deep-research-faq>

- <https://developers.openai.com/cookbook/examples/deep_research_api/introduction_to_deep_research_api.md>

### 1.2 Google Gemini Deep Research

- **查询分解**：先起草多步研究计划，用户可编辑后执行。

- **信息源**：迭代式"搜索 → 发现缺口 → 再搜索"循环，动态调整检索方向。

- **引用呈现**：正文内嵌来源链接，报告可导出 Google Doc 存档。

来源：<https://blog.google/products/gemini/google-gemini-deep-research/>

### 1.3 Perplexity Deep Research

- **查询分解**：把问题"编译"成检索管线（官方称 Search as Code 思路——生成可执行检索代码，单次运行发起**数百次定向检索**）。

- **信息源**：每轮读取 **100+ 来源**，跨网页/学术/社区多渠道。

- **引用呈现**：citation-first，每个论断挂来源链接。

- Deep Research 能力已整合进 Computer（多模型编排执行）。

来源：<https://www.perplexity.ai/hub/blog/introducing-perplexity-deep-research> （官方直连受限，内容经检索核验）

### 1.4 Anthropic Claude Research

- **查询分解**：agentic 多轮搜索，**后续查询基于前面搜索结果**自适应生成，自动探索问题的不同角度。

- **引用呈现**：强调 easy-to-check citations——引用直接贴在原句上，可一键核验。

- 可结合用户工作区/内部上下文一并检索。

来源：<https://support.anthropic.com/en/articles/11088861-using-research-on-claude>

### 1.5 共性规律

四家共同点：① 先出计划/先澄清，后执行；② 迭代多轮，每轮基于上轮结果；③ 每条论断都有可点击、可核验的引用；④ 报告末尾有来源汇总。

***

## 二、开源实现的信息源策略

### 2.1 GPT Researcher

**检索源组合**

- 默认 Tavily；`RETRIEVER` 环境变量支持**逗号分隔多个检索器，按顺序使用**（互补/fallback）。

- 文档列出 10 种内置检索器，并提供 **custom retriever 协议**（`RETRIEVER_ENDPOINT` + `RETRIEVER_ARG_*` 参数模板），可把任意自建搜索 API 挂进 agent——这正是"新增信息源适配器"的现成范式。

**查询生成与来源筛选**

- 每轮由 LLM 生成多个子查询分别检索再汇总。

- `curate_sources` 阶段按 5 维度过滤来源：**Relevance / Credibility / Currency（时效）/ Objectivity / Quantitative Value（定量价值）**。

**报告结构模板**（prompts.py）

- 强制 markdown 标题结构 + **表格**呈现数据。

- inline 引用统一为 APA 式 `([来源名](url))`。

- 来源优先级准则：优先一手来源、官方文档、同行评审论文。

来源：

- <https://docs.gptr.dev/docs/gpt-researcher/retrievers>

- <https://github.com/assafelovic/gpt-researcher/blob/master/gpt_researcher/prompts.py>

- <https://docs.gptr.dev/docs/gpt-researcher/example>

### 2.2 LangChain open\_deep\_research

- **默认检索源**：Tavily；兼容 MCP 工具协议；也可切换 Anthropic / OpenAI 原生 web search 工具。

- **模型分层**：summarization model（把网页压缩进 token 预算）→ research model（生成子查询/调用工具）→ compression model（汇总本节发现）→ final report model（写最终报告）；supervisor 并发派发多个章节子代理。

- 评测采用 RACE score 对报告质量打分。

来源：<https://github.com/langchain-ai/open_deep_research>

### 2.3 HuggingFace open-deep-research（smolagents）

- **核心思路**：CodeAgent——让模型**写 Python 代码作为动作**（GAIA 基准 55.15%，显著高于传统 JSON 动作的 33%），代码动作天然支持循环/条件/组合调用。

- **工具集**（信息源相关）：

  - GoogleSearchTool（网页搜索）

  - VisitTool（访问网页）

  - FinderTool（页内定位关键信息）

  - **ArchiveSearchTool（Wayback Machine 归档检索——对抗失效链接）**

  - TextInspectorTool（超长文本分析）

来源：

- <https://huggingface.co/blog/open-deep-research>

- <https://github.com/huggingface/smolagents/blob/main/examples/open_deep_research/run_gaia.py>

***

## 三、免费可编程信息源 API 清单

> 以下端点均于 2026-09-02 实测验证（Reddit 除外，已标注）。

| # | 名称               | 类别                   | API Key             | 限速                                          | 验证      |
| - | ---------------- | -------------------- | ------------------- | ------------------------------------------- | ------- |
| 1 | arXiv            | 学术预印本                | 无需                  | 官方建议请求间隔 ≥3 秒                               | ✅       |
| 2 | Semantic Scholar | 学术引文图谱               | 无需（可免费申请提升）         | 匿名共享限速较紧                                    | ✅       |
| 3 | OpenAlex         | 学术开放索引（2.5 亿+ works） | 无需                  | 100k 次/天 + 10 次/秒；带 `mailto=` 进 polite pool | ✅       |
| 4 | SEC EDGAR        | 美股监管披露全文检索           | 无需（需自定义 User-Agent） | 公平访问政策 ≤10 请求/秒                             | ✅       |
| 5 | Federal Register | 美国联邦法规一手源            | 无需                  | 未设严格公开阈值                                    | ✅       |
| 6 | HN Algolia       | 科技社区讨论               | 无需                  | 宽松（未公开阈值）                                   | ✅       |
| 7 | Reddit           | 社媒一手讨论               | .json 端点免 key       | 反爬严格                                        | ⚠️ 直连失败 |

**1. arXiv**（返回 Atom XML）

```
GET http://export.arxiv.org/api/query?search_query=all:%22deep+research%22&start=0&max_results=10&sortBy=submittedDate&sortOrder=descending
```

**2. Semantic Scholar**（JSON；`citationCount` 可直接用于论文可信度排序）

```
GET https://api.semanticscholar.org/graph/v1/paper/search?query=deep+research&fields=title,year,citationCount,url&limit=10
```

**3. OpenAlex**（JSON；限速文档：<https://docs.openalex.org/how-to-use-the-api/rate-limits-and-authentication）>

```
GET https://api.openalex.org/works?search=deep+research&per-page=10&mailto=you@example.com
```

**4. SEC EDGAR 全文检索**（ES 风格 JSON：`hits.hits._source`，含 `ciks`/`form`/`file_date`；需自定义 User-Agent）

```
GET https://efts.sec.gov/LATEST/search-index?q=%22artificial+intelligence%22&forms=10-K
```

**5. Federal Register**（JSON；含 `title`/`html_url`/`pdf_url`/`agencies`/`excerpts`）

```
GET https://www.federalregister.gov/api/v1/documents.json?conditions[term]=export+control&order=newest&per_page=10
```

**6. Hacker News Algolia**（JSON；`points`/`num_comments` 可作社区热度信号）

```
GET https://hn.algolia.com/api/v1/search?query=deep+research&tags=story&hitsPerPage=10
```

**7. Reddit**（⚠️ 本环境服务器端实测被反爬拦截）

```
GET https://www.reddit.com/r/LocalLLaMA/search.json?q=deep+research&restrict_sr=1&sort=top&t=year
```

- 公开已知端点，但生产环境需自定义浏览器风格 User-Agent，且高频访问会封 IP；建议走 Reddit 官方 OAuth API（免费额度）或自建代理，并在适配器中做失败降级。

***

## 四、高说服力报告结构最佳实践

参考范本：robertnowell/deep-research 的 sample-output（结构完整、可直接复用）：
<https://raw.githubusercontent.com/robertnowell/deep-research/main/examples/sample-output.md>

1. **执行摘要先行**：报告开头 1–2 段直接给结论（Executive Summary），读者不读全文也能拿到要点。
2. **Key Findings 编号列表 + Confidence 标签**：每条关键发现带置信度标注（如 `Confidence: Established` / `Likely`），避免把推测写成事实。
3. **正文 inline 引用编号 \[1]\[2]**：每个论断挂角标，文末统一来源表。OpenAI API 的 annotations（文本位置 + title + url）与 GPT Researcher 的 `([来源](url))` 是两种可直接套用的实现格式。
4. **来源可信度分层标注**：来源列表逐条标注 Tier 1（官方文档/监管文件/论文等一手来源）、Tier 2（主流媒体/行业报告）、Tier 3（论坛/博客/社媒）。
5. **数据表格化**：定量对比、规格、时间线一律用 markdown 表格（OpenAI cookbook 报告 prompt 明确要求）。
6. **Research Gaps 段**：明确列出"未能找到可靠证据的问题"——诚实标注盲区反而提升整体可信度。
7. **来源筛选标准透明化**：可把 GPT Researcher curate\_sources 的 5 维标准（相关性/可信度/时效/客观性/定量价值）写进报告脚注，展示"我们如何选源"。

***

## 五、对本系统的可落地建议清单

### 引擎层：新增信息源适配器

1. 新增 arXiv 适配器：`export.arxiv.org/api/query`，解析 Atom XML，请求间隔 ≥3 秒。
2. 新增 Semantic Scholar 适配器：graph API 检索，用 `citationCount` 对论文结果排序。
3. 新增 OpenAlex 适配器：检索时带 `mailto=` 参数进 polite pool，覆盖 2.5 亿+ 学术文献。
4. 新增 SEC EDGAR 适配器：`efts.sec.gov` 全文检索 + `forms=10-K/10-Q/8-K` 过滤，配自定义 User-Agent。
5. 新增 Federal Register 适配器：作为监管一手源，优先级高于二手新闻报道。
6. 新增 HN Algolia 适配器：用 `points`/`num_comments` 作为社区热度权重参与排序。
7. Reddit 适配器走官方 OAuth API（免费额度）或带 UA 的 .json 端点 + 403 降级跳过。
8. 参照 GPT Researcher custom retriever 协议抽象统一 `SourceAdapter` 接口（endpoint + 参数模板 + 结果 schema 映射），后续加源只写配置。
9. 多引擎扇出：同一子查询并行请求 ≥3 类异构源（web/学术/监管/社区），合并去重后再综合。
10. 失效链接兜底：集成 Wayback 归档查询（HF ArchiveSearchTool 思路），引用前校验 URL 可达性。

### prompt 层：搜索指令与报告指令改造

1. 搜索指令强制来源多样化：每轮子查询必须覆盖 ≥2 类信息源（学术/监管/社区/新闻），并把可用 API 清单写进系统提示。
2. 采纳 OpenAI 两段式：先让模型改写/澄清研究问题、输出研究计划草稿供确认后再执行。
3. 报告模板固定为：Executive Summary → Key Findings（编号 + Confidence）→ 分节详述（数据表格化）→ Sources（Tier 分层）→ Research Gaps。
4. inline 引用统一为 `([来源名](url))` 或 `[n]` 角标 + 文末来源表，禁用无引用断言。
5. 综合前增加"来源质量审查"步骤：按相关性/可信度/时效/客观性/定量价值 5 维过滤低质来源。
6. 报告指令强制：定量对比一律表格；关键结论必须挂 Tier 1/2 来源，仅凭社区来源的论断必须降级表述为"推测"。
7. 报告末尾强制生成"所用来源汇总"段，按类别（学术/监管/新闻/社区）分组展示。

