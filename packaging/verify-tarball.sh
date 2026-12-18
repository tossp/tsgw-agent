#!/usr/bin/env bash
# Print the verified npm artifact's absolute tarball path for the desktop builds.
set -euo pipefail

cd "$1"
version="$2"
filename="tsgw-agent-$version.tgz"
if [[ "$(find . -type f -name '*.tgz')" != "./$filename" ]]; then
  echo "Expected exactly one tarball: $filename" >&2
  exit 1
fi

if command -v sha256sum >/dev/null; then
  checksum="$(sha256sum "$filename")"
else
  checksum="$(shasum -a 256 "$filename")"
fi
# pack.mjs writes one SHA256SUMS entry for this exact tarball.
if [[ "$checksum" != "$(< SHA256SUMS)" ]]; then
  echo "SHA256SUMS does not match $filename" >&2
  exit 1
fi

tar -xOzf "$filename" package/package.json | node -e '
  const assert = require("node:assert/strict");
  const manifest = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.equal(manifest.name, "tsgw-agent");
  assert.equal(manifest.version, process.argv[1]);
' "$version"
printf '%s/%s\n' "$PWD" "$filename"
