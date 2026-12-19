import { dirname } from "node:path";
import { uuidv7 } from "@earendil-works/pi-ai";
import { WakeupScheduler, type Wakeup } from "./scheduler";
import { WakeupStore } from "./store";
import { acquireWakeupOwnership } from "./ownership";
import { projectWakeups, validateWakeupQuery } from "./query";
import { canAutoClearWakeup, canClearWakeup } from "./cleanup";
import type { WakeupHealth, WakeupQuery, WakeupTask } from "./types";

export interface WakeupTargets {
  assertTarget(sessionId: string): Promise<void | { cwd: string }>;
  projectDirectory(cwd: string): string;
}
export interface ScheduleWakeupInput {
  session_id?: string;
  cwd?: string;
  title?: string;
  after_seconds?: number;
  at?: string;
  message: string;
}
export interface WakeupDeliveryContext {
  signal: AbortSignal;
  assertCanSubmit(): void;
  bindSession(sessionId: string): void;
}
export interface WakeupRuntimeOptions {
  stateFile?: string;
  store?: WakeupStore;
  acquireOwnership?: typeof acquireWakeupOwnership;
}
export class WakeupOperationError extends Error {
  constructor(message: string, readonly details: { code: string; cancellationConfirmed?: false }) {
    super(message);
  }
}

export class WakeupRuntime {
  private readonly scheduler: WakeupScheduler;
  private readonly store?: WakeupStore;
  private readonly stateDirectory?: string;
  private tasks = new Map<string, WakeupTask>();
  private readonly unsaved = new Map<string, WakeupTask>();
  private readonly submissions = new Map<string, { target?: string; controller: AbortController }>();
  private health: WakeupHealth;
  private owner?: Awaited<ReturnType<typeof acquireWakeupOwnership>>;
  private readonly initialized: Promise<void>;
  private disposed = false;

  constructor(private readonly sessions: WakeupTargets, deliver: (wakeup: Wakeup, context: WakeupDeliveryContext) => Promise<void>, options: WakeupRuntimeOptions = {}) {
    this.store = options.store ?? (options.stateFile ? new WakeupStore(options.stateFile) : undefined);
    if (this.store && !options.stateFile) throw new Error("stateFile is required with a persistent wakeup store");
    this.stateDirectory = options.stateFile ? dirname(options.stateFile) : undefined;
    this.health = { state: this.store ? "starting" : "ready", isOwner: !this.store };
    this.scheduler = new WakeupScheduler(wakeup => this.fire(wakeup, deliver));
    this.initialized = this.store
      ? this.restore(options.acquireOwnership ?? acquireWakeupOwnership)
      : Promise.resolve();
  }

  ready(): Promise<void> { return this.initialized; }

  async schedule(sourceSessionId: string, input: ScheduleWakeupInput): Promise<Wakeup> {
    const now = Date.now();
    const scheduledAt = wakeupTime(input, now);
    const message = input.message.trim();
    if (!message) throw new Error("Wakeup message must not be empty");
    if (input.cwd !== undefined && input.session_id !== undefined) throw new Error("cwd and session_id are mutually exclusive");
    if (input.title !== undefined && (!input.cwd || !input.title.trim())) throw new Error("title requires cwd and must not be empty");
    const targetId = input.session_id === undefined ? sourceSessionId : input.session_id.trim();
    if (!targetId || (input.cwd !== undefined && !input.cwd.trim())) throw new Error("Target must not be empty");
    await this.ready();
    this.assertWritable();
    const wakeup: Wakeup = { wakeupId: uuidv7(), sourceSessionId, createdAt: new Date(now).toISOString(), scheduledAt, message };
    if (input.cwd !== undefined) {
      wakeup.newSession = true;
      wakeup.cwd = this.sessions.projectDirectory(input.cwd);
      if (input.title) wakeup.title = input.title.trim();
    } else {
      const target = await this.sessions.assertTarget(targetId);
      wakeup.targetSessionId = targetId;
      if (target) wakeup.cwd = target.cwd;
    }
    this.save({ ...wakeup, status: "pending", updatedAt: new Date().toISOString() });
    this.scheduler.add(wakeup);
    return wakeup;
  }

  list(): Wakeup[] { return this.scheduler.list(); }

  /** 只读当前调度实例。投递期间计时器已移除，仍须按任务状态判断。 */
  hasPendingFrom(sessionId: string): boolean | null {
    if (this.health.state !== "ready" || !this.isOwner()) return null;
    for (const task of this.tasks.values()) {
      if (task.sourceSessionId === sessionId && (task.status === "pending" || task.status === "dispatching")) return true;
    }
    return false;
  }

  async cancel(wakeupId: string): Promise<Wakeup> {
    await this.ready();
    this.assertWritable();
    const task = this.tasks.get(wakeupId);
    if (!task || task.status !== "pending" || !this.scheduler.has(wakeupId)) throw new Error("Wakeup is not pending in this server process");
    try {
      this.save({ ...task, status: "cancelled", cancelledAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    } catch (error) {
      throw new WakeupOperationError(errorText(error), { code: "wakeup_cancel_not_saved", cancellationConfirmed: false });
    }
    const wakeup = this.scheduler.cancel(wakeupId)!;
    this.clearEnded(wakeupId);
    return wakeup;
  }

  async close(wakeupId: string, reason: string) {
    const closeReason = reason.trim();
    if (!closeReason) throw new Error("Closing a wakeup requires a non-empty reason");
    await this.ready();
    this.assertWritable();
    const task = this.unsaved.get(wakeupId) ?? this.tasks.get(wakeupId);
    if (!task) throw new WakeupOperationError("Wakeup not found", { code: "wakeup_not_found" });
    if (task.status !== "unknown" || task.unsaved || this.submissions.has(wakeupId)) {
      throw new WakeupOperationError("Only saved unknown wakeups with no active submission can be closed", { code: "wakeup_not_closable" });
    }
    const closedAt = new Date().toISOString();
    this.save({ ...task, status: "closed", closedAt, closeReason, updatedAt: closedAt });
    this.clearEnded(wakeupId);
    return { wakeupId, status: "closed" as const, closedAt, closeReason };
  }

  clear(wakeupId: string): { wakeupId: string } {
    this.assertWritable();
    const task = this.unsaved.get(wakeupId) ?? this.tasks.get(wakeupId);
    if (!task) throw new WakeupOperationError("Wakeup not found", { code: "wakeup_not_found" });
    if (!canClearWakeup(task) || this.submissions.has(wakeupId)) {
      throw new WakeupOperationError("Wakeup is not ready to be cleared", { code: "wakeup_not_clearable" });
    }
    const next = new Map(this.tasks);
    next.delete(wakeupId);
    this.saveTasks(next);
    return { wakeupId };
  }

  async query(input: WakeupQuery = {}) {
    validateWakeupQuery(input);
    // Read-only inspection must stay available while another process holds the lock.
    if (!this.store) await this.ready();
    let tasks = [...this.tasks.values()];
    if (this.store) {
      try { tasks = this.store.read(); }
      catch (error) {
        this.pause("storage_error", errorText(error));
      }
    }
    const merged = new Map(tasks.map(task => [task.wakeupId, task]));
    for (const [id, task] of this.unsaved) merged.set(id, task);
    return projectWakeups([...merged.values()], input, this.health, new Set(this.list().map(task => task.wakeupId)));
  }

  stopSession(sessionId: string): void {
    for (const submission of this.submissions.values()) if (submission.target === sessionId) submission.controller.abort(new Error("Wakeup preparation stopped"));
  }

  dispose(): void {
    this.disposed = true;
    this.pause("paused", "Wakeup runtime closed");
    if (this.owner) void this.owner.release().catch(error => console.error("[pi-web] wakeup ownership release failed", error));
  }

  private async restore(acquire: typeof acquireWakeupOwnership): Promise<void> {
    try {
      this.owner = await acquire(this.stateDirectory!, error => this.pause("paused", `Wakeup ownership lost: ${errorText(error)}`));
      if (this.disposed) { await this.owner.release(); return; }
      const tasks = this.store!.read();
      this.tasks = new Map(tasks.map(task => [task.wakeupId, task]));
      this.health = { state: "ready", isOwner: true };
      if (tasks.some(canAutoClearWakeup)) {
        this.saveTasks(new Map(tasks.filter(task => !canAutoClearWakeup(task)).map(task => [task.wakeupId, task])));
      }
      for (const task of this.tasks.values()) {
        if (task.status === "pending") {
          if (Date.parse(task.scheduledAt) <= Date.now()) this.tasks.set(task.wakeupId, { ...task, recoveredAt: new Date().toISOString() });
          this.scheduler.add(task);
        } else if (task.status === "dispatching") {
          this.save({ ...task, status: "unknown", updatedAt: new Date().toISOString(), error: "Server restarted after dispatch began; not automatically resubmitted" });
        }
      }
    } catch (error) {
      this.pause((error as NodeJS.ErrnoException).code === "ELOCKED" ? "read_only" : "storage_error", errorText(error));
    }
  }

  private isOwner(): boolean { return !this.disposed && (this.owner?.isOwner() ?? !this.store); }
  private assertWritable(): void {
    if (this.health.state !== "ready" || !this.isOwner()) throw new Error(this.health.reason ?? "Wakeup state is managed by another instance or is unavailable");
  }
  private pause(state: WakeupHealth["state"], reason: string): void {
    this.health = { state, isOwner: this.isOwner(), reason };
    this.scheduler.dispose();
    for (const submission of this.submissions.values()) submission.controller.abort(new Error(reason));
  }
  private clearEnded(wakeupId: string): void {
    const task = this.unsaved.get(wakeupId) ?? this.tasks.get(wakeupId);
    if (!task || !canAutoClearWakeup(task) || this.submissions.has(wakeupId)
      || this.health.state !== "ready" || !this.isOwner()) return;
    try { this.clear(wakeupId); }
    catch { /* A failed manifest save retains the record and pauses scheduling. */ }
  }

  private save(task: WakeupTask): void {
    this.saveTasks(new Map(this.tasks).set(task.wakeupId, task));
    this.unsaved.delete(task.wakeupId);
  }
  private saveTasks(next: Map<string, WakeupTask>): void {
    this.assertWritable();
    try { this.store?.save([...next.values()]); }
    catch (error) { this.pause("storage_error", errorText(error)); throw error; }
    this.tasks = next;
  }

  private async fire(wakeup: Wakeup, deliver: (wakeup: Wakeup, context: WakeupDeliveryContext) => Promise<void>): Promise<void> {
    const task = this.tasks.get(wakeup.wakeupId);
    if (this.health.state !== "ready" || task?.status !== "pending") return;
    const at = new Date().toISOString();
    let dispatching: WakeupTask = { ...task, status: "dispatching", dispatchingAt: at, updatedAt: at };
    this.save(dispatching);
    const controller = new AbortController();
    const submission = { target: wakeup.targetSessionId, controller };
    this.submissions.set(wakeup.wakeupId, submission);
    let result: WakeupTask;
    try {
      await deliver(wakeup, {
        signal: controller.signal,
        assertCanSubmit: () => { controller.signal.throwIfAborted(); this.assertWritable(); },
        bindSession: sessionId => {
          submission.target = sessionId;
          dispatching = { ...dispatching, targetSessionId: sessionId };
          this.save(dispatching);
        },
      });
      const submittedAt = new Date().toISOString();
      result = { ...dispatching, status: "submitted", submittedAt, updatedAt: submittedAt };
    } catch (error) {
      result = { ...dispatching, status: "delivery_failed", updatedAt: new Date().toISOString(), error: errorText(error) };
    } finally {
      this.submissions.delete(wakeup.wakeupId);
    }
    try { this.save(result); }
    catch {
      this.unsaved.set(result.wakeupId, { ...result, status: result.status === "submitted" ? "submitted" : "unknown", unsaved: true });
    }
    if (result.status === "submitted") this.clearEnded(result.wakeupId);
  }
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** Validate once before creating a target or changing persistent state. */
function wakeupTime(input: ScheduleWakeupInput, now: number): string {
  if ((input.after_seconds === undefined) === (input.at === undefined)) throw new Error("Specify exactly one of after_seconds or at");
  let timestamp: number;
  if (input.after_seconds !== undefined) {
    if (!Number.isFinite(input.after_seconds) || input.after_seconds <= 0) throw new Error("after_seconds must be a positive finite number");
    timestamp = now + input.after_seconds * 1000;
  } else {
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input.at!)) throw new Error("at must be an ISO 8601 timestamp with an explicit timezone");
    const date = input.at!.slice(0, 10);
    const midnight = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) throw new Error("at contains an invalid calendar date");
    timestamp = Date.parse(input.at!);
  }
  timestamp = Math.trunc(timestamp);
  if (!Number.isFinite(timestamp) || timestamp > 8_640_000_000_000_000 || timestamp <= now) throw new Error("Wakeup time must be a valid future time");
  return new Date(timestamp).toISOString();
}
