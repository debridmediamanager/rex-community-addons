import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { default: iptv } = await import(process.env.REX_TEST_IPTV_SOURCE || "../addons/iptv/main.js");
const fixture = (name) => readFile(new URL(`./fixtures/iptv/${name}`, import.meta.url));

globalThis.hash = (algorithm, value) => createHash(algorithm).update(value).digest("hex");

const PLAYLIST = "https://example.org/de.m3u";
const GUIDE = "https://example.org/guide.xml";
const DAS_ERSTE = "https://daserste-live.ard-mcdn.de/daserste/live/hls/int/master.m3u8";
const HR = "https://hrhls.akamaized.net/hls/live/2024525/hrhls/index.m3u8";
const TAGESSCHAU = "https://tagesschau.akamaized.net/hls/live/2020115/tagesschau/tagesschau_1/master.m3u8";
const NOT_AVAILABLE = "ffprobe: ffprobe() is not available: rex-addons runs without --ffprobe";

// Real playlists from iptv-org's German list (2026-12-06), served by a mocked fetch.
async function rig(t, overrides = {}, redirects = {}) {
  const bodies = {
    [PLAYLIST]: await fixture("iptv-org-de-excerpt.m3u"),
    [DAS_ERSTE]: await fixture("daserste-master.m3u8"),
    [HR]: await fixture("hr-fernsehen-master.m3u8"),
    [TAGESSCHAU]: await fixture("tagesschau24-master.m3u8"),
    ...overrides,
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const body = bodies[url];
    if (body === undefined) throw new Error(`unexpected fetch ${url}`);
    const status = typeof body === "number" ? body : 200;
    const bytes = typeof body === "number" ? Buffer.alloc(0) : Buffer.from(body);
    return {
      ok: status === 200, status, url: redirects[url] ?? url, headers: {},
      text: async () => bytes.toString("utf8"),
      bytes: async () => new Uint8Array(bytes),
      json: async () => JSON.parse(bytes.toString("utf8")),
    };
  });
}

// ffprobe of a live HLS link or of a playlist the addon wrote: a live probe with one video
// stream per variant, in the order the playlist lists them, as ffprobe gives.
function probing(fails = {}) {
  const asked = [];
  globalThis.ffprobe = async (input) => {
    asked.push(input);
    const key = typeof input === "string" ? input : "playlist";
    if (fails[key]) throw new Error(fails[key]);
    const text = typeof input === "string" ? "" : input.playlist;
    const heights = [...text.matchAll(/RESOLUTION=\d+x(\d+)/g)].map(([, height]) => Number(height));
    return {
      format: { format_name: "hls" },
      streams: [...(heights.length ? heights : [360]).map((height) => ({ codec_type: "video", height })), { codec_type: "audio" }],
    };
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

const config = (extra = {}) => ({ source: "custom", playlist: PLAYLIST, first_number: 500, count: 30, ...extra });
const byTitle = (items, start) => items.find((item) => item.name.startsWith(start));

test("TV catalog times with fractional seconds fit the Rex guide and resolve by channel ID", async (t) => {
  const root = "https://example.net/configured";
  const day = new Date().toISOString().slice(0, 10);
  const start = `${day}T08:00:00.490Z`;
  await rig(t, {
    [`${root}/manifest.json`]: JSON.stringify({ id: "community.fixture", catalogs: [{ type: "tv", id: "all", extra: [{ name: "date" }] }] }),
    [`${root}/catalog/tv/all/date=${day}.json`]: JSON.stringify({ metasDetailed: [{ id: "tv:station", name: "Native channel",
      videos: [{ title: "Morning news", startTime: start, endTime: `${day}T09:00:00.040Z` }] }] }),
    [`${root}/stream/tv/tv%3Astation.json`]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }),
  });
  storing();
  probing();
  const { items } = await iptv.items({ config: config({ playlist: "", live_addons: [`${root}/manifest.json`] }), last_sync: null });
  assert.equal(items.length, 1);
  assert.equal(items[0].channel.guide[0].start, Math.floor(Date.parse(start) / 1000));
  assert.match((await iptv.open(items[0].id)).playlist, /master1080p5000\.m3u8/);
});

test("searches the Stremio guide before probing channels", async (t) => {
  const root = "https://example.net/configured";
  const day = new Date().toISOString().slice(0, 10);
  const recorded = JSON.parse(await fixture("penguplay-channel-search.json"));
  const [station] = recorded.response.metasDetailed;
  await rig(t, {
    [`${root}/manifest.json`]: JSON.stringify(recorded.manifest),
    [`${root}/catalog/tv/pp-live-channels/date=${day}&search=NHK+WORLD+JAPAN.json`]: JSON.stringify(recorded.response),
    [`${root}/stream/tv/tv%3Asample.json`]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }),
  });
  storing();
  probing();
  const { items } = await iptv.items({ config: config({ playlist: "", count: 1, live_search: " NHK WORLD JAPAN ",
    live_addons: [`${root}/manifest.json`], live_catalogs: ["pp-live-channels"] }), last_sync: null });
  assert.deepEqual(items.map((item) => item.name), [station.name]);
  assert.equal(items[0].channel.guide[0].title, station.videos[0].title);
});

test("a Stremio catalog looks for the selected group on later pages and keeps the matches when the catalog ends", async (t) => {
  const root = "https://dearbulut.github.io/iptv/stremio";
  const recorded = JSON.parse(await fixture("iptv-nexus-catalog-pages.json"));
  const station = recorded.second.metas.find((entry) => entry.genres.includes("Education"));
  await rig(t, {
    [`${root}/manifest.json`]: JSON.stringify(recorded.manifest),
    [`${root}/catalog/tv/nexus-live.json`]: JSON.stringify(recorded.first),
    [`${root}/catalog/tv/nexus-live/skip=100.json`]: JSON.stringify(recorded.second),
    [`${root}/catalog/tv/nexus-live/skip=200.json`]: 404,
    [`${root}/stream/tv/${station.id}.json`]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }),
  });
  storing();
  probing();
  const { items } = await iptv.items({ config: config({ playlist: "", group: "Education", count: 2,
    live_addons: [`${root}/manifest.json`] }), last_sync: null });
  assert.deepEqual(items.map((item) => item.name), [station.name]);
});

test("a matching TheSportsDB broadcast fills a channel's guide", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2024-07-07T22:00:00Z"));
  const base = "https://www.thesportsdb.com/api/v1/json/123/eventstv.php?d=";
  await rig(t, {
    [`${base}2024-07-07`]: await fixture("thesportsdb-tv-2024-07-07.json"),
    [`${base}2024-07-08`]: '{"tvevents":null}', [`${base}2024-07-09`]: '{"tvevents":null}',
  });
  storing();
  probing();
  const { items } = await iptv.items({ config: config({ sports_key: "123", sports_channels: ["TSN 1 | 500"], sports_follows: ["Hamilton Tiger-Cats"] }), last_sync: null });
  const sports = items.find((item) => item.channel.number === "500").channel.guide[0];
  assert.equal(sports.title, "Hamilton Tiger-Cats vs BC Lions");
  assert.equal(sports.start, Date.parse("2024-07-07T23:00:00Z") / 1000);
  assert.deepEqual(sports.categories, ["Sports", "American Football"]);
});

test("Das Erste plays its 1080p variant, not the 360p one its master lists first", async (t) => {
  await rig(t);
  storing();
  const asked = probing();
  const { items } = await iptv.items({ config: config(), last_sync: null });
  const opened = await iptv.open(byTitle(items, "Das Erste").id);
  assert.ok(opened.playlist, "open() returns the cut playlist");
  assert.match(opened.playlist, /^https:\/\/daserste-live\.ard-mcdn\.de\/daserste\/live\/hls\/int\/master1080p5000\.m3u8$/m);
  assert.doesNotMatch(opened.playlist, /RESOLUTION=640x360/);
  assert.equal(byTitle(items, "Das Erste").media_info.streams[0].height, 1080);
  assert.ok(asked.some((input) => input.playlist === opened.playlist), "the probe is of what open() returns");
});

test("HR fernsehen plays its 720p primary variant with only that variant's renditions", async (t) => {
  await rig(t);
  storing();
  probing();
  const { items } = await iptv.items({ config: config(), last_sync: null });
  const opened = await iptv.open(byTitle(items, "hr-fernsehen").id);
  assert.ok(opened.playlist);
  assert.match(opened.playlist, /^https:\/\/hrhls\.akamaized\.net\/hls\/live\/2024525\/hrhls\/master-720p-3200\.m3u8$/m);
  assert.match(opened.playlist, /GROUP-ID="program_audio",URI="https:\/\/hrhls\.akamaized\.net\/hls\/live\/2024525\/hrhls\/master-audio1-1328\.m3u8"/);
  assert.doesNotMatch(opened.playlist, /2024525-b|program_audio-b|I-FRAME/);
  assert.equal(opened.playlist.match(/#EXT-X-STREAM-INF/g).length, 1);
});

test("keeps the upstream master URL when ABC Entertains redirects to path-signed variants", async (t) => {
  const abc = "https://c.mjh.nz/abc-entertains.m3u8";
  await rig(t, {
    [PLAYLIST]: `#EXTM3U\n#EXTINF:-1 tvg-id="ABCEntertains.au",ABC Entertains\n${abc}\n`,
    [abc]: await fixture("abc-entertains-master.m3u8"),
  }, {
    [abc]: "https://abc-iview-mediapackagestreams-1.akamaized.net/index.m3u8",
  });
  storing();
  const asked = probing();
  const { items } = await iptv.items({ config: config(), last_sync: null });
  assert.deepEqual(asked, [abc]);
  assert.deepEqual(await iptv.open(items[0].id), { url: abc });
});

test("a compressed guide leaves the channels without a guide, and says why", async (t) => {
  await rig(t, { [GUIDE]: await fixture("epg.pw-DE-excerpt.xml.gz") });
  storing();
  probing();
  const { items, warnings } = await iptv.items({ config: config({ guide: GUIDE }), last_sync: null });
  assert.equal(items.length, 3);
  assert.ok(warnings.some((line) => /XMLTV guide: compressed \(\.gz\) guides aren't supported/.test(line)), warnings.join("\n"));
});

test("a guide that fails to load leaves the channels without a guide", async (t) => {
  await rig(t, { [GUIDE]: 503 });
  storing();
  probing();
  const { items, warnings } = await iptv.items({ config: config({ guide: GUIDE }), last_sync: null });
  assert.equal(items.length, 3);
  assert.ok(warnings.some((line) => line.startsWith("XMLTV guide: HTTP 503")), warnings.join("\n"));
});

test("a listed stream that now answers 404 leaves the lineup at the next sync", async (t) => {
  await rig(t);
  storing();
  probing();
  const first = await iptv.items({ config: config(), last_sync: null });
  assert.ok(byTitle(first.items, "hr-fernsehen"));
  t.mock.restoreAll();
  await rig(t, { [HR]: 404 });
  const second = await iptv.items({ config: config(), last_sync: 1796574405 });
  assert.equal(byTitle(second.items, "hr-fernsehen"), undefined);
  assert.ok(second.warnings.some((line) => /hr-fernsehen.*HTTP 404/.test(line)), second.warnings.join("\n"));
  assert.equal(second.items.length, 2);
});

test("a channel whose probe fails keeps the reason in its warning", async (t) => {
  await rig(t);
  storing();
  globalThis.ffprobe = async (input) => {
    if (typeof input === "string" ? input === TAGESSCHAU : /tagesschau/.test(input.playlist)) throw new Error("Server returned 403 Forbidden");
    return { format: { format_name: "hls" }, streams: [{ codec_type: "video", height: 720 }] };
  };
  const { warnings } = await iptv.items({ config: config(), last_sync: null });
  assert.ok(warnings.some((line) => /tagesschau24.*403 Forbidden/.test(line)), warnings.join("\n"));
});

test("without ffprobe the sync says ffprobe is missing", async (t) => {
  await rig(t);
  storing();
  probing({ [DAS_ERSTE]: NOT_AVAILABLE, [HR]: NOT_AVAILABLE, [TAGESSCHAU]: NOT_AVAILABLE, playlist: NOT_AVAILABLE });
  await assert.rejects(iptv.items({ config: config(), last_sync: null }), /ffprobe\(\) is not available/);
});

test("open() cuts the master afresh, for variant links whose session tokens have changed since the sync", async (t) => {
  // Pluto (through jmp2.uk) signs every variant link with a session id and a JWT that expires.
  const PLUTO = "https://jmp2.uk/plu-60e4519e6873180007d3cddb.m3u8";
  const MASTER = "https://ipv4.pluto.tv/api/tn/video/playout/v2/stitch/hls/channel/60e4519e6873180007d3cddb/master.m3u8";
  const synced = (await fixture("pluto-bbc-travel-master.m3u8")).toString();
  const sid = synced.match(/sid=([\w-]+)/)[1];
  const jwt = synced.match(/jwt=([\w.-]+)/)[1];
  const later = synced.replaceAll(sid, "0b1c2d3e-0000-11f1-8000-000000000000").replaceAll(jwt, "renewed.jwt.token");
  let answer = synced;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === PLAYLIST) return { ok: true, status: 200, url, text: async () => (fixture("iptv-org-de-pluto.m3u")).then(String) };
    assert.equal(url, PLUTO);
    if (answer === undefined) throw new Error("Connection Failed: connection timed out");
    return { ok: true, status: 200, url: `${MASTER}?jwt=${jwt}`, text: async () => answer };
  });
  storing();
  const asked = probing();
  const { items } = await iptv.items({ config: config(), last_sync: null });
  assert.equal(items.length, 1);
  const probed = asked.find((input) => input.playlist).playlist;
  assert.match(probed, new RegExp(`^https://ipv4\\.pluto\\.tv/.*/60e4519e6873180007d3cddb/3321280/playlist\\.m3u8\\?sid=${sid}`, "m"));

  answer = later;
  const opened = await iptv.open(items[0].id);
  assert.match(opened.playlist, /\/3321280\/playlist\.m3u8\?sid=0b1c2d3e-0000-11f1-8000-000000000000&/);
  assert.doesNotMatch(opened.playlist, new RegExp(sid));
  // The same variant as was probed: only its links differ.
  assert.equal(opened.playlist.replaceAll("0b1c2d3e-0000-11f1-8000-000000000000", sid).replaceAll("renewed.jwt.token", jwt), probed);

  answer = undefined;
  assert.equal((await iptv.open(items[0].id)).playlist, probed);
});

// Rock Antenne, an Icecast MP3 stream that iptv-org's German list carries among its channels
// (captured 2026-12-06): its link redirects to a server whose answer never ends. IPTV 1.2.1 read
// it as text, which held a sync for 1020 s until 16 MB had arrived.
test("a stream that is no playlist is not read: its link goes to ffprobe, and it is left out", async (t) => {
  const ROCK = "https://stream.rockantenne.de/rockantenne/stream/mp3";
  const headers = Object.fromEntries(String(await fixture("rockantenne-mp3.headers")).split("\n")
    .filter((line) => /^[\w-]+:/.test(line)).map((line) => line.split(/:\s*/, 2)).map(([name, value]) => [name.toLowerCase(), value]));
  const playlist = String(await fixture("iptv-org-de-rockantenne.m3u"));
  const master = String(await fixture("daserste-master.m3u8"));
  let read = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === PLAYLIST) return { ok: true, status: 200, url, headers: { "content-type": "audio/x-mpegurl" }, text: async () => playlist };
    if (url === DAS_ERSTE) return { ok: true, status: 200, url, headers: { "content-type": "application/vnd.apple.mpegurl" }, text: async () => master };
    assert.equal(url, ROCK);
    return {
      ok: true, status: 200, url: "https://s4-webradio.rockantenne.de/rockantenne/stream/mp3", headers,
      text: async () => {
        read += 1;
        throw new Error("the body is over 16 MB");
      },
    };
  });
  storing();
  const asked = probing();
  const probe = globalThis.ffprobe;
  globalThis.ffprobe = async (input) => (input === ROCK
    ? { format: { format_name: "mp3" }, streams: [{ codec_type: "audio", codec_name: "mp3" }] }
    : probe(input));
  const { items, warnings } = await iptv.items({ config: config(), last_sync: null });
  assert.equal(read, 0, "the MP3 stream's body was read");
  assert.deepEqual(items.map((item) => item.name), ["Das Erste HD (1080p)"]);
  assert.ok(warnings.includes("Rock Antenne [Not 24/7]: expected a live HLS stream"), warnings.join("\n"));
  assert.ok(asked.some((input) => input.playlist), "Das Erste's master was still read and cut");
});

// epg.pw's guide (tests/fixtures/iptv/epg.pw-DE-excerpt.xml), its programmes moved to now, for a
// channel of the playlist given its guide id. rex replaces a channel's guide with each push, so
// a guide sent without programmes empties Live TV until a later sync reads the guide again.
async function nowGuide() {
  const text = String(await fixture("epg.pw-DE-excerpt.xml"));
  const now = Math.floor(Date.now() / 3600000) * 3600;
  const stamp = (seconds) => new Date(seconds * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
  let at = 0;
  return text.replace(/<programme channel="10781" start="[^"]+" stop="[^"]+"/g, () => {
    const start = now - 3600 + 3600 * at++;
    return `<programme channel="10781" start="${stamp(start)}" stop="${stamp(start + 3600)}"`;
  });
}

test("a guide that fails keeps each channel's programmes from the last sync that read it", async (t) => {
  const playlist = String(await fixture("iptv-org-de-excerpt.m3u")).replace('tvg-id="DasErste.de@HD"', 'tvg-id="10781"');
  await rig(t, { [PLAYLIST]: playlist, [GUIDE]: await nowGuide() });
  storing();
  probing();
  const first = await iptv.items({ config: config({ guide: GUIDE }), last_sync: null });
  const guide = byTitle(first.items, "Das Erste").channel.guide;
  assert.equal(guide.length, 12);
  t.mock.restoreAll();
  await rig(t, { [PLAYLIST]: playlist, [GUIDE]: 404 });
  const second = await iptv.items({ config: config({ guide: GUIDE }), last_sync: 1796574405 });
  const now = Date.now() / 1000;
  assert.deepEqual(byTitle(second.items, "Das Erste").channel.guide, guide.filter((programme) => programme.end > now));
  assert.ok(second.warnings.some((line) => line.startsWith("XMLTV guide: HTTP 404; the channels keep the programmes")), second.warnings.join("\n"));
  assert.equal(second.sync_again_in, 3600);
});

test("an additional guide keeps its programmes when that guide alone fails", async (t) => {
  const secondGuide = "https://example.org/second-guide.xml";
  const playlist = String(await fixture("iptv-org-de-excerpt.m3u"))
    .replace('tvg-id="DasErste.de@HD"', 'tvg-id="10781"')
    .replace('tvg-id="hrfernsehen.de@SD"', 'tvg-id="20882"');
  const programmes = await nowGuide();
  const otherProgrammes = programmes.replaceAll('channel="10781"', 'channel="20882"');
  await rig(t, { [PLAYLIST]: playlist, [GUIDE]: programmes, [secondGuide]: otherProgrammes });
  storing();
  probing();
  const settings = config({ guide: GUIDE, guides: [secondGuide] });
  const first = await iptv.items({ config: settings, last_sync: null });
  const guide = byTitle(first.items, "hr-fernsehen").channel.guide;
  assert.ok(guide?.length);
  t.mock.restoreAll();
  await rig(t, { [PLAYLIST]: playlist, [GUIDE]: programmes, [secondGuide]: 503 });
  const second = await iptv.items({ config: settings, last_sync: 1796574405 });
  assert.ok(byTitle(second.items, "Das Erste").channel.guide?.length);
  assert.deepEqual(byTitle(second.items, "hr-fernsehen").channel.guide, guide.filter((entry) => entry.end > Date.now() / 1000));
  assert.equal(second.sync_again_in, 3600);
});

test("when no channel plays, the error says why the first ones were left out", async (t) => {
  await rig(t, { [DAS_ERSTE]: 404, [HR]: 404, [TAGESSCHAU]: 403 });
  storing();
  probing();
  await assert.rejects(iptv.items({ config: config(), last_sync: null }),
    /No playable live HLS channels were found in the selected M3U playlist: Das Erste HD \(1080p\): the stream answered HTTP 404; hr-fernsehen \(1080p\): the stream answered HTTP 404; tagesschau24 \(720p\): the stream answered HTTP 403/);
});

// The German excerpt split into two playlists, as a person combining lists has them.
async function splitPlaylists() {
  const lines = (await fixture("iptv-org-de-excerpt.m3u")).toString("utf8").trimEnd().split("\n");
  return { main: [...lines.slice(0, 5), ""].join("\n"), extra: [lines[0], ...lines.slice(5), ""].join("\n") };
}
const EXTRA = "https://lists.example/extra.m3u?token=SECRET";

test("an additional playlist that fails keeps its channels from the last sync and is named", async (t) => {
  const { main, extra } = await splitPlaylists();
  await rig(t, { [PLAYLIST]: main, [EXTRA]: extra });
  storing();
  probing();
  const settings = config({ playlists: [EXTRA] });
  const before = await iptv.items({ config: settings, last_sync: null });
  assert.equal(before.items.length, 3);
  t.mock.restoreAll();
  await rig(t, { [PLAYLIST]: main, [EXTRA]: 503 });
  const after = await iptv.items({ config: settings, last_sync: 1 });
  assert.deepEqual(after.items.map((item) => [item.id, item.channel.number]), before.items.map((item) => [item.id, item.channel.number]));
  assert.deepEqual(after.warnings, ["Additional M3U playlist 1 (lists.example): HTTP 503; its 1 channels from the last sync are kept"]);
  assert.equal(after.sync_again_in, 3600);
  assert.ok(!JSON.stringify(after.warnings).includes("SECRET"));
});

test("a channel whose backup stream played is not reported as failing", async (t) => {
  const { main } = await splitPlaylists();
  const dead = "https://dead.example/daserste/master.m3u8";
  const first = main.split("\n").slice(0, 3).join("\n").replace(DAS_ERSTE, dead);
  await rig(t, { [PLAYLIST]: `${first}\n`, [EXTRA]: `${main.split("\n").slice(0, 3).join("\n")}\n`, [dead]: 404 });
  storing();
  probing();
  const { items, warnings } = await iptv.items({ config: config({ playlists: [EXTRA] }), last_sync: null });
  assert.equal(items.length, 1);
  assert.deepEqual(warnings, []);
});

test("a Stremio Live TV manifest that fails keeps its channels, and relative logos never carry its token", async (t) => {
  const root = "https://example.net/TOKEN123/configured";
  const day = new Date().toISOString().slice(0, 10);
  const recorded = JSON.parse(await fixture("penguplay-channel-search.json"));
  // The recorded answer gives no logo; these are the two relative forms a catalog can give.
  const response = structuredClone(recorded.response);
  response.metasDetailed[0].logo = "logos/nhk.png";
  response.metasDetailed[0].videos[0].thumbnail = "/thumbs/nhk.jpg";
  const catalog = `${root}/catalog/tv/pp-live-channels/date=${day}&search=NHK+WORLD+JAPAN.json`;
  await rig(t, {
    [`${root}/manifest.json`]: JSON.stringify(recorded.manifest), [catalog]: JSON.stringify(response),
    [`${root}/stream/tv/tv%3Asample.json`]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }),
  });
  storing();
  probing();
  const settings = config({ playlist: "", count: 1, live_search: "NHK WORLD JAPAN", live_addons: [`${root}/manifest.json`], live_catalogs: ["pp-live-channels"] });
  const before = await iptv.items({ config: settings, last_sync: null });
  assert.equal(before.items[0].display.thumb, undefined);
  assert.equal(before.items[0].channel.guide[0].thumb, "https://example.net/thumbs/nhk.jpg");
  assert.ok(!JSON.stringify(before.items).includes("TOKEN123"));
  t.mock.restoreAll();
  await rig(t, { [`${root}/manifest.json`]: 503, [`${root}/stream/tv/tv%3Asample.json`]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }) });
  const after = await iptv.items({ config: settings, last_sync: 1 });
  assert.deepEqual(after.items.map((item) => item.id), before.items.map((item) => item.id));
  assert.deepEqual(after.warnings, ["Stremio Live TV manifest 1 (example.net): HTTP 503; its 1 channels from the last sync are kept"]);
  assert.equal(after.sync_again_in, 3600);
});

test("a stream whose answer names no parseable link is judged by its content type alone", async (t) => {
  // A host's answer can carry a url that is no absolute link; the path check must not throw.
  const { main } = await splitPlaylists();
  storing();
  probing();
  await rig(t, { [PLAYLIST]: `${main.split("\n").slice(0, 3).join("\n")}\n` }, { [DAS_ERSTE]: "not a link" });
  const { items } = await iptv.items({ config: config(), last_sync: null });
  assert.equal(items.length, 1);
});

test("a Stremio channel whose streams need headers, or that has none, is left out with a warning", async (t) => {
  const root = "https://example.net/configured";
  const day = new Date().toISOString().slice(0, 10);
  // The recorded channel three times under ids of their own. Only the first has a stream that plays.
  const { manifest, response } = JSON.parse(await fixture("penguplay-channel-search.json"));
  const [station] = response.metasDetailed;
  const metasDetailed = ["sample", "headers", "empty"].map((id) => ({ ...station, id: `tv:${id}`, name: `NHK ${id}` }));
  const stream = (id) => `${root}/stream/tv/tv%3A${id}.json`;
  await rig(t, {
    [`${root}/manifest.json`]: JSON.stringify(manifest),
    [`${root}/catalog/tv/pp-live-channels/date=${day}.json`]: JSON.stringify({ metasDetailed }),
    [`${root}/catalog/tv/pp-live-channels/date=${day}&skip=3.json`]: 404,
    [stream("sample")]: JSON.stringify({ streams: [{ url: DAS_ERSTE }] }),
    [stream("headers")]: JSON.stringify({ streams: [{ url: HR, behaviorHints: { proxyHeaders: { request: { Referer: "https://example.net/" } } } }] }),
    [stream("empty")]: JSON.stringify({ streams: [] }),
  });
  storing();
  probing();
  const { items, warnings } = await iptv.items({ config: config({ playlist: "", live_addons: [`${root}/manifest.json`], live_catalogs: ["pp-live-channels"] }), last_sync: null });
  assert.deepEqual(items.map((item) => item.name), ["NHK sample"]);
  assert.deepEqual(warnings, ["NHK headers: its streams need request headers, which Live TV can't send", "NHK empty: the Stremio addon gave no stream link"]);
});
