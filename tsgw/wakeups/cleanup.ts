import type { WakeupTask } from "./types";

/** Interrupted runs from older versions remain available for manual review. */
export function canClearWakeup(task: Pick<WakeupTask, "status" | "unsaved">): boolean {
  return canAutoClearWakeup(task) || (!task.unsaved && (task.status === "run_aborted" || task.status === "delivery_failed"));
}

/** Normal completion, cancellation and investigated closure need no acknowledgement. */
export function canAutoClearWakeup(task: Pick<WakeupTask, "status" | "unsaved">): boolean {
  return !task.unsaved && (task.status === "submitted" || task.status === "cancelled" || task.status === "closed");
}
