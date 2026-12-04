#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v python3 >/dev/null 2>&1; then
  echo "未检测到 python3，请先安装 Python 3.8+。" >&2
  exit 1
fi

exec python3 "$DIR/src/launcher.py" "$@"
