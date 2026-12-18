import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AgentSession,
  createAgentSessionFromServices,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { StreamFn } from "@earendil-works/pi-agent-core";

type Marker = (stream: StreamFn, runtime: ModelRuntime) => void;
type RuntimeStream = { runtime: ModelRuntime; mark: Marker };
// Provenance, not a guess from a session's shape: only the SDK creation below adds originals.
const runtimeStreams = new WeakMap<StreamFn, RuntimeStream>();
let markerPromise: Promise<Marker> | undefined;

const SDK_PACKAGE = "@earendil-works/pi-coding-agent";
const AUTH_CONTRACT_ERROR = "Pi SDK Agent tracing auth contract changed";

async function loadMarker(): Promise<Marker> {
  // The runtime entrypoint is inside the installed app (Next's CLI in production).
  // getPackageDir() honors PI_PACKAGE_DIR, and bundlers freeze our import.meta.url.
  const importer = pathToFileURL(process.argv[1] ?? join(process.cwd(), "package.json"));
  let sdkModule;
  try {
    const manifestPath = findPackageJSON(SDK_PACKAGE, importer);
    if (!manifestPath) throw new Error(`cannot resolve ${SDK_PACKAGE} from ${importer.href}`);
    const packageDir = realpathSync(join(manifestPath, ".."));
    const url = pathToFileURL(join(packageDir, "dist/core/agent-session.js")).href;
    // Preserve the external SDK's module instance and private WeakMap.
    sdkModule = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
  } catch (cause) {
    throw new Error(`${AUTH_CONTRACT_ERROR}: cannot load the runtime stream marker from ${SDK_PACKAGE}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  if (sdkModule.AgentSession !== AgentSession) {
    throw new Error(`${AUTH_CONTRACT_ERROR}: loaded a different AgentSession identity`);
  }
  if (typeof sdkModule.markRuntimeStreamFunction !== "function") {
    throw new Error(`${AUTH_CONTRACT_ERROR}: missing markRuntimeStreamFunction`);
  }
  return sdkModule.markRuntimeStreamFunction as Marker;
}

/** Call at the two host creation sites, before extensions bind or receive the session. */
export async function createTracingAgentSessionFromServices(
  options: Parameters<typeof createAgentSessionFromServices>[0],
): ReturnType<typeof createAgentSessionFromServices> {
  const mark = await (markerPromise ??= loadMarker());
  const runtime = options.services.modelRuntime;
  const result = await createAgentSessionFromServices(options);
  runtimeStreams.set(result.session.agent.streamFunction, { runtime, mark });
  return result;
}

/** Preserve SDK auth only for a known original (or one of our own wrappers of it). */
export function inheritRuntimeStreamAuth(original: StreamFn, wrapped: StreamFn): void {
  const source = runtimeStreams.get(original);
  if (!source) return;
  source.mark(wrapped, source.runtime);
  runtimeStreams.set(wrapped, source);
}
