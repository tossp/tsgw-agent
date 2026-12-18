import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack");
const exec = promisify(execFile);
const projectDir = fileURLToPath(new URL("../../", import.meta.url));

test("production bundle locates the same SDK after relocation, independent of the build path and cwd", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tsgw-sdk-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceDir = join(root, "build-source");
  const outputDir = join(root, "build-output");
  const installedDir = join(root, "installed");
  const unrelatedCwd = join(root, "unrelated-cwd");
  await mkdir(sourceDir);
  await mkdir(unrelatedCwd);
  const entry = join(sourceDir, "sdk-runtime.mjs");
  const source = await readFile(new URL("./sdk-runtime.ts", import.meta.url), "utf8");
  await writeFile(entry, ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText);

  // Use the production bundler shipped with Next, with the SDK external just as in next.config.ts.
  const compiler = webpack({
    mode: "production",
    // Next supplies its own minimizer; this regression exercises module resolution, not minification.
    optimization: { minimize: false },
    target: "node22",
    entry,
    experiments: { outputModule: true },
    externalsType: "module",
    externals: { "@earendil-works/pi-coding-agent": "@earendil-works/pi-coding-agent" },
    output: { path: outputDir, filename: "sdk-runtime.mjs", library: { type: "module" } },
  });
  await new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close((closeError) => {
        if (error || closeError) return reject(error ?? closeError);
        if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
        resolve();
      });
    });
  });
  await rename(outputDir, installedDir);
  await rm(sourceDir, { recursive: true });
  // Keep the real dependency copy, not fake SDK exports or a bundled second module instance.
  await symlink(join(projectDir, "node_modules"), join(installedDir, "node_modules"), "junction");
  const runner = join(installedDir, "check.mjs");
  await writeFile(runner, `
import assert from "node:assert/strict";
globalThis.fetch = () => { throw new Error("Network is forbidden in the relocated SDK regression"); };
const { AgentSession, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } =
  await import("@earendil-works/pi-coding-agent");
const { InMemoryCredentialStore, fauxProvider, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
const { createTracingAgentSessionFromServices, inheritRuntimeStreamAuth } = await import("./sdk-runtime.mjs");
const faux = fauxProvider({ tokensPerSecond: 0 });
const credentials = new InMemoryCredentialStore();
await credentials.modify(faux.provider.id, async () => ({
  type: "oauth", access: "local-token", refresh: "local-refresh", expires: Date.now() + 3_600_000,
}));
const runtime = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
runtime.registerNativeProvider({
  ...faux.provider,
  auth: { oauth: {
    name: "Local OAuth", login: async () => { throw new Error("No login in tests"); },
    refresh: async () => { throw new Error("No refresh in tests"); },
    toAuth: async (credential) => ({ apiKey: credential.access }),
  } },
});
const cwd = process.cwd();
const services = await createAgentSessionServices({
  cwd, agentDir: cwd, modelRuntime: runtime,
  settingsManager: SettingsManager.inMemory({
    compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 }, retry: { enabled: false },
  }),
  resourceLoaderOptions: {
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  },
});
const { session } = await createTracingAgentSessionFromServices({
  services, model: faux.getModel(), sessionManager: SessionManager.inMemory(cwd), tools: [],
});
try {
  assert.ok(session instanceof AgentSession, "the bundle must use the external SDK's own AgentSession");
  const original = session.agent.streamFunction;
  const wrapped = (...args) => original(...args);
  inheritRuntimeStreamAuth(original, wrapped);
  session.agent.streamFunction = wrapped;
  let authCalls = 0;
  const streamOptions = [];
  const getAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = (...args) => { authCalls++; return getAuth(...args); };
  const streamSimple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => {
    streamOptions.push(options);
    return streamSimple(model, context, options);
  };
  faux.setResponses([fauxAssistantMessage("relocated bundle works")]);
  await session.prompt("local regression " + "context ".repeat(30));
  const reply = session.messages.find((message) => message.role === "assistant");
  assert.equal(reply.stopReason, "stop");
  assert.ok(reply.content.some((block) => block.type === "text" && block.text.includes("relocated bundle works")));
  faux.setResponses([fauxAssistantMessage("second answer")]);
  await session.prompt("second question");
  faux.setResponses(Array.from({ length: 3 }, () => fauxAssistantMessage("relocated summary")));
  const compacted = await session.compact();
  assert.match(compacted.summary, /relocated summary/);
  assert.ok(streamOptions.some((options) => options.sessionId !== session.sessionId));
  assert.equal(authCalls, streamOptions.length, "the actual SDK marker avoids a second auth pass");
  assert.ok(streamOptions.every((options) => options.apiKey === undefined));
  console.log("RELOCATED_SDK_OK");
} finally {
  session.dispose();
}
`);
  const env = { ...process.env, HOME: unrelatedCwd, PI_CODING_AGENT_DIR: unrelatedCwd };
  delete env.PI_PACKAGE_DIR;
  const assetDir = join(root, "sdk-assets");
  await mkdir(assetDir);
  for (const [name, overrides] of [
    ["default environment", {}],
    ["PI_PACKAGE_DIR points to assets without SDK modules", { PI_PACKAGE_DIR: assetDir }],
  ]) {
    await t.test(name, async () => {
      const result = await exec(process.execPath, [runner], {
        cwd: unrelatedCwd, env: { ...env, ...overrides }, timeout: 30_000,
      });
      assert.match(result.stdout, /RELOCATED_SDK_OK/);
    });
  }

  // Give the runtime entrypoint an incompatible installed SDK while the bundle's
  // external still resolves the real one. Each child gets a fresh marker cache.
  const sdkEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
  for (const [name, source, reason] of [
    ["missing runtime module", undefined, "cannot load the runtime stream marker"],
    ["missing runtime marker", `export { AgentSession } from ${JSON.stringify(sdkEntry)};`, "missing markRuntimeStreamFunction"],
    ["different AgentSession identity", "export class AgentSession {}\nexport function markRuntimeStreamFunction() {}", "different AgentSession identity"],
  ]) {
    await t.test(`relocated bundle rejects ${name}`, async () => {
      const guardDir = join(root, name.replaceAll(" ", "-"));
      const incompatibleDir = join(guardDir, "node_modules/@earendil-works/pi-coding-agent");
      await mkdir(join(incompatibleDir, "dist/core"), { recursive: true });
      await writeFile(join(incompatibleDir, "package.json"), JSON.stringify({ type: "module" }));
      if (source !== undefined) await writeFile(join(incompatibleDir, "dist/core/agent-session.js"), source);
      const guardRunner = join(guardDir, "check-guard.mjs");
      await writeFile(guardRunner, `
import assert from "node:assert/strict";
const { createTracingAgentSessionFromServices } = await import("../installed/sdk-runtime.mjs");
await assert.rejects(createTracingAgentSessionFromServices({}),
  (error) => error.message.includes("Pi SDK Agent tracing auth contract changed") && error.message.includes(${JSON.stringify(reason)}));
console.log("SDK_GUARD_OK");
`);
      const rejected = await exec(process.execPath, [guardRunner], {
        cwd: unrelatedCwd, env, timeout: 30_000,
      });
      assert.match(rejected.stdout, /SDK_GUARD_OK/);
    });
  }
});
