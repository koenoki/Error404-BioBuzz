#!/bin/sh
# Builds stb_image.wasm (committed, so nobody else needs a compiler) from stb_image.h (public
# domain / MIT, https://github.com/nothings/stb). Needs zig (https://ziglang.org/download/).
# Usage: ./build.sh [path/to/zig]
set -eu
ZIG=${1:-zig}
COMMIT=21866938dc8288aec83f31bb02e655a0d3847cd7   # stb_image v2.34
SHA=dfc2aadda6295f67f677587773f25e5bf8c8ad427ed0db7c518525c91e72e020
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
curl -sSfL "https://raw.githubusercontent.com/nothings/stb/$COMMIT/stb_image.h" -o "$WORK/stb_image.h"
echo "$SHA  $WORK/stb_image.h" | sha256sum -c -
"$ZIG" cc -target wasm32-wasi -O2 -DNDEBUG -mexec-model=reactor -I"$WORK" \
  -Wl,--strip-all -Wl,--initial-memory=33554432 -Wl,--max-memory=1073741824 \
  -o "$HERE/stb_image.wasm" "$HERE/wrapper.c"
tail -n 40 "$WORK/stb_image.h" | sed -n '/^This software is available/,$p' > "$HERE/LICENSE-stb_image.txt"
echo "built $HERE/stb_image.wasm"
