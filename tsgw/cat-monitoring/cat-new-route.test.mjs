import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import Sentry from "@sentry/nextjs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { POST } = await jiti.import("../../app/api/agent/new/route.ts");
const events = [];
Sentry.init({
  dsn: "https://public@example.com/10", defaultIntegrations: [], sendClientReports: false,
  beforeSend(event) { events.push(event); return null; },
});
after(() => Sentry.close(2000));

function post(body) {
  return POST(new Request("http://localhost/api/agent/new", {
    method: "POST", headers: { "content-type": "application/json" }, body,
  }));
}

test("new-session command refusals keep their HTTP status and do not report a server fault", async () => {
  const response = await post(JSON.stringify({ cwd: tmpdir(), type: "prompt", provider: "test" }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: "provider and modelId must be provided together", code: "prompt_rejected", accepted: false,
  });
  const malformed = await post("{");
  assert.equal(malformed.status, 400);
  await Sentry.flush(2000);
  assert.deepEqual(events, []);
});

test("new-session server faults report the HTTP response status", async () => {
  const response = await post("null");
  assert.equal(response.status, 500);
  const body = await response.json();
  await Sentry.flush(2000);
  assert.equal(events.length, 1);
  assert.equal(events[0].tags.source, "agent-new");
  assert.equal(events[0].tags.status, response.status);
  assert.equal(events[0].exception.values[0].value, body.error);
});
