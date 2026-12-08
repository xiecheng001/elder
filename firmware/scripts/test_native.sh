#!/usr/bin/env bash
# 主机端纯 C 单元测试（无需 PlatformIO / ESP-IDF）。
# 用法:
#   ./scripts/test_native.sh              # 跑可移植模块用例，Opus 用例 SKIP
#   ./scripts/test_native.sh --with-opus  # 安装 libopus 后执行真实编解码验证
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

CC="${CC:-gcc}"
if ! command -v "$CC" >/dev/null 2>&1; then
    echo "未找到 $CC，请安装 gcc" >&2
    exit 1
fi

WITH_OPUS=0
if [[ "${1:-}" == "--with-opus" ]]; then
    WITH_OPUS=1
fi

BUILD_DIR="$ROOT/build/host"
mkdir -p "$BUILD_DIR"

COMMON_SOURCES=(
    src/comm/event_serializer.c
    src/comm/offline_queue.c
    src/comm/modem_4g.c
    src/comm/provisioning.c
    src/app/recorder_timing.c
    src/app/call_flow.c
    src/app/opus_chunk.c
)

TESTS=(
    "test_event_serializer:test/test_event_serializer/test_event_serializer.c"
    "test_recorder_timing:test/test_recorder_timing/test_recorder_timing.c"
    "test_call_flow:test/test_call_flow/test_call_flow.c"
    "test_chunk_stream:test/test_chunk_stream/test_chunk_stream.c"
    "test_offline_queue:test/test_offline_queue/test_offline_queue.c"
    "test_modem_4g:test/test_modem_4g/test_modem_4g.c"
    "test_provisioning:test/test_provisioning/test_provisioning.c"
)

passed=0
failed=0
skipped=0

for entry in "${TESTS[@]}"; do
    name="${entry%%:*}"
    file="${entry#*:}"
    exe="$BUILD_DIR/$name"
    echo "== 编译 $name =="
    if ! "$CC" -std=c11 -Wall -Wextra -DHOST_TEST -Isrc -Iscripts/native_shim \
        "$file" "${COMMON_SOURCES[@]}" -o "$exe"; then
        echo "[FAIL] 编译失败: $name"
        failed=$((failed + 1))
        continue
    fi
    echo "== 运行 $name =="
    if "$exe"; then
        passed=$((passed + 1))
    else
        echo "[FAIL] 用例失败: $name"
        failed=$((failed + 1))
    fi
done

OPUS_AVAILABLE=0
if [[ "$WITH_OPUS" -eq 1 ]]; then
    printf '#include <opus.h>\nint main(void){return 0;}\n' > "$BUILD_DIR/opus_probe.c"
    if "$CC" -std=c11 "$BUILD_DIR/opus_probe.c" -lopus -o "$BUILD_DIR/opus_probe" 2>/dev/null; then
        OPUS_AVAILABLE=1
    fi
fi

if [[ "$OPUS_AVAILABLE" -eq 1 ]]; then
    exe="$BUILD_DIR/test_opus_codec"
    echo "== 编译/运行 test_opus_codec =="
    if "$CC" -std=c11 -Wall -Wextra -DHOST_TEST -DHAVE_OPUS -Isrc -Iscripts/native_shim \
        test/test_opus_codec/opus_codec_test.c "${COMMON_SOURCES[@]}" -lopus -o "$exe" && "$exe"; then
        passed=$((passed + 1))
    else
        echo "[FAIL] opus_codec 失败"
        failed=$((failed + 1))
    fi
else
    echo "[SKIP] test_opus_codec: 主机无 libopus。TODO: 安装 libopus 后使用 --with-opus 执行真实编解码验证。"
    skipped=$((skipped + 1))
fi

echo ""
echo "汇总: passed=$passed failed=$failed skipped=$skipped"
[[ "$failed" -eq 0 ]]
