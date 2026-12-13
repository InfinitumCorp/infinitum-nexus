#!/usr/bin/env bash
# Build installable tarballs for the MIL packages in this repo. Does not publish.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
out="${1:-$root/artifacts/mil}"
mkdir -p "$out"
rm -f "$out"/*.tgz "$out"/SHA256SUMS
packages=(
  @infinitum/slug
  @infinitum/drone-backend
  @infinitum/nav
  @infinitum/mil
  @infinitum/eidetic
  @infinitum/hrvst
  @infinitum/cloud
  @infinitum/firmament
  @infinitum/aether
  @infinitum/spectre
)
for package in "${packages[@]}"; do
  pnpm --filter "$package" pack --pack-destination "$out"
done
(
  cd "$out"
  sha256sum ./*.tgz | tee SHA256SUMS
)
echo "Packed MIL artifacts in $out"
