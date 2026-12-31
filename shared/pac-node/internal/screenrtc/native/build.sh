#!/bin/sh
# Point the build at the extracted official macOS framework bundle.
set -eu
sdk=$(cd "${1:?pass the extracted VolcEngineRTC macOS SDK directory}" && pwd)
dest=${2:?pass an output path}
here=$(cd "$(dirname "$0")" && pwd)
xcrun clang -O2 -Wall -Wextra -Werror -fobjc-arc -fblocks \
  -isystem "$sdk/VolcEngineRTC.framework/Headers/objc" -F "$sdk" \
  -framework AppKit -framework VolcEngineRTC -Wl,-rpath,"$sdk" \
  "$here/volc.m" -o "$dest"
