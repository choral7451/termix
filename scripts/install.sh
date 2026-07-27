#!/usr/bin/env bash
# Termix 설치 스크립트 (서명/노터라이즈 안 된 앱을 macOS Gatekeeper 차단 없이 설치)
#
# 사용법 (터미널에 한 줄 붙여넣기):
#   curl -fsSL https://raw.githubusercontent.com/choral7451/termix/main/scripts/install.sh | bash
#
# 하는 일:
#   1) 최신 릴리스 zip 다운로드
#   2) /Applications 에 설치
#   3) com.apple.quarantine(다운로드 격리) 속성 제거  ← "악성코드" 경고 원인
#   4) 애드혹 재서명으로 zip 전송 중 깨진 서명 복구
# ⚠️ 첫 실행 전에 3),4) 를 끝내야 한다. 경고 dialog 를 한 번 보면 macOS 가 판정을
#    캐시하거나 앱을 삭제해 버리므로, 반드시 이 스크립트로 설치한 뒤 실행할 것.
set -euo pipefail

REPO="choral7451/termix"
ASSET="Termix-macOS-arm64.zip"
URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
DEST="/Applications/Termix.app"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "▶ 최신 Termix 다운로드 중…"
curl -fL --progress-bar "$URL" -o "$TMP/$ASSET"

echo "▶ 압축 해제…"
ditto -x -k "$TMP/$ASSET" "$TMP/app"
APP="$(/usr/bin/find "$TMP/app" -maxdepth 3 -iname 'Termix.app' -type d | head -1)"
if [ -z "$APP" ]; then
  echo "✗ 압축 안에서 Termix.app 을 찾지 못했습니다." >&2
  exit 1
fi

echo "▶ 실행 중인 Termix 종료…"
/usr/bin/pkill -f "$DEST" 2>/dev/null || true
sleep 1

echo "▶ /Applications 에 설치…"
rm -rf "$DEST"
ditto "$APP" "$DEST"

echo "▶ 다운로드 격리 속성 제거…"
/usr/bin/xattr -cr "$DEST"

echo "▶ 애드혹 재서명(깨진 서명 복구)…"
/usr/bin/codesign --force --deep --sign - "$DEST" >/dev/null 2>&1 || \
  echo "  (codesign 실패 — Xcode Command Line Tools 없이도 대개 실행됩니다. 문제 시 'xcode-select --install' 후 재시도)"

echo ""
echo "✅ 설치 완료: $DEST"
echo "   이제 런치패드/Finder 에서 Termix 를 더블클릭하면 경고 없이 열립니다."
