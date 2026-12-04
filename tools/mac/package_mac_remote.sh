#!/usr/bin/env bash
# From Windows (Git Bash): builds the signed, notarised macOS C64EMUL8R on the Mac and copies it back.
#
#   npm run package:mac:remote          # Electron: npm run package:mac on the Mac
#   npm run package:mac-tauri:remote    # Tauri:    npm run package:mac-tauri on the Mac
#   bash tools/mac/package_mac_remote.sh [package:mac|package:mac-tauri]
#   C64EMUL8R_NOTARY_PROFILE=polytricity-notary npm run package:mac:remote   # C64EMUL8R_* settings pass through
#
# 1. git archive HEAD (committed files only, LF as in the repo) is unpacked over ~/C64EMUL8R-mac;
#    its node_modules, src-tauri/target and .toolbin stay.
# 2. npm install runs there only if package.json or package-lock.json changed.
# 3. The npm script runs in a Terminal window of the Mac's desktop session (codesign and notarytool
#    need the unlocked login keychain, which plain SSH does not have) via mac_terminal_run.sh.
# 4. release/C64EMUL8R-<version>-mac-<arch>[-tauri].dmg and .zip are copied back into release/.
#
# Host / remote folder: MAC_HOST (default: mac, from ~/.ssh/config), REMOTE_DIR (default: C64EMUL8R-mac, under ~).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SCRIPT="${1:-package:mac}"
case "$SCRIPT" in
    package:mac) SUFFIX="" ;;
    package:mac-tauri) SUFFIX="-tauri" ;;
    *) echo "usage: package_mac_remote.sh [package:mac|package:mac-tauri]" >&2; exit 2 ;;
esac
MAC_HOST="${MAC_HOST:-mac}"
REMOTE_DIR="${REMOTE_DIR:-C64EMUL8R-mac}"
NODE_PATH_CMD='export PATH=~/.local/node-v22.23.4-darwin-x64/bin:$PATH'
VER="$(tr -d '\r' < "$REPO/package.json" | sed -n 's/^  "version": "\(.*\)",$/\1/p' | head -1)"
BASE="C64EMUL8R-$VER-mac-${C64EMUL8R_ARCH:-universal}$SUFFIX"
ENVS=""
for v in C64EMUL8R_ARCH C64EMUL8R_SIGN C64EMUL8R_NOTARIZE C64EMUL8R_SIGN_IDENTITY C64EMUL8R_NOTARY_PROFILE; do
    [ -n "${!v:-}" ] && ENVS="$ENVS $v='${!v}'"
done

cd "$REPO"
[ -z "$(git status --porcelain --untracked-files=no)" ] || echo "note: uncommitted changes are not sent; the Mac builds HEAD ($(git rev-parse --short HEAD))"

echo "== Copying HEAD to $MAC_HOST:~/$REMOTE_DIR"
git -c core.autocrlf=false archive HEAD | ssh -o BatchMode=yes "$MAC_HOST" "mkdir -p ~/$REMOTE_DIR && cd ~/$REMOTE_DIR && \
    old=\"\$(cat package.json package-lock.json 2>/dev/null | shasum)\" && tar xf - && \
    if [ ! -d node_modules ] || [ \"\$old\" != \"\$(cat package.json package-lock.json | shasum)\" ]; then \
        echo '== npm install (package.json / package-lock.json changed)' && $NODE_PATH_CMD && npm install --no-audit --no-fund; fi"

echo "== Building $BASE on $MAC_HOST (npm run $SCRIPT)"
bash "$HERE/mac_terminal_run.sh" --host "$MAC_HOST" --name c64emul8r_package_mac --timeout 3600 -- \
    "$NODE_PATH_CMD && cd ~/$REMOTE_DIR &&$ENVS npm run $SCRIPT"

mkdir -p "$REPO/release"
for ext in dmg zip; do
    scp -q -o BatchMode=yes "$MAC_HOST:$REMOTE_DIR/release/$BASE.$ext" "$REPO/release/$BASE.$ext"
done
ls -l "$REPO/release/$BASE.dmg" "$REPO/release/$BASE.zip"
