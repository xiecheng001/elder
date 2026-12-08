# 服务端类型检查 + 单元/集成测试。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    Write-Host "== 服务端 typecheck =="
    npm --prefix server run typecheck
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "== 服务端测试 =="
    npm --prefix server test
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
