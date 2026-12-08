#!/usr/bin/env bash
# 构建固件（默认 release）。需要先安装 PlatformIO：python -m pip install platformio
set -euo pipefail

ENV_NAME="${1:-release}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v pio >/dev/null 2>&1; then
    echo "未找到 pio，请先执行: python -m pip install platformio" >&2
    exit 1
fi

if [[ "${2:-}" == "upload" ]]; then
    pio run -e "$ENV_NAME" -t upload
else
    pio run -e "$ENV_NAME"
fi
echo "[OK] pio run -e $ENV_NAME 完成"
