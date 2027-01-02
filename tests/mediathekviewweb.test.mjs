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

test("episodes are numbered in the order they aired; a larger count's older ones take the next numbers", async (t) => {
  memory();
  await catalogue(t, { tagesschau: "ard-tagesschau.json" });
  const list = JSON.parse(await fixture("ard-tagesschau.json")).result.results;
  const aired = new Map(list.map((entry) => [`mv-${hash("sha256", entry.id)}`, entry.timestamp]));
  const inOrder = (items) => items.filter((item) => item.display.show.title === "tagesschau (ARD)").sort((a, b) => aired.get(a.id) - aired.get(b.id));
  const first = inOrder(await addon.items({ config: { shows: ["ARD: tagesschau"], count: 3 }, last_sync: null }));
  assert.deepEqual(first.map((item) => item.episode), [1, 2, 3]);
  const items = inOrder(await addon.items({ config: { shows: ["ARD: tagesschau"], count: 8 }, last_sync: 1 }));
  const kept = new Map(first.map((item) => [item.id, item.episode]));
  assert.ok(items.length > 3);
  for (const item of items) if (kept.has(item.id)) assert.equal(item.episode, kept.get(item.id), item.display.title);
  const older = items.filter((item) => !kept.has(item.id));
  assert.deepEqual(older.map((item) => item.episode), older.map((_, index) => 4 + index));
});

// Changed deliberately (2027-01-02): numbers of a show no longer followed were forgotten, so one
// followed again was numbered anew. They are kept now, within a bound (below).
test("a show followed again has the numbers it had, and nothing older versions kept is left over", async (t) => {
  const state = memory();
  await catalogue(t, { tagesschau: "ard-tagesschau.json", "Terra X": "zdf-terra-x.json" });
  const first = await addon.items({ config: { shows: ["ARD: tagesschau"], count: 8 }, last_sync: null });
  await addon.items({ config: { shows: ["ZDF: Terra X"], count: 3 }, last_sync: 1 });
  for (const key of state.keys()) assert.doesNotMatch(key, /^(episode|season|counter):/);
  const again = await addon.items({ config: { shows: ["ARD: tagesschau"], count: 3 }, last_sync: 2 });
  const before = new Map(first.map((item) => [item.id, item.episode]));
  assert.deepEqual(again.map((item) => item.episode), again.map((item) => before.get(item.id)));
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

// MediathekViewWeb as it answered on 2026-12-06 (trimmed): Terra X's own episodes with three of
// the shows whose names contain it, and ARTE's nature series. A programme list whose entries
// `drop` leaves out, as when a broadcaster takes an episode down.
async function answering(t, file, drop = () => false) {
  const list = JSON.parse(await fixture(file));
  const state = { drop };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://mediathekviewweb.de/api/query");
    const size = JSON.parse(init.body).size;
    return { ok: true, json: async () => ({ result: { results: list.result.results.filter((entry) => !state.drop(entry)).slice(0, size) } }) };
  });
  return state;
}

test("an episode the broadcaster takes down takes its number with it: no other episode moves", async (t) => {
  memory();
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json");
  const config = { shows: ["ZDF: Terra X"], count: 6 };
  const first = await addon.items({ config, last_sync: null });
  const before = new Map(first.map((item) => [item.id, item.episode]));
  const everest = first.find((item) => item.display.title.startsWith("Everest Dark"));
  answer.drop = (entry) => entry.title.startsWith("Everest Dark");
  const second = await addon.items({ config, last_sync: 1 });
  for (const item of second) {
    if (before.has(item.id)) assert.equal(item.episode, before.get(item.id), `${item.display.title} moved`);
  }
  const added = second.filter((item) => !before.has(item.id));
  assert.deepEqual(added.map((item) => [item.display.title, item.episode]), [["Die Entwicklung des Waldes", 7]]);
  assert.ok(!second.some((item) => item.episode === everest.episode), "Everest Dark's number went to another episode");
});

test("a broadcast is listed once: not again with audio description, subtitles or sign language", async (t) => {
  memory();
  await answering(t, "arte-natur-2026-12-06.json");
  const items = await addon.items({ config: { shows: ["ARTE.DE: Entdeckung der Welt - Natur und Tiere"], count: 6 }, last_sync: null });
  assert.deepEqual(items.map((item) => item.display.title), [
    "Afrikas Schlangen - Giftig und gefährlich",
    "Tierische Weihnachten - Zwischen Tannenzweigen und Tierpfoten",
    "Okavango: Auf Tauchgang mit den Krokodilen",
    "Auf den Spuren der Bären",
    "Europas hoher Norden - Südschweden und Bornholm",
    "Europas hoher Norden - Westschweden und Vänersee",
  ]);
  t.mock.restoreAll();
  memory();
  await answering(t, "zdf-terra-x-2026-12-06.json");
  const terraX = await addon.items({ config: { shows: ["ZDF: Terra X"], count: 30 }, last_sync: null });
  const titles = terraX.map((item) => item.display.title);
  assert.ok(titles.includes("Das Leben der Eisberge") && titles.includes("Vietnam - Eine Reise mit Mai Thi Nguyen-Kim"), titles.join("\n"));
  assert.ok(!titles.some((title) => /Audiodeskription|Gebärdensprache/.test(title)), titles.join("\n"));
});

test("a broadcast keeps the version it was listed and numbered as before", async (t) => {
  memory();
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json", (entry) => entry.title === "Das Leben der Eisberge");
  const config = { shows: ["ZDF: Terra X"], count: 3 };
  const first = await addon.items({ config, last_sync: null });
  const described = first.find((item) => item.display.title === "Das Leben der Eisberge (Audiodeskription)");
  assert.ok(described);
  answer.drop = () => false;
  const second = await addon.items({ config, last_sync: 1 });
  assert.equal(second.find((item) => item.display.title.startsWith("Das Leben der Eisberge"))?.id, described.id);
});

test("an update keeps the numbers version 1.1 gave", async (t) => {
  const state = memory();
  await answering(t, "zdf-terra-x-2026-12-06.json");
  const list = JSON.parse(await fixture("zdf-terra-x-2026-12-06.json")).result.results;
  const id = (title) => `mv-${hash("sha256", list.find((entry) => entry.title === title).id)}`;
  const at = (title) => list.find((entry) => entry.title === title).timestamp;
  const key = hash("sha256", "ZDF\nTerra X");
  // What 1.1 kept after showing Everest Dark 3, Das Leben der Eisberge 4 and its audio-described version 5.
  state.set(`season:mediathek:${key}:2026`, { base: 2, aired: {
    [id("Everest Dark - Drama am Dach der Welt")]: at("Everest Dark - Drama am Dach der Welt"),
    [id("Das Leben der Eisberge")]: at("Das Leben der Eisberge"),
    [id("Das Leben der Eisberge (Audiodeskription)")]: at("Das Leben der Eisberge (Audiodeskription)"),
  } });
  const items = await addon.items({ config: { shows: ["ZDF: Terra X"], count: 4 }, last_sync: 1 });
  const number = (title) => items.find((item) => item.display.title === title)?.episode;
  assert.equal(number("Everest Dark - Drama am Dach der Welt"), 3);
  assert.equal(number("Das Leben der Eisberge"), 4);
  // The audio-described version leaves, with its 5; the new ones follow in the order they aired.
  assert.equal(number("Das Leben der Eisberge (Audiodeskription)"), undefined);
  assert.equal(number("So erdbebensicher haben die Inka gebaut"), 6);
  assert.equal(number("Kann Geothermie das Klima retten?"), 7);
});

test("an episode that drops out and returns has its old number", async (t) => {
  memory();
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json");
  const config = { shows: ["ZDF: Terra X"], count: 6 };
  const everest = (items) => items.find((item) => item.display.title.startsWith("Everest Dark"));
  const before = everest(await addon.items({ config, last_sync: null })).episode;
  answer.drop = (entry) => entry.title.startsWith("Everest Dark");
  assert.equal(everest(await addon.items({ config, last_sync: 1 })), undefined);
  answer.drop = () => false;
  assert.equal(everest(await addon.items({ config, last_sync: 2 })).episode, before);
});

test("a season nothing is listed of for a while keeps its numbers and its counter", async (t) => {
  memory();
  const config = { shows: ["ZDF: Terra X"], count: 30 };
  const in2026 = (entry) => entry.timestamp > Date.parse("2026-01-01T00:00:00Z") / 1000;
  const iceberg = (entry) => entry.title.startsWith("Das Leben der Eisberge");
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json", iceberg);
  const first = await addon.items({ config, last_sync: null });
  const before = new Map(first.map((item) => [item.id, item.episode]));
  const highest = Math.max(...first.filter((item) => item.season === 2026).map((item) => item.episode));
  answer.drop = in2026;
  assert.ok((await addon.items({ config, last_sync: 1 })).every((item) => item.season < 2026));
  answer.drop = () => false;
  const items = await addon.items({ config: { ...config, count: 3 }, last_sync: 2 });
  assert.equal(items.length, 3);
  for (const item of items) assert.equal(item.episode, before.get(item.id) ?? highest + 1, item.display.title);
});

test("a season absent while the addon updates from 1.1 keeps its counter", async (t) => {
  const state = memory();
  const list = JSON.parse(await fixture("zdf-terra-x-2026-12-06.json")).result.results;
  const key = hash("sha256", "ZDF\nTerra X");
  const trailer = list.find((entry) => entry.title === "Terra X Trailer");
  state.set(`season:mediathek:${key}:2026`, { base: 9, aired: { [`mv-${hash("sha256", trailer.id)}`]: trailer.timestamp } });
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json", (entry) => entry.timestamp > Date.parse("2026-01-01T00:00:00Z") / 1000);
  const config = { shows: ["ZDF: Terra X"], count: 1 };
  await addon.items({ config, last_sync: 1 });
  answer.drop = () => false;
  const [item] = await addon.items({ config, last_sync: 2 });
  assert.equal(item.episode, 11);
});

test("numbers of episodes long gone are bounded, and never given again", async (t) => {
  const state = memory();
  await answering(t, "zdf-terra-x-2026-12-06.json");
  const old = Object.fromEntries(Array.from({ length: 15000 }, (_, at) => [`mv-old${at}`, at + 1]));
  const key = hash("sha256", "ZDF\nTerra X");
  state.set(`numbers:mediathek:${key}:2026`, { numbers: old, last: 15000, seen: 5 });
  state.set("numbers:mediathek:gone:2024", { numbers: Object.fromEntries(Object.entries(old).map(([id, number]) => [`${id}x`, number])), last: 15000, seen: 1 });
  const items = await addon.items({ config: { shows: ["ZDF: Terra X"], count: 2 }, last_sync: 1 });
  assert.deepEqual(items.map((item) => item.episode).sort(), [15001, 15002]);
  const gone = state.get("numbers:mediathek:gone:2024");
  // The season listed longest ago gives way, its lowest numbers first, and its counter stays.
  assert.deepEqual([Object.keys(gone.numbers).length, Math.min(...Object.values(gone.numbers)), gone.last], [5000, 10001, 15000]);
  assert.equal(Object.keys(state.get(`numbers:mediathek:${key}:2026`).numbers).length, 15002);
});

test("an episode absent while the addon updates from 1.0 has its old number when it returns", async (t) => {
  const state = memory();
  const list = JSON.parse(await fixture("zdf-terra-x-2026-12-06.json")).result.results;
  const id = (title) => `mv-${hash("sha256", list.find((entry) => entry.title.startsWith(title)).id)}`;
  const key = hash("sha256", "ZDF\nTerra X");
  // What 1.0 kept: a number per episode and the highest of the season.
  state.set(`episode:${id("Everest Dark")}`, 3);
  state.set(`episode:${id("Kann Geothermie")}`, 4);
  state.set(`counter:${key}:2026`, 10);
  const answer = await answering(t, "zdf-terra-x-2026-12-06.json", (entry) => entry.title.startsWith("Everest Dark"));
  const config = { shows: ["ZDF: Terra X"], count: 6 };
  const number = (items, title) => items.find((item) => item.display.title.startsWith(title))?.episode;
  for (let sync = 1; sync < 3; sync += 1) {
    const items = await addon.items({ config, last_sync: sync });
    assert.equal(number(items, "Kann Geothermie"), 4);
    assert.ok(items.every((item) => item.episode === 4 || item.episode > 10));
  }
  answer.drop = () => false;
  const items = await addon.items({ config, last_sync: 3 });
  assert.equal(number(items, "Everest Dark"), 3);
  assert.equal(new Set(items.map((item) => item.episode)).size, items.length);
  assert.ok(![...state.keys()].some((name) => name.startsWith("episode:") || name === "numbers:old"));
});

test("numbers 1.0 gave are bounded too", async (t) => {
  const state = memory();
  await answering(t, "zdf-terra-x-2026-12-06.json");
  for (let at = 1; at <= 20500; at += 1) state.set(`episode:mv-old${at}`, at);
  await addon.items({ config: { shows: ["ZDF: Terra X"], count: 2 }, last_sync: 1 });
  const { numbers } = state.get("numbers:old");
  assert.deepEqual([Object.keys(numbers).length, Math.min(...Object.values(numbers))], [20000, 501]);
});
