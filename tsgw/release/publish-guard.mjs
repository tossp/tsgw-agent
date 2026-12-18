const { PKG_NAME, PKG_VERSION, DIST_TAG } = process.env;
const fail = (message) => { console.error(`::error::${message}`); process.exit(1); };
const base = `https://registry.npmjs.org/${PKG_NAME.replace("/", "%2F")}`;
const get = async (url, accept) => {
  try {
    return await fetch(url, { headers: { accept }, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    fail(`registry request failed for ${url} (${error.message}); refusing to publish unverified`);
  }
};

const exact = await get(`${base}/${PKG_VERSION}`, "application/json");
if (exact.status === 200) fail(`${PKG_NAME}@${PKG_VERSION} is already published; bump the version instead of republishing`);
if (exact.status !== 404) fail(`registry returned HTTP ${exact.status} for ${PKG_NAME}@${PKG_VERSION}; refusing to publish unverified`);
console.log(`${PKG_NAME}@${PKG_VERSION} is not on the registry (HTTP 404)`);

if (DIST_TAG !== "latest") fail("expected latest");
const packument = await get(base, "application/vnd.npm.install-v1+json");
if (packument.status === 404) {
  console.log("package not created yet: nothing to protect on latest");
  process.exit(0);
}
if (packument.status !== 200) fail(`registry returned HTTP ${packument.status} while reading dist-tags; refusing to publish unverified`);
const latest = (await packument.json())["dist-tags"]?.latest;
// npm 首次暂存会创建 0.0.0-stage 并把 latest 指向它；这不是已发布的稳定版。
// 仅放行这个确切占位值，其它异常／预发布 latest 仍由下面的稳定版本检查拦下。
if (latest === undefined || latest === "0.0.0-stage") {
  console.log("no stable latest yet (absent or staged-publishing placeholder)");
  process.exit(0);
}
const tuple = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) fail(`unexpected stable version ${version}`);
  return match.slice(1, 4).map(Number);
};
const [existing, incoming] = [tuple(latest), tuple(PKG_VERSION)];
const compare = existing.findIndex((part, index) => part !== incoming[index]);
if (compare !== -1 && existing[compare] > incoming[compare]) {
  fail(`registry latest is ${latest}, newer than ${PKG_VERSION}; an older run must not downgrade latest`);
}
console.log(`latest ${latest} -> ${PKG_VERSION}`);
