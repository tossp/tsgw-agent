import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const EXPECTED_NAME = "tsgw-agent";
const { TARBALL, VERSION, DIST_TAG } = process.env;
const fail = (message) => { console.error(`::error::${message}`); process.exit(1); };

if (DIST_TAG !== "latest" || !/^\d+\.\d+\.\d+$/.test(VERSION)) fail("expected a stable release on latest");

const manifest = JSON.parse(execFileSync("tar", ["-xzOf", TARBALL, "package/package.json"], { encoding: "utf8" }));
if (manifest.name !== EXPECTED_NAME) fail(`artifact package is ${manifest.name}, not ${EXPECTED_NAME}`);
if (manifest.version !== VERSION) fail(`artifact version ${manifest.version} does not match ${VERSION}`);

const release = JSON.parse(readFileSync("release.json", "utf8"));
if (release.sha !== process.env.GITHUB_SHA) fail("release.json commit does not match the workflow run");
if (release.version !== VERSION) fail(`release.json version ${release.version} does not match ${VERSION}`);
if (release.tag !== DIST_TAG) fail(`release.json tag ${release.tag} does not match ${DIST_TAG}`);

console.log(`verified ${manifest.name}@${manifest.version} for dist-tag ${DIST_TAG}`);
