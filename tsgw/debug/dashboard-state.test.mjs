import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { LOCAL, SERVER, catalog, reply, server, summary } from "./fixtures.mjs";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { dashboardGroups, dashboardCounts, dashboardIssues, dashboardFreshness } = await jiti.import("./dashboard-state.ts");
const byId = entries => new Map(entries.map(info => [info.id, info]));

test("resident groups keep runtime families intact and omit unrelated history", () => {
  const answer = reply();
  const saved = { ...catalog[0], id: "saved", name: "Saved chat" };
  const input = JSON.stringify([answer, catalog]);
  const groups = dashboardGroups(answer, byId([...catalog, saved]));
  assert.deepEqual(groups.flatMap(group => group.rows.map(row => row.id)), ["notes-1", "s1", "sub-xyz-789"]);
  assert.equal(groups[1].rows[1].depth, 1);
  assert.equal(JSON.stringify([answer, catalog]), input);
});

test("awaiting input is not counted twice as executing; unrelated history contributes no counts", () => {
  const answer = reply();
  answer.sessions[2].running = true;
  const counts = dashboardCounts(answer, byId([...catalog, { ...catalog[0], id: "saved" }]));
  assert.deepEqual(counts, { held: 3, running: 1, awaiting: 1, ordinary: 2, ordinaryRunning: 0, subagentResident: 1, subagentRunning: 1 });
});

test("runtime counts separate ordinary sessions from subagents; a fork stays ordinary", () => {
  const answer = reply();
  answer.sessions = [
    summary("s1", { running: true }),
    summary("sub-xyz-789", { subagent: true, running: true }),
    summary("notes-1", { awaitingInput: true }),
    summary("fork-42", { running: true }),
  ];
  const forked = { ...catalog[0], id: "fork-42", name: "Forked chat", relation: { kind: "fork", originSessionId: "s1" } };
  const index = byId([...catalog, forked]);
  const counts = dashboardCounts(answer, index);
  assert.equal(counts.ordinary, 3);
  assert.equal(counts.ordinaryRunning, 2);
  assert.equal(counts.subagentResident, 1);
  assert.equal(counts.subagentRunning, 1);
  assert.equal(counts.ordinary + counts.subagentResident, counts.held);
  const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
  assert.equal(rows.find(row => row.id === "fork-42").depth, 0);
});

test("a non-resident parent is context only; its running subagent stays visible", () => {
  const answer = reply();
  answer.sessions = [summary("sub-xyz-789", { subagent: true, running: true })];
  const saved = { ...catalog[1], id: "saved-child", relation: { ...catalog[1].relation, status: "completed" } };
  const index = byId([...catalog, saved]);
  const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
  assert.deepEqual(rows.map(row => [row.id, row.depth, row.placeholder]), [["s1", 0, true], ["sub-xyz-789", 1, false]]);
  assert.equal(rows[0].summary, null);
  assert.deepEqual(dashboardCounts(answer, index), { held: 1, running: 1, awaiting: 0, ordinary: 0, ordinaryRunning: 0, subagentResident: 1, subagentRunning: 1 });
});

test("an orphan subagent summary keeps its role without an invented parent", () => {
  const answer = reply();
  answer.sessions = [summary("orphan-sub", { subagent: true, running: true })];
  const index = byId([]);
  const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual([row.id, row.depth, row.info, row.placeholder], ["orphan-sub", 0, null, false]);
  const counts = dashboardCounts(answer, index);
  assert.equal(counts.ordinary, 0);
  assert.equal(counts.subagentResident, 1);
  assert.equal(counts.subagentRunning, 1);
});

test("a nested subagent keeps its direct parent relation and stays one level under the family root", () => {
  const grand = { ...catalog[0], id: "grand", name: "Root chat" };
  const middle = { ...catalog[0], id: "parent", name: "Middle", relation: { kind: "subagent", parentSessionId: "grand", profile: "explore", description: "outer", status: "running" } };
  const kid = { ...catalog[0], id: "kid", name: "Kid", relation: { kind: "subagent", parentSessionId: "parent", profile: "explore", description: "inner", status: "running" } };
  const answer = reply();
  answer.sessions = [summary("kid", { subagent: true, running: true })];
  const index = byId([grand, middle, kid]);
  const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
  assert.deepEqual(rows.map(row => row.id), ["grand", "kid"]);
  assert.equal(rows[0].placeholder, true);
  assert.equal(rows[1].depth, 1);
  assert.equal(rows[1].info.relation.parentSessionId, "parent");
  assert.equal(dashboardCounts(answer, index).subagentResident, 1);
});

test("the catalog subagent relation decides the role when the wrapper flag disagrees", () => {
  const answer = reply();
  answer.sessions = [summary("legacy-sub", { subagent: false, running: true })];
  const info = { ...catalog[0], id: "legacy-sub", name: "Legacy sub", relation: { kind: "subagent", parentSessionId: "s1", profile: "explore", description: "role from catalog", status: "running" } };
  const index = byId([...catalog, info]);
  const counts = dashboardCounts(answer, index);
  assert.equal(counts.ordinary, 0);
  assert.equal(counts.subagentResident, 1);
  assert.equal(counts.subagentRunning, 1);
  assert.deepEqual(dashboardGroups(answer, index).flatMap(group => group.rows.map(row => row.id)), ["s1", "legacy-sub"]);
});

test("no snapshot or an empty resident set yields no groups or activity counts", () => {
  const index = byId(catalog);
  for (const answer of [null, { ...reply(), sessions: [] }]) {
    assert.deepEqual(dashboardGroups(answer, index), []);
    assert.deepEqual(dashboardCounts(answer, index), { held: 0, running: 0, awaiting: 0, ordinary: 0, ordinaryRunning: 0, subagentResident: 0, subagentRunning: 0 });
  }
});

test("side chats and real subagents coexist without sharing role counts", () => {
  const side = { ...catalog[0], id: "side-1", name: "Side investigation", relation: { kind: "side", parentSessionId: "s1" } };
  const savedSide = { ...side, id: "saved-side" };
  const answer = reply();
  // The real upstream debug contract uses the same notification-suppression flag for both.
  answer.sessions.push(summary(side.id, { subagent: true, running: true }));
  const infos = [...catalog, side, savedSide];
  const before = JSON.stringify([answer, infos]);
  const index = byId(infos);
  const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
  assert.equal(rows.find(row => row.id === side.id).depth, 0);
  assert.equal(rows.find(row => row.id === "sub-xyz-789").depth, 1);
  assert.ok(!rows.some(row => row.id === savedSide.id));
  const counts = dashboardCounts(answer, index);
  assert.equal(counts.ordinary, 3);
  assert.equal(counts.ordinaryRunning, 1);
  assert.equal(counts.subagentResident, 1);
  assert.equal(counts.subagentRunning, 1);
  assert.equal(counts.ordinary + counts.subagentResident, counts.held);
  assert.equal(counts.running, 2);
  assert.equal(JSON.stringify([answer, infos]), before);
});

test("a side chat with a non-resident or missing source creates no delegated parent placeholder", () => {
  const answer = reply();
  answer.sessions = [summary("side-1", { subagent: true, awaitingInput: true, running: true })];
  for (const parentSessionId of ["s1", "missing"]) {
    const side = { ...catalog[0], id: "side-1", relation: { kind: "side", parentSessionId } };
    const index = byId([...catalog, side]);
    const rows = dashboardGroups(answer, index).flatMap(group => group.rows);
    assert.deepEqual(rows.map(row => [row.id, row.placeholder]), [[side.id, false]]);
    assert.deepEqual(dashboardCounts(answer, index), { held: 1, running: 0, awaiting: 1, ordinary: 1, ordinaryRunning: 0, subagentResident: 0, subagentRunning: 0 });
  }
});

test("attention signals use only the supplied detail and include listener/provider/MCP failures", () => {
  assert.deepEqual(dashboardIssues(null), []);
  const detail = reply().session;
  detail.wrapper.eventListeners = 3;
  detail.wrapper.extensions = "failed";
  detail.providers[0].active = "error";
  detail.eventStreams[0].droppedEvents = 5;
  const kinds = dashboardIssues(detail).map(issue => issue.kind);
  assert.deepEqual(kinds, ["listeners", "extensions", "provider", "mcpConfig", "mcp", "dropped"]);
  detail.wrapper.stale = true;
  assert.ok(!dashboardIssues(detail).some(issue => ["listeners", "extensions"].includes(issue.kind)), "stale wrappers cannot prove those states");
});

test("queued bytes are observable pressure, not by themselves proof of a stuck browser", () => {
  const detail = reply().session;
  detail.mcp = null;
  detail.eventStreams[0].queuedBytes = 1000;
  assert.deepEqual(dashboardIssues(detail), []);
});

test("freshness is based on browser receive age, not the unrelated server epoch", () => {
  assert.equal(dashboardFreshness(server({ receivedAt: LOCAL }), LOCAL + 1000, false), "current");
  assert.equal(dashboardFreshness(server({ receivedAt: LOCAL }), LOCAL + 6100, false), "stale");
  assert.equal(dashboardFreshness(server({ receivedAt: LOCAL }), LOCAL + 1000, true), "hidden");
  assert.equal(dashboardFreshness(server({ receivedAt: null, reply: null }), LOCAL, false), "waiting");
  assert.equal(dashboardFreshness(server({ failure: { kind: "http", status: 503, at: SERVER } }), LOCAL, false), "stale");
});
