import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: radio } = await import(process.env.REX_TEST_RADIO_SOURCE || "../addons/radio/main.js");
const fixture = (name) => readFile(new URL(`./fixtures/radio/${name}`, import.meta.url), "utf8");

const NOT_AVAILABLE = "ffprobe: ffprobe() is not available: rex-addons runs without --ffprobe";
const HR_INFO = "5cfa5b31-87af-4492-a8fd-507db12dd519";

// Real Radio Browser entries (2026-12-06) and their real master playlists, by stream link.
async function rig(t, { without = [] } = {}) {
  const search = JSON.parse(await fixture("radio-browser-search.json")).filter((station) => !without.includes(station.stationuuid));
  const streams = {};
  for (const station of search) {
    const url = station.url_resolved;
    const name = url.includes("hrinfo") ? "hr-info" : url.includes("antena280a") ? "antena2"
      : url.includes("truefm") ? "truefm" : `letio-${new URL(url).searchParams.get("gs")}`;
    streams[url] = await fixture(`${name}-master.m3u8`);
  }
  t.mock.method(globalThis, "fetch", async (url) => {
    if (/^https:\/\/(all|de1)\.api\.radio-browser\.info\/json\/stations\/search\?/.test(url)) {
      return { ok: true, status: 200, url, json: async () => search };
    }
    const body = streams[url];
    if (body === undefined) throw new Error(`unexpected fetch ${url}`);
    // Each of these servers names its playlists so (2026-12-06), letio's too, whose links don't end in .m3u8.
    return { ok: true, status: 200, url, headers: { "content-type": "application/vnd.apple.mpegurl" }, text: async () => body };
  });
  return search;
}

// A live audio probe with one stream per variant, as ffprobe gives for a master.
function probing(fail) {
  const asked = [];
  globalThis.ffprobe = async (input) => {
    asked.push(input);
    if (fail) throw new Error(fail);
    const text = typeof input === "string" ? "#EXT-X-STREAM-INF:\n#EXT-X-STREAM-INF:" : input.playlist;
    const variants = text.match(/#EXT-X-STREAM-INF:/g).length;
    return { format: { format_name: "hls" }, streams: Array.from({ length: variants }, () => ({ codec_type: "audio", codec_name: "aac" })) };
  };
  return asked;
}

function storing() {
  const state = new Map();
  globalThis.storage = {
    get: (key) => state.get(key),
    set: (key, value) => (value === undefined ? state.delete(key) : state.set(key, structuredClone(value))),
    delete: (key) => state.delete(key),
  };
  return state;
}

test("HR Info plays its 192 kbit/s variant, not the 96 kbit/s one its master lists first", async (t) => {
  await rig(t);
  storing();
  const asked = probing();
  const { items } = await radio.items({ config: { count: 10 }, last_sync: null });
  const opened = await radio.open(HR_INFO);
  assert.ok(opened.playlist, "open() returns the cut playlist");
  assert.match(opened.playlist, /^https:\/\/hlshrinfo\.akamaized\.net\/hls\/live\/2016539\/hrinfo\/192\/seglist\.m3u8$/m);
  assert.doesNotMatch(opened.playlist, /\/96\//);
  assert.equal(items.find((item) => item.id === HR_INFO).media_info.streams.length, 1);
  assert.ok(asked.some((input) => input.playlist === opened.playlist), "the probe is of what open() returns");
});

test("one stream listed as .m3u and .m3u8, or with ?DVR, is one station; letio's ?gs= stations stay apart", async (t) => {
  await rig(t);
  storing();
  probing();
  const { items } = await radio.items({ config: { count: 10 }, last_sync: null });
  const names = items.map((item) => item.name);
  // PT: RTP's Antena 2 under playlist.m3u8 and playlist.m3u8?DVR.
  assert.equal(names.filter((name) => name === "Antena 2 (AAC)").length, 1, names.join(", "));
  // PH: TV5's True FM stream under playlist.m3u (106.7 True FM) and playlist.m3u8 (DZEX).
  assert.equal(names.filter((name) => /True FM|DZEX/.test(name)).length, 1, names.join(", "));
  // Two Colombian stations on one host whose query names the station.
  assert.ok(names.includes("Emisora Atlántico 1070 AM") && names.includes("Maravilla Stereo"), names.join(", "));
  assert.equal(items.length, 5);
});

test("without ffprobe the sync says ffprobe is missing", async (t) => {
  await rig(t);
  storing();
  probing(NOT_AVAILABLE);
  await assert.rejects(radio.items({ config: { count: 10 }, last_sync: null }), /ffprobe\(\) is not available/);
});

test("a station whose probe fails keeps the reason in its warning", async (t) => {
  await rig(t);
  storing();
  globalThis.ffprobe = async (input) => {
    if (/hrinfo/.test(typeof input === "string" ? input : input.playlist)) throw new Error("Server returned 403 Forbidden");
    return { format: { format_name: "hls" }, streams: [{ codec_type: "audio" }] };
  };
  const { warnings } = await radio.items({ config: { count: 10 }, last_sync: null });
  assert.ok(warnings.some((line) => /HR Info.*403 Forbidden/.test(line)), warnings.join("\n"));
});

// Changed deliberately (2027-01-02): a station one search missed lost its number, and came back
// under another. It keeps it now, for the last 1,000 such stations.
test("a station the search misses once has its old number back; the others keep theirs", async (t) => {
  await rig(t);
  const state = storing();
  probing();
  const numbers = ({ items }) => Object.fromEntries(items.map((item) => [item.id, item.channel.number]));
  const before = numbers(await radio.items({ config: { count: 10 }, last_sync: null }));
  t.mock.restoreAll();
  await rig(t, { without: [HR_INFO] });
  const { [HR_INFO]: missed, ...others } = before;
  assert.ok(missed);
  assert.deepEqual(numbers(await radio.items({ config: { count: 10 }, last_sync: 1796574258 })), others);
  t.mock.restoreAll();
  await rig(t);
  assert.deepEqual(numbers(await radio.items({ config: { count: 10 }, last_sync: 1796574259 })), before);
  assert.equal(state.get("last_number"), 5);
});

test("numbers of stations the search no longer finds are bounded, the oldest forgotten first", async (t) => {
  await rig(t);
  const state = storing();
  probing();
  state.set("numbers", Object.fromEntries(Array.from({ length: 1200 }, (_, at) => [`gone-${at + 1}`, `900.${at + 1}`])));
  state.set("last_number", 1200);
  const { items } = await radio.items({ config: { count: 10 }, last_sync: 1 });
  assert.equal(items[0].channel.number, "900.1201");
  const kept = state.get("numbers");
  assert.equal(Object.keys(kept).filter((id) => id.startsWith("gone-")).length, 1000);
  assert.ok(!kept["gone-200"] && kept["gone-201"]);
});

test("open() cuts the master afresh, for variant links that changed since the sync", async (t) => {
  const search = await rig(t);
  storing();
  probing();
  await radio.items({ config: { count: 10 }, last_sync: null });
  const synced = await fixture("hr-info-master.m3u8");
  // The same master as a CDN that signs its links answers it later: a token on each variant.
  const later = synced.replace(/seglist\.m3u8/g, "seglist.m3u8?hdnts=exp=1796600000~hmac=0f1e2d");
  let answer = later;
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, search.find((station) => station.stationuuid === HR_INFO).url_resolved);
    if (answer === undefined) throw new Error("Connection Failed: connection timed out");
    return { ok: true, status: 200, url, text: async () => answer };
  });
  const opened = await radio.open(HR_INFO);
  assert.match(opened.playlist, /^https:\/\/hlshrinfo\.akamaized\.net\/hls\/live\/2016539\/hrinfo\/192\/seglist\.m3u8\?hdnts=exp=1796600000~hmac=0f1e2d$/m);
  answer = undefined;
  assert.match((await radio.open(HR_INFO)).playlist, /^https:\/\/hlshrinfo\.akamaized\.net\/hls\/live\/2016539\/hrinfo\/192\/seglist\.m3u8$/m);
});

// A station whose link answers an endless stream rather than a playlist, as Rock Antenne's
// Icecast server does (its real headers, captured 2026-12-06), with HR Info's Radio Browser entry.
test("a stream that is no playlist is not read: its link goes to ffprobe", async (t) => {
  const search = JSON.parse(await fixture("radio-browser-search.json")).slice(0, 1);
  const ROCK = "https://stream.rockantenne.de/rockantenne/stream/mp3";
  search[0] = { ...search[0], url_resolved: ROCK };
  const headers = Object.fromEntries((await fixture("rockantenne-mp3.headers")).split("\n")
    .filter((line) => /^[\w-]+:/.test(line)).map((line) => line.split(/:\s*/, 2)).map(([name, value]) => [name.toLowerCase(), value]));
  let read = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes(".api.radio-browser.info/")) return { ok: true, status: 200, url, json: async () => search };
    assert.equal(url, ROCK);
    return { ok: true, status: 200, url: "https://s4-webradio.rockantenne.de/rockantenne/stream/mp3", headers, text: async () => {
      read += 1;
      throw new Error("the body is over 16 MB");
    } };
  });
  storing();
  globalThis.ffprobe = async (input) => {
    assert.equal(input, ROCK);
    return { format: { format_name: "mp3" }, streams: [{ codec_type: "audio", codec_name: "mp3" }] };
  };
  const error = await radio.items({ config: { count: 10 }, last_sync: null }).then(() => null, (thrown) => thrown);
  assert.equal(read, 0, "the MP3 stream's body was read");
  assert.match(error?.message ?? "", /HR Info: expected a live HLS stream/);
});

// nl1 and at1 no longer resolve (tests/fixtures/radio/radio-browser-dns.txt); de1 is the one
// server Radio Browser's SRV record lists, so with it down 1.1.1 had no server at all.
test("Radio Browser is asked through a name every live server answers to", async (t) => {
  const search = JSON.parse(await fixture("radio-browser-search.json"));
  const streams = { [search[0].url_resolved]: await fixture("hr-info-master.m3u8") };
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = new URL(url).hostname;
    if (host.endsWith(".api.radio-browser.info")) {
      asked.push(host);
      if (host === "all.api.radio-browser.info") return { ok: true, status: 200, url, json: async () => search.slice(0, 1) };
      if (host === "de1.api.radio-browser.info") return { ok: false, status: 503, url, json: async () => ({}) };
      throw new Error(`Connection Failed: failed to lookup address information: ${host}`);
    }
    return { ok: true, status: 200, url, headers: { "content-type": "application/x-mpegURL" }, text: async () => streams[url] };
  });
  storing();
  probing();
  const { items } = await radio.items({ config: { count: 10 }, last_sync: null });
  assert.deepEqual(items.map((item) => item.name), ["HR Info"]);
  assert.equal(asked[0], "all.api.radio-browser.info");
});

test("when no station plays, the error says why the first ones were left out", async (t) => {
  const search = JSON.parse(await fixture("radio-browser-search.json"));
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes(".api.radio-browser.info/")) return { ok: true, status: 200, url, json: async () => search };
    return { ok: false, status: 404, url, headers: {}, text: async () => "" };
  });
  storing();
  probing();
  await assert.rejects(radio.items({ config: { count: 10 }, last_sync: null }),
    /No playable audio-only HLS radio stations matched your settings: HR Info: the stream answered HTTP 404; Antena 2 \(AAC\): the stream answered HTTP 404; Emisora Atlántico 1070 AM: the stream answered HTTP 404 \(and \d+ more\)/);
});
