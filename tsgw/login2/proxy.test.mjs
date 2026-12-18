import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { proxy } = await jiti.import("../../proxy.ts");
const { createWebSessionToken } = await jiti.import("../../lib/web-auth.ts");

beforeEach(t => {
  const original = process.env;
  process.env = { ...original, PI_WEB_HOSTNAME: "login.example", PI_WEB_PASSWORD: "secret" };
  delete process.env.PI_WEB_ALLOWED_HOSTS;
  delete process.env.PI_WEB_FRAME_ANCESTORS;
  delete process.env.TSGW_ALLOWED_ORIGINS;
  t.after(() => { process.env = original; });
});

function request(path, headers = {}) {
  return new NextRequest(`http://localhost${path}`, { headers: { Host: "localhost", ...headers } });
}

test("login2 displays on a trusted host even when the session already exists", () => {
  const token = createWebSessionToken("secret");
  for (const headers of [{}, { Cookie: `pi_web_session=${token}` }]) {
    const response = proxy(request("/login2?next=%2Fdebug", { Host: "login.example", ...headers }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-middleware-next"), "1");
    assert.equal(response.headers.get("location"), null);
  }
});

test("login2 requires a trusted Host regardless of password protection", () => {
  const denied = () => proxy(request("/login2", { Host: "unconfigured.example" }));
  assert.equal(denied().status, 403);
  delete process.env.PI_WEB_PASSWORD;
  try {
    assert.equal(denied().status, 403);
    const response = proxy(request("/login2"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-middleware-next"), "1");
    assert.equal(response.headers.get("location"), null);
  } finally {
    process.env.PI_WEB_PASSWORD = "secret";
  }
});

test("login2 Host refusals carry the page framing policy", () => {
  const response = proxy(request("/login2", { Host: "unconfigured.example" }));
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("x-middleware-next"), null);
  assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'self'");
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
});

test("login2 honors configured framing without adding API CORS headers", () => {
  process.env.PI_WEB_PASSWORD = "secret";
  process.env.PI_WEB_FRAME_ANCESTORS = "https://portal.example";
  process.env.TSGW_ALLOWED_ORIGINS = "https://portal.example";
  const response = proxy(request("/login2", {
    Origin: "https://portal.example",
    "Sec-Fetch-Site": "cross-site",
    "Sec-Fetch-Dest": "iframe",
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-middleware-next"), "1");
  assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'self' https://portal.example");
  assert.equal(response.headers.get("x-frame-options"), null);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.equal(response.headers.get("vary"), null);
});
