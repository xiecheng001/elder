# 契约唯一真源校验（schema + 生成物一致性）。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    Write-Host "== 契约校验 =="
    node shared/contracts/lint.mjs
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
