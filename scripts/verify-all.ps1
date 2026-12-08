# 一键运行全部校验；任一失败最终退出码为 1。
$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
$results = @()

function Run-Step {
    param([string]$Name, [scriptblock]$Action)
    Write-Host ""
    Write-Host "===== $Name ====="
    & $Action
    $code = $LASTEXITCODE
    $script:results += [pscustomobject]@{ Name = $Name; Code = $code }
    if ($code -ne 0) {
        Write-Host "[FAIL] $Name（退出码 $code）"
    }
    else {
        Write-Host "[PASS] $Name"
    }
}

Push-Location $root
try {
    Run-Step "契约" { node shared/contracts/lint.mjs }
    Run-Step "服务端" { npm --prefix server run typecheck; if ($LASTEXITCODE -eq 0) { npm --prefix server test } }
    Run-Step "小程序" { node miniprogram/scripts/check.mjs }
    Run-Step "固件" { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "firmware\scripts\test_native.ps1") }
    Run-Step "注释规范" { node scripts/comment-lint.mjs }

    Write-Host ""
    Write-Host "===== 汇总 ====="
    $failed = @($results | Where-Object { $_.Code -ne 0 })
    foreach ($item in $results) {
        Write-Host ("{0,-10} {1}" -f $item.Name, $(if ($item.Code -eq 0) { "PASS" } else { "FAIL" }))
    }
    if ($failed.Count -gt 0) {
        exit 1
    }
    exit 0
}
finally {
    Pop-Location
}
