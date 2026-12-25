#!/bin/bash
# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
# 从 src/ 重新构建 PDF对比.app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/PDF对比.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

cp "$ROOT/src/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT/src/launcher.py" "$APP/Contents/MacOS/PDFCompare"
chmod +x "$APP/Contents/MacOS/PDFCompare"
cp "$ROOT/src/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"

rsync -a --delete --exclude='.DS_Store' "$ROOT/src/web/" "$APP/Contents/Resources/web/"

/usr/bin/plutil -lint "$APP/Contents/Info.plist" >/dev/null
codesign --force --sign - "$APP" >/dev/null 2>&1 || true

echo "✅ 已构建：$APP"
du -sh "$APP"
