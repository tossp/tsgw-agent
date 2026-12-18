import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { WakeupRuntime } = await jiti.import("./runtime.ts");
const { WakeupStore } = await jiti.import("./store.ts");
const { writePrivateFileAtomicSync } = await jiti.import("../../lib/atomic-file.ts");
const flush = () => new Promise(resolve => setImmediate(resolve));

// Real state files and runtime transitions; ownership is injected to control loss
// precisely. The ownership suite separately exercises proper-lockfile processes.
function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 10, 15) });
  t.mock.method(console, "error", () => {});
  const directory = mkdtempSync(join(tmpdir(), "wakeup-runtime-state-"));
  const stateFile = join(directory, "state.json");
  const audit = [], calls = [], runtimes = [];
  let failWrite = false, targetExists = true, lost;
  const stateStore = new WakeupStore(stateFile, { write(file, contents) {
    if (failWrite) throw new Error("injected state write failure");
    writePrivateFileAtomicSync(file, contents);
  } });
  const sessions = {
    async assertTarget() {
      if (!targetExists) throw new Error("target deleted");
      return { cwd: "/isolated/project" };
    },
    async append(value) {
      if (options.failAudit) throw new Error("injected audit failure");
      audit.push(value);
    },
    async read() { return []; },
    ...(options.create ? { create: options.create } : {}),
  };
  const restart = () => {
    runtimes.at(-1)?.dispose();
    const runtime = new WakeupRuntime(sessions, async (task, context) => {
      if (!targetExists) throw new Error("target deleted");
      calls.push(task);
      if (options.deliver) await options.deliver(task, context, runtime);
    }, {
      stateFile, store: stateStore,
      async acquireOwnership(_directory, onLost) {
        let owner = true;
        lost = () => { owner = false; onLost(new Error("ownership lost")); };
        return { isOwner: () => owner, async release() { owner = false; } };
      },
    });
    runtimes.push(runtime);
    return runtime;
  };
  t.after(() => { for (const runtime of runtimes) runtime.dispose(); rmSync(directory, { recursive: true, force: true }); });
  return {
    stateFile, stateStore, restart, calls, audit, lose: () => lost(),
    failWrites: () => { failWrite = true; }, deleteTarget: () => { targetExists = false; },
    get runtime() { return runtimes.at(-1); },
    schedule: input => runtimes.at(-1).schedule("source", { after_seconds: 60, message: "handoff", ...input }),
    tick: async milliseconds => { t.mock.timers.tick(milliseconds); await flush(); },
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
  };
}

test("pending state survives restart and an overdue task is submitted only once", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  assert.equal(f.state().tasks[0].status, "pending");
  f.runtime.dispose();
  await f.tick(120_000);
  assert.equal(f.calls.length, 0);
  await f.restart().ready();
  await f.tick(0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].wakeupId, task.wakeupId);
  assert.deepEqual(f.state().tasks, []);
  assert.deepEqual(f.audit.map(item => item.event), ["created", "submitted"]);
  await f.restart().ready();
  await f.tick(120_000);
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await f.runtime.query({ wakeup_id: task.wakeupId })).items, []);
});

test("cancel is durable and cancelled state never restores a timer", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  await f.runtime.cancel(task.wakeupId);
  await f.restart().ready();
  await f.tick(120_000);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.state().tasks, []);
  assert.deepEqual(f.runtime.list(), []);
});

test("a target deleted before a restored pending task fires stays deleted", async t => {
  const f = fixture(t);
  f.restart();
  await f.schedule();
  f.deleteTarget();
  await f.restart().ready();
  await f.tick(60_000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.state().tasks[0].status, "delivery_failed");
  assert.equal(f.audit.at(-1).event, "failed");
  await f.restart().ready();
  await f.tick(60_000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.state().tasks[0].status, "delivery_failed");
});

test("dispatching is saved before host delivery and a crash never replays it", async t => {
  let accepted = 0;
  const f = fixture(t, { deliver: async (_task, context) => {
    assert.equal(f.state().tasks[0].status, "dispatching");
    f.runtime.dispose();
    context.assertCanSubmit();
    accepted++;
  } });
  f.restart();
  await f.schedule();
  await f.tick(60_000);
  assert.equal(accepted, 0);
  await f.restart().ready();
  await f.tick(60_000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.state().tasks[0].status, "unknown");
});

test("state write failure before creation returns no schedule and arms no timer", async t => {
  const f = fixture(t);
  f.restart();
  await f.runtime.ready();
  f.failWrites();
  await assert.rejects(f.schedule(), /state write failure/);
  assert.equal(existsSync(f.stateFile), false);
  const query = await f.runtime.query();
  assert.equal(query.health.state, "storage_error");
  assert.deepEqual(f.runtime.list(), []);
  await f.tick(120_000);
  assert.equal(f.calls.length, 0);
});

test("failure to save dispatching pauses all timers and shows pending as unarmed", async t => {
  const f = fixture(t);
  f.restart();
  await f.schedule();
  await f.schedule({ after_seconds: 120 });
  f.failWrites();
  await f.tick(60_000);
  const query = await f.runtime.query();
  assert.equal(query.health.state, "storage_error");
  assert.ok(query.items.every(item => item.status === "pending" && !item.armed));
  assert.deepEqual(f.runtime.list(), []);
  await f.tick(120_000);
  assert.equal(f.calls.length, 0);
  assert.ok(f.state().tasks.every(item => item.status === "pending"));
});

test("accepted delivery whose state write fails stays accepted in memory, never delivery_failed", async t => {
  let accepted = 0;
  const f = fixture(t, { deliver: async () => { accepted++; f.failWrites(); } });
  f.restart();
  const task = await f.schedule();
  await f.tick(60_000);
  const query = await f.runtime.query({ wakeup_id: task.wakeupId });
  assert.equal(query.health.state, "storage_error");
  assert.equal(query.items[0].status, "submitted");
  assert.equal(query.items[0].unsaved, true);
  assert.equal(f.state().tasks[0].status, "dispatching");
  assert.equal(f.audit.some(event => event.event === "failed"), false);
  await f.tick(120_000);
  assert.equal(accepted, 1);
});

test("failed cancellation save leaves durable pending but pauses its timer", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  f.failWrites();
  await assert.rejects(f.runtime.cancel(task.wakeupId), error => error.details.cancellationConfirmed === false);
  const query = await f.runtime.query({ wakeup_id: task.wakeupId });
  assert.equal(query.items[0].status, "pending");
  assert.equal(query.items[0].armed, false);
  assert.equal(query.health.state, "storage_error");
  assert.equal(f.state().tasks[0].status, "pending");
});

test("audit failures do not undo a durable schedule or cancellation", async t => {
  const f = fixture(t, { failAudit: true });
  f.restart();
  const task = await f.schedule();
  assert.equal(task.diagnostics[0].code, "wakeup_audit_not_saved");
  const cancelled = await f.runtime.cancel(task.wakeupId);
  assert.equal(cancelled.diagnostics[0].code, "wakeup_audit_not_saved");
  assert.deepEqual(f.state().tasks, []);
  assert.equal((await f.runtime.query()).health.state, "ready");
});

test("accepted deliveries leave no active work or later Stop audit, even in a burst", async t => {
  const f = fixture(t);
  f.restart();
  for (let i = 0; i < 84; i++) await f.schedule();
  await f.tick(60_000);
  f.runtime.stopSession("source");
  assert.equal(f.calls.length, 84);
  assert.deepEqual(f.state().tasks, []);
  assert.deepEqual((await f.runtime.query()).items, []);
  assert.equal(f.audit.length, 168);
  assert.equal(f.audit.filter(item => item.event === "submitted").length, 84);
});

test("ownership loss after preparation blocks the unsent host operation", async t => {
  let release, entered = false, submitted = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { deliver: async (_task, context) => {
    entered = true;
    await gate;
    context.assertCanSubmit();
    submitted++;
  } });
  f.restart();
  const task = await f.schedule();
  await f.tick(60_000);
  assert.equal(entered, true);
  f.lose();
  release();
  await flush();
  assert.equal(submitted, 0);
  const query = await f.runtime.query({ wakeup_id: task.wakeupId });
  assert.equal(query.health.state, "paused");
  assert.equal(query.health.isOwner, false);
  assert.equal(query.items[0].status, "unknown");
  assert.equal(query.items[0].unsaved, true);
  assert.equal(f.state().tasks[0].status, "dispatching");
});

test("new session created before failed scheduling is returned as partial effect", async t => {
  let created = 0;
  const f = fixture(t, { create: async () => { created++; return { sessionId: "new-target", cwd: "/isolated/new-project" }; } });
  f.restart();
  await f.runtime.ready();
  f.failWrites();
  await assert.rejects(f.schedule({ cwd: "/isolated/new-project", title: "Later" }), error => {
    assert.equal(error.details.code, "session_created_wakeup_not_scheduled");
    assert.equal(error.details.targetSessionId, "new-target");
    assert.equal(error.details.scheduled, false);
    return true;
  });
  assert.equal(created, 1);
  assert.deepEqual(f.runtime.list(), []);
});

test("queries remain available while scheduler initialization waits for ownership", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const starting = new WakeupRuntime({}, async () => assert.fail("must not deliver"), {
    stateFile: f.stateFile,
    async acquireOwnership() { await gate; return { isOwner: () => true, async release() {} }; },
  });
  t.after(() => { release(); starting.dispose(); });
  const result = await Promise.race([starting.query({ wakeup_id: task.wakeupId }), flush().then(() => null)]);
  assert.ok(result, "query must not block on scheduler ownership acquisition");
  assert.equal(result.health.state, "starting");
  assert.equal(result.items[0].wakeupId, task.wakeupId);
  assert.equal(result.items[0].armed, false);
  release();
  await starting.ready();
});

async function interruptedDispatch(f) {
  f.restart();
  const task = await f.schedule();
  f.stateStore.save([{ ...f.state().tasks[0], status: "dispatching" }]);
  await f.restart().ready();
  return task;
}

test("closing investigated uncertainty automatically clears the record and preserves audit across restart", async t => {
  const f = fixture(t);
  const task = await interruptedDispatch(f);
  const at = new Date().toISOString();
  const reason = "Checked target response; remaining work handled separately";
  const closed = await f.runtime.close(task.wakeupId, `  ${reason}  `);
  assert.deepEqual(closed, { wakeupId: task.wakeupId, status: "closed", closedAt: at, closeReason: reason });
  f.runtime.stopSession(task.targetSessionId);
  assert.deepEqual((await f.runtime.query({ wakeup_id: task.wakeupId, status: "closed" })).items, []);
  const item = f.audit.at(-1);
  assert.match(item.error, /restarted after dispatch/);
  assert.equal(item.event, "closed");
  assert.equal(item.closeReason, reason);
  await f.restart().ready();
  await f.tick(60_000);
  assert.deepEqual((await f.runtime.query({ wakeup_id: task.wakeupId })).items, []);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.runtime.list(), []);
  assert.equal(f.audit.at(-1), item);
});

test("close rejects missing IDs, blank reasons and non-unknown states without modifying disk", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  const before = readFileSync(f.stateFile, "utf8");
  await assert.rejects(f.runtime.close("missing", "checked"), error => error.details.code === "wakeup_not_found");
  await assert.rejects(f.runtime.close(task.wakeupId, "  "), /non-empty reason/);
  await assert.rejects(f.runtime.close(task.wakeupId, "checked"), error => error.details.code === "wakeup_not_closable");
  assert.equal(readFileSync(f.stateFile, "utf8"), before);
  await f.tick(60_000);
  await assert.rejects(f.runtime.close(task.wakeupId, "checked"), error => error.details.code === "wakeup_not_found");
});

test("failed close persistence retains unknown state and pauses scheduling", async t => {
  const f = fixture(t);
  const task = await interruptedDispatch(f);
  const before = readFileSync(f.stateFile, "utf8");
  f.failWrites();
  await assert.rejects(f.runtime.close(task.wakeupId, "checked"), /injected state write failure/);
  const query = await f.runtime.query({ wakeup_id: task.wakeupId });
  assert.equal(query.health.state, "storage_error");
  assert.equal(query.items[0].status, "unknown");
  assert.equal(query.items[0].closedAt, undefined);
  assert.equal(readFileSync(f.stateFile, "utf8"), before);
});

test("close retains its durable result when the audit mirror fails", async t => {
  const f = fixture(t, { failAudit: true });
  const task = await interruptedDispatch(f);
  const result = await f.runtime.close(task.wakeupId, "verified despite unavailable audit");
  assert.equal(result.status, "closed");
  assert.equal(result.diagnostics[0].code, "wakeup_audit_not_saved");
  await f.restart().ready();
  assert.deepEqual((await f.runtime.query({ wakeup_id: task.wakeupId })).items, []);
});

test("read-only instance can inspect durable tasks but refuses scheduling and cancellation", async t => {
  const f = fixture(t);
  f.restart();
  const task = await f.schedule();
  const readOnly = new WakeupRuntime({}, async () => assert.fail("must not deliver"), {
    stateFile: f.stateFile,
    async acquireOwnership() { throw Object.assign(new Error("another owner"), { code: "ELOCKED" }); },
  });
  t.after(() => readOnly.dispose());
  await readOnly.ready();
  const result = await readOnly.query({ wakeup_id: task.wakeupId });
  assert.equal(result.health.state, "read_only");
  assert.equal(result.items[0].status, "pending");
  assert.equal(result.items[0].armed, false);
  await assert.rejects(readOnly.schedule("source", { after_seconds: 1, message: "task" }), /another owner/);
  await assert.rejects(readOnly.cancel(task.wakeupId), /another owner/);
  await assert.rejects(readOnly.close(task.wakeupId, "checked"), /another owner/);
  assert.throws(() => readOnly.clear(task.wakeupId), /another owner/);
});
