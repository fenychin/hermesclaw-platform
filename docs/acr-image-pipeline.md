# ACR 镜像中转流水线（开发机构建 → 生产零构建）

> 状态：已落地（2026-11-02）· 适用：生产机 `139.224.245.136`（cn-shanghai，7.4G 内存 / 69G 磁盘）
> 相关：`scripts/acr-build.ps1`（本机构建+推送）、`scripts/deploy-quick.sh --acr`、`IMAGE_SOURCE=acr scripts/deploy-bluegreen.sh green`

## 1. 为什么改

| 维度 | 旧路径（生产机本地构建） | 新路径（本地构建 + ACR 中转） |
| --- | --- | --- |
| 生产内存 | `next build` 堆 4096MB + BuildKit 缓存元数据，叠加活跃色 + 回滚色 + postgres + 4 个 sidecar → swap 风暴、整机失联（§13.10 事故 75 分钟） | 生产只 `docker pull`，不启动任何编译进程 |
| 生产磁盘 | 构建前必须 ≥10G，构建缓存可冲到 17.68GB，触发满盘 → 复合抖动 | pull 前有磁盘闸门（默认 ≥10G，不足先回收构建缓存）；pull 约 +4.1G |
| 交付速度 | 停 sidecar + worktree + 冷/半冷构建约 13 分钟，且全程高风险 | 专网 pull（免公网流量、满带宽），秒级到分钟级；镜像层有缓存时更快 |
| 可追溯 | worktree 构建，tag = 短 sha | 同一口径：tag = commit 短 sha 前 7 位，构建参数从生产 `production.env` 读取 |

**ACR 只是传输通道**：生产 pull 后立即 `docker tag` 成原来的 `ghcr.io/fenychin/hermesclaw-app:<sha>` 引用，
因此 `docker-compose.prod.yml`、蓝绿 `IMAGE_TAG_<色>` 插值、`--rollback`、`/api/version` 版本口径全部零改动。

## 2. 拓扑

```
开发机（Windows/macOS/Linux + Docker Desktop / Podman）
  └─ scripts/acr-build.ps1
       ├─ docker build --platform linux/amd64 -f docker/Dockerfile
       ├─ 冒烟：openclaw --version / yt-dlp / ffmpeg
       └─ push → ACR 公网地址（本机一般不在 VPC 内）

阿里云 ACR 个人版（免费）
  ├─ 公网：crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102
  └─ 专网：crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com/orrix-os/orrix-os1102

生产 ECS（139.224.245.136，同地域 VPC）
  └─ scripts/deploy-quick.sh --acr  /  IMAGE_SOURCE=acr deploy-bluegreen.sh green
       ├─ 磁盘闸门（不足先 docker builder prune -af + image prune）
       ├─ docker pull <专网 ref>:<sha7>（失败才回退公网）
       ├─ docker tag <ACR ref> ghcr.io/fenychin/hermesclaw-app:<sha7>
       └─ compose 重建 / 蓝绿候选色（其余流程与旧路径完全一致）
```

## 3. 已实测事实（2026-11-02，来自生产只读探测）

| 项 | 结果 |
| --- | --- |
| 生产地域 | `cn-shanghai`（元数据服务 `100.100.100.200`） |
| ACR 专网 DNS | `crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com` → `100.103.7.56`（VPC 内网，可解析） |
| 生产 Docker | 26.1.3；Compose v2.27.0 |
| 生产磁盘 | `/` 69G，已用 83%（可用约 12G）；Build Cache 6.45GB 可回收 → pull 前回收后水位安全 |
| 生产 registry 登录 | `/root/.docker/config.json` 尚不存在 → **首次使用 ACR 必须先登录** |
| 现有镜像 | `ghcr.io/fenychin/hermesclaw-app:{d2efcca7,c3df63ab}` 各约 4.1GB（回滚安全网） |

## 4. 一次性准备

### 4.1 构建位置（二选一）

**A. 本机容器引擎**（有 Docker Desktop / Podman Desktop 的机器）：

- 验证：`docker info` 或 `podman info` 成功返回。
- 生产是 linux/amd64，脚本固定 `--platform linux/amd64`，不要改成 arm64（否则生产报 `exec format error`）。

**B. 本机装不了容器引擎（无 WSL2 / 无虚拟化等硬件限制）→ 远端 Linux 构建机**：

不需要在本机装 Docker Desktop —— 本机只需要 **docker CLI（不是引擎）**，脚本会自动下载
官方静态 CLI 包（约 38MB，解压到 `%LOCALAPPDATA%\HermesClaw\docker-cli\<版本>\`，
**无需管理员权限、无需虚拟机**），并通过 `DOCKER_HOST=ssh://<host>` 直接调用远端 daemon。

```powershell
# 首次使用（本机无 docker.exe 时会自动下载 CLI；<host> 为 ssh 别名或 user@ip）
pwsh scripts/acr-build.ps1 -BuildHost root@<构建机IP>

# 只看能否连上构建机 + 资源是否够（不构建、不推送）
pwsh scripts/acr-build.ps1 -BuildHost <host> -DryRun -AllowDirty
```

远端构建机的硬要求（脚本会预检，不满足直接退出码 2/3）：

| 项 | 要求 | 说明 |
| --- | --- | --- |
| Docker | 20.10+（建议 26+） | 远端 `systemctl status docker` 正常；本机 `ssh <host> 'docker info'` 可用 |
| 架构 | `x86_64` | 与生产 linux/amd64 一致；`aarch64` 直接拒绝 |
| 根分区可用 | ≥ 20G（`-MinFreeGb`） | 构建层 + BuildKit 缓存很吃磁盘；不足先远端 `docker builder prune -af` |
| 可用内存 | ≥ 4500MB（`-MinMemMb`） | `next build` 堆上限 4096MB；低于阈值只告警（不阻断） |
| SSH | 免密 | CI/脚本场景无法交互输入密码 |

> 构建上下文经 SSH 传给远端 BuildKit，镜像与 ACR 推送都在构建机上完成；
> 本机全程只占几十 MB 内存，与「本机硬件跑不动 Docker」无关。
> 严禁把生产机当构建机（那正是 §13.10 满盘 + OOM 事故的成因；脚本默认 20G 磁盘门槛会直接拦住它）。


### 4.2 ACR 凭证

ACR 个人版控制台「访问凭证」可查看/重置固定密码。用户名是**阿里云 RAM 子账号全名**（如 `wb65******@aliyun.com`），
不支持带英文半角句号（`.`）的企业别名。

```powershell
# 仅在当前会话设置，不要写入仓库文件、不要提交
$env:ACR_USERNAME = 'wb65******@aliyun.com'
$env:ACR_PASSWORD = '<ACR 固定密码>'
```

**推荐做法：写进已被 .gitignore 忽略的凭据文件（一次填写，构建与部署都自动读取）**

```
D:\Users\frankfeny\Desktop\HermesClaw-v3\.env.acr      ← 你本地要创建的文件（严禁提交）
D:\Users\frankfeny\Desktop\HermesClaw-v3\.env.acr.example  ← 模板（可入库，无真实口令）
```

```powershell
Copy-Item .env.acr.example .env.acr    # 然后编辑 .env.acr 填两行
```

```ini
ACR_USERNAME=wb65******@aliyun.com
ACR_PASSWORD=<ACR 固定密码>
```

- `scripts/acr-build.ps1` 与 `scripts/deploy-quick.sh` / `scripts/deploy-bluegreen.sh` 都会自动读取该文件
  （环境变量 `ACR_USERNAME`/`ACR_PASSWORD` 优先级更高；可用 `ACR_ENV_FILE` 指向别处）。
- `.env.acr` 命中 `.gitignore` 的 `.env*` 规则（已用 `git check-ignore -v .env.acr` 验证），
  `.env.acr.example` 通过 `!.env.acr.example` 例外规则保留在仓库里。

Linux / Git Bash 也可以用临时环境变量（不落盘）：

```bash
export ACR_USERNAME='wb65******@aliyun.com'
export ACR_PASSWORD='<ACR 固定密码>'
```

> 不要用 `docker login -p <密码>`：密码会出现在进程表与 shell history。脚本统一用 `--password-stdin`。

### 4.3 生产首次登录（二选一）

**A. 每次部署注入凭证**（推荐，脚本自动登录）：

```bash
ACR_USERNAME='wb65******@aliyun.com' ACR_PASSWORD='<密码>' bash scripts/deploy-quick.sh --acr
```

**B. 生产一次性登录**（之后无需每次带凭证）：

```bash
ssh root@139.224.245.136 \
  "docker login --username '<RAM 子账号全名>' \
   crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com"
# 若需要公网回退，再对公网域名登录一次：
ssh root@139.224.245.136 \
  "docker login --username '<RAM 子账号全名>' \
   crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com"
```

登录写入 `/root/.docker/config.json`（默认 0600）。容器 `pull` 只需凭证，与「是否在本机 build」无关。

## 5. 日常流程

### 5.1 本地构建并推送

```powershell
# 仓库根目录；默认取 HEAD，tag = 短 sha 前 7 位
pwsh scripts/acr-build.ps1

# 本机无容器引擎：交给远端 Linux 构建机（可写入 ACR_BUILD_HOST 环境变量后省略该参数）
pwsh scripts/acr-build.ps1 -BuildHost root@<构建机IP>

# 只看计划不执行（无容器引擎也能用）
pwsh scripts/acr-build.ps1 -DryRun

# 指定版本 / 跳过冒烟 / 强制无缓存
pwsh scripts/acr-build.ps1 -Ref HEAD -Tag 6be0445
pwsh scripts/acr-build.ps1 -SkipVerify
pwsh scripts/acr-build.ps1 -NoCache
```

脚本行为：

1. 决定构建位置：本机容器引擎，或 `-BuildHost` 指定的远端 Linux daemon（无引擎时自动下载仅 CLI 静态包）；
   远端预检 arm 架构 / 磁盘 `-MinFreeGb` / 内存 `-MinMemMb`，不满足直接退出；
2. 校验 git 工作区干净（调试可 `-AllowDirty`，tag 会带 `-dirty`，无法被 deploy 脚本自动匹配）；
3. 构建期参数按优先级取值：**环境变量 > `-EnvFile` > 生产 `production.env`（SSH 读取）> 默认值**，
   默认读取的键：`NEXT_PUBLIC_TURNSTILE_SITE_KEY`、`NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED`、`VNC_PASSWORD`；
4. 构建 `linux/amd64` 镜像并打 `<sha7>` + `latest` 两个 tag；
5. 冒烟：`openclaw --version` 必须是真实版本（`0.0.0` 视为符号链接被 COPY 解引用的回归，直接失败），
   `yt-dlp` / `ffmpeg` 异常只告警；
6. `docker login`（环境变量或 `.env.acr`）+ push（失败自动重试 1 次），推送后打印 digest 与部署命令。

`.dockerignore` 已排除 `.env*`、`node_modules`、`.next`、`docs` 等，构建上下文只含源码。

### 5.2 单实例热更（deploy-quick）

```bash
bash scripts/deploy-quick.sh --acr            # 部署 HEAD 对应 tag
bash scripts/deploy-quick.sh --acr 6be0445    # 部署指定 commit（tag 必须是其前 7 位）
```

与旧路径的差异只在「镜像获取」一步：

- 跳过「本地必须已 push 到 GitHub / ghcr 上镜像必须存在」的前置校验（ACR 镜像与 GitHub push 无关）；
- 保留「工作区干净」校验；
- pull 前执行磁盘闸门；专网失败回退公网；pull 后 retag 成 ghcr 引用；
- 其余步骤（配置同步、compose 重建、sidecar 拉起、健康检查、smoke、`deployed.json`、`--rollback`）完全复用。

### 5.3 蓝绿候选色

```bash
IMAGE_SOURCE=acr bash scripts/deploy-bluegreen.sh green <sha7>
bash scripts/deploy-bluegreen.sh approve <blue|green>
bash scripts/deploy-bluegreen.sh promote
```

`green` 阶段在 ACR 模式下跳过「已 push 到 origin」校验（镜像来自开发机构建），
其余候选色启动、健康检查、版本校验、管理员验证门禁、切流、回滚全部沿用原逻辑。
`rollback` 依赖旧色容器与其本地镜像，ACR 模式下所有版本最终都以 ghcr 引用落地，因此回滚不受影响。

## 6. 可配置项

| 变量 / 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `ACR_REGISTRY_PUBLIC` | `crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com` | 开发机 push 端点（`acr-build.ps1 -RegistryHost` 可覆盖） |
| `ACR_REGISTRY_VPC` | `crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com` | 生产 pull 端点（打印用） |
| `ACR_VPC_REPO` | `<VPC 端点>/orrix-os/orrix-os1102` | 生产 pull 的完整仓库地址（deploy 脚本） |
| `ACR_PUBLIC_REPO` | `<公网端点>/orrix-os/orrix-os1102` | 专网失败时的回退仓库地址 |
| `ACR_USERNAME` / `ACR_PASSWORD` | 空 | 为空时假定生产已登录；仅在 `--password-stdin` 中使用 |
| `IMAGE_SOURCE` | `ghcr` | `acr` 时启用 ACR 中转（`--acr` 等价） |
| `MIN_FREE_GB` | `10` | pull 前磁盘门槛；不足先回收构建缓存/悬空镜像，回收后仍 <8G 则拒绝 |
| `Platform`（acr-build.ps1） | `linux/amd64` | 必须与生产容器架构一致 |
| `-BuildHost` / `ACR_BUILD_HOST` | 空 | 远端 Linux 构建机（`user@host` 或 ssh 别名）；设置后本机无需容器引擎 |
| `-MinFreeGb` / `-MinMemMb` | `20` / `4500` | 远端构建机磁盘 / 内存门槛（磁盘不足直接拒绝，内存不足仅告警） |
| `-DockerCliPath` / `-NoAutoCli` | 空 / 关 | 指定 docker.exe；禁止自动下载静态 CLI |
| `-AcrEnvFile` / `ACR_ENV_FILE` | `<仓库根>/.env.acr` | ACR 凭据文件（环境变量优先） |

## 7. 安全与成本

- ACR 个人版**免费**；同地域 VPC 专网 pull 不计公网流量，带宽跑满内网。
- 公网端点仅用于开发机 push（上传走本地带宽），生产正常不会用到（只有专网失败才回退）。
- 凭证只经 `--password-stdin` 传递；`acr-build.ps1` 的 `-DryRun` 与日志会把 VNC 口令显示为 `***`。
- 镜像内仍会固化 `NEXT_PUBLIC_*` 与 `VNC_PASSWORD`（与旧构建路径一致，非本次新增风险）。
- 不要提交 `ACR_PASSWORD`；`.dockerignore` / `.gitignore` 已覆盖 `.env*`。

## 8. 故障排查

| 现象 | 原因 | 处置 |
| --- | --- | --- |
| `unauthorized: authentication required` | 生产未登录 ACR，或登录的是另一个端点（公网 vs 专网各需一次登录） | 按 §4.3 登录；或部署时提供 `ACR_USERNAME/ACR_PASSWORD` |
| `manifest unknown` / `not found` | tag 不匹配或 push 未完成 | 确认 `acr-build.ps1` 打印的 tag 与 `deploy` 的短 sha 前 7 位一致；`docker pull <公网 ref>:<tag>` 复核 |
| 专网域名解析失败 | 生产不在同地域 VPC，或网络策略拦截 | 脚本自动回退公网；长期方案是把 ECS 与 ACR 放在同地域 VPC |
| `no space left on device` | pull 前磁盘不足或旧镜像堆积 | 脚本会自动 `builder prune`；手动 `docker image prune -f` + 对照 `docker ps` 清理退役镜像 |
| `exec format error` | 构建架构不对（如 arm64） | 用默认 `-Platform linux/amd64` 重新构建 |
| openclaw 校验失败 / 版本 `0.0.0` | 镜像内 openclaw 符号链接被 COPY 解引用 | 构建直接失败即拦截；检查 Dockerfile openclaw 安装层，勿用 `-SkipVerify` 绕过 |
| 版本横幅 sha 与实际不符 | BuildKit ARG 层缓存特性（既有问题） | 以镜像 tag 为准，属已知无害现象 |
| `无法连接远程构建机上的 docker daemon` | 无免密 SSH / 远端 docker 未运行 / 主机指纹变更 | `ssh -o ConnectTimeout=5 <host> 'docker info'` 先验证；指纹变更用 `ssh-keygen -R <ip>` 清理旧键 |
| 本机没有 `docker.exe` | 本机装不了引擎，也未下载过 CLI | 不加 `-NoAutoCli` 即自动下载；或 `-DockerCliPath` 指定 |
| 远端构建机磁盘不足（退出码 2） | 构建层 + BuildKit 缓存占用 | 构建机执行 `docker builder prune -af && docker image prune -f`，或调 `-MinFreeGb` |

## 9. 边界与保留路径

- 本方案**不依赖 GitHub Actions**（额度不可用，见 §13.3）；构建位置二选一：本机容器引擎，或远端 Linux 构建机
  （本机只需 docker CLI，因此**本机装不了 Docker 也能构建**，见 §4.1 B）。构建机与 ACR、生产之间互不强耦合。
- 未设置 `IMAGE_SOURCE=acr` / 未加 `--acr` 时，`deploy-quick.sh` 与 `deploy-bluegreen.sh` 行为与改造前完全一致（含 ghcr / 南大镜像路径）。
- 生产机**禁止**再执行 `docker compose build app`；ACR 模式下脚本会直接拒绝 `--acr --build` 组合。
- 首次从 ghcr 历史版本回滚：旧镜像仍在生产本地（`docker images` 可见），回滚不依赖 ACR。
