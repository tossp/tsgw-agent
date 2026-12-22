import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSessionSettings, openSessionManager, resolveSessionPath } from "@/lib/session-reader";
import { computeSessionStats, MAX_SESSION_STATS_IDS, SESSION_STATS_BATCH_SIZE, type SessionUsageSummary } from "@/lib/session-stats";
import { computeSessionTotalActiveMs } from "@/lib/session-timing";
import { sideOwnEntries } from "@/lib/side-session";
import { NO_STORE, readSessionIdsRequest } from "@/lib/session-ids-request";

export const dynamic = "force-dynamic";

// The agent switcher's per-agent usage: the totals the stats popover shows,
// for the main session and each subagent at once. Reads like
// GET /api/sessions/[id] (a live wrapper's entries, else the cached file) and
// never starts an AgentSession. The switcher polls this while an agent runs,
// so a summary is reused until its session gains an entry.

type SessionManagerLike = ReturnType<typeof openSessionManager>;

interface CachedSummary {
  entryCount: number;
  lastEntryId: string | undefined;
  leafId: string | null;
  summary: SessionUsageSummary;
}

interface StatsTrace {
  resolved: number;
  missing: number;
  failed: number;
  cacheHits: number;
  reads: number;
  readMs: number;
  entriesMs: number;
  computeMs: number;
  settingsMs: number;
  yields: number;
}

const summaries = new WeakMap<SessionManagerLike, CachedSummary>();

async function readSummary(id: string, trace?: StatsTrace): Promise<SessionUsageSummary | null> {
  const mark = (field: "readMs" | "entriesMs" | "computeMs" | "settingsMs", started: number) => {
    if (trace) trace[field] += performance.now() - started;
  };
  const rpc = getRpcSession(id);
  let sm: SessionManagerLike;
  const readStartedAt = performance.now();
  if (rpc?.isAlive()) {
    sm = rpc.inner.sessionManager as SessionManagerLike;
  } else {
    const path = await resolveSessionPath(id);
    if (!path) {
      if (trace) trace.missing++;
      return null;
    }
    sm = openSessionManager(path);
  }
  mark("readMs", readStartedAt);
  const entriesStartedAt = performance.now();
  const entries = sm.getEntries();
  mark("entriesMs", entriesStartedAt);
  if (trace) trace.reads++;
  const lastEntryId = (entries[entries.length - 1] as { id?: string } | undefined)?.id;
  const leafId = sm.getLeafId();
  const cached = summaries.get(sm);
  if (cached && cached.entryCount === entries.length && cached.lastEntryId === lastEntryId && cached.leafId === leafId) {
    if (trace) trace.cacheHits++;
    return cached.summary;
  }

  const computeStartedAt = performance.now();
  const ownEntries = sideOwnEntries(entries);
  const stats = computeSessionStats(ownEntries);
  const totalActiveMs = computeSessionTotalActiveMs(ownEntries as typeof entries);
  mark("computeMs", computeStartedAt);
  const settingsStartedAt = performance.now();
  const settings = getSessionSettings(entries, leafId);
  mark("settingsMs", settingsStartedAt);
  const summary: SessionUsageSummary = {
    tokens: stats.tokens,
    cost: stats.cost,
    toolCalls: stats.toolCalls,
    totalActiveMs,
    ...settings,
  };
  summaries.set(sm, { entryCount: entries.length, lastEntryId, leafId, summary });
  return summary;
}

// POST /api/sessions/stats - body { ids: string[] } (at most MAX_SESSION_STATS_IDS).
// Answers { stats: { [id]: SessionUsageSummary } }; an id not found is left out.
// Long requests yield between SESSION_STATS_BATCH_SIZE groups so other routes can run.
export async function POST(req: Request) {
  const ids = await readSessionIdsRequest(req, MAX_SESSION_STATS_IDS);
  if (ids instanceof Response) return ids;

  const trace: StatsTrace = {
    resolved: 0, missing: 0, failed: 0, cacheHits: 0, reads: 0, readMs: 0, entriesMs: 0,
    computeMs: 0, settingsMs: 0, yields: 0,
  };
  const span = Sentry.startNewTrace(() => Sentry.startInactiveSpan({
    name: "sessions.stats",
    op: "tsgw.sessions.stats",
    attributes: {
      "tsgw.agent_tracing": true,
      "tsgw.sessions.stats.requested_ids": ids.length,
    },
  }));
  try {
    const stats: Record<string, SessionUsageSummary> = {};
    const uniqueIds = [...new Set(ids)];
    await Sentry.withActiveSpan(span, async () => {
      for (const [index, id] of uniqueIds.entries()) {
        try {
          const summary = await readSummary(id, trace);
          if (summary) {
            stats[id] = summary;
            trace.resolved++;
          }
        } catch {
          trace.failed++;
          // Malformed or concurrently removed session: leave it out.
        }
        if ((index + 1) % SESSION_STATS_BATCH_SIZE === 0 && index + 1 < uniqueIds.length) {
          trace.yields++;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    });
    return NextResponse.json({ stats }, { headers: NO_STORE });
  } finally {
    span.setAttributes({
      "tsgw.sessions.stats.unique_ids": new Set(ids).size,
      "tsgw.sessions.stats.resolved": trace.resolved,
      "tsgw.sessions.stats.missing": trace.missing,
      "tsgw.sessions.stats.failed": trace.failed,
      "tsgw.sessions.stats.cache_hits": trace.cacheHits,
      "tsgw.sessions.stats.reads": trace.reads,
      "tsgw.sessions.stats.read_ms": trace.readMs,
      "tsgw.sessions.stats.entries_ms": trace.entriesMs,
      "tsgw.sessions.stats.compute_ms": trace.computeMs,
      "tsgw.sessions.stats.settings_ms": trace.settingsMs,
      "tsgw.sessions.stats.yields": trace.yields,
    });
    span.end();
  }
}
