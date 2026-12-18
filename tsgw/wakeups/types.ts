import type { Wakeup } from "./scheduler";

export type WakeupStatus = "pending" | "dispatching" | "submitted" | "run_aborted" | "delivery_failed" | "cancelled" | "unknown" | "closed";
export interface WakeupTask extends Wakeup {
  cwd?: string;
  status: WakeupStatus;
  updatedAt: string;
  dispatchingAt?: string;
  submittedAt?: string;
  cancelledAt?: string;
  closedAt?: string;
  closeReason?: string;
  recoveredAt?: string;
  error?: string;
  unsaved?: boolean;
}

export interface WakeupHealth {
  state: "ready" | "starting" | "read_only" | "paused" | "storage_error";
  isOwner: boolean;
  reason?: string;
}

export interface WakeupQuery {
  wakeup_id?: string;
  session_id?: string;
  source_session_id?: string;
  target_session_id?: string;
  cwd?: string;
  status?: WakeupStatus;
  armed?: boolean;
  limit?: number;
  cursor?: string;
}

export type WakeupQueryItem = Omit<WakeupTask, "message"> & {
  summary: string;
  message?: string;
  armed: boolean;
};
export interface WakeupQueryResult {
  items: WakeupQueryItem[];
  nextCursor: string | null;
  health: WakeupHealth;
}

export interface WakeupDiagnostic { code: string; message: string }
export type WakeupResult = Wakeup & { diagnostics?: WakeupDiagnostic[] };
