import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSessionSettings, peekSessionManager, resolveSessionPath, sessionFileFingerprint } from "@/lib/session-reader";
import { computeLiveSessionStats, computeSessionStats, MAX_SESSION_STATS_IDS, SESSION_STATS_BATCH_SIZE, type SessionUsageSummary } from "@/lib/session-stats";
import { computeLiveSessionTotalActiveMs, computeSessionTotalActiveMs } from "@/lib/session-timing";
import { memoBySessionState } from "@/lib/session-entry-fold";
import { sessionPathKey } from "@/lib/session-path";
import { sideOwnEntries } from "@/lib/side-session";
import { NO_STORE, readSessionIdsRequest } from "@/lib/session-ids-request";

export const dynamic = "force-dynamic";

// The agent switcher's per-agent usage: the totals the stats popover shows,
// for the main session and each subagent at once. Reads like
// GET /api/sessions/[id] (a live wrapper's entries, else the file) and never
// starts an AgentSession. The switcher polls this while an agent runs, so no
// poll may cost in proportion to a session's history: a settled file's
// summary is kept while its fingerprint holds (one stat per poll), and a live
// wrapper's is carried on over the entries appended since.

type SessionManagerLike = ReturnType<typeof peekSessionManager>;

const liveSummaries = new WeakMap<object, { key: readonly unknown[]; value: SessionUsageSummary }>();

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

/** Settled files' summaries by path, while the file's fingerprint holds; oldest dropped first. */
const fileSummaries = new Map<string, { fingerprint: string; summary: SessionUsageSummary }>();
const MAX_FILE_SUMMARIES = 2 * MAX_SESSION_STATS_IDS;

function summarize(sm: SessionManagerLike, trace?: StatsTrace): SessionUsageSummary {
  const entriesStartedAt = performance.now();
  const entries = sm.getEntries();
  if (trace) trace.entriesMs += performance.now() - entriesStartedAt;

  // A side chat counts only its own entries; any other session folds all of
  // them per manager, so a running agent's next poll reads only its new ones.
  const computeStartedAt = performance.now();
  const ownEntries = sideOwnEntries(entries);
  const own = ownEntries === entries;
  const stats = own ? computeLiveSessionStats(sm) : computeSessionStats(ownEntries);
  const totalActiveMs = own ? computeLiveSessionTotalActiveMs(sm) : computeSessionTotalActiveMs(ownEntries);
  if (trace) trace.computeMs += performance.now() - computeStartedAt;

  const settingsStartedAt = performance.now();
  const settings = getSessionSettings(entries, sm.getLeafId(), (entryId) => sm.getEntry(entryId));
  if (trace) trace.settingsMs += performance.now() - settingsStartedAt;

  return {
    tokens: stats.tokens,
    cost: stats.cost,
    toolCalls: stats.toolCalls,
    totalActiveMs,
    ...settings,
  };
}

function readFileSummary(path: string, trace?: StatsTrace): SessionUsageSummary | null {
  const key = sessionPathKey(path);
  // Taken before the read: a write in between leaves an older fingerprint, which costs one more read.
  const fingerprint = sessionFileFingerprint(path);
  if (fingerprint === null) {
    if (trace) trace.missing++;
    return null;
  }
  const cached = fileSummaries.get(key);
  fileSummaries.delete(key);
  if (cached?.fingerprint === fingerprint) {
    fileSummaries.set(key, cached);
    if (trace) trace.cacheHits++;
    return cached.summary;
  }
  // Not through openSessionManager(): a family of settled children would churn the shared cache.
  const readStartedAt = performance.now();
  const sm = peekSessionManager(path);
  if (trace) {
    trace.readMs += performance.now() - readStartedAt;
    trace.reads++;
  }
  const summary = summarize(sm, trace);
  fileSummaries.set(key, { fingerprint, summary });
  if (fileSummaries.size > MAX_FILE_SUMMARIES) fileSummaries.delete(fileSummaries.keys().next().value!);
  return summary;
}

async function readSummary(id: string, trace?: StatsTrace): Promise<SessionUsageSummary | null> {
  const rpc = getRpcSession(id);
  if (rpc?.isAlive()) {
    const sm = rpc.inner.sessionManager as SessionManagerLike;
    let computed = false;
    const summary = memoBySessionState(sm, liveSummaries, [], () => {
      computed = true;
      return summarize(sm, trace);
    });
    if (trace) {
      if (computed) trace.reads++;
      else trace.cacheHits++;
    }
    return summary;
  }
  const readStartedAt = performance.now();
  const path = await resolveSessionPath(id);
  if (trace) trace.readMs += performance.now() - readStartedAt;
  if (!path) {
    if (trace) trace.missing++;
    return null;
  }
  return readFileSummary(path, trace);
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
