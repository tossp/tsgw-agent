import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { startRpcSession } = await jiti.import("../../lib/rpc-manager.ts");
const { WakeupRuntime } = await jiti.import("../wakeups/runtime.ts");

test("主会话独立扩展在 agent_settled 同步查询，重载不重复响应，忽略传入的其他会话 ID", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-activity-"));
  const cwd = join(dir, "project");
  const key = Symbol.for("pi-web.wakeupRuntime");
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousRuns = globalThis.__piSubagentRuns, previousRuntime = globalThis[key];
  const runtime = new WakeupRuntime({ assertTarget: async () => {} }, async () => assert.fail("不得提交真实唤醒"));
  let wrapper;
  t.after(async () => {
    await wrapper?.shutdown();
    runtime.dispose();
    globalThis[key] = previousRuntime;
    globalThis.__piSubagentRuns = previousRuns;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;
  globalThis[key] = runtime;
  globalThis.__piSubagentRuns = new Map();
  t.mock.method(globalThis, "fetch", async () => { throw new Error("隔离测试禁止网络请求"); });
  await mkdir(cwd);
  await mkdir(join(dir, "extensions"));
  await writeFile(join(dir, "extensions/activity.ts"), `export default function(pi) {
    pi.events.on("tsgw/v1/session-input", () => pi.appendEntry("fixture:input", {}));
    pi.events.on("tsgw/v1/session-stop", () => pi.appendEntry("fixture:stop", {}));
    pi.on("agent_settled", () => {
      const answers = [];
      pi.events.emit("tsgw/v1/session-activity", { sessionId: "other", respond: snapshot => answers.push(snapshot) });
      pi.appendEntry("fixture:activity", answers);
    });
  }`);
  const faux = fauxProvider({ models: [{ id: "activity" }] });
  const create = ModelRuntime.create;
  t.mock.method(ModelRuntime, "create", async function (options) {
    const models = await create.call(this, { ...options, authPath: join(dir, "auth.json"), modelsPath: null,
      allowModelNetwork: false, refreshOnCreate: false });
    models.registerNativeProvider(faux.provider);
    return models;
  });
  const manager = SessionManager.create(cwd, join(dir, "sessions"));
  const id = manager.getSessionId();
  manager.appendModelChange(faux.provider.id, "activity");
  manager.appendMessage({ role: "user", content: "合成输入", timestamp: Date.now() });
  manager.appendMessage(fauxAssistantMessage("已收到"));
  ({ session: wrapper } = await startRpcSession(id, manager.getSessionFile()));
  await wrapper.waitUntilReady();
  const session = wrapper.inner;
  let observations = 0;
  async function check(subagentsActive, wakeupsPending) {
    assert.equal(session.model?.provider, faux.provider.id);
    faux.setResponses([fauxAssistantMessage("完成")]);
    await session.prompt("查询");
    const records = session.sessionManager.getEntries().filter(e => e.customType === "fixture:activity");
    assert.equal(records.length, ++observations);
    assert.deepEqual(records.at(-1).data, [{ subagentsActive, wakeupsPending }]);
  }
  await runtime.schedule("other", { session_id: id, message: "其他来源", after_seconds: 3600 });
  await check(false, false);
  const timer = await runtime.schedule(id, { session_id: "other", message: "跨会话", after_seconds: 3600 });
  globalThis.__piSubagentRuns.set("child", { run: { sessionId: "child", parentSessionId: id } });
  await check(true, true);
  globalThis.__piSubagentRuns.delete("child");
  await session.reload();
  await check(false, true);
  await runtime.cancel(timer.wakeupId);
  await check(false, false);
  runtime.dispose();
  await check(false, null);
  faux.setResponses([fauxAssistantMessage("已处理")]);
  const prompt = wrapper.send({ type: "prompt", message: "主会话输入" });
  assert.equal(session.sessionManager.getEntries().filter(e => e.customType === "fixture:input").length, 1);
  await prompt;
  await wrapper.send({ type: "abort" });
  assert.equal(session.sessionManager.getEntries().filter(e => e.customType === "fixture:stop").length, 1);
});

test("投递未完成时仍有待办，投递结束后不再等待", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 1) });
  const gate = Promise.withResolvers();
  const runtime = new WakeupRuntime({ assertTarget: async () => {} }, () => gate.promise);
  t.after(() => runtime.dispose());
  await runtime.schedule("source", { message: "投递中", after_seconds: 1 });
  t.mock.timers.tick(1000);
  assert.equal(runtime.list().length, 0);
  assert.equal(runtime.hasPendingFrom("source"), true);
  gate.resolve();
  await gate.promise;
  assert.equal(runtime.hasPendingFrom("source"), false);
});
