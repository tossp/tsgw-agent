import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const baseline = (path) => JSON.parse(execFileSync("git", ["show", `HEAD:${path}`], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
const current = (path) => JSON.parse(readFileSync(path, "utf8"));
const dropVersion = (json) => { const copy = structuredClone(json); delete copy.version; return copy; };
const dropLockVersions = (json) => {
  const copy = dropVersion(json);
  const root = copy.packages?.[""];
  if (root) { copy.packages = { ...copy.packages, "": dropVersion(root) }; }
  return copy;
};

try {
  assert.deepStrictEqual(dropVersion(current("package.json")), dropVersion(baseline("package.json")));
  assert.deepStrictEqual(dropLockVersions(current("package-lock.json")), dropLockVersions(baseline("package-lock.json")));
  console.log("only the version fields changed");
} catch (error) {
  console.error(`::error::package metadata changed beyond the version fields: ${String(error.message).split("\n")[0].slice(0, 300)}`);
  process.exit(1);
}
