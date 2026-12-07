import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: watchlists } = await import(process.env.REX_TEST_WATCHLISTS_SOURCE || "../addons/watchlists/main.js");
const read = (path) => readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8");

const TRAKT = "Top rated | https://app.trakt.tv/lists/2142753";
const MDBLIST = "Apple TV | https://mdblist.com/lists/adamosborne01/apple-tv-adam";

// Answers by service: a fixture body and its status, as each service gave them.
function rig(t, answers) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const [status, body] = answers[new URL(url).hostname];
    return { ok: status === 200, status, headers: {}, json: async () => JSON.parse(body) };
  });
}

function storing() {
  const saved = new Map();
  globalThis.storage = { get: (key) => saved.get(key), set: (key, value) => saved.set(key, structuredClone(value)), delete: (key) => saved.delete(key) };
}

const config = (lists, extra = {}) => ({ config: { lists, trakt_id: "fixture", mdblist_key: "fixture", limit: 100, ...extra } });

test("a list that can't be read keeps its members from the last sync while the others update", async (t) => {
  storing();
  const trakt = await read("discovery/trakt-top-rated.json");
  const mdblist = await read("discovery/mdblist-apple-tv.json");
  rig(t, { "api.trakt.tv": [200, trakt], "api.mdblist.com": [200, JSON.stringify({ ...JSON.parse(mdblist), pagination: {} })] });
  const before = await watchlists.collections(config([TRAKT, MDBLIST]));
  t.mock.restoreAll();
  // MDBList's answer for a list it doesn't have (recorded 2026-12-07); Trakt's list one title shorter.
  rig(t, { "api.trakt.tv": [200, JSON.stringify(JSON.parse(trakt).slice(1))], "api.mdblist.com": [404, await read("watchlists/mdblist-missing-list.json")] });
  const after = await watchlists.collections(config([TRAKT, MDBLIST]));
  assert.deepEqual(after.map((list) => list.title), ["Top rated", "Apple TV"]);
  assert.deepEqual(after[0].items, before[0].items.slice(1));
  assert.deepEqual(after[1].items, before[1].items);
});

// On rex-addons 0.12 the list that failed is said in the app and a sync asked for in an hour; an
// older rex-addons takes a list only, so it gets one.
test("a list that can't be read is a warning on rex-addons 0.12, and a plain list before", async (t) => {
  storing();
  const trakt = await read("discovery/trakt-top-rated.json");
  const mdblist = await read("discovery/mdblist-apple-tv.json");
  rig(t, { "api.trakt.tv": [200, trakt], "api.mdblist.com": [200, JSON.stringify({ ...JSON.parse(mdblist), pagination: {} })] });
  await watchlists.collections({ ...config([TRAKT, MDBLIST]), host: "0.12.0" });
  t.mock.restoreAll();
  rig(t, { "api.trakt.tv": [200, trakt], "api.mdblist.com": [404, await read("watchlists/mdblist-missing-list.json")] });
  const answer = await watchlists.collections({ ...config([TRAKT, MDBLIST]), host: "0.12.0" });
  assert.deepEqual(answer.collections.map((list) => list.title), ["Top rated", "Apple TV"]);
  assert.equal(answer.warnings.length, 1);
  assert.match(answer.warnings[0], /^Apple TV: .*it keeps its \d+ titles from the last sync$/);
  assert.equal(answer.sync_again_in, 3600);
  const older = await watchlists.collections({ ...config([TRAKT, MDBLIST]), host: "0.11.0" });
  assert.ok(Array.isArray(older));
});

test("a refused Trakt client ID is named with its list and the setting to check", async (t) => {
  storing();
  // Trakt's answer to an unknown trakt-api-key (recorded 2026-12-07): 403 with a plain-text body.
  rig(t, { "api.trakt.tv": [403, JSON.stringify(await read("watchlists/trakt-bogus-client.txt"))] });
  await assert.rejects(() => watchlists.collections(config([TRAKT])), {
    message: "Top rated: Trakt refused the app client ID (HTTP 403): check Trakt app client ID",
  });
});

test("a refused MDBList key says so plainly", async (t) => {
  storing();
  rig(t, { "api.mdblist.com": [401, await read("watchlists/mdblist-bogus-key.json")] });
  await assert.rejects(() => watchlists.collections(config([MDBLIST])), {
    message: "Apple TV: MDBList refused the API key (HTTP 401): check MDBList API key",
  });
});
