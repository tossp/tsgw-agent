import type { DebugSessionDetail, DebugSessionSummary, DebugSnapshotResponse } from "@/lib/debug-types";
import type { SessionInfo } from "@/lib/types";
import { DEBUG_POLL_MS, groupDebugSessions, type DebugServerReading, type DebugSessionGroup } from "@/components/debug-panel-state";

/** Runtime totals for the board's summary strip. Context parents are excluded. */
export interface DashboardCounts {
  /** Wrapper summaries: the sessions the server holds right now. */
  held: number;
  /** Held sessions executing (running, not awaiting input), both roles. */
  running: number;
  /** Held sessions waiting for the user, both roles. */
  awaiting: number;
  /** Held non-subagent sessions; forks and side chats included. */
  ordinary: number;
  /** Held ordinary sessions executing. */
  ordinaryRunning: number;
  /** Held subagents by role (summary flag or catalog subagent relation): `ordinary + this === held`. */
  subagentResident: number;
  /** Held subagents executing. */
  subagentRunning: number;
}
export interface DashboardIssue {
  id: string;
  tone: "error" | "warning";
  kind: "listeners" | "extensions" | "provider" | "mcp" | "mcpConfig" | "dropped" | "slowPoll";
  name: string;
  count?: number;
}

/** Only what the returned detail actually proves; no fabricated browser state or task verdict. */
export function dashboardIssues(detail: DebugSessionDetail | null): DashboardIssue[] {
  if (!detail) return [];
  const issues: DashboardIssue[] = [];
  const wrapper = detail.wrapper;
  if (wrapper && !wrapper.stale) {
    if (detail.eventStreams.every(stream => stream.connectedAt !== null) && wrapper.eventListeners !== detail.eventStreams.length) {
      issues.push({ id: "listeners", kind: "listeners", tone: "warning", name: "", count: wrapper.eventListeners });
    }
    if (wrapper.extensions === "failed") issues.push({ id: "extensions", kind: "extensions", tone: "error", name: "" });
  }
  for (const provider of detail.providers ?? []) {
    if (provider.active === "error") issues.push({ id: `provider:${provider.name}`, kind: "provider", tone: "error", name: provider.name });
  }
  if (detail.mcp && detail.mcp.problems > 0) issues.push({ id: "mcp-config", kind: "mcpConfig", tone: "warning", name: "", count: detail.mcp.problems });
  for (const server of detail.mcp?.servers ?? []) {
    if (server.hasError || server.state === "failed" || server.state === "conflict") issues.push({ id: `mcp:${server.scope}:${server.name}`, kind: "mcp", tone: "error", name: server.name });
  }
  detail.eventStreams.forEach((stream, index) => {
    if (stream.droppedEvents > 0) issues.push({ id: `dropped:${index}`, kind: "dropped", tone: "warning", name: stream.holder ?? "—", count: stream.droppedEvents });
    // Queued bytes are an observation, not proof that the browser is stalled.
  });
  return issues;
}

/** The host groups resident sessions with their delegated families and context roots. */
export function dashboardGroups(reply: DebugSnapshotResponse | null, byId: ReadonlyMap<string, SessionInfo>): DebugSessionGroup[] {
  return reply ? groupDebugSessions(reply.sessions, byId, null) : [];
}

const executing = (summary: DebugSessionSummary): boolean => summary.running && !summary.awaitingInput;

export type DashboardRole = "ordinary" | "subagent" | "side" | "unknown";

/** The upstream flag means suppressed completion notifications, shared by side chats and subagents.
 * Only the existing catalog relation distinguishes a side chat; never infer one from its name.
 */
export function dashboardRole(summary: { subagent: boolean } | null | undefined, info?: SessionInfo | null): DashboardRole {
  if (info?.relation?.kind === "side") return "side";
  if (summary?.subagent || info?.relation?.kind === "subagent") return "subagent";
  return summary || info ? "ordinary" : "unknown";
}

export const DASHBOARD_ROLE_KEYS = {
  ordinary: "dense.main", subagent: "dense.child", side: "dense.side", unknown: "board.unknown",
} as const;

export function dashboardCounts(reply: DebugSnapshotResponse | null, byId: ReadonlyMap<string, SessionInfo>): DashboardCounts {
  const summaries = reply?.sessions ?? [];
  let ordinary = 0;
  let ordinaryRunning = 0;
  let subagentResident = 0;
  let subagentRunning = 0;
  for (const summary of summaries) {
    if (dashboardRole(summary, byId.get(summary.sessionId)) === "subagent") {
      subagentResident += 1;
      if (executing(summary)) subagentRunning += 1;
    } else {
      ordinary += 1;
      if (executing(summary)) ordinaryRunning += 1;
    }
  }
  return {
    held: summaries.length,
    running: ordinaryRunning + subagentRunning,
    awaiting: summaries.filter(summary => summary.awaitingInput).length,
    ordinary,
    ordinaryRunning,
    subagentResident,
    subagentRunning,
  };
}

export function dashboardFreshness(server: DebugServerReading, now: number, hidden: boolean): "waiting" | "stale" | "hidden" | "current" {
  if (server.failure) return "stale";
  if (hidden) return "hidden";
  if (!server.reply || server.receivedAt === null) return "waiting";
  return now - server.receivedAt > 3 * DEBUG_POLL_MS ? "stale" : "current";
}
