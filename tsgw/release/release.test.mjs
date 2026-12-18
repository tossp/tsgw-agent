import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { deriveRelease, prepareVersion } from "./version.mjs";
import { packRelease, readPackResult, verifyPack } from "./pack.mjs";
import { createTerminalOutput } from "./terminal-output.mjs";

const require = createRequire(import.meta.url);
const manifest = require("../../package.json");
const lock = require("../../package-lock.json");
const release = require("./index.js");
const { getInstallKind, runUpdate } = require("../../bin/pi-web-update.js");
const records = require("../../bin/run-records.js");
const sha = "0123456789abcdef0123456789abcdef01234567";
const input = { base: "0.1.0", ref: "refs/heads/tsgw", sha, run: "42", attempt: "1" };
const legacyPreview = "0.1.0-dev.42.1.g0123456789ab";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "tsgw-release-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const files = [
  "package.json", "LICENSE", "README.md", "next.config.ts", "bin/pi-web.js",
  "tsgw/release/index.js", "tsgw/cat-monitoring/next-config.mjs", "bin/prepare-terminal.js", ".next/BUILD_ID", ".next/server/app/login2/page.js",
  "tsgw/login2/README.md", "tsgw/release/README.md", "tsgw/cat-monitoring/BUILD.md", "public/login2/assets/emblem.webp",
  "tsgw/wakeups/skills/tsgw-session-wakeup/SKILL.md", "tsgw/session-management/skills/tsgw-session-management/SKILL.md",
  "public/login2/assets/pi-reference-license.txt",
  ...["connected", "permission", "password", "read", "verified", "welcome"].map((name) => `public/login2/assets/pi-${name}.mp3`),
];

test("fork identity, lockfile and CLI name are persisted in project source", () => {
  assert.equal(manifest.name, "tsgw-agent");
  assert.equal(manifest.repository.url, "git+https://github.com/tossp/tsgw-agent.git");
  assert.deepEqual(manifest.bin, { "tsgw-agent": "bin/pi-web.js" });
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.packages[""].name, manifest.name);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  assert.deepEqual(lock.packages[""].bin, manifest.bin);
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
});

test("tsgw pushes derive the same latest version for every attempt of a workflow run", () => {
  assert.deepEqual(deriveRelease(input), { version: "0.1.42", tag: "latest", sha });
  assert.deepEqual(deriveRelease({ ...input, attempt: "2" }), deriveRelease(input));
  assert.deepEqual(deriveRelease({ ...input, attempt: undefined }), deriveRelease(input));
  assert.equal(deriveRelease({ ...input, run: "43" }).version, "0.1.43");
});

test("only the tsgw branch can derive a release version", () => {
  for (const override of [
    { ref: "refs/heads/main" }, { ref: "refs/tags/v9.0.0" },
    { ref: "refs/tags/v0.1.0", onBranch: true }, { base: "0.1.0-beta.1" },
    { ref: "refs/tags/v0.1.0-rc.1" }, { run: "0" }, { run: "01" }, { run: "" },
    { run: "9007199254740992" }, { sha: "invalid" },
  ]) assert.throws(() => deriveRelease({ ...input, ...override }));
});

test("version preparation changes only release versions and verifies the checkout SHA", (t) => {
  const root = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const source = { name: manifest.name, version: "0.1.0", bin: manifest.bin };
  const sourceLock = { name: source.name, version: source.version, packages: { "": { ...source } } };
  const reset = () => {
    writeFileSync(join(root, "package.json"), `${JSON.stringify(source, null, 2)}\n`);
    writeFileSync(join(root, "package-lock.json"), `${JSON.stringify(sourceLock, null, 2)}\n`);
  };
  reset();
  git("init", "--initial-branch=tsgw");
  git("add", "package.json", "package-lock.json");
  git("-c", "user.name=Release Test", "-c", "user.email=release@example.invalid", "commit", "-m", "fixture");
  const env = { GITHUB_REPOSITORY: "tossp/tsgw-agent", GITHUB_SHA: git("rev-parse", "HEAD"),
    GITHUB_REF: "refs/heads/tsgw", GITHUB_RUN_NUMBER: "9", GITHUB_RUN_ATTEMPT: "1", GITHUB_OUTPUT: join(root, "outputs") };
  const prepared = prepareVersion(root, env);
  assert.deepEqual(prepared, { version: "0.1.9", tag: "latest", sha: env.GITHUB_SHA });
  assert.equal(readFileSync(env.GITHUB_OUTPUT, "utf8"), `version=0.1.9\ntag=latest\nsha=${env.GITHUB_SHA}\n`);
  const actual = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.deepEqual(actual, { ...source, version: prepared.version });
  const actualLock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  assert.deepEqual(actualLock, { ...sourceLock, version: prepared.version, packages: { "": actual } });
  reset();
  assert.deepEqual(prepareVersion(root, { ...env, GITHUB_RUN_ATTEMPT: "2" }), prepared);
  reset();
  assert.throws(() => prepareVersion(root, { ...env, GITHUB_REF: "refs/tags/v0.1.0" }));
  assert.throws(() => prepareVersion(root, { ...env, GITHUB_REPOSITORY: "other/fork" }));
  assert.throws(() => prepareVersion(root, { ...env, GITHUB_SHA: sha }));
  assert.deepEqual(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), source);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")), sourceLock);
});

test("installed web and CLI updates use latest for both legacy and new versions", () => {
  assert.equal(release.PACKAGE_NAME, manifest.name);
  assert.equal(release.COMMAND_NAME, "tsgw-agent");
  for (const version of ["0.1.0", legacyPreview, deriveRelease(input).version]) {
    assert.equal(release.getReleaseChannel(version), "latest");
    const url = new URL(release.getNpmLatestUrl(version));
    assert.equal(decodeURIComponent(url.pathname), "/tsgw-agent/latest");
    assert.equal(release.getReleaseUrl(version), "https://github.com/tossp/tsgw-agent/tree/tsgw");
    assert.equal(release.isNewerReleaseVersion("0.1.43", version), true);
  }
  assert.equal(release.isNewerReleaseVersion("0.1.42", "0.1.42"), false);
  assert.equal(release.isNewerReleaseVersion("0.1.41", "0.1.42"), false);
  assert.equal(release.isNewerReleaseVersion(legacyPreview, "0.1.0"), false);
  assert.equal(release.isNewerReleaseVersion("garbage", legacyPreview), false);
  assert.equal(release.getReleaseUrl("invalid"), null);
});

test("legacy preview CLI checks latest and can install a new branch release", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(decodeURIComponent(new URL(url).pathname));
    return Response.json({ name: manifest.name, version: "0.1.43" });
  });
  const logs = [];
  const base = { currentVersion: legacyPreview, check: true, pkgDir: "/npm/tsgw-agent",
    getNpmRoot: () => "/npm", realpath: (path) => path,
    listRecords: () => [], formatRecord: () => "", log: (message) => logs.push(message), error: () => {} };
  assert.equal(await runUpdate(base), 0);
  assert.deepEqual(requests, ["/tsgw-agent/latest"]);
  assert.match(logs[0], /^tsgw-agent .* is available/);
  const installs = [];
  assert.equal(await runUpdate({ ...base, check: false, install: (version) => { installs.push(version); return 0; } }), 0);
  assert.deepEqual(installs, ["0.1.43"]);
  assert.equal(getInstallKind({ pkgDir: "/npm/@agegr/pi-web", npmRoot: "/npm", realpath: (path) => path }), "other");
  assert.equal(getInstallKind({ pkgDir: "/npm/tsgw-agent", npmRoot: "/npm", realpath: (path) => path }), "global");
  assert.equal(getInstallKind({ pkgDir: "/npm/@tossp/tsgw-agent", npmRoot: "/npm", realpath: (path) => path }), "other");
  assert.equal(records.isRecordProcess(1, "launcher", { readCommand: () => "node /npm/bin/tsgw-agent" }), true);
});

test("update accepts a linked npm root but refuses a linked source package", async (t) => {
  const dir = fixture(t);
  const npmRoot = join(dir, "node_modules");
  const linkedRoot = join(dir, "linked-root");
  const pkgDir = join(npmRoot, manifest.name);
  const linkedPkgDir = join(linkedRoot, manifest.name);
  const sourcePkgDir = join(dir, "source");
  mkdirSync(pkgDir, { recursive: true });
  symlinkSync(npmRoot, linkedRoot, "junction");

  const installs = [];
  const base = {
    currentVersion: "0.11.0",
    listRecords: () => [],
    formatRecord: () => "",
    fetchLatest: async () => "0.12.0",
    getNpmRoot: () => linkedRoot,
    install: (version) => { installs.push(version); return 0; },
    log: () => {},
    error: () => {},
  };
  assert.equal(await runUpdate({ ...base, pkgDir: linkedPkgDir }), 0);

  renameSync(pkgDir, sourcePkgDir);
  symlinkSync(sourcePkgDir, pkgDir, "junction");
  // Node normally resolves the CLI's package directory to the link target.
  assert.equal(await runUpdate({ ...base, pkgDir: sourcePkgDir }), 1);
  assert.equal(await runUpdate({ ...base, pkgDir: linkedPkgDir }), 1);
  assert.deepEqual(installs, ["0.12.0"]);
});

test("update metadata rejects a different package, invalid versions and prerelease responses", async (t) => {
  assert.equal(release.readReleaseVersion({ name: manifest.name, version: "0.1.43" }, "0.1.0"), "0.1.43");
  assert.equal(release.readReleaseVersion({ name: manifest.name, version: "0.1.43" }, legacyPreview), "0.1.43");
  for (const metadata of [
    { name: "@agegr/pi-web", version: "99.0.0" }, { version: "0.2.0" },
    { name: "@tossp/tsgw-agent", version: "0.2.0" },
    { name: manifest.name, version: legacyPreview }, { name: manifest.name, version: "invalid" },
  ]) assert.throws(() => release.readReleaseVersion(metadata, "0.1.0"));
  t.mock.method(globalThis, "fetch", async () => Response.json({ name: "@agegr/pi-web", version: "99.0.0" }));
  const errors = [];
  let installed = false;
  const result = await runUpdate({ currentVersion: "0.1.0", pkgDir: "/npm/tsgw-agent",
    getNpmRoot: () => "/npm", listRecords: () => [], formatRecord: () => "", log: () => {}, error: (message) => errors.push(message),
    install: () => { installed = true; },
  });
  assert.equal(result, 1);
  assert.equal(installed, false);
  assert.match(errors[0], /unexpected package/);
});

test("terminal smoke reconstructs split SSE messages and PTY output without matching input echo", () => {
  const read = createTerminalOutput();
  const events = [
    ":\n\n",
    `data: ${JSON.stringify({ type: "output", data: "printf '%s%s\\n' 'TSGW_' 'SMOKE_OK'" })}\n\n`,
    `data: ${JSON.stringify({ type: "output", data: "TSGW_" })}\r\n\r\n`,
    `data: ${JSON.stringify({ type: "output", data: "SMOKE_OK" })}\n\n`,
  ];
  assert.equal(read(events[0] + events[1]).includes("TSGW_SMOKE_OK"), false);
  let output;
  for (const character of events.slice(2).join("")) output = read(character);
  assert.equal(output.includes("TSGW_SMOKE_OK"), true);
});

test("npm pack JSON accepts both npm 11 arrays and npm 12 keyed objects", () => {
  const result = { name: manifest.name, files: [] };
  assert.deepEqual(readPackResult([result]), result);
  assert.deepEqual(readPackResult({ [manifest.name]: result }), result);
  assert.throws(() => readPackResult([]));
  assert.throws(() => readPackResult({ first: result, second: result }));
});

test("pack metadata records latest and the full checkout SHA", (t) => {
  const directory = fixture(t);
  const root = join(directory, "source");
  const out = join(directory, "artifact");
  mkdirSync(root);
  for (const path of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "fixture\n");
  }
  const { name, bin, repository, publishConfig } = manifest;
  writeFileSync(join(root, "package.json"), JSON.stringify({ name, version: "0.1.42", bin, repository, publishConfig, files }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--initial-branch=tsgw");
  git("add", ".");
  git("-c", "user.name=Release Test", "-c", "user.email=release@example.invalid", "commit", "-m", "fixture");
  const result = packRelease(out, root);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "release.json"), "utf8")), {
    version: "0.1.42", tag: "latest", files: files.length, sha: git("rev-parse", "HEAD"), filename: "tsgw-agent-0.1.42.tgz",
  });
  assert.equal(result.sha, git("rev-parse", "HEAD"));
});

test("packing requires login2 routes, generated assets and license without dev data", () => {
  assert.deepEqual(verifyPack({ ...manifest, version: "0.1.42" }, files), { version: "0.1.42", tag: "latest", files: files.length });
  assert.throws(() => verifyPack({ ...manifest, version: legacyPreview }, files));
  for (const path of [".env.local", ".npmrc", "public/.env", ".git/config", ".next/dev/server.js", ".next/cache/cache", ".next/server/route-cache/foo", ".next/server/chunks/page.js.map", ".next/build.log", "public/private.key", "public/id_rsa", "public/credentials.json", "public/service-account.json", "bin/.aws/config", "public/cert.p12"]) {
    assert.throws(() => verifyPack(manifest, [...files, path]), undefined, path);
  }
  for (const path of files) {
    assert.throws(() => verifyPack(manifest, files.filter((file) => file !== path)), { message: `Missing published file: ${path}` });
  }
  assert.throws(() => verifyPack({ ...manifest, name: "@agegr/pi-web" }, files));
  assert.throws(() => verifyPack({ ...manifest, name: "@tossp/tsgw-agent" }, files));
});
