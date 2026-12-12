#!/bin/sh
# Builds apriltag.wasm (committed, so nobody else needs a compiler) from the AprilTag 3 C library.
# Needs zig (any recent release: https://ziglang.org/download/). Usage: ./build.sh [path/to/zig]
set -eu
ZIG=${1:-zig}
VER=3.4.5
SHA=3749f48220db78c29c375a373861f4e1f4138e5dbae3c298584e96cfcc556515
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
curl -sSL "https://github.com/AprilRobotics/apriltag/archive/refs/tags/v$VER.tar.gz" -o "$WORK/src.tgz"
echo "$SHA  $WORK/src.tgz" | sha256sum -c -
tar -xzf "$WORK/src.tgz" -C "$WORK"
S="$WORK/apriltag-$VER"
"$ZIG" cc -target wasm32-wasi -O2 -DNDEBUG -mexec-model=reactor -I"$S" \
  -Wl,--strip-all -Wl,--export=malloc -Wl,--export=free -Wl,--initial-memory=33554432 -Wl,--max-memory=536870912 \
  -o "$HERE/apriltag.wasm" "$HERE/wrapper.c" \
  "$S/apriltag.c" "$S/apriltag_quad_thresh.c" "$S/apriltag_pose.c" "$S/tag36h11.c" \
  "$S/common/g2d.c" "$S/common/homography.c" "$S/common/image_u8.c" "$S/common/matd.c" \
  "$S/common/svd22.c" "$S/common/time_util.c" "$S/common/unionfind.c" "$S/common/workerpool.c" \
  "$S/common/zarray.c" "$S/common/zhash.c" "$S/common/zmaxheap.c" "$S/common/string_util.c" \
  "$S/common/pthreads_cross.c" "$S/common/image_u8_parallel.c" "$S/common/image_u8x3.c" "$S/common/pnm.c" "$S/common/pam.c"
cp "$S/LICENSE.md" "$HERE/LICENSE-apriltag.md"
echo "built $HERE/apriltag.wasm"
