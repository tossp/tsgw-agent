import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const workflow = load(readFileSync(new URL("../../.github/workflows/tsgw-npm.yml", import.meta.url), "utf8"));
const step = workflow.jobs.publish.steps.find((item) => item.name === "Confirm the registry allows this publish");
assert.equal(step.run.trim().split("\n").at(-1), "node tsgw/release/publish-guard.mjs");
const code = readFileSync(new URL("./publish-guard.mjs", import.meta.url), "utf8");

test("the upstream publisher never runs in the fork", () => {
  const upstream = load(readFileSync(new URL("../../.github/workflows/publish.yml", import.meta.url), "utf8"));
  assert.equal(upstream.jobs.npm.if, "github.repository == 'agegr/pi-web'");
  assert.equal(upstream.jobs.npm.needs, "check-tag");
  assert.equal(upstream.jobs.container.needs, "check-tag");
  assert.equal(upstream.jobs.container.if, undefined);
  assert.deepEqual(upstream.on.push.tags, ["v*"]);
  assert.match(workflow.jobs.build.if, /github\.repository == 'tossp\/tsgw-agent'/);
  assert.deepEqual(workflow.on.push.branches, ["tsgw"]);
  assert.equal(workflow.on.push.tags, undefined);
});

test("the alias job waits for propagation and only adds next to the published version", () => {
  const { alias } = workflow.jobs;
  assert.equal(alias.environment, "npm");
  assert.equal(alias.permissions["id-token"], "write");
  const script = alias.steps.find(item => item.env?.VERSION).run;
  const result = spawnSync("bash", ["-c", `
    sleep() { visible=true; }
    npm() {
      case "$1" in
        view) if [[ $visible == true ]]; then echo "$VERSION"; else echo 0.1.58; fi ;;
        dist-tag) echo "$visible $*" ;;
        *) exit 99 ;;
      esac
    }
    ${script}
  `], { env: { VERSION: "0.1.59", visible: "false" }, encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^true dist-tag add tsgw-agent@0\.1\.59 next /);
});

test("desktop release requires both platforms and uses the same commit and all four archives with update feeds", () => {
  const job = workflow.jobs["desktop-release"];
  assert.deepEqual(job.needs, ["build", "alias", "macos", "windows"]);
  const script = job.steps.find(item => item.env?.GH_TOKEN).run;
  for (const head of ["current", "moved"]) {
    const result = spawnSync("bash", ["-c", `
      tmp=$(mktemp -d)
      trap 'rm -rf "$tmp"' EXIT
      cd "$tmp"
      for p in macos windows; do
        for a in arm64 x64; do
          printf '{"version":"0.1.59"}' > "TSGW-Agent-$p-$a.json"
        done
      done
      unzip() { echo "check $2"; }
      gh() { if [[ $1 == api ]]; then echo "$HEAD_SHA"; else echo "$*"; fi; }
      ${script}
    `], { env: { VERSION: "0.1.59", HEAD_SHA: head, GITHUB_SHA: "current", GH_REPO: "example/example" }, encoding: "utf8" });
    if (head === "moved") {
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout, /release create/);
      continue;
    }
    assert.equal(result.status, 0, result.stderr);
    const command = result.stdout.trim().split("\n").at(-1);
    assert.match(command, /^release create v0\.1\.59 .* --target current /);
    for (const platform of ["macos", "windows"]) {
      for (const arch of ["arm64", "x64"]) {
        const file = `TSGW-Agent-${platform}-${arch}.zip`;
        const feed = `TSGW-Agent-${platform}-${arch}.json`;
        assert.ok(result.stdout.includes(`check ${file}\n`));
        assert.ok(command.includes(file));
        assert.ok(command.includes(feed));
      }
    }
  }
});

// Execute the actual CI guard with fetch mocked, without credentials, network
// access, npm commands or any publication side effects.
const scenarios = [
  { name: "first stable release after staged initialization", latest: "0.0.0-stage", ok: true },
  { name: "no package yet", packageStatus: 404, ok: true },
  { name: "no latest tag yet", ok: true },
  { name: "upgrade an older stable release", latest: "0.0.9", ok: true },
  { name: "do not downgrade an existing stable release", latest: "0.2.0", ok: false },
  { name: "reject malformed latest", latest: "unknown", ok: false },
  { name: "reject other prerelease latest", latest: "0.2.0-beta.1", ok: false },
  { name: "reject a similar but different placeholder", latest: "0.0.0-stage.2", ok: false },
  { name: "reject an existing exact version", exactStatus: 200, ok: false, reads: 1 },
  { name: "reject unauthorized exact-version lookup", exactStatus: 403, ok: false, reads: 1 },
  { name: "reject rate-limited exact-version lookup", exactStatus: 429, ok: false, reads: 1 },
  { name: "reject failed exact-version lookup", exactStatus: 503, ok: false, reads: 1 },
  { name: "reject failed package lookup", packageStatus: 503, ok: false },
  { name: "reject a failed network request", networkError: true, ok: false, reads: 1 },
  { name: "reject publishing on an independent next channel", tag: "next", latest: "0.0.9", ok: false, reads: 1 },
];

for (const scenario of scenarios) {
  test(`publish preflight: ${scenario.name}`, () => {
    const tag = scenario.tag ?? "latest";
    const version = tag === "next" ? "0.1.0-dev.4.1.g0123456789ab" : "0.1.0";
    const mock = `
      import assert from "node:assert/strict";
      const scenario = ${JSON.stringify(scenario)};
      const fixtureBase = "https://registry.npmjs.org/tsgw-agent";
      let reads = 0;
      process.on("exit", () => console.log("reads=" + reads));
      globalThis.fetch = async (url, options) => {
        reads++;
        assert.equal(options.method, undefined, "Only read-only GET requests are allowed");
        assert.equal(options.headers.Authorization, undefined);
        assert.ok(options.signal instanceof AbortSignal);
        if (scenario.networkError) throw new Error("offline test network failure");
        if (reads === 1) {
          assert.equal(url, fixtureBase + "/" + process.env.PKG_VERSION);
          return Response.json({}, { status: scenario.exactStatus ?? 404 });
        }
        assert.equal(reads, 2, "No retry or extra registry requests");
        assert.equal(url, fixtureBase);
        return Response.json({ name: "tsgw-agent", "dist-tags": { latest: scenario.latest } },
          { status: scenario.packageStatus ?? 200 });
      };
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-"], {
      input: mock + code, encoding: "utf8", timeout: 5_000,
      env: { PKG_NAME: "tsgw-agent", PKG_VERSION: version, DIST_TAG: tag },
    });
    assert.equal(result.status, scenario.ok ? 0 : 1, result.stderr);
    assert.match(result.stdout, new RegExp(`reads=${scenario.reads ?? 2}(?:\\n|$)`));
    if (!scenario.ok) assert.match(result.stderr, /::error::/);
  });
}
