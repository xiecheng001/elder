# 固件主机端单元测试（无需 PlatformIO / ESP-IDF）。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$testScript = Join-Path $root "firmware\scripts\test_native.ps1"
try {
    Write-Host "== 固件主机端测试 =="
    & powershell -NoProfile -ExecutionPolicy Bypass -File $testScript
    exit $LASTEXITCODE
}
finally {
    # 子进程自行切换目录，这里无需 Pop-Location
}
