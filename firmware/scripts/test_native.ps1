<#
.SYNOPSIS
  主机端纯 C 单元测试（无需 PlatformIO / ESP-IDF）。
.DESCRIPTION
  使用系统 gcc 编译 src 下的可移植模块与 test/ 用例，逐套运行。
  Opus 编解码用例默认标记 SKIP；安装 libopus 后加 -WithOpus 执行真实编解码。
  用法:
    powershell -ExecutionPolicy Bypass -File scripts/test_native.ps1
    powershell -ExecutionPolicy Bypass -File scripts/test_native.ps1 -WithOpus
#>
param(
    [switch]$WithOpus
)

# gcc 会把警告写到 stderr；PowerShell 在 Stop 模式下会把 stderr 当终止错误，
# 因此这里用 Continue，并通过 $LASTEXITCODE 判断编译/运行结果。
$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    if (-not (Get-Command gcc -ErrorAction SilentlyContinue)) {
        Write-Error "未找到 gcc，请安装 MinGW-w64 或 LLVM 并加入 PATH"
        exit 1
    }

    $buildDir = Join-Path $root "build\host"
    New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

    $commonSources = @(
        "src\domain\event_serializer.c",
        "src\domain\offline_queue.c",
        "src\driver\modem_4g.c",
        "src\service\net_transport.c",
        "src\service\oss_client.c",
        "src\service\provisioning.c",
        "src\domain\recorder_timing.c",
        "src\domain\call_flow.c",
        "src\domain\opus_chunk.c"
    )

    $tests = @(
        @{ Name = "event_serializer"; File = "test\test_event_serializer\test_event_serializer.c" },
        @{ Name = "recorder_timing"; File = "test\test_recorder_timing\test_recorder_timing.c" },
        @{ Name = "call_flow"; File = "test\test_call_flow\test_call_flow.c" },
        @{ Name = "chunk_stream"; File = "test\test_chunk_stream\test_chunk_stream.c" },
        @{ Name = "offline_queue"; File = "test\test_offline_queue\test_offline_queue.c" },
        @{ Name = "modem_4g"; File = "test\test_modem_4g\test_modem_4g.c" },
        @{ Name = "net_transport"; File = "test\test_net_transport\test_net_transport.c" },
        @{ Name = "oss_client"; File = "test\test_oss_client\test_oss_client.c" },
        @{ Name = "provisioning"; File = "test\test_provisioning\test_provisioning.c" }
    )

    $passed = 0
    $failed = 0
    $skipped = 0

    foreach ($test in $tests) {
        $exe = Join-Path $buildDir ("test_" + $test.Name + ".exe")
        $gccArgs = @(
            "-std=c11", "-Wall", "-Wextra", "-DHOST_TEST",
            "-Isrc", "-Iscripts\native_shim",
            $test.File
        ) + $commonSources + @("-o", $exe)

        Write-Host "== 编译 $($test.Name) =="
        & gcc @gccArgs
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAIL] 编译失败: $($test.Name)"
            $failed++
            continue
        }
        Write-Host "== 运行 $($test.Name) =="
        & $exe
        if ($LASTEXITCODE -eq 0) {
            $passed++
        } else {
            Write-Host "[FAIL] 用例失败: $($test.Name)"
            $failed++
        }
    }

    # Opus 编解码：无 libopus 时明确 SKIP，不伪造通过
    $opusAvailable = $false
    if ($WithOpus) {
        $probe = Join-Path $buildDir "opus_probe.c"
        Set-Content -Path $probe -Value "#include <opus.h>`nint main(void){return 0;}" -Encoding ASCII
        & gcc "-std=c11" "-Iscripts\native_shim" $probe "-lopus" "-o" (Join-Path $buildDir "opus_probe.exe") 2>$null
        if ($LASTEXITCODE -eq 0) {
            $opusAvailable = $true
        }
    }

    if ($opusAvailable) {
        $exe = Join-Path $buildDir "test_opus_codec.exe"
        $gccArgs = @(
            "-std=c11", "-Wall", "-Wextra", "-DHOST_TEST", "-DHAVE_OPUS",
            "-Isrc", "-Iscripts\native_shim",
            "test\test_opus_codec\opus_codec_test.c"
        ) + $commonSources + @("-lopus", "-o", $exe)
        Write-Host "== 编译/运行 opus_codec =="
        & gcc @gccArgs
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAIL] opus_codec 编译失败"
            $failed++
        } else {
            & $exe
            if ($LASTEXITCODE -eq 0) { $passed++ } else { $failed++ }
        }
    } else {
        Write-Host "[SKIP] opus_codec: 主机无 libopus。TODO: 安装 libopus 后使用 -WithOpus 执行真实编解码验证。"
        $skipped++
    }

    Write-Host ""
    Write-Host "汇总: passed=$passed failed=$failed skipped=$skipped"
    if ($failed -gt 0) {
        exit 1
    }
    exit 0
} finally {
    Pop-Location
}
