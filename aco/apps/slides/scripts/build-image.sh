#!/bin/sh
set -eu

app_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
sdk_dir=${PAC_SLIDES_SDK_DIR:-"$app_dir/../../app-sdk"}
version=$(node -p 'require(process.argv[1]).version' "$app_dir/pac-app.json")
image=${1:-"pac-local/slides:$version"}

if docker buildx version >/dev/null 2>&1; then
  exec docker buildx build --load --build-context "sdk=$sdk_dir" -t "$image" "$app_dir"
fi

# Classic Docker accepts one context. Stage the very same SDK and runtime sources.
stage=$(mktemp -d "${TMPDIR:-/tmp}/pac-slides-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' INT TERM
mkdir "$stage/public" "$stage/sdk"
cp "$app_dir/package.json" "$app_dir/package-lock.json" "$app_dir/pac-app.json" "$stage/"
cp -R "$app_dir/src" "$app_dir/scripts" "$stage/"
cp "$sdk_dir/package.json" "$stage/sdk/"
cp -R "$sdk_dir/src" "$stage/sdk/"
tar -C "$app_dir/public" --exclude='./engine' -cf - . | tar -C "$stage/public" -xf -
sed -e 's/^FROM --platform=\$BUILDPLATFORM /FROM /' -e 's/^COPY --from=sdk \. /COPY sdk /' "$app_dir/Dockerfile" > "$stage/Dockerfile"
docker build -t "$image" "$stage"
