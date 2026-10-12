// 内置技能中文简介映射：同步落库时按技能名匹配，未命中回退上游英文原文。
// 覆盖范围 = 运行时 bundled 清单（52 项），清单快照见映射键。
const SKILL_DESCRIPTIONS_ZH: Record<string, string> = {
  "1password":
    "通过 1Password CLI 完成登录、桌面应用集成，读取或注入密钥。",
  "apple-notes":
    "在 macOS 上通过 memo CLI 创建、查看、编辑、删除、搜索、移动或导出 Apple 备忘录。",
  "apple-reminders":
    "通过 remindctl 列出、添加、编辑、完成或删除 Apple 提醒事项与提醒列表。",
  "bear-notes": "通过 grizzly CLI 创建、搜索和管理 Bear 笔记。",
  blogwatcher: "使用 blogwatcher CLI 监控博客与 RSS/Atom 订阅源的更新。",
  blucli: "通过 BluOS 命令行工具（blu）进行设备发现、播放控制、分组与音量调节。",
  camsnap: "从 RTSP/ONVIF 网络摄像头抓取画面帧或视频片段。",
  clawhub:
    "当所需能力尚未就绪时搜索技能市场，安装、校验、更新、发布或同步技能。",
  "coding-agent":
    "将编码任务委派给 Codex、Claude Code 或 OpenCode 作为后台工作进程；不适用于简单编辑或只读代码查询。",
  "diagram-maker":
    "为概念、架构、流程和白板场景绘制 SVG/HTML 或 Excalidraw 图表。",
  eightctl: "控制 Eight Sleep 智能床垫（状态、温度、闹钟、日程）。",
  gemini:
    "通过 Gemini CLI 执行一次性提示、摘要、内容生成、技能、钩子、MCP 或 Gemma 路由。",
  "gh-issues":
    "获取 GitHub 议题、筛选候选、启动后台修复代理、创建 PR，并可选处理 PR 审查意见。",
  gifgrep: "通过命令行/终端界面搜索 GIF 素材，下载结果并提取静帧或雪碧图。",
  github:
    "通过 GitHub CLI 管理议题、PR、CI/检查日志、评论、审查、发布、仓库及 gh api 查询。",
  gog: "通过 Google Workspace 命令行操作 Gmail、日历、云硬盘、通讯录、表格和文档。",
  goplaces:
    "通过 goplaces 查询 Google 地点：文本搜索、地点详情、地址解析、评论或可编程 JSON 输出。",
  healthcheck:
    "审计并加固主机安全：SSH、防火墙、系统更新、暴露面、备份、磁盘加密与网关安全。",
  himalaya:
    "通过 Himalaya CLI 收发 IMAP/SMTP 邮件：列表、阅读、搜索、撰写、回复、转发、复制、移动、删除。",
  imsg: "通过信息 App 列出 iMessage/短信会话、查看历史并发送消息。",
  mcporter:
    "通过 mcporter 经 HTTP 或 stdio 列出、配置、认证、调用与检查 MCP 服务器和工具。",
  "meme-maker":
    "搜索梗图模板、推荐格式，并生成本地或托管链接的图片梗图。",
  "model-usage":
    "按模型汇总 CodexBar 本地成本日志（适用于 Codex 或 Claude），支持当前或完整明细。",
  "nano-pdf": "通过 nano-pdf CLI 用自然语言指令编辑 PDF。",
  "node-connect":
    "诊断 Android、iOS 或 macOS 节点的配对、二维码/设置码、路由、认证与连接故障。",
  "node-inspect-debugger":
    "使用 node inspect、--inspect、断点、CDP、堆内存与 CPU 分析调试 Node.js 程序。",
  notion:
    "通过 Notion CLI/API 操作页面、Markdown 内容、数据源、文件、评论、搜索、Workers 及原始 API 调用。",
  obsidian:
    "通过官方 obsidian CLI 操作 Obsidian 仓库：阅读/搜索/创建/编辑笔记、任务、链接、属性与插件。",
  "openai-whisper":
    "使用 Whisper CLI 进行本地语音转文字（无需 API 密钥）。",
  "openai-whisper-api":
    "通过 curl 调用 OpenAI 音频转录 API：gpt-4o-transcribe、mini、diarize 或 whisper-1。",
  openhue: "通过 OpenHue CLI 控制飞利浦 Hue 灯光与场景。",
  oracle:
    "通过 Oracle CLI 用第二模型进行审查/调试/重构/设计，支持指定文件、令牌预估、API 或浏览器引擎。",
  ordercli:
    "专用于 Foodora 的命令行，查询历史订单与进行中订单状态（Deliveroo 适配中）。",
  peekaboo: "通过 Peekaboo CLI 截取并自动化操作 macOS 界面。",
  "python-debugpy":
    "使用 pdb、breakpoint()、事后检查与 debugpy 远程附加调试 Python 程序。",
  sag: "通过 ElevenLabs 文字转语音，提供 macOS say 风格的使用体验。",
  "session-logs": "使用 jq 搜索与分析自身会话日志（更早或父级对话）。",
  "sherpa-onnx-tts":
    "通过 sherpa-onnx 实现本地文字转语音（离线、不依赖云端）。",
  "skill-creator":
    "创建、编辑、审计、整理、校验或重构 AgentSkills 与 SKILL.md 文件。",
  songsee: "通过 songsee CLI 从音频生成频谱图与特征面板可视化。",
  sonoscli: "控制 Sonos 音箱（发现/状态/播放/音量/分组）。",
  spike: "运行一次性原型验证可行性、对比方案并给出结论。",
  "spotify-player":
    "在终端控制 Spotify 播放/搜索，优先使用 spogo，其次 spotify_player。",
  summarize:
    "摘要或转录网页链接、YouTube/视频、播客、文章、字幕稿、PDF 与本地文件。",
  taskflow:
    "将多步骤分离任务编排为一个持久化 TaskFlow 作业，支持所有者上下文、状态、等待与子任务。",
  "taskflow-inbox-triage":
    "TaskFlow 示例模式：收件箱分拣、意图路由、等待回复与后续汇总。",
  "things-mac":
    "在 macOS 上管理 Things 3 待办：添加、更新、列出、搜索或查看待办、收集箱、今天、项目、领域与标签。",
  tmux: "控制 tmux 会话/窗格以驱动交互式命令行：列出、捕获输出、发送按键、粘贴文本、监听提示。",
  trello: "通过 Trello REST API 管理看板、列表与卡片。",
  "video-frames": "使用 ffmpeg 从视频中提取画面帧或短视频片段。",
  weather:
    "通过 web_fetch 查询天气实况与预报，回退至 wttr.in：地点、降雨、气温与出行规划。",
  xurl:
    "通过 xurl CLI 进行 X 平台认证发帖、回复、浏览/搜索、私信、媒体上传、粉丝、认证状态或原始 v2 API 调用。",
}

export function translateSkillDescription(name: string, fallback: string): string {
  return SKILL_DESCRIPTIONS_ZH[name] ?? fallback
}