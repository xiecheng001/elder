<#
.SYNOPSIS
  构建固件（默认 release，可选 debug / upload）。
.DESCRIPTION
  需要先安装 PlatformIO Core：pip install platformio
  首次构建会下载 espressif32 平台与 esp-libopus 组件，耗时较长。
#>
param(
    [string]$Environment = "release",
    [switch]$Upload
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    if (-not (Get-Command pio -ErrorAction SilentlyContinue)) {
        Write-Error "未找到 pio。请先执行: python -m pip install platformio"
        exit 1
    }
    if ($Upload) {
        pio run -e $Environment -t upload
    } else {
        pio run -e $Environment
    }
    $code = $LASTEXITCODE
    if ($code -eq 0) {
        Write-Host "[OK] pio run -e $Environment 成功"
    } else {
        Write-Host "[FAIL] pio run -e $Environment 退出码 $code"
    }
    exit $code
} finally {
    Pop-Location
}
