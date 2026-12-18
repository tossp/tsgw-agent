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

# Git Bash may mark binary files with '*'. Compare against pack.mjs's
# canonical manifest instead of comparing platform-specific CLI output.
node -e '
  const { createHash } = require("node:crypto");
  const { readFileSync } = require("node:fs");
  const filename = process.argv[1];
  const digest = createHash("sha256").update(readFileSync(filename)).digest("hex");
  if (readFileSync("SHA256SUMS", "utf8").trimEnd() !== `${digest}  ${filename}`) {
    throw new Error(`SHA256SUMS does not match ${filename}`);
  }
' "$filename"

tar -xOzf "$filename" package/package.json | node -e '
  const assert = require("node:assert/strict");
  const manifest = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.equal(manifest.name, "tsgw-agent");
  assert.equal(manifest.version, process.argv[1]);
' "$version"
printf '%s/%s\n' "$PWD" "$filename"
