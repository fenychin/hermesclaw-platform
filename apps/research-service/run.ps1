# 本地开发/服务器直装运行脚本（Windows PowerShell 版本）
#
# 使用场景：
#   1. 本地开发调试（热重载）
#   2. Windows 服务器无 Docker 环境的直装部署
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\run.ps1

$ErrorActionPreference = "Stop"

# 切换到脚本所在目录
Set-Location -Path $PSScriptRoot

# 检查 Python 版本（要求 3.11+）
$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $pythonCmd) {
    $pythonCmd = Get-Command python3 -ErrorAction SilentlyContinue
}
if (-not $pythonCmd) {
    Write-Host "ERROR: Python 未安装" -ForegroundColor Red
    exit 1
}

$pythonVersion = & $pythonCmd.Source -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
Write-Host "INFO: Python 版本 $pythonVersion"

# 创建虚拟环境
if (-not (Test-Path ".venv")) {
    Write-Host "INFO: 创建虚拟环境 .venv"
    & $pythonCmd.Source -m venv .venv
}

# 激活虚拟环境
Write-Host "INFO: 激活虚拟环境"
$venvPython = ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "ERROR: 虚拟环境 Python 不存在: $venvPython" -ForegroundColor Red
    exit 1
}

# 升级 pip
Write-Host "INFO: 升级 pip"
& $venvPython -m pip install --upgrade pip --quiet

# 安装依赖
Write-Host "INFO: 安装依赖"
& $venvPython -m pip install -r requirements.txt --quiet

# 加载 .env
if (Test-Path ".env") {
    Write-Host "INFO: 加载 .env"
    Get-Content ".env" | ForEach-Object {
        if ($_ -match "^([^#=]+)=(.*)$" -and $_ -notmatch "^\s*#") {
            $key = $matches[1].Trim()
            $value = $matches[2].Trim()
            Set-Item -Path "Env:$key" -Value $value
        }
    }
} else {
    Write-Host "WARN: .env 不存在，请复制 .env.example 为 .env 并填入 DEEPSEEK_API_KEY" -ForegroundColor Yellow
    Write-Host "      Copy-Item .env.example .env"
}

# 启动服务
$port = if ($env:RESEARCH_SERVICE_PORT) { $env:RESEARCH_SERVICE_PORT } else { "8100" }
$host_ = if ($env:RESEARCH_SERVICE_HOST) { $env:RESEARCH_SERVICE_HOST } else { "0.0.0.0" }

Write-Host "INFO: 启动 GPT Researcher 子服务"
Write-Host "      端口: $port"
Write-Host "      日志: stdout"
Write-Host "      健康检查: http://localhost:$port/health"
Write-Host ""

$venvUvicorn = ".venv\Scripts\uvicorn.exe"
if (Test-Path $venvUvicorn) {
    & $venvUvicorn main:app --host $host_ --port $port --reload
} else {
    & $venvPython -m uvicorn main:app --host $host_ --port $port --reload
}
