# 小程序静态检查（页面完整性、请求集中、契约镜像、隐私字段）。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    Write-Host "== 小程序静态检查 =="
    node miniprogram/scripts/check.mjs
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
