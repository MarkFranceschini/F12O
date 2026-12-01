#!/usr/bin/env bash
# Build the factory, from the Go source in factory/, into bin/ as
# factory-<os>-<arch>, so the studio ships it and needs no Go at run time. With no arguments it builds for this machine; pass
# os/arch pairs to build for others, e.g. linux/amd64 darwin/arm64.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source="$here/factory"
targets=("$(go env GOOS)/$(go env GOARCH)")
[ $# -gt 0 ] && targets=("$@")
for t in "${targets[@]}"; do
  os="${t%/*}"; arch="${t#*/}"
  out="$here/bin/factory-$os-$arch"
  GOOS="$os" GOARCH="$arch" go build -C "$source" -o "$out" .
  echo "built $out"
done
