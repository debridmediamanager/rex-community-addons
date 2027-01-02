import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: addon } = await import(process.env.REX_TEST_ARCHIVE_SOURCE || "../addons/live-music-archive/main.js");
const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/archive-${name}.json`, import.meta.url), "utf8"));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");
const titles = (answer) => (Array.isArray(answer) ? answer : answer.items);

function memory() {
  const state = new Map();
  globalThis.storage = {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, value)),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

test("artist search matches the creator and skips restricted FLAC files", async (t) => {
  const search = await fixture("grateful-dead-search");
  const concert = await fixture("soldier-field");
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    if (url.pathname === "/advancedsearch.php") return { ok: true, json: async () => search };
    assert.equal(url.pathname, "/metadata/gd1995-07-09.127735.nick.flac16");
    return { ok: true, json: async () => concert };
  });
  memory();
  const items = titles(await addon.items({ config: { artists: ["Grateful Dead"], concerts: [], count: 1 } }));
  assert.deepEqual(items.map((item) => item.display.title), ["Touch Of Grey", "Little Red Rooster"]);
  assert.ok(items.every((item) => item.path.endsWith(".mp3")));
});

test("MP3 derivatives inherit the original recording's titles", async (t) => {
  const concert = await fixture("capital-centre");
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => concert }));
  memory();
  const items = titles(await addon.items({
    config: { artists: [], concerts: ["gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644"], count: 1 },
  }));
  assert.deepEqual(items.map((item) => item.display.title), ["New Minglewood Blues", "Stagger Lee"]);
});

/** The Archive as it answered (2026-12-06): a search page, then each item's metadata. */
async function archive(t, items) {
  const search = JSON.parse(await readFile(new URL("./fixtures/live-music-archive/billy-strings-search.json", import.meta.url), "utf8"));
  t.mock.method(globalThis, "fetch", async (link) => {
    const url = new URL(link);
    if (url.pathname === "/advancedsearch.php") return { ok: true, json: async () => search };
    const id = url.pathname.replace(/^\/metadata\//, "");
    const file = items[id];
    assert.ok(file, `no fixture for ${id}`);
    const body = JSON.parse(await readFile(new URL(`./fixtures/${file}`, import.meta.url), "utf8"));
    return { ok: true, json: async () => body };
  });
}

test("the latest concerts are different shows, each one recording that has audio", async (t) => {
  memory();
  await archive(t, Object.fromEntries(["billystrings2026-11-21", "billystrings2026-11-21.Chase.AKGMatrix.Flac24", "billystrings2026-11-20"]
    .map((id) => [id, `live-music-archive/${id}.json`])));
  // Eight recordings of 21 November, the first an upload with no audio yet, then six of the 20th.
  const items = titles(await addon.items({ config: { artists: ["Billy Strings"], concerts: [], count: 2 } }));
  const shows = new Map();
  for (const item of items) shows.set(item.id.split("/")[0], item.display.album.date);
  assert.deepEqual([...shows.values()], ["2026-11-21", "2026-11-20"]);
  assert.deepEqual([...shows.keys()], ["billystrings2026-11-21.Chase.AKGMatrix.Flac24", "billystrings2026-11-20"]);
});

test("a concert the Archive no longer has is left out with a warning, and the others stay", async (t) => {
  memory();
  await archive(t, {
    "gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644": "archive-capital-centre.json",
    "gd1977-05-08.doesnotexist": "live-music-archive/gd1977-05-08.doesnotexist.json",
  });
  const answer = await addon.items({
    config: { artists: [], concerts: ["gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644", "gd1977-05-08.doesnotexist"], count: 1 },
  });
  assert.deepEqual(answer.items.map((item) => item.display.title), ["New Minglewood Blues", "Stagger Lee"]);
  assert.equal(answer.warnings.length, 1);
  assert.match(answer.warnings[0], /gd1977-05-08\.doesnotexist.*left out/);
});

test("an entry that is no concert link is left out with a warning, and the others stay", async (t) => {
  memory();
  const id = "gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644";
  await archive(t, { [id]: "archive-capital-centre.json" });
  const answer = await addon.items({ config: { artists: [], concerts: ["https://example.com/details/gd77", "", id], count: 1 } });
  assert.deepEqual(answer.items.map((item) => item.display.title), ["New Minglewood Blues", "Stagger Lee"]);
  assert.equal(answer.warnings.length, 1);
  assert.match(answer.warnings[0], /example\.com\/details\/gd77: .*left out/);
});

test("an artist the Archive has no concert of is named when something else is listed", async (t) => {
  memory();
  const id = "gd1979-11-08.180070.aud.stiegler.matthes.carbonetta.sirmick.flac1644";
  // The Archive's search also gives creators that only contain the words: here none is the name asked for.
  await archive(t, { [id]: "archive-capital-centre.json" });
  const config = { artists: ["Billy String"], concerts: [id], count: 1 };
  const answer = await addon.items({ config });
  assert.equal(answer.items.length, 2);
  assert.equal(answer.warnings.length, 1);
  assert.match(answer.warnings[0], /^Billy String: /);
});

test("with nothing matched at all the error names every artist", async (t) => {
  memory();
  await archive(t, {});
  await assert.rejects(() => addon.items({ config: { artists: ["Billy String", "Greatful Dead"], concerts: [], count: 1 } }), {
    message: "Billy String: the Live Music Archive has no concert with audio under this artist name; "
      + "Greatful Dead: the Live Music Archive has no concert with audio under this artist name. Check the spelling or enter a concert link",
  });
  await assert.rejects(() => addon.items({ config: { artists: [], concerts: [], count: 1 } }), /Enter a Live Music Archive concert link/);
});
