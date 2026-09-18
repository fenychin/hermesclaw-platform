# P9-1 验证报告 — GenerationProvider 真实供应商接入（图像 + 语音）

> 对应交接清单：`docs/verification/M3B-generation-orchestration.md` §6-1 第 1 条（P9-1：真实供应商接入）
> 前置依赖：M3-B（生成编排，`docs/verification/M3B-generation-orchestration.md`）
> 报告日期：2026-09-16

---

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段代号 | P9-1（GenerationProvider 真实化） |
| 范围决策 | 用户选定 **图像（image/cover → 智谱 CogView-4）+ 语音（voice → MiniMax T2A）**；video/subtitle/compose 保留 deterministic-mock |
| 计价决策 | 用户选定 **官方公开价 + 实测校准**：CogView 0.06 元/张；T2A 计费字符 × 3.5 元/万字符（实测 76 计费字符 = 0.0266 元吻合） |
| 回滚语义 | **缺省即回滚态**：不配置任何 `GENERATION_PROVIDER_*` 开关时全部 jobType 走 deterministic-mock，M3-B 行为逐字节不变 |
| 触碰面 | `apps/web/src/lib/server/content-factory/providers/*`（2 新文件 + 3 测试文件）、`generation-provider.ts`（注册表 + 路由缝）、`generation-orchestrator.ts`（model 字段修复）、`scripts/verify-p91-real-providers.ts`、`apps/web/package.json`、根 `.env.example`、`.gitignore` |
| 五门禁 | typecheck ✅ exit 0 / lint ✅ 0 errors（8 改动文件）/ vitest 全量 ✅ 457 文件 5415 用例 / build ✅ exit 0 / m3a+m3b E2E ✅ 2 passed |

---

## §1 交付物清单

| # | 类型 | 路径 | 说明 |
| --- | --- | --- | --- |
| 1 | Provider | [zhipu-cogview-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/zhipu-cogview-provider.ts) | `zhipuCogViewProvider`（L92）：id=`zhipu-cogview-4`，supportedJobTypes `["image","cover"]`，defaultModels 双键 `cogview-4`（L96）。端点 `POST {ZHIPU_BASE_URL}/images/generations → data[0].url → 二次 GET 下载字节`；`size` 透传（cover 1344x768），缺省 1024x1024（L25）；30s AbortSignal 超时（L27）；凭据 `ZHIPU_API_KEY` 与 llm-provider `.env` 单源复用（L14）；计价常数 0.06 元/张（L26、L98）；**字节魔数嗅探**（L43-64，§3-1 病根修复）；错误语义：凭据缺失 `PROVIDER_CREDENTIALS_MISSING` 503 不发网络请求（L76），上游失败 `PROVIDER_UPSTREAM_FAILED` 502 含状态码与响应摘要（L88） |
| 2 | Provider | [minimax-t2a-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/minimax-t2a-provider.ts) | `minimaxT2aProvider`（L70）：id=`minimax-t2a`，supportedJobTypes `["voice"]`，defaultModels `{ voice: "speech-2.8-hd" }`（L74）。端点 `POST {MINIMAX_T2A_URL}`（t2a_v2，缺省国内站）；`countT2aBillableCharacters` 计费字符 汉字2/ASCII1（L37）× 3.5 元/万字符（L28）；voice_id `male-qn-qingse`（L27）；60s 超时；**成功判据 `base_resp.status_code === 0`**（L119-126，HTTP 200 + 业务码路径，§3-2 真实行为佐证）；错误语义与 CogView 同族 |
| 3 | 注册表 + 路由缝 | [generation-provider.ts L331-371](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-provider.ts#L331-L371) | `GENERATION_PROVIDER_REGISTRY` 三家（mock + zhipu + minimax，L331-335）；`getGenerationProvider` 未知 id fail-fast `PROVIDER_NOT_FOUND` 400（L338-344）；`resolveProviderForJobType` 三级路由：**显式 providerId > `GENERATION_PROVIDER_{JOBTYPE}` env > deterministic-mock**（L353-371），env 配未知 id 或供应商不支持该 jobType 时 fail-fast（`PROVIDER_UNSUPPORTED_JOB_TYPE` 400），**绝不静默回退 mock** |
| 4 | Orchestrator 修复 | [generation-orchestrator.ts L243+L293](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-orchestrator.ts#L243) | M3-B 病根修复：编排层原以 mock 单例落库 `model`，真实供应商也会落 mock 模型名。现 L243 改走 `resolveProviderForJobType(jobType, input.provider)`，L293 `model: provider.defaultModels[jobType] ?? MOCK_GENERATION_MODEL` —— 真实供应商落库 `cogview-4` / `speech-2.8-hd`，mock 回落原值不变 |
| 5 | env 登记文档 | [根 .env.example L94-105](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/.env.example#L94-L105) | 「内容工厂供应商（P9-1，可选）」段：凭据单源说明、按 jobType 开关示例（IMAGE/COVER→zhipu-cogview-4，VOICE→minimax-t2a）、fail-fast 语义、端点覆盖（`ZHIPU_BASE_URL` 与 llm-provider 同约定；`MINIMAX_T2A_URL` 切国际站 api.minimax.io） |
| 6 | 真实验证脚本 | [verify-p91-real-providers.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/scripts/verify-p91-real-providers.ts) | 六段验证矩阵（§3），`npm run verify:p91-real-providers`（apps/web）；产物落 `artifacts/verification/p9-real-providers/`（.gitignore 豁免，真实图片/音频不入仓） |
| 7 | 单测 | [__tests__ 三文件](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/__tests__) | 32 用例全绿：registry 路由 9（三级优先级/fail-fast/回滚）+ zhipu 11（含魔数嗅探回归）+ minimax 12（计费字符/业务码/凭据/超时） |

---

## §2 验证记录

### §2-1 五门禁

| 命令（apps/web 下） | 结果 | 备注 |
| --- | --- | --- |
| `npx tsc --noEmit`（NODE_OPTIONS=--max-old-space-size=6144） | **exit 0** | provider 落盘后 + 魔数嗅探修复后均通过 |
| `npx eslint`（8 个 P9-1 改动文件） | **0 errors** | 2 新 provider + 3 测试 + 脚本 + 注册表 + orchestrator |
| `npx vitest run`（全量） | **457 文件 / 5415 用例全绿（793.70s）** | 详见 §2-2 flake 定性记录 |
| `npx next build`（NODE_OPTIONS=6144） | **exit 0** | 编译 5.1min；NFT trace 警告为既有 skills 路由存量告警，非本阶段引入 |
| E2E `--project=chromium-content-factory` | **m3b 1 passed (23.5s) + m3a 1 passed (6.7s)，均 exit 0** | 详见 §4-2 |

### §2-2 全量 vitest 并发 flake 定性记录（两次全量）

| 轮次 | 结果 | 判定 |
| --- | --- | --- |
| 第一次全量 | 4 failed / 5411 passed（5415），失败集中 3 个前端组件文件（含 conversation-area-routing-v2.test.tsx `CHUNK_LOAD_TIMEOUT`） | 与 P9-1 后端改动无依赖关系（前端组件域 vs server provider 域） |
| 单跑失败文件 | conversation-area-routing-v2 8/8 全过 | flake 证据 1：非确定性代码缺陷 |
| 第二次全量 | **457/457 文件、5415 用例全绿（793.70s）** | flake 证据 2：并发资源型 flake 定性成立 |

### §2-3 定向单测（单测先行纪律）

| 阶段 | 范围 | 结果 |
| --- | --- | --- |
| 实现前 | registry 9 + minimax 12 + zhipu 10 = 31 条先行全绿（mock fetch 矩阵：成功/失败/超时/凭据/计费字符/路由优先级/fail-fast/回滚） | ✅ 31/31 |
| 魔数嗅探修复后 | zhipu 新增回归：**「Content-Type 头谎报 png 实为 JPEG 字节 → 以魔数嗅探为准输出 jpg/image/jpeg（真实 CDN 行为回归）」** | ✅ 32/32 |
| orchestrator model 修复后 | content-factory 域全量（含 orchestrator 21 用例等） | ✅ 326 用例全绿 |

---

## §3 真实验证矩阵（`npm run verify:p91-real-providers`，六段全绿）

### §3-0 验证脚本断言矩阵

| 段 | 验证项 | 结果 |
| --- | --- | --- |
| 0 | 凭据预检（ZHIPU_API_KEY / MINIMAX_API_KEY 存在，缺失即前置退出不烧钱） | ✅ |
| 1 | 路由冒烟 4 项：env 开关命中 zhipu-cogview-4 / 未知 id fail-fast `PROVIDER_NOT_FOUND` / 供应商不支持该 jobType fail-fast `PROVIDER_UNSUPPORTED_JOB_TYPE` / 无配置缺省回滚 deterministic-mock | ✅ 4/4 |
| 2 | 凭据缺失 fail-fast：清空 env 后 generate → `PROVIDER_CREDENTIALS_MISSING` 503，**fetch 调用计数 0（不发网络请求）** | ✅ |
| 3 | CogView image 真实出图（默认 1024x1024） | ✅ 85858 字节 **jpg** |
| 4 | CogView cover 真实出图 + `size=1344x768` 透传 | ✅ 87000 字节 **jpg** |
| 5 | T2A 错 key → `PROVIDER_UPSTREAM_FAILED` 502 失败记录；恢复正确 key 重试 → 真实语音 | ✅ 154932 字节 mp3 |
| 6 | 成本记账汇总（estimateCost 与官方价核对） | ✅ 合计 0.1466 元 |

成本实测：CogView 2 张 × 0.06 = 0.12 元；T2A 76 计费字符 × 3.5/10000 = 0.0266 元；**合计 0.1466 元**，与官方公开价公式一致。

### §3-1 真实病根抓捕与修复：CDN Content-Type 头谎报（本阶段核心立功点）

- **病根暴露**：首跑真实验证在 `PNG 魔数校验（0x89 0x50）` 断言 FAIL——CogView 下载实际返回 **JPEG 字节（85858 字节）**，却被 CDN `Content-Type: image/png` 头分类为 png。既有单测的 mock 是自洽 PNG，**测不出此病根**。
- **修复**（[zhipu-cogview-provider.ts L43-64+L161](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/zhipu-cogview-provider.ts#L43-L64)）：新增 `sniffImageFormat(buffer)` 字节魔数嗅探——PNG `89 50 4E 47` / JPG `FF D8 FF` / WEBP `RIFF…WEBP`；输出逻辑改为 **`嗅探 ?? 响应头兜底 ?? png`（字节为准、头不可信）**，`contentType` 由 `CONTENT_TYPE_BY_IMAGE_EXTENSION` 反查表与 fileExtension 严格自洽（杜绝"jpg 字节配 image/png"二次谎言）；文档注释固化该真实行为。
- **回归固化**：单测「Content-Type 头谎报 png 实为 JPEG 字节 → 以魔数嗅探为准输出 jpg/image/jpeg」。
- **独立证据链闭环**：修复后重跑真实验证 image/cover 均输出 jpg；PowerShell 直读产物文件头 `FF D8 FF E0` ×2（JPEG）——绕开 provider 代码的独立复核与嗅探结论吻合。

### §3-2 附带真实行为佐证：MiniMax 错 key 非标准 401

错 key 实测返回 **HTTP 200 + `base_resp.status_code=1004`**（"login fail: Please carry the API secret key in the 'Authorization' field"），而非 HTTP 401。provider 的业务码检查路径（`status_code === 0` 成功判据）被真实触发并正确抛 `PROVIDER_UPSTREAM_FAILED` 502——单测 mock 自洽层测不出此差异，真实调用补上了这层验证。

### §3-3 真实验证产物（gitignore 豁免，本地可复核）

| 产物 | 字节数 | 独立文件头复核 |
| --- | --- | --- |
| cogview-image.jpg | 85858 | `FF D8 FF E0`（JPEG）✅ |
| cogview-cover.jpg | 87000 | `FF D8 FF E0`（JPEG）✅ |
| minimax-voice.mp3 | 154932 | `49 44 33 04`（ID3v2.4 mp3）✅ |

---

## §4 E2E 复跑（P9-1 新代码下 production 门禁实证）

### §4-1 server 复跑规范（沿用 M3-B §2-4-1，产物需刷新）

- **关键前置**：旧 `.next` BUILD_ID（09/16 20:43）早于 P9-1 改动，production server 不加载新代码 → 先 `npm run build`（exit 0）再起 server。
- 3010 端口被 M3-B 时期遗留旧 server 占用（EADDRINUSE）→ `Get-NetTCPConnection` 定位 PID 强杀后重启，避免 E2E 打到旧代码。
- 启动命令（apps/web）：`next start -p 3010` + 进程级 env：`DATABASE_URL`→hermesclaw_test（进程级 env 优先于 .env.production.local 的主库值）、`DEV_BYPASS_AUTH=false`、`INVITE_DEFAULT_PASSWORD` 注入满足强度门禁的本地测试值（8 位+大小写+数字+特殊字符；不参与 spec 登录——E2E 登录凭据自包含于 [fixtures.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/fixtures.ts) 的 seed 账号）。
- 新 server Ready in 303ms，env 启动期门禁通过。

### §4-2 实跑结果

| spec | 结果 |
| --- | --- |
| m3b-generation-jobs.spec.ts（7 场景：入队幂等重放/详情/failOnce 重试/取消/刷新恢复/列表过滤） | **1 passed (23.5s)，exit 0** |
| m3a-script-storyboard.spec.ts（脚本编排全链路） | **1 passed (6.7s)，exit 0** |

M3-A/M3-B 全部既有 E2E 场景在 P9-1 改动后回归全绿——provider 真实化未破坏编排层契约（缺省无开关时 mock 路径逐字节不变的设计得到实证）。

---

## §5 遗留事项

| # | 事项 | 说明 |
| --- | --- | --- |
| 1 | video / subtitle / compose 仍为 deterministic-mock | P9-2+ 范围（视频供应商接入后沿用同一注册表缝） |
| 2 | 测试钩子仅 mock 支持 | `failOnce` / `delayMs` 等确定性注入仅 deterministic-mock 实现；真实供应商测试依赖 `verify:p91-real-providers` 矩阵 |
| 3 | 部署环境开关 | 正式启用真实供应商需在部署环境配置 `GENERATION_PROVIDER_*` + 真实 key（`.env.example` §P9-1 段）；缺省不配置即保持 mock 回滚态 |

## §6 交接清单（后续阶段直接复用）

1. **新供应商接入**：实现 `GenerationProvider` 接口（name/providerVersion/supportedJobTypes/defaultModels/estimateCost/generate）→ 注册表加一行 → 按需加 `GENERATION_PROVIDER_{JOBTYPE}` env。路由缝、fail-fast 语义、错误码族全部现成。
2. **回滚**：删除对应 env 开关即回 mock（缺省即回滚态），无需回滚代码。
3. **计价调整**：各 provider 内 `estimateCost` 单点修改（成本熔断 checkBudget 自动跟随）。
4. **真实验证复跑**：`npm run verify:p91-real-providers`（apps/web；需真实 key；产物落 `artifacts/verification/p9-real-providers/`）。
5. **E2E 复跑**：沿用 §4-1 server 规范；改动触碰后端后必须重 build（production server 不热加载）。
6. **错误码族语义**（真实调用已验证）：`PROVIDER_CREDENTIALS_MISSING` 503（凭据缺失，零网络请求）/ `PROVIDER_NOT_FOUND` 400（未知 id）/ `PROVIDER_UNSUPPORTED_JOB_TYPE` 400（jobType 不匹配）/ `PROVIDER_UPSTREAM_FAILED` 502（上游失败，消息含状态码与响应摘要）。

## §7 可观测事实（命令输出，均可复核）

- 单测：providers 域 32/32（registry 9 + zhipu 11 + minimax 12）；content-factory 域 326 全绿。
- 全量 vitest：第一次 4 failed/5411 passed → 单跑失败文件 8/8 通过 → **第二次全量 457 文件/5415 用例全绿（793.70s）**。
- typecheck exit 0；eslint 8 改动文件 0 errors；build exit 0。
- 真实验证六段全绿；产物 85858/87000/154932 字节，文件头独立复核 `FF D8 FF E0`/`FF D8 FF E0`/`49 44 33 04` 全吻合。
- 真实消耗：0.1466 元（CogView 0.12 + T2A 0.0266）。
- E2E：m3b 1 passed (23.5s) + m3a 1 passed (6.7s)，均 exit 0（3010 测试库 production server，新 build 产物）。

---
---

# P9-2 验证报告 — GenerationProvider 真实供应商接入（视频 + 字幕 + 合成）

> 对应交接清单：`docs/verification/M3B-generation-orchestration.md` §6-1 第 2 条（P9-2：video/subtitle/compose 真实化）
> 前置依赖：P9-1（本报告上半部）；至本阶段 **全部六类 jobType 真实化收口**
> 报告日期：2026-09-17

## §0 阶段元信息

| 项 | 值 |
| --- | --- |
| 阶段代号 | P9-2（video / subtitle / compose 真实化） |
| 范围决策 | 用户选定 **video → 智谱 CogVideoX-3（1 元/次）+ subtitle → GLM-4-Flash 智能断句（免费档）+ compose → 本机 ffmpeg 全链路验证** |
| 回滚语义 | 与 P9-1 同族：不配置 `GENERATION_PROVIDER_{VIDEO,SUBTITLE,COMPOSE}` 开关时三个 jobType 仍走 deterministic-mock，M3-B 行为不变 |
| 触碰面 | `providers/`（3 新文件 + 3 测试文件）、`generation-provider.ts`（注册表 3→6 项）、`generation-orchestrator.ts`（schema components 字段 + inputSnapshot 12→13 字段）、`scripts/verify-p92-real-providers.ts`、`apps/web/package.json`、根 `.env.example`、`.gitignore` |
| 五门禁 | typecheck ✅ exit 0 / lint ✅ 0 errors 0 warnings / vitest 全量 ✅ 5450/5451（唯一失败 flake 定性）/ build ✅ exit 0 / E2E ✅ m3a+m3b 2 passed |

## §1 交付物清单

| # | 类型 | 路径 | 说明 |
| --- | --- | --- | --- |
| 1 | Provider | [zhipu-cogvideox-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/zhipu-cogvideox-provider.ts) | `zhipuCogVideoXProvider`（L96）：id=`zhipu-cogvideox`，supportedJobTypes `["video"]`，model `cogvideox-3`（L28）。计价常数 1 元/次（L33，官方 speed 档公开价）；`POST {ZHIPU_BASE_URL}/videos/generations` 创建异步任务 → 5s 间隔轮询（L36）至 480s 超时（L37）→ `task_status=SUCCESS` 后下载 mp4 字节；`providerOptions.size/fps/duration/quality/with_audio` 透传覆盖（缺省 1080x1920/30/5/speed/false，L121-134）；prompt 512 字符钳制；错误语义同 P9-1 族（凭据缺失 503 零请求 L59 / jobType 不匹配 400 / 创建·轮询·下载失败与 task_status=FAIL·轮询超时 502 L68） |
| 2 | Provider | [zhipu-smart-caption-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/zhipu-smart-caption-provider.ts) | `zhipuSmartCaptionProvider`（L166）：id=`zhipu-smart-caption`，supportedJobTypes `["subtitle"]`，model `glm-4-flash-250414`（L28，官方免费档 estimateCost 恒 0）。**智能断句**：LLM 按语义切分（cue ≤32 字符 / 行 ≤16 字符，L29-30，容忍 ```json 围栏）→ 本地字符加权计时铺满时长（L246-248）→ 产出 WEBVTT；`providerOptions.durationSec` 透传（缺省 10 钳 [1,600]，L188-191）；断言兜底：LLM 返回空分段时回退 `WEBVTT` 空 VTT 不崩（L238）；错误语义同族 |
| 3 | Provider | [ffmpeg-compose-provider.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/providers/ffmpeg-compose-provider.ts) | `ffmpegComposeProvider`（L120）：id=`ffmpeg-compose`，supportedJobTypes `["compose"]`，model `ffmpeg-concat-v1`（L30），estimateCost 恒 0（本地进程无上游计费）。链路（L17-20）：`components` **零副作用前置校验**（非空数组 + 每项非空 fileUrl + kind 仅 video，L52-83，违规 `PROVIDER_INPUT_INVALID` 400）→ `spawn ffmpeg -version` 依赖探测（缺失/不可执行 `PROVIDER_DEPENDENCY_MISSING` 503，L147/L154）→ 组件拉取（http(s) fetch / 相对路径读 public/）→ concat list → `ffmpeg -f concat -safe 0 -c:v libx264 -c:a aac -movflags +faststart` → 读产物；二进制路径 `GENERATION_FFMPEG_PATH` 覆盖（L31，缺省 PATH 上的 ffmpeg） |
| 4 | 注册表扩容 | [generation-provider.ts L333-341](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-provider.ts#L333-L341) | `GENERATION_PROVIDER_REGISTRY` 3→6 项（+cogvideox/smart-caption/ffmpeg-compose）；路由缝、三级优先级、fail-fast 语义零改动复用 |
| 5 | 编排层扩展 | [generation-orchestrator.ts L71-75+L289](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/generation-orchestrator.ts#L71-L75) | `enqueueGenerationJobSchema` 新增 `components`（数组 1-20 项，每项 fileUrl ≤2048 + 可选 kind）；`inputSnapshot` 12→**13 字段**（`components: input.components ?? null`，compose 专属消费，其余 jobType 落 null） |
| 6 | env 登记文档 | [根 .env.example](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/.env.example) | P9-1 段增补：`GENERATION_PROVIDER_VIDEO/SUBTITLE/COMPOSE` 开关示例 + `GENERATION_FFMPEG_PATH` 说明（ffmpeg 不在 PATH 时指定可执行文件绝对路径） |
| 7 | 真实验证脚本 | [verify-p92-real-providers.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/scripts/verify-p92-real-providers.ts) | 七段验证矩阵（§3），`npm run verify:p92-real-providers`（apps/web）；产物落 `artifacts/verification/p92-real-providers/`（.gitignore 豁免）；独立辅助：`runCommand` spawn、`probeDurationSeconds`（ffprobe 从 FFMPEG_PATH 同目录推导）、`parseVttCues`（独立 VTT 解析，不复用 provider 内部实现） |
| 8 | 单测 | providers `__tests__` 三文件 | 36 用例全绿（cogvideox/caption/compose 各 12）：含 components 校验矩阵、ffmpeg 依赖缺失 503、concat 参数断言、VTT 计时收口、异步轮询成功/FAIL/超时、凭据/jobType fail-fast |

## §2 五门禁

| 命令（apps/web 下） | 结果 | 备注 |
| --- | --- | --- |
| `npx tsc --noEmit`（NODE_OPTIONS=6144） | **exit 0** | 注册表扩容后 + lint 清理后均通过 |
| `npx eslint`（改动文件） | **0 errors 0 warnings** | 初始 2 警告（测试死代码 stubProbeSuccess + cogvideox 测试未用 init 参数）已清理清零 |
| `npx vitest run`（全量） | **5450/5451 用例、459/460 文件（862.95s）** | 唯一失败 `conversation-area-routing-v2`（streamdown chunk 加载超时）单跑 **8/8 全绿** → 并发资源型 flake 定性成立（与 P9-1 §2-2 同模式），且该文件属前端组件域，与 P9-2 后端改动无依赖关系 |
| `npx next build`（NODE_OPTIONS=6144） | **exit 0** | 前两次失败为 Google Fonts 拉取网络阻断（环境型，见 §5-2），网络恢复后一次通过 |
| E2E `--project=chromium-content-factory` | **m3a 1 passed (3.7s) + m3b 1 passed (7.0s)，2 passed exit 0** | 详见 §4 |

## §3 真实验证矩阵（`npm run verify:p92-real-providers`，七段全绿 exit 0）

### §3-0 断言矩阵

| 段 | 验证项 | 结果 |
| --- | --- | --- |
| 0 | 预检：ZHIPU_API_KEY 已配置 + ffmpeg 可执行（`-version` 探测） | ✅ |
| 1 | 路由冒烟 4 项：VIDEO/SUBTITLE/COMPOSE 三个 env 开关命中对应 provider + 未知 id fail-fast `PROVIDER_NOT_FOUND` + **显式 providerId 打不匹配 jobType fail-fast `PROVIDER_UNSUPPORTED_JOB_TYPE`** + 无配置缺省回滚 deterministic-mock | ✅ 4/4 |
| 2 | 凭据缺失 fail-fast 双探针：caption 与 cogvideox 清空凭据后 generate → `PROVIDER_CREDENTIALS_MISSING` 503，**fetch 调用计数 0（不发网络请求）** | ✅ |
| 3 | compose 输入校验：空 components → `PROVIDER_INPUT_INVALID` 400；kind="audio" → 400 | ✅ |
| 4 | caption 真实调用（durationSec=12，GLM-4-Flash 免费档）：VTT 493 字节 + **独立 parseVttCues 解析**（不复用 provider 内部函数）10 条 cue、时间轴严格单调递增、末条 end 精确收口 12000ms | ✅ |
| 5 | CogVideoX 真实出片（默认参数 speed 档）：1568344 字节 mp4 + ffprobe 独立测时长 **5.19s** ∈ [4,7]（5s 档语义吻合） | ✅ |
| 6 | ffmpeg compose 真实合成：components = 段 4/5 成功产物 ×2（写 public/verification/ 供相对路径拉取，finally 清理）→ 2928873 字节 mp4 + ffprobe **10.39s ≈ 5.19×2**（精确吻合 concat 语义） | ✅ |
| 7 | 成本汇总：cogvideox estimateCost = 1 元；caption/compose 恒 0；**合计 1.0000 元** | ✅ |

### §3-1 产物独立复核（绕开 provider 代码）

| 产物 | 字节数 | 独立文件头复核（PowerShell 直读字节） |
| --- | --- | --- |
| cogvideox.mp4 | 1568344 | `66 74 79 70 69 73 6F 6D`（ftyp isom）✅ |
| compose.mp4 | 2928873 | `66 74 79 70 69 73 6F 6D`（ftyp isom）✅ |
| captions.vtt | 493 | 头 `WEBVTT` + 首条 cue `00:00:00.000 --> 00:00:01.500` ✅ |

时长复核链：ffprobe（ffmpeg 同包二进制）读出 5.19s/10.39s，与 jobType 语义（5s 视频档 / 双段 concat）和字节数量级三方吻合。

### §3-2 真实验证脚本姿势教训：env 开关键必须与被测 jobType 一致

首跑矩阵在「供应商不支持该 jobType」断言 FAIL——脚本设置了 `GENERATION_PROVIDER_VIDEO=zhipu-cogvideox` 却调 `resolveProviderForJobType("image")` 期望抛错。**路由实现行为完全正确**：`GENERATION_PROVIDER_{JOBTYPE}` 的键是 jobType，查的是 `GENERATION_PROVIDER_IMAGE`（未设置）→ 正常回 mock 不抛错。这是脚本测试姿势错误，不是产品缺陷。修复：改用显式 providerId 二参形式 `resolveProviderForJobType("image", ZHIPU_COGVIDEOX_PROVIDER_ID)`，fail-fast 语义得证。**后续编写路由测试的固定姿势：测「供应商不支持 jobType」必须走显式 providerId 参数，env 形式只能测「env 开关命中」本身。**

### §3-3 ffmpeg 部署事实

- winget 安装 `Gyan.FFmpeg`（9.0.1 full build）至 `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.1-full_build\bin\`（ffmpeg.exe + ffprobe.exe）。
- **已开 shell 的 PATH 不含该目录**（安装不刷新现有进程环境）→ 本阶段真实验证通过 `GENERATION_FFMPEG_PATH` 显式指定 ffmpeg.exe 绝对路径；ffprobe 由 provider 之外验证脚本从同目录推导。新开 shell 后 PATH 生效可省略该 env。
- `.env.example` 已登记该行为说明。

## §4 E2E 复跑（P9-2 新代码下 production 门禁实证）

- 重 build（production server 不热加载）后 `next start -p 3010`（Ready in 1316ms），进程级 env 沿用 P9-1 §4-1 规范（DATABASE_URL→hermesclaw_test / DEV_BYPASS_AUTH=false / INVITE_DEFAULT_PASSWORD）。
- **新增规范点**：m3a/m3b spec 的 `BASE_URL` 缺省为 `http://localhost:3000`（[m3b-generation-jobs.spec.ts L55](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory/m3b-generation-jobs.spec.ts#L55)）——3010 server 必须显式注入 `BASE_URL=http://localhost:3010`，否则 E2E 打到 3000 出现误导性 404。首次跑即踩此坑（2 failed：Expected 201 Received 404），注入后复跑全绿。
- 结果：**m3a 1 passed (3.7s) + m3b 1 passed (7.0s)，2 passed (14.4s) exit 0**。M3-A/M3-B 全部既有 E2E 场景在 P9-2 改动后回归全绿——components 可选字段与注册表扩容未破坏既有编排契约（缺省无开关时 mock 路径行为不变的回滚设计再获实证）。

## §5 遗留事项

| # | 事项 | 说明 |
| --- | --- | --- |
| 1 | 测试钩子仅 mock 支持 | 同 P9-1 §5-2；真实供应商验证依赖 `verify:p92-real-providers` 矩阵（真实消耗 1 元/次） |
| 2 | build 依赖 Google Fonts 外网可达性（病根登记） | P9-2 回归中 build 两次败于 `next/font` 拉取 Geist 失败（fonts.googleapis.com / fonts.gstatic.com 直连与本地代理均超时），网络恢复后通过。字体唯一消费点为 [layout.tsx L2](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/layout.tsx#L2)（CSS 变量 `--font-geist-sans/mono`，subsets 仅 latin）。可选病根修复：引入 Vercel 官方 `geist` npm 包（字体随包分发 + next/font/local 封装），build 从此不依赖外网；涉及 P9-2 范围外改动（layout.tsx + 1 依赖），留待决策 |
| 3 | 部署环境开关 | 正式启用需配置 `GENERATION_PROVIDER_VIDEO/SUBTITLE/COMPOSE` + `ZHIPU_API_KEY` + （ffmpeg 不在 PATH 时）`GENERATION_FFMPEG_PATH`；缺省不配置即保持 mock 回滚态 |
| 4 | CogVideoX with_audio 当前默认关闭 | 缺省 `with_audio=false`（无声视频）；开启后计费档位可能变化，接入音频语义时需重估 |

## §6 交接清单（后续阶段直接复用）

1. **全六 jobType 真实化收口**：image/cover（P9-1 CogView-4）、voice（P9-1 MiniMax T2A）、video（CogVideoX-3）、subtitle（GLM-4-Flash）、compose（ffmpeg）。新供应商接入三步不变：实现 `GenerationProvider` 接口 → 注册表加一行 → 按需加 `GENERATION_PROVIDER_{JOBTYPE}` env。
2. **回滚**：删除对应 env 开关即回 mock（缺省即回滚态），无需回滚代码。
3. **真实验证复跑**：`npm run verify:p92-real-providers`（apps/web；需 ZHIPU_API_KEY + ffmpeg；真实消耗约 1 元；产物落 `artifacts/verification/p92-real-providers/`）。
4. **compose 组件语义**：`components[].fileUrl` 支持 http(s) URL 与 public/ 相对路径；当前仅 `kind="video"`（音频轨/字幕轨烧录为后续扩展点）。
5. **E2E server 规范**：在 P9-1 §4-1 基础上新增——`BASE_URL` 必须显式指向实际端口（spec 缺省 3000）。
6. **错误码族完整语义**（真实调用已验证）：`PROVIDER_CREDENTIALS_MISSING` 503（零网络请求）/ `PROVIDER_NOT_FOUND` 400 / `PROVIDER_UNSUPPORTED_JOB_TYPE` 400 / `PROVIDER_INPUT_INVALID` 400（compose components 校验）/ `PROVIDER_DEPENDENCY_MISSING` 503（ffmpeg 不可用）/ `PROVIDER_UPSTREAM_FAILED` 502。

## §7 可观测事实（命令输出，均可复核）

- 单测：providers 域 36/36（cogvideox/caption/compose 各 12）；registry + orchestrator 域 57/57（SNAPSHOT_KEYS 13 字段定稿断言）。
- 全量 vitest：5450/5451 用例（862.95s）；唯一失败 conversation-area-routing-v2 单跑 8/8 全绿，并发资源型 flake 定性（前端组件域，与 P9-2 后端改动无依赖关系）。
- typecheck exit 0；eslint 0 errors 0 warnings（2 警告清理后）；build exit 0。
- 真实验证七段全绿 exit 0；产物 1568344/2928873/493 字节，独立复核 ftyp isom ×2 + WEBVTT 头全吻合；ffprobe 时长 5.19s / 10.39s（=5.19×2）与 jobType 语义精确吻合。
- 真实消耗：1.0000 元（CogVideoX speed 档 1 次；GLM-4-Flash 与 ffmpeg 均免费）。
- E2E：m3a 1 passed (3.7s) + m3b 1 passed (7.0s)，2 passed exit 0（3010 测试库 production server + BASE_URL 显式注入，新 build 产物）。
