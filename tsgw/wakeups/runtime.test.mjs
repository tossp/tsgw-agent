import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { WakeupRuntime } = await createJiti(import.meta.url).import("./runtime.ts");

function fixture(t) {
  const calls = [];
  const runtime = new WakeupRuntime({
    async assertTarget(id) { calls.push(id); if (id === "missing") throw new Error("Session not found"); },
  }, async () => assert.fail("must not deliver"));
  t.after(() => runtime.dispose());
  return { runtime, calls };
}

test("schedule normalizes time and UUIDv7 and defaults target to source", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 9, 30) });
  const { runtime } = fixture(t);
  const wakeup = await runtime.schedule("source", { after_seconds: 60, message: "  continue task  " });
  assert.match(wakeup.wakeupId, /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.equal(wakeup.sourceSessionId, "source");
  assert.equal(wakeup.targetSessionId, "source");
  assert.equal(wakeup.scheduledAt, "2026-10-30T00:01:00.000Z");
  assert.equal(wakeup.message, "continue task");
  assert.deepEqual(runtime.list(), [wakeup]);
  const explicit = await runtime.schedule("source", { session_id: "target", at: "2026-10-31T09:00:00+08:00", message: "handoff" });
  assert.equal(explicit.scheduledAt, "2026-10-31T01:00:00.000Z");
  assert.equal(explicit.targetSessionId, "target");
});

test("invalid input fails before writing, target lookup or scheduling", async (t) => {
  const { runtime, calls } = fixture(t);
  for (const input of [
    {}, { after_seconds: 1, at: "2099-01-01T00:00:00Z" },
    { after_seconds: 0 }, { after_seconds: -1 }, { after_seconds: NaN }, { after_seconds: Infinity },
    { after_seconds: Number.MAX_VALUE }, { after_seconds: 0.00001 },
    { at: "2099-01-01T00:00:00" }, { at: "2000-01-01T00:00:00Z" },
    { at: "2099-02-30T00:00:00Z" }, { at: "2099-01-01T24:00:00Z" },
    { at: "2099-13-01T00:00:00Z" }, { at: "2099-01-01T00:00:00+99:00" },
    { after_seconds: 1, message: "  " }, { after_seconds: 1, session_id: " " },
    { after_seconds: 1, session_id: "a", cwd: "/project" }, { after_seconds: 1, title: "no project" },
  ]) await assert.rejects(runtime.schedule("source", { message: "task", ...input }));
  assert.equal(calls.length, 0);
  assert.deepEqual(runtime.list(), []);
});

test("missing targets never arm a timer", async (t) => {
  const missing = fixture(t);
  await assert.rejects(missing.runtime.schedule("source", { session_id: "missing", after_seconds: 60, message: "task" }), /not found/);
  assert.deepEqual(missing.runtime.list(), []);
});

test("cancel removes the live timer and cannot run twice", async (t) => {
  const { runtime } = fixture(t);
  const wakeup = await runtime.schedule("source", { after_seconds: 60, message: "task" });
  assert.deepEqual(await runtime.cancel(wakeup.wakeupId), wakeup);
  assert.deepEqual(runtime.list(), []);
  await assert.rejects(runtime.cancel(wakeup.wakeupId), /not pending/);
});
