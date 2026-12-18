import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";
import { verifyMirror } from "./mirror.mjs";

const workflow = load(readFileSync(new URL("../../.github/workflows/tsgw-npm.yml", import.meta.url), "utf8"));
const OFFICIAL = "https://registry.npmjs.org/tsgw-agent";
const MIRROR = "https://registry.npmmirror.com/tsgw-agent";
const SYNC = "https://registry-direct.npmmirror.com/-/package/tsgw-agent/syncs";
const version = "0.1.50";
const old = "0.1.49";
const integrity = "sha512-fixture";

function packument({ latest = version, next = version, digest = integrity } = {}) {
  return Response.json({
    "dist-tags": { latest, next },
    versions: digest ? { [version]: { dist: { integrity: digest } } } : {},
  });
}

function fixture(handlers, release = { version, tag: "latest" }) {
  const calls = [];
  const requests = [];
  const run = async () => {
    const result = await verifyMirror({ ...release, wait: async () => {}, request: async (url, options) => {
      calls.push(url);
      requests.push({ url, options });
      return handlers[url]?.();
    } });
    for (const { url, options } of requests) {
      assert.ok(handlers[url], `Unexpected request: ${url}`);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, undefined);
      if (url === SYNC) {
        assert.equal(options.method, "PUT");
        assert.equal(options.body, "{}");
      } else {
        assert.equal(options.method, undefined);
        assert.equal(options.headers["Cache-Control"], "no-cache");
      }
    }
    return result;
  };
  return { calls, run };
}

const accepted = () => Response.json({ ok: true, id: "task-1", state: "waiting" }, { status: 201 });
const stale = () => packument({ latest: old, next: old, digest: null });

test("mirror job runs only after the published package and its next alias", () => {
  const { build, publish, alias, mirror } = workflow.jobs;
  assert.deepEqual(alias.needs, ["build", "publish"]);
  assert.equal(alias.if, "needs.publish.outputs.published == 'true'");
  assert.deepEqual(mirror.needs, ["build", "alias"]);
  assert.equal(mirror.if, undefined);
  assert.deepEqual(mirror.permissions, { contents: "read" });
  assert.equal(mirror.environment, undefined);
  assert.deepEqual(mirror.env, { VERSION: "${{ needs.build.outputs.version }}", DIST_TAG: "${{ needs.build.outputs.tag }}" });
  assert.ok(mirror.steps.some((step) => step.run === "node tsgw/release/mirror.mjs"));
  assert.equal(publish.outputs.published, "${{ steps.publish.outputs.published }}");
  const publishStep = publish.steps.find((step) => step.id === "publish");
  assert.equal(publishStep.if, "steps.gate.outputs.should_publish == 'true'");
  assert.match(publishStep.run, /npm publish[\s\S]*echo "published=true" >> "\$GITHUB_OUTPUT"/);
  assert.ok(build.outputs.version && build.outputs.tag);
});

test("waits for both official tags and integrity, then verifies automatic mirror propagation without syncing", async () => {
  const responses = [() => new Response(null, { status: 404 }), () => packument({ latest: old }),
    () => packument({ next: old }), () => packument({ digest: null }), packument];
  let mirrorReads = 0;
  const f = fixture({ [OFFICIAL]: () => responses.shift()(), [MIRROR]: () => ++mirrorReads === 1 ? packument({ next: old }) : packument() });
  assert.deepEqual(await f.run(), { status: "verified", detail: "Already current" });
  assert.deepEqual(f.calls, [OFFICIAL, OFFICIAL, OFFICIAL, OFFICIAL, OFFICIAL, MIRROR, MIRROR]);
});

test("when official propagation times out, does not contact the mirror", async () => {
  const f = fixture({ [OFFICIAL]: () => packument({ next: old }) });
  assert.equal((await f.run()).status, "official-unverified");
  assert.ok(f.calls.length > 1 && f.calls.every((url) => url === OFFICIAL));
});

test("does not request sync when the official channel changes during the mirror grace period", async () => {
  let officialReads = 0;
  const f = fixture({ [OFFICIAL]: () => ++officialReads === 1 ? packument() : packument({ next: old }), [MIRROR]: stale });
  assert.equal((await f.run()).status, "official-unverified");
  assert.ok(!f.calls.includes(SYNC));
});

test("syncs a stale mirror once and waits for both tags and matching integrity", async () => {
  let mirrorReads = 0;
  const f = fixture({ [OFFICIAL]: packument, [MIRROR]: () => {
    if (++mirrorReads <= 3) return stale();
    if (mirrorReads === 4) return packument({ digest: "sha512-different" });
    if (mirrorReads === 5) return packument({ latest: old });
    return packument();
  }, [SYNC]: accepted });
  const result = await f.run();
  assert.equal(result.status, "verified");
  assert.equal(result.taskId, "task-1");
  assert.equal(f.calls.filter((url) => url === SYNC).length, 1);
  assert.equal(mirrorReads, 6);
});

for (const [reason, sync] of [
  ["accepted task", accepted],
  ["rate limit", () => new Response(null, { status: 429 })],
  ["network failure", () => { throw new TypeError("fetch failed"); }],
  ["timeout", () => { throw new DOMException("timed out", "TimeoutError"); }],
  ["rejected task", () => Response.json({ error: "rejected" })],
  ["failed task", () => Response.json({ ok: true, id: "failed", state: "error" })],
  ["invalid JSON", () => new Response("<html>unavailable</html>")],
]) {
  test(`${reason} leaves the mirror unverified while the target version is absent`, async () => {
    const f = fixture({ [OFFICIAL]: packument, [MIRROR]: stale, [SYNC]: sync });
    const result = await f.run();
    assert.equal(result.status, "mirror-unverified");
    assert.equal(result.taskId, reason === "accepted task" ? "task-1" : undefined);
    assert.equal(f.calls.filter((url) => url === SYNC).length, 1);
    assert.equal(f.calls.at(-1), MIRROR);
  });
}

test("a mirror read outage is reported without enqueuing sync", async () => {
  const f = fixture({ [OFFICIAL]: packument, [MIRROR]: () => new Response(null, { status: 503 }) });
  assert.equal((await f.run()).status, "mirror-unverified");
  assert.ok(!f.calls.includes(SYNC));
});

test("a mirror with divergent alias or digest remains unverified", async () => {
  for (const metadata of [{ latest: old }, { next: old }, { digest: "sha512-different" }]) {
    const f = fixture({ [OFFICIAL]: packument, [MIRROR]: () => packument(metadata), [SYNC]: accepted });
    assert.equal((await f.run()).status, "mirror-unverified");
  }
});

test("only the latest tag and the branch release version are accepted as input", async () => {
  for (const release of [{ version, tag: "next" }, { version: "0.1.0-dev.50.1.gf09b5b2e2eb6", tag: "latest" }]) {
    const f = fixture({}, release);
    await assert.rejects(f.run(), /Expected a 0.1.<run> release version and latest tag/);
    assert.equal(f.calls.length, 0);
  }
});
