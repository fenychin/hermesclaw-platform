<#
.SYNOPSIS
    HermesClaw 本地构建 → 推送阿里云 ACR（个人版）—— 生产机零构建的镜像中转通道。

.DESCRIPTION
    为什么存在（2026-11-02）：
      生产机（139.224.245.136，7.4G 内存 / 69G 磁盘）在容器全跑时本地构建 app 镜像，
      next build（堆上限 4096MB）+ BuildKit 缓存会把内存与磁盘一起打穿，导致整机瘫痪
      （AGENTS.md §13.10 记录满盘 + OOM 复合事故 75 分钟）。SSH 直传 3.2GB 镜像包同样
      慢且易断线。

    本脚本把「构建」搬回开发机，产物经阿里云 ACR（个人版免费）中转：
      1) 开发机 build linux/amd64 镜像（与生产容器架构一致）
      2) 冒烟校验（openclaw / yt-dlp / ffmpeg，防符号链接被 COPY 解引用等回归）
      3) push 到 ACR 公网地址（开发机一般不在 VPC 内）
    生产侧由 scripts/deploy-quick.sh --acr 从 ACR 专网(VPC)地址 pull，
    免公网流量、满带宽，且 pull 后 retag 成 ghcr.io 引用 —— compose/回滚逻辑零改动。

    两种构建方式：
      A) 本机有容器引擎（Docker Desktop / Podman Desktop）
      B) 本机无引擎（本机装不了 Docker、无 WSL2/虚拟化等硬件限制）：
         用 -BuildHost <user@linux-host> 把构建交给远端 Linux 的 docker daemon。
         本机只需要 docker CLI —— 缺失时脚本自动下载「仅 CLI」的静态包
         （约 38MB，解压到 %LOCALAPPDATA%\\HermesClaw\\docker-cli，不装引擎、不需要管理员权限），
         设置 DOCKER_HOST=ssh://<host> 即可；构建上下文经 SSH 传给远端 BuildKit，
         镜像与 ACR 推送都在远端完成。

    前置条件：
      - 有可用的构建位置：本机容器引擎，或 -BuildHost 指向的远端 Linux 主机（已装 docker）
      - git 工作区干净（构建产物必须可追溯到 commit；调试可用 -AllowDirty）
      - ACR 凭证：环境变量 ACR_USERNAME / ACR_PASSWORD，或 <仓库根>/.env.acr
        （RAM 子账号用户名，不支持别名）；也可先在本机 docker login 该 ACR 实例
      - 生产 env（NEXT_PUBLIC_TURNSTILE_SITE_KEY / VNC_PASSWORD 等构建期参数）默认经
        SSH 从生产 production.env 读取，避免与线上配置漂移

.EXAMPLE
    pwsh scripts/acr-build.ps1
    pwsh scripts/acr-build.ps1 -BuildHost ubuntu      # 本机无引擎：借用远端 Linux 构建
    pwsh scripts/acr-build.ps1 -Ref HEAD -Tag v3test -SkipVerify
    pwsh scripts/acr-build.ps1 -DryRun        # 只打印计划，不构建、不推送

.NOTES
    退出码：0 成功；2 参数/前置未满足；3 无可用容器引擎；4 git 校验失败；
            5 构建失败；6 镜像冒烟失败；7 ACR 登录失败；8 推送失败。
#>
[CmdletBinding()]
param(
    # 要构建的 commit（默认 HEAD；也接受分支/标签）
    [string]$Ref = 'HEAD',
    # 镜像 tag（默认取 commit 短 sha 7 位，必须与 deploy 脚本的 SHORT_SHA 口径一致）
    [string]$Tag = '',
    # ACR 公网地址（开发机 push 用；默认取 ACR_REGISTRY_PUBLIC 环境变量）
    [string]$RegistryHost = '',
    # ACR 仓库路径（命名空间/仓库名）
    [string]$Repository = 'orrix-os/orrix-os1102',
    # 生产容器架构（服务器 linux/amd64；勿改成 arm64 否则生产拉取后无法运行）
    [string]$Platform = 'linux/amd64',
    # 远程构建机：Linux 主机（user@host 或 ssh 别名）。设置后本机「不需要」容器引擎，
    # 只需 docker CLI（缺失时自动下载仅 CLI 的静态包）；构建/推送全部在远端 daemon 执行。
    # 默认取环境变量 ACR_BUILD_HOST。
    [string]$BuildHost = $(if ($env:ACR_BUILD_HOST) { $env:ACR_BUILD_HOST } else { '' }),
    # 远程构建机根分区最小可用空间（GB）——构建层 + BuildKit 缓存会吃掉数十 GB
    [int]$MinFreeGb = 20,
    # 远程构建机最小可用内存（MB）——Dockerfile 内 next build 堆上限 4096MB
    [int]$MinMemMb = 4500,
    # 指定已有的 docker.exe（默认 PATH → 本地缓存目录 → 自动下载）
    [string]$DockerCliPath = '',
    # 禁止自动下载 docker CLI（离线/受控环境）
    [switch]$NoAutoCli,
    # ACR 凭据文件（KEY=VALUE；默认 <仓库根>/.env.acr，已被 .gitignore 的 .env* 覆盖）
    [string]$AcrEnvFile = '',
    # 可选：本地 env 文件（KEY=VALUE），用于覆盖构建期参数
    [string]$EnvFile = '',
    # 生产 env 文件来源（用于读取构建期参数，避免与线上漂移）
    [string]$RemoteEnvHost = 'root@139.224.245.136',
    [string]$RemoteEnvFile = '/opt/hermesclaw/env/production.env',
    # 生产站点公网地址（NEXT_PUBLIC_APP_URL 构建期内联，必须真实域名）
    [string]$AppUrl = 'https://os.acadai.cn',
    # 不读取生产 env，直接用环境变量/默认值
    [switch]$NoRemoteEnv,
    [switch]$SkipPush,
    [switch]$SkipVerify,
    [switch]$AllowDirty,
    [switch]$NoCache,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Write-Step([string]$m) { Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $m" -ForegroundColor Cyan }
function Write-Ok([string]$m) { Write-Host "  ✓ $m" -ForegroundColor Green }
function Write-Warn2([string]$m) { Write-Host "  ⚠ $m" -ForegroundColor Yellow }
function Write-Err2([string]$m) { Write-Host "  ✗ $m" -ForegroundColor Red }
function Fail([string]$m, [int]$code) { Write-Err2 $m; exit $code }

function Read-EnvValue([string]$path, [string]$key) {
    if (-not $path -or -not (Test-Path -LiteralPath $path)) { return $null }
    $pattern = '^\s*(?:export\s+)?' + [regex]::Escape($key) + '=(.*)$'
    foreach ($line in Get-Content -LiteralPath $path) {
        if ($line -match $pattern) {
            $v = $Matches[1].Trim()
            if ($v -match '^"(.*)"$') { return $Matches[1] }
            if ($v -match "^'(.*)'$") { return $Matches[1] }
            return $v
        }
    }
    return $null
}

function Get-RemoteEnvValues([string]$hostName, [string]$file, [string[]]$keys) {
    $result = @{}
    if (-not $hostName -or -not $keys -or $keys.Count -eq 0) { return $result }
    $pattern = '^(' + ($keys -join '|') + ')='
    $remoteCmd = "grep -E '$pattern' '$file' || true"
    $sshOut = & ssh -o ConnectTimeout=8 -o BatchMode=yes $hostName $remoteCmd 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $sshOut) { return $result }
    foreach ($line in $sshOut) {
        if ($line -match '^([A-Za-z0-9_]+)=(.*)$') {
            $result[$Matches[1]] = $Matches[2].Trim()
        }
    }
    return $result
}

function Test-ConfiguredAuth([string]$engineName, [string]$hostName) {
    $candidates = @("$HOME/.docker/config.json")
    if ($engineName -eq 'podman') {
        $candidates += @("$HOME/.config/containers/auth.json")
    }
    foreach ($p in $candidates) {
        if (-not (Test-Path -LiteralPath $p)) { continue }
        try {
            $json = Get-Content -LiteralPath $p -Raw | ConvertFrom-Json
            if ($json.auths -and ($json.auths.PSObject.Properties.Name -contains $hostName)) { return $true }
        } catch { continue }
    }
    return $false
}

function Find-DockerCli {
    # 1) PATH 里的 docker
    $cmdObj = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmdObj) { return $cmdObj.Source }
    # 2) 本脚本缓存的「仅 CLI」静态包（不装引擎、无需管理员、无需虚拟化）
    $cacheRoot = Join-Path $env:LOCALAPPDATA 'HermesClaw\docker-cli'
    if (Test-Path -LiteralPath $cacheRoot) {
        $hit = Get-ChildItem -LiteralPath $cacheRoot -Filter 'docker.exe' -Recurse -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    return $null
}

function Install-DockerCli {
    # 只取静态 CLI（不是引擎）：Windows 上免管理员、免 WSL2/Hyper-V，配合 DOCKER_HOST=ssh:// 使用
    $version = $env:DOCKER_CLI_VERSION
    if (-not $version) {
        try {
            $html = (Invoke-WebRequest -Uri 'https://download.docker.com/win/static/stable/x86_64/' -TimeoutSec 25 -UseBasicParsing).Content
            $versions = [regex]::Matches($html, 'docker-(\d+\.\d+\.\d+)\.zip') |
                ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
            if ($versions.Count -gt 0) { $version = ($versions | Sort-Object { [version]$_ } | Select-Object -Last 1) }
        } catch {
            Write-Warn2 "获取 CLI 版本列表失败：$($_.Exception.Message)"
        }
    }
    if (-not $version) { $version = '27.3.1' }

    $cacheRoot = Join-Path $env:LOCALAPPDATA 'HermesClaw\docker-cli'
    $destDir = Join-Path $cacheRoot $version
    $exe = Join-Path $destDir 'docker\docker.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }

    $url = "https://download.docker.com/win/static/stable/x86_64/docker-$version.zip"
    $zip = Join-Path $env:TEMP "docker-cli-$version.zip"
    try {
        Write-Step "下载 Docker CLI 静态包（约 38MB）: $url"
        Invoke-WebRequest -Uri $url -OutFile $zip -TimeoutSec 300 -UseBasicParsing
        if (Test-Path -LiteralPath $destDir) { Remove-Item -LiteralPath $destDir -Recurse -Force -ErrorAction SilentlyContinue }
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
        Expand-Archive -LiteralPath $zip -DestinationPath $destDir -Force
        Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
    } catch {
        Write-Err2 "下载/解压 docker CLI 失败：$($_.Exception.Message)"
        return $null
    }
    if (-not (Test-Path -LiteralPath $exe)) {
        $found = Get-ChildItem -LiteralPath $destDir -Filter 'docker.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $found) { return $null }
        $exe = $found.FullName
    }
    return $exe
}

function Get-RemoteBuilderFacts([string]$hostName) {
    $remoteCmd = @'
uname -m
df -P / | awk 'NR==2{print "DISKFREE_GB=" int($4/1048576)}'
free -m | awk '/Mem:/{print "MEMAVAIL_MB=" $7}'
'@
    $out = & ssh -o ConnectTimeout=8 $hostName $remoteCmd 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
    $facts = [pscustomobject]@{ Arch = $null; DiskFreeGb = $null; MemAvailMb = $null }
    foreach ($line in $out) {
        if ($line -match 'DISKFREE_GB=(\d+)') { $facts.DiskFreeGb = [int]$Matches[1] }
        elseif ($line -match 'MEMAVAIL_MB=(\d+)') { $facts.MemAvailMb = [int]$Matches[1] }
        elseif ($line -match '^(x86_64|aarch64|arm64)$') { $facts.Arch = $Matches[1] }
    }
    return $facts
}

# ── 1. 构建位置探测（本机容器引擎 或 远程 Linux 构建机）───────────────────
$Engine = $null
$EngineExe = $null
$BuildHost = $BuildHost.Trim()
$RemoteBuild = [bool]$BuildHost
$OrigDockerHost = $env:DOCKER_HOST

if ($RemoteBuild) {
    # 本机无引擎也能构建：只装 CLI，daemon 跑在远端 Linux 上（ssh:// 传输）
    $cli = if ($DockerCliPath) { $DockerCliPath } else { Find-DockerCli }
    if (-not $cli) {
        if ($NoAutoCli) {
            Fail '本机没有 docker CLI，且指定了 -NoAutoCli：请把 docker.exe 放进 PATH，或用 -DockerCliPath 指定' 3
        }
        Write-Step '本机未安装容器引擎/CLI —— 下载「仅 CLI」静态包（不装引擎、无需管理员与虚拟化）...'
        $cli = Install-DockerCli
        if (-not $cli) {
            Fail '无法获取 docker CLI。排查：1) 本机能否访问 https://download.docker.com；2) 用 -DockerCliPath 指定已有的 docker.exe' 3
        }
    }
    $Engine = 'docker'
    $EngineExe = $cli
    $env:DOCKER_HOST = "ssh://$BuildHost"
    Write-Step "远程构建机: $BuildHost（本机 docker CLI 经 SSH 调用远端 daemon）"

    & $cli info *> $null
    if ($LASTEXITCODE -ne 0) {
        $msg = @"
无法连接远程构建机上的 docker daemon: $BuildHost
  · 先验证: ssh -o ConnectTimeout=5 $BuildHost 'docker info'
  · 需免密登录（ssh-copy-id），并确认远端 docker 在运行（systemctl status docker）
  · 远端需 Docker 20.10+（本仓库 CI 与生产使用 26.x）
"@
        Fail $msg 3
    }
    Write-Ok "docker CLI: $EngineExe"
    Write-Ok "远程 daemon: $BuildHost (DOCKER_HOST=ssh://$BuildHost)"

    # 远端资源闸门：架构必须 x86_64；磁盘不足直接拒绝（重演 §13.10 满盘事故的风险）
    $facts = Get-RemoteBuilderFacts $BuildHost
    if ($facts -and $facts.Arch) {
        if ($facts.Arch -ne 'x86_64') { Fail "远程构建机架构为 $($facts.Arch)，与生产 linux/amd64 不一致，构建出的镜像生产无法运行" 2 }
        Write-Ok "远程构建机架构: x86_64"
        if ($null -ne $facts.DiskFreeGb) {
            if ($facts.DiskFreeGb -lt $MinFreeGb) {
                Fail "远程构建机根分区可用 $($facts.DiskFreeGb)G < 门槛 $($MinFreeGb)G —— 先在构建机执行: docker builder prune -af && docker image prune -f" 2
            }
            Write-Ok "远程构建机磁盘可用: $($facts.DiskFreeGb)G（门槛 ${MinFreeGb}G）"
        }
        if ($null -ne $facts.MemAvailMb) {
            if ($facts.MemAvailMb -lt $MinMemMb) {
                Write-Warn2 "远程构建机可用内存 $($facts.MemAvailMb)MB < 建议 ${MinMemMb}MB —— 构建可能变慢或被 OOM 杀掉（勿在共享生产机上构建）"
            } else {
                Write-Ok "远程构建机可用内存: $($facts.MemAvailMb)MB（建议 ${MinMemMb}MB）"
            }
        }
    } else {
        Write-Warn2 '远程构建机资源探测失败（继续执行；构建失败时再排查）'
    }
} else {
    foreach ($cand in @('docker', 'podman')) {
        $cmdObj = Get-Command $cand -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmdObj) { continue }
        & $cmdObj.Source info *> $null
        if ($LASTEXITCODE -eq 0) {
            $Engine = $cand
            $EngineExe = $cmdObj.Source
            break
        }
    }

    if (-not $Engine) {
        $hint = @"
本机没有可用的容器引擎（docker / podman 均不可执行，或 daemon 未启动）。

  若本机装不了容器引擎（无 WSL2 / 无虚拟化 等硬件限制），不必装 Docker Desktop ——
  改用远端 Linux 构建机（本机只需 docker CLI，脚本会自动下载静态 CLI）：

      pwsh scripts/acr-build.ps1 -BuildHost <user@linux-host>

  远端要求：已装 docker（20.10+）、可从本机免密 SSH、与生产同为 x86_64，
  且根分区可用 ≥ ${MinFreeGb}G（构建层 + 缓存很吃磁盘）。

  若确实想在本机装引擎：
    · Docker Desktop（个人版免费，需启用 WSL2 或 Hyper-V）
    · 或 Podman Desktop（同样需要 WSL2 machine）
"@
        if ($DryRun) {
            Write-Warn2 'DRY RUN：本机没有可用容器引擎，计划输出继续（真实构建会在此中止）'
        } else {
            Fail $hint 3
        }
    } else {
        Write-Ok "容器引擎: $Engine ($EngineExe)"
    }
}

# ── 2. git 校验（镜像必须可追溯到 commit）──────────────────────────────────
$FullSha = (& git -C $RepoRoot rev-parse --verify "$Ref^{commit}" 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not $FullSha) { Fail "无法解析 ref: $Ref（不是合法的 commit/分支/标签）" 4 }
$FullSha = (& git -C $RepoRoot rev-parse $FullSha | Out-String).Trim()
$Subject = (& git -C $RepoRoot log -1 --format='%h %s' $FullSha | Out-String).Trim()
$ShortSha = $FullSha.Substring(0, 7)

& git -C $RepoRoot diff --quiet
$trackedDirty = ($LASTEXITCODE -ne 0)
& git -C $RepoRoot diff --cached --quiet
$stagedDirty = ($LASTEXITCODE -ne 0)

if (($trackedDirty -or $stagedDirty) -and -not $AllowDirty) {
    Write-Err2 'git 工作区存在未提交的已跟踪改动 —— 构建产物将无法与 commit 标签对应'
    & git -C $RepoRoot status --short
    Fail '请先 commit（或仅在调试时加 -AllowDirty，届时 tag 会带 -dirty 后缀、无法直接部署）' 4
}

if (-not $Tag) {
    if (($trackedDirty -or $stagedDirty) -and $AllowDirty) { $Tag = "$ShortSha-dirty" } else { $Tag = $ShortSha }
}
if ($Tag -notmatch '^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$') { Fail "非法镜像 tag: $Tag" 2 }

# ── 3. 镜像地址解析 ────────────────────────────────────────────────────────
if (-not $RegistryHost) {
    $RegistryHost = if ($env:ACR_REGISTRY_PUBLIC) { $env:ACR_REGISTRY_PUBLIC } else { 'crpi-3e480b9v9irpdz87.cn-shanghai.personal.cr.aliyuncs.com' }
}
$RegistryHost = $RegistryHost.TrimEnd('/')
$ImageRepo = "$RegistryHost/$Repository"
$ImageTag = "${ImageRepo}:$Tag"
$ImageLatest = "${ImageRepo}:latest"
$VpcHost = if ($env:ACR_REGISTRY_VPC) { $env:ACR_REGISTRY_VPC } else { 'crpi-3e480b9v9irpdz87-vpc.cn-shanghai.personal.cr.aliyuncs.com' }
$VpcImage = "${VpcHost}/${Repository}:$Tag"

# ── ACR 凭据（环境变量 > 本地凭据文件 <仓库根>/.env.acr）────────────────────
$AcrFile = if ($AcrEnvFile) { $AcrEnvFile } else { Join-Path $RepoRoot '.env.acr' }
$AcrUser = $env:ACR_USERNAME
$AcrPass = $env:ACR_PASSWORD
$AcrCredSource = if ($AcrUser -or $AcrPass) { '环境变量' } else { '' }
if ([string]::IsNullOrEmpty($AcrUser)) { $AcrUser = Read-EnvValue $AcrFile 'ACR_USERNAME' }
if ([string]::IsNullOrEmpty($AcrPass)) { $AcrPass = Read-EnvValue $AcrFile 'ACR_PASSWORD' }
if (-not $AcrCredSource -and ($AcrUser -or $AcrPass)) { $AcrCredSource = $AcrFile }

# ── 4. 构建期参数（环境变量 > 本地 env 文件 > 生产 production.env > 默认值）──
$keys = @('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED', 'VNC_PASSWORD')
$remote = @{}
$needRemote = -not $NoRemoteEnv
foreach ($k in $keys) {
    if ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($k)) -and -not (Read-EnvValue $EnvFile $k)) { continue }
    $needRemote = $false
}
if ($needRemote -and -not $NoRemoteEnv) {
    Write-Step "读取生产构建参数（${RemoteEnvHost}:${RemoteEnvFile}）..."
    $remote = Get-RemoteEnvValues $RemoteEnvHost $RemoteEnvFile $keys
    if ($remote.Count -gt 0) { Write-Ok "已获取 $(@($remote.Keys) -join ', ')" }
    else { Write-Warn2 '读取生产 env 失败（SSH 不可用或无权限），构建参数将回退到本地/默认值' }
}

function Resolve-BuildValue([string]$key, [string]$default) {
    $v = [Environment]::GetEnvironmentVariable($key)
    if ([string]::IsNullOrEmpty($v)) { $v = Read-EnvValue $EnvFile $key }
    if ([string]::IsNullOrEmpty($v) -and $remote.ContainsKey($key)) { $v = $remote[$key] }
    if ([string]::IsNullOrEmpty($v)) { $v = $default }
    return $v
}

$TurnstileKey = Resolve-BuildValue 'NEXT_PUBLIC_TURNSTILE_SITE_KEY' '1x00000000000000000000AA'
$GoogleOauth = Resolve-BuildValue 'NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED' 'false'
$VncPassword = Resolve-BuildValue 'VNC_PASSWORD' ''
$BuildTime = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')

if ($TurnstileKey -eq '1x00000000000000000000AA') {
    Write-Warn2 'NEXT_PUBLIC_TURNSTILE_SITE_KEY 仍是官方测试密钥 —— 生产登录页人机验证将失效（务必确认线上是否启用 Turnstile）'
}

# ── 5. 计划输出（DryRun 到此为止）──────────────────────────────────────────
$buildArgs = @(
    'build', '--platform', $Platform, '--progress=plain',
    '-f', 'docker/Dockerfile'
)
if ($NoCache) { $buildArgs += '--no-cache' }
$buildArgs += @(
    '--build-arg', "GIT_SHA=$FullSha",
    '--build-arg', "BUILD_TIME=$BuildTime",
    '--build-arg', "NEXT_PUBLIC_APP_URL=$AppUrl",
    '--build-arg', "NEXT_PUBLIC_GIT_SHA=$FullSha",
    '--build-arg', "NEXT_PUBLIC_TURNSTILE_SITE_KEY=$TurnstileKey",
    '--build-arg', "NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED=$GoogleOauth",
    '--build-arg', "VNC_PASSWORD=$VncPassword",
    '-t', $ImageTag,
    '-t', $ImageLatest,
    '.'
)

Write-Step '构建计划'
Write-Host "  仓库根目录 : $RepoRoot"
Write-Host "  commit     : $Subject"
Write-Host "  平台       : $Platform"
Write-Host "  构建位置   : $(if ($RemoteBuild) { "远程 $BuildHost（本机无引擎，docker CLI: $EngineExe）" } elseif ($Engine) { "本机 $Engine ($EngineExe)" } else { '<未检测到（DryRun 允许）>' })"
Write-Host "  ACR 凭据   : $(if ($AcrUser -and $AcrPass) { "已配置（来源: $AcrCredSource）" } else { "未配置（可用 ACR_USERNAME/ACR_PASSWORD 或 $AcrFile）" })"
Write-Host "  镜像       : $ImageTag"
Write-Host "  别名       : $ImageLatest"
Write-Host "  生产拉取   : $VpcImage"
Write-Host "  NEXT_PUBLIC_APP_URL              : $AppUrl"
Write-Host "  NEXT_PUBLIC_TURNSTILE_SITE_KEY   : $TurnstileKey"
Write-Host "  NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED : $GoogleOauth"
Write-Host "  VNC_PASSWORD                     : $(if ($VncPassword) { "<已获取，长度 $($VncPassword.Length)>" } else { '<空>' })"
# 展示用命令：隐去 VNC 口令（真实构建命令仍需携带，值已是生产镜像既有行为）
$displayArgs = @($buildArgs | ForEach-Object { if ($_ -like 'VNC_PASSWORD=*') { 'VNC_PASSWORD=***' } else { $_ } })
Write-Host "  命令       : $Engine $($displayArgs -join ' ')"

if ($DryRun) {
    Write-Step 'DRY RUN 结束：未构建、未登录、未推送'
    exit 0
}

if (-not (Test-Path (Join-Path $RepoRoot 'docker/Dockerfile'))) { Fail "缺少 docker/Dockerfile（仓库根目录: $RepoRoot）" 2 }

# ── 6. 构建 ────────────────────────────────────────────────────────────────
Write-Step "开始构建（首次/冷缓存约 10-20 分钟，务必留足内存给 next build）..."
Push-Location $RepoRoot
try {
    & $EngineExe @buildArgs
    $buildRc = $LASTEXITCODE
} finally {
    Pop-Location
}
if ($buildRc -ne 0) { Fail "构建失败（$Engine build rc=$buildRc）" 5 }
Write-Ok "构建完成: $ImageTag"

# ── 7. 镜像冒烟（openclaw 符号链接回归 + 媒体工具）────────────────────────
if (-not $SkipVerify) {
    Write-Step '镜像冒烟校验（openclaw / yt-dlp / ffmpeg）...'

    $openclawOut = (& $EngineExe run --rm --platform $Platform --entrypoint openclaw $ImageTag --version 2>&1 | Out-String)
    $openclawVer = ($openclawOut -split "`n" | Where-Object { $_ -match 'OpenClaw' } | Select-Object -First 1)
    if ($openclawVer -and $openclawVer -match 'OpenClaw [0-9]+\.') {
        if ($openclawVer -match '0\.0\.0') {
            Fail "openclaw 版本退化为 0.0.0 —— 符号链接被 COPY 解引用，Gateway 将不可达。输出: $openclawOut" 6
        }
        Write-Ok "openclaw: $($openclawVer.Trim())"
    } else {
        Fail "openclaw --version 校验失败（期望 'OpenClaw <数字>.'）。输出: $openclawOut" 6
    }

    $ytdlpOut = (& $EngineExe run --rm --platform $Platform --entrypoint yt-dlp $ImageTag --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $ytdlpOut) { Write-Ok "yt-dlp: $ytdlpOut" }
    else { Write-Warn2 "yt-dlp 校验异常（退出码 $LASTEXITCODE）" }

    $ffmpegOut = (& $EngineExe run --rm --platform $Platform --entrypoint ffmpeg $ImageTag -version 2>&1 | Out-String)
    $ffmpegLine = ($ffmpegOut -split "`n" | Where-Object { $_ -match 'ffmpeg version' } | Select-Object -First 1)
    if ($LASTEXITCODE -eq 0 -and $ffmpegLine) { Write-Ok "ffmpeg: $($ffmpegLine.Trim())" }
    else { Write-Warn2 "ffmpeg 校验异常（退出码 $LASTEXITCODE）" }
}

# ── 8. 登录 ACR（凭证只经 stdin，不落命令行/进程表）─────────────────────────
if ($SkipPush) {
    Write-Warn2 '已指定 -SkipPush：跳过登录与推送（镜像仅存在于本机）'
} else {
    $acrUser = $AcrUser
    $acrPass = $AcrPass
    if ($acrUser -and $acrPass) {
        if ($AcrCredSource -eq $AcrFile) { Write-Step "使用凭据文件: $AcrFile" }
        Write-Step "登录 ACR: $RegistryHost ..."
        $acrPass | & $EngineExe login --username $acrUser --password-stdin $RegistryHost *> $null
        if ($LASTEXITCODE -ne 0) { Fail "ACR 登录失败（$RegistryHost）—— 确认 ACR_USERNAME 为 RAM 子账号全名、ACR_PASSWORD 为 ACR 固定密码" 7 }
        Write-Ok "ACR 登录成功: $RegistryHost"
    } elseif (Test-ConfiguredAuth $Engine $RegistryHost) {
        Write-Ok "已存在 ACR 登录凭证（$RegistryHost）"
    } else {
        # Docker Desktop 默认使用 credsStore（凭证不在 config.json 的 auths 里），
        # 因此这里不硬失败：直接尝试推送，未登录会在首个请求即返回 unauthorized。
        Write-Warn2 "未检测到 $RegistryHost 的登录凭证 —— 将直接尝试推送（Docker Desktop 凭证可能存放在 credsStore）"
        Write-Warn2 '若推送返回 unauthorized：设置 ACR_USERNAME / ACR_PASSWORD 后重跑，或手工 docker login'
    }

    Write-Step "推送镜像（约 3.2GB 压缩层，首次较慢；失败会自动重试一次）..."
    $pushTargets = @($ImageTag, $ImageLatest)
    foreach ($target in $pushTargets) {
        $ok = $false
        for ($attempt = 1; $attempt -le 2; $attempt++) {
            & $EngineExe push $target
            if ($LASTEXITCODE -eq 0) { $ok = $true; break }
            if ($attempt -eq 1) { Write-Warn2 "推送失败，重试（$target）..." }
        }
        if (-not $ok) {
            Fail @"
推送失败: $target
  排查：1) 是否未登录（unauthorized）—— 设置 ACR_USERNAME / ACR_PASSWORD 后重跑
        2) ACR 仓库 orrix-os/orrix-os1102 是否已创建并授权
        3) 用户名/密码是否为该 ACR 实例凭证（个人版示例 wb65******@aliyun.com）
        4) 本机网络能否访问 $RegistryHost
"@ 8
        }
    }
    Write-Ok '推送完成'
}

$digest = (& $EngineExe image inspect --format '{{index .RepoDigests 0}}' $ImageTag 2>$null | Out-String).Trim()

Write-Host ''
Write-Host '════════════════════ 构建与推送完成 ════════════════════' -ForegroundColor Green
Write-Host "  commit : $Subject"
Write-Host "  构建位置: $(if ($RemoteBuild) { "远程构建机 $BuildHost" } else { "本机 $Engine" })"
Write-Host "  镜像   : $ImageTag"
Write-Host "  生产引用: $VpcImage"
if ($digest) { Write-Host "  digest : $digest" }
Write-Host ''
Write-Host '  下一步（生产只 pull，不再本地构建）：' -ForegroundColor Cyan
Write-Host "    bash scripts/deploy-quick.sh --acr $Tag            # 单实例热更"
Write-Host "    IMAGE_SOURCE=acr bash scripts/deploy-bluegreen.sh green $Tag   # 蓝绿候选色"
Write-Host ''
Write-Host '  生产首次使用 ACR 需登录一次（或每次部署提供 ACR_USERNAME / ACR_PASSWORD）：' -ForegroundColor Cyan
Write-Host "    ssh root@139.224.245.136 `"docker login --username <用户名> $VpcHost`""
Write-Host '══════════════════════════════════════════════════════════' -ForegroundColor Green
exit 0
