import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("./verify-tarball.sh", import.meta.url));
const version = "0.1.0";
const filename = `tsgw-agent-${version}.tgz`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "desktop-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "package"));
  const tarball = join(root, filename);
  function pack(manifest = { name: "tsgw-agent", version }) {
    writeFileSync(join(root, "package/package.json"), JSON.stringify(manifest));
    execFileSync("tar", ["-czf", tarball, "-C", root, "package"]);
    const digest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
    writeFileSync(join(root, "SHA256SUMS"), `${digest}  ${filename}\n`);
  }
  pack();
  const verify = () => spawnSync("bash", [verifier, root, version], { encoding: "utf8" });
  return { root, tarball, pack, verify };
}

test("the desktop verifier selects the checked artifact", (t) => {
  const { verify, tarball } = fixture(t);
  const result = verify();
  assert.equal(result.status, 0, result.stderr);
  // Git Bash prints a POSIX path on Windows; compare the referenced bytes.
  const resolved = result.stdout.trim();
  assert.ok(resolved.endsWith(`/${filename}`));
  assert.deepEqual(execFileSync("bash", ["-c", 'cat "$1"', "bash", resolved]), readFileSync(tarball));
});

test("the desktop verifier rejects bad checksum, extra tarball and wrong package metadata", (t) => {
  const { root, pack, verify } = fixture(t);
  writeFileSync(join(root, "SHA256SUMS"), `${"0".repeat(64)}  ${filename}\n`);
  assert.notEqual(verify().status, 0);
  pack();
  writeFileSync(join(root, "extra.tgz"), "extra");
  assert.notEqual(verify().status, 0);
  rmSync(join(root, "extra.tgz"));
  pack({ name: "another-package", version });
  assert.notEqual(verify().status, 0);
  pack({ name: "tsgw-agent", version: "0.2.0" });
  assert.notEqual(verify().status, 0);
});
