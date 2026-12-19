import type { EventBus } from "@earendil-works/pi-coding-agent";

export const SESSION_ACTIVITY_CHANNEL = "tsgw/v1/session-activity";

export interface SessionActivity {
  subagentsActive: boolean;
  wakeupsPending: boolean | null;
}

/** 由宿主绑定当前会话，不接受请求方指定的会话或任务 ID。 */
export function registerSessionActivity(bus: EventBus, read: () => SessionActivity) {
  return bus.on(SESSION_ACTIVITY_CHANNEL, (request) => {
    if (typeof request !== "object" || !request || !("respond" in request) || typeof request.respond !== "function") return;
    request.respond(read());
  });
}
