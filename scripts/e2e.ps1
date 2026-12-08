# 真实 Postgres/Redis 端到端自检；缺少依赖时提示 docker compose。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    Write-Host "== 端到端自检 =="
    npm --prefix server run e2e
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
