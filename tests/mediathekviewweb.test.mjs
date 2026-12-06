import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: addon } = await import(process.env.REX_TEST_MEDIATHEK_SOURCE || "../addons/mediathekviewweb/main.js");
const fixture = (name) => readFile(new URL(`./fixtures/mediathekviewweb/${name}`, import.meta.url), "utf8");

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

function memory() {
  const state = new Map();
  globalThis.storage = {
    get: (key) => structuredClone(state.get(key)),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, structuredClone(value))),
    delete: (key) => state.delete(key),
    keys: (prefix = "") => [...state.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
  return state;
}

/** MediathekViewWeb as it answered (captured 2026-12-06): the newest `size` of a programme list. */
async function catalogue(t, files) {
  const lists = {};
  for (const [topic, file] of Object.entries(files)) lists[topic] = JSON.parse(await fixture(file));
  const master = await fixture("arte-master-090579-005-A.m3u8");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://mediathekviewweb.de/api/query") {
      const query = JSON.parse(init.body);
      const list = lists[query.queries[0].query];
      assert.ok(list, `no fixture for ${query.queries[0].query}`);
      return { ok: true, json: async () => ({ ...list, result: { ...list.result, results: list.result.results.slice(0, query.size) } }) };
    }
    assert.match(url, /^https:\/\/manifest-arte\.akamaized\.net\/.*090579-005-A\.m3u8$/);
    return { ok: true, status: 200, url, text: async () => master };
  });
}

/** ffprobe's answer for the cut ARTE playlist (real ffprobe 2026-12-06): its sound, then 1080p. */
async function probes(t) {
  const probe = JSON.parse(await fixture("arte-cut-ffprobe.json"));
  const asked = [];
  globalThis.ffprobe = async (target) => {
    asked.push(target);
    return structuredClone(probe);
  };
  t.after(() => delete globalThis.ffprobe);
  return asked;
}

test("an ARTE title arrives with the probe of exactly what open() hands rex", async (t) => {
  memory();
  const asked = await probes(t);
  await catalogue(t, { "Entdeckung der Welt - Kulinarik": "arte-latest.json" });
  const items = await addon.items({ config: { shows: ["ARTE.DE: Entdeckung der Welt - Kulinarik"], count: 1 }, last_sync: null });
  // Without it rex-addons keeps the probe it made of 1.0's whole master, whose sound was
  // stream 6, and playing the cut playlist fails: "Stream map '0:6' matches no streams".
  assert.deepEqual(items[0].media_info?.streams.map((stream) => [stream.codec_type, stream.height ?? null]), [["audio", null], ["video", 1080]]);
  assert.deepEqual(asked, [await addon.open(items[0].id)]);
});

test("an ARTE HLS master is cut to its 1080p H.264 variant, with its separate audio", async (t) => {
  memory();
  await probes(t);
  await catalogue(t, { "Entdeckung der Welt - Kulinarik": "arte-latest.json" });
  const items = await addon.items({ config: { shows: ["ARTE.DE: Entdeckung der Welt - Kulinarik"], count: 1 }, last_sync: null });
  const opened = await addon.open(items[0].id);
  assert.equal(opened.url, undefined, "the whole master would play its first variant, 768x432");
  const lines = opened.playlist.trim().split("\n");
  assert.equal(lines.filter((line) => line.startsWith("#EXT-X-STREAM-INF:")).length, 1);
  assert.match(lines.at(-2), /RESOLUTION=1920x1080/);
  assert.match(lines.at(-2), /avc1\.640028/);
  assert.match(lines.at(-1), /^https:\/\/arte-cmafhls\.akamaized\.net\/.*_v1080_crf_h264\.m3u8$/);
  assert.ok(lines.some((line) => /^#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="program_audio_0".*URI="https:\/\/arte-cmafhls\.akamaized\.net\//.test(line)));
});

test("a broadcast just after midnight in Germany is dated that German day", async (t) => {
  memory();
  await catalogue(t, { tagesschau: "ard-tagesschau.json" });
  const items = await addon.items({ config: { shows: ["ARD: tagesschau"], count: 8 }, last_sync: null });
  // Aired at 23:40 UTC on 5 December, 00:40 in Berlin.
  const late = items.find((item) => item.display.title === "tagesschau 00:40 Uhr, 06.12.2026");
  assert.equal(late.display.date, "2026-12-06");
});

test("episodes are numbered in the order they aired, also when a larger count finds older ones", async (t) => {
  memory();
  await catalogue(t, { tagesschau: "ard-tagesschau.json" });
  await addon.items({ config: { shows: ["ARD: tagesschau"], count: 3 }, last_sync: null });
  const items = await addon.items({ config: { shows: ["ARD: tagesschau"], count: 8 }, last_sync: 1 });
  const list = JSON.parse(await fixture("ard-tagesschau.json")).result.results;
  const aired = new Map(list.map((entry) => [`mv-${hash("sha256", entry.id)}`, entry.timestamp]));
  const show = items.filter((item) => item.display.show.title === "tagesschau (ARD)").sort((a, b) => aired.get(a.id) - aired.get(b.id));
  assert.ok(show.length > 3);
  assert.deepEqual(show.map((item) => item.episode), show.map((_, index) => index + 1));
});

test("numbers of shows no longer followed are forgotten", async (t) => {
  const state = memory();
  await catalogue(t, { tagesschau: "ard-tagesschau.json", "Terra X": "zdf-terra-x.json" });
  await addon.items({ config: { shows: ["ARD: tagesschau"], count: 5 }, last_sync: null });
  const items = await addon.items({ config: { shows: ["ZDF: Terra X"], count: 3 }, last_sync: 1 });
  const ids = new Set(items.map((item) => item.id));
  const releases = new Set(items.map((item) => item.release));
  for (const key of state.keys()) {
    if (key.startsWith("episode:")) assert.ok(ids.has(key.slice(8)), `${key} is left over`);
    if (key.startsWith("season:")) assert.ok(releases.has(key.slice(7)), `${key} is left over`);
    assert.ok(!key.startsWith("counter:") || items.some((item) => key.startsWith(`counter:${item.name}:`)), `${key} is left over`);
  }
});

test("a follow prefers the show of exactly that name over others whose names contain it", async (t) => {
  memory();
  await catalogue(t, { "Terra X": "zdf-terra-x.json" });
  const items = await addon.items({ config: { shows: ["ZDF: Terra X"], count: 10 }, last_sync: null });
  assert.equal(items.length, 10);
  assert.deepEqual([...new Set(items.map((item) => item.display.show.title))], ["Terra X (ZDF)"]);
});

test("in summer time a broadcast just after midnight in Germany is dated that German day", async (t) => {
  memory();
  await catalogue(t, { "Kino - Kurzfilme": "arte-kurzfilme.json" });
  const [short] = await addon.items({ config: { shows: ["ARTE.DE: Kino - Kurzfilme"], count: 1 }, last_sync: null });
  // Aired at 22:26 UTC on 26 August, 00:26 in Berlin's summer time.
  assert.equal(short.display.date, "2026-08-27");
});
