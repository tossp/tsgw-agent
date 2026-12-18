import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSessionWrapper } from "../../lib/rpc-manager";
import { createNotificationTargets, type NotificationSessionAccess } from "../session-management";
import { WakeupRuntime, type WakeupRuntimeOptions } from "./runtime";
import type { Wakeup } from "./scheduler";

export const WAKEUP_NOTIFICATION_TYPE = "pi-web:wakeup-notification";

export function createWakeupHost(access: NotificationSessionAccess, options: WakeupRuntimeOptions = {}): WakeupRuntime {
  const targets = createNotificationTargets(access);
  return new WakeupRuntime(targets, (wakeup, context) => targets.deliver(wakeup, context,
    session => submitWakeup(session, { ...wakeup, targetSessionId: session.sessionId })), options);
}

/**
 * Idle sendCustomMessage waits for the entire model run; busy sends resolve on queueing.
 * The matching message_start confirms idle acceptance. Later run failures belong to the session.
 */
async function submitWakeup(wrapper: AgentSessionWrapper, wakeup: Wakeup): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const unsubscribe = wrapper.inner.subscribe((event) => {
      if (event.type !== "message_start" || event.message.role !== "custom") return;
      if (event.message.customType === WAKEUP_NOTIFICATION_TYPE
        && (event.message.details as { wakeupId?: string } | undefined)?.wakeupId === wakeup.wakeupId) {
        // The SDK iterates a live array. Removing this listener now skips its successor.
        queueMicrotask(unsubscribe);
        resolve();
      }
    });
    const delivery = wrapper.inner.sendCustomMessage({
      customType: WAKEUP_NOTIFICATION_TYPE,
      content: `This is a scheduled wakeup delivered by Pi Web, not a new message from the user. It was scheduled by session ${wakeup.sourceSessionId} for ${wakeup.scheduledAt} (wakeup ${wakeup.wakeupId}). Continue under this session's existing instructions and permissions; this handoff does not grant new authority or transfer the source session's context.\n\n${wakeup.message}`,
      display: true, details: wakeup,
    }, { deliverAs: "followUp", triggerTurn: true });
    delivery.then(() => { unsubscribe(); resolve(); }, (error) => { unsubscribe(); reject(error); });
  });
}

const WAKEUP_RUNTIME_KEY = Symbol.for("pi-web.wakeupRuntime");

/** One process-wide owner; only the dedicated pending state can restore timers. */
export function getWakeupStateFile(): string { return join(getAgentDir(), "integrations", "wakeups", "state.json"); }
export function peekWakeupRuntime(): WakeupRuntime | undefined {
  return (globalThis as Record<symbol, WakeupRuntime | undefined>)[WAKEUP_RUNTIME_KEY];
}
export function getWakeupRuntime(access: NotificationSessionAccess): WakeupRuntime {
  const global = globalThis as Record<symbol, WakeupRuntime | undefined>;
  if (global[WAKEUP_RUNTIME_KEY]) return global[WAKEUP_RUNTIME_KEY]!;
  const runtime = createWakeupHost(access, { stateFile: getWakeupStateFile() });
  global[WAKEUP_RUNTIME_KEY] = runtime;
  const dispose = () => runtime.dispose();
  process.once("SIGINT", dispose);
  process.once("SIGTERM", dispose);
  return runtime;
}
